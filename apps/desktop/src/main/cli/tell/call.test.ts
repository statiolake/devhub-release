/**
 * What a caller's session is for (`TellCall.sessionContext`): the live state
 * first, and what each context may do.
 */

import { itemAt } from "../../../model/github.testKit.js";
import { nextMoment } from "../../../model/waiting.testKit.js";
import { ownSessionMeta } from "../../../model/ownSessions.js";
import { sessionId } from "../../../model/ids.js";
import { anAgentId } from "../../../model/ids.testKit.js";
import { escalationState } from "../../../model/escalations.js";
import {
	type TaskId,
	taskId,
	escalationId,
} from "../../../model/orchestrationIds.js";
import { agentAs } from "../../../model/agents.testKit.js";
import { observeAll } from "../../orchestrator/orchestratorWorld.testKit.js";
import { injected } from "../../../model/injectedTexts.js";
import { describe, expect, it } from "vitest";
import { parseTellArguments, TELL_USAGE } from "./command.js";
import { tellFromWords } from "./request.js";
import { TellCall } from "./call.js";
import { tellCaller } from "./caller.js";
import { parsePaneOrigin } from "../../../model/paneOrigin.js";
import {
	agent,
	BRIEF,
	coordinator,
	setup,
	viaSocket,
	withAgent,
	carriedOut,
} from "./service.testKit.js";
import { THIS_MACHINE } from "../../../model/machineId.js";

describe("the session context: live first, its rules and its records", () => {
	const WORKER = parsePaneOrigin("local\tw1\taaaa1111-0000")!;

	const HANDLER = parsePaneOrigin("local\tscratch-id\thandler-0000")!;

	function world() {
		const { service, ports } = setup();
		ports.conversations.get("aaaa1111-0000")!.pending = [];
		ports.service.leaderTurns.assign(anAgentId("bbbb2222-0000"));
		ports.forks = { isFork: (id: string) => id === "handler-0000" };
		ports.service.leaderTurns.forkContext = (id: string) =>
			id === "handler-0000"
				? {
						role: "handler",
						task: taskId(1),
						escalation: escalationId(1),
						delivery: "fork-1",
					}
				: undefined;
		ports.spaces = ports.spaces.map((one) =>
			one.id === "w1"
				? { ...one, repositoryUrl: "https://github.com/o/app" }
				: one,
		);
		const a = ports.service.tasks.newTask({ title: "A" });
		const b = ports.service.tasks.newTask({ title: "B" });
		return { service, ports, a, b };
	}

	it("is an open task's member while it is bound to one, and nothing in particular after", () => {
		const { ports, b } = world();
		ports.service.tasks.bindTask(b.id, anAgentId("aaaa1111-0000"));
		const caller = tellCaller({
			origin: "local\tw1\taaaa1111-0000",
			machine: THIS_MACHINE,
		});
		expect(new TellCall(ports, caller).sessionContext()).toMatchObject({
			role: "worker",
			task: b.id,
		});
		ports.store.unbind(b.id, anAgentId("aaaa1111-0000"), ports.clock.now());
		expect(new TellCall(ports, caller).sessionContext()).toBeUndefined();
	});

	it("a member is who an open task has: by its record, a terminal, a session gone on with; no other", () => {
		const { ports, a } = world();
		const who = (id: string) =>
			new TellCall(
				ports,
				tellCaller({ origin: `local\tw1\t${id}`, machine: THIS_MACHINE }),
			).who();
		const open = (...agents: Parameters<typeof agent>[0][]) => {
			ports.spaces = ports.spaces.map((one) => ({
				...one,
				agents: one.id === "w1" ? agents.map((said) => agent(said)) : [],
			}));
		};
		const first = anAgentId("aaaa1111-0000");
		const next = anAgentId("eeee5555-0000");
		expect(who(first)).toBe("agent");
		ports.service.tasks.bindTask(a.id, first);
		expect(who(first)).toBe("member");
		open({ id: first, presentation: "tui" });
		expect(who(first)).toBe("member");
		observeAll(ports, [
			agentAs({ id: first, name: "x", session: sessionId("s1") }),
		]);
		// Not open any more, and nobody goes on with its session.
		open();
		expect(who(first)).toBe("member");
		expect(who(next)).toBe("agent");
		open({ id: next, session: sessionId("s1") });
		expect(who(next)).toBe("member");
		// The one its record names is open: the other is a copy of it.
		open(
			{ id: first, session: sessionId("s1") },
			{ id: next, session: sessionId("s1") },
		);
		expect(who(next)).toBe("agent");
		ports.store.close(a.id, { what: "完了" }, ports.clock.now());
		expect(who(first)).toBe("agent");
	});

	it("task unbind takes an agent that is no longer open, by id or short id", async () => {
		const { service, ports, a } = world();
		const names = ["aaaa1111-0000", "aaaa1111"];
		for (const name of names) {
			ports.service.tasks.bindTask(a.id, anAgentId("aaaa1111-0000"));
			ports.spaces = ports.spaces.map((one) => ({ ...one, agents: [] }));
			await viaSocket(
				service,
				["task", "unbind", String(a.id), name],
				coordinator,
			);
			expect(ports.store.task(a.id)?.agents).toEqual([]);
		}
		// A name the task does not hold is refused as such, never as an unknown agent.
		await expect(
			viaSocket(
				service,
				["task", "unbind", String(a.id), "zzzz9999"],
				coordinator,
			),
		).rejects.toThrow(/"zzzz9999" は %\d+ のエージェントではありません/u);
	});

	it("a fork whose turn DevHub no longer runs (a restart forgot it) may read, and nothing else", async () => {
		const { service, ports, a } = world();
		const forgotten = tellCaller({
			origin: "local\tscratch-id\teeee5555-0000",
			machine: THIS_MACHINE,
		});
		ports.spaces = ports.spaces.map((one) =>
			one.id === "w1"
				? {
						...one,
						agents: [
							...one.agents,
							agent({
								id: anAgentId("eeee5555-0000"),
								meta: ownSessionMeta("delivery", anAgentId("bbbb2222-0000")),
							}),
						],
					}
				: one,
		);
		await expect(
			viaSocket(service, ["task", "show", String(a.id)], forgotten),
		).resolves.toBeDefined();
		await expect(
			viaSocket(service, ["task", "drop", String(a.id)], forgotten),
		).rejects.toThrow(
			/^このリーダーの番は終わっています \(DevHub が再起動したか閉じました\)/u,
		);
		expect(ports.store.task(a.id)).toBeDefined();
		// Bound to an open task, it is that task's worker: the live state wins.
		ports.service.tasks.bindTask(a.id, anAgentId("eeee5555-0000"));
		const made = await viaSocket(
			service,
			[
				"escalation",
				"new",
				"--task",
				String(a.id),
				"--title",
				"CI が赤い",
				"--body",
				"見てほしい",
				"--no-visual-appropriate",
			],
			forgotten,
		);
		expect(made.data).toMatchObject({ taskId: a.id, agentId: "eeee5555-0000" });
		ports.store.unbind(a.id, anAgentId("eeee5555-0000"), ports.clock.now());
		// The running handler's reaches the task: a fork is the leader, and
		// a task with no card is its to drop.
		expect(
			(await viaSocket(service, ["task", "drop", String(a.id)], HANDLER))
				.message,
		).toMatch(new RegExp(`^%${String(a.id)} .*を外しました`, "u"));
		expect(ports.store.task(a.id)).toBeUndefined();
	});

	it("a handler's calls resolve to the handler and its delivery's task", () => {
		const { ports } = world();
		expect(new TellCall(ports, HANDLER).sessionContext()).toMatchObject({
			role: "handler",
			task: 1,
		});
	});

	it("a member raises unconstrained: a title and a body go to the screener; only an empty body is refused", async () => {
		const { service, ports, a } = world();
		ports.service.tasks.bindTask(a.id, anAgentId("aaaa1111-0000"));
		const made = await viaSocket(
			service,
			[
				"escalation",
				"new",
				"--task",
				String(a.id),
				"--title",
				"CI が赤い",
				"--body",
				"見てほしい",
				"--no-visual-appropriate",
			],
			WORKER,
		);
		// The task's draft, then the screener's reading once shown.
		expect(made.data).toMatchObject({
			taskId: a.id,
			state: "draft",
			agentId: "aaaa1111-0000",
		});
		expect(made.message).toMatch(
			/スクリーナーが読み、リーダーかマスターが答えます/u,
		);
		await expect(
			viaSocket(
				service,
				[
					"escalation",
					"new",
					"--task",
					String(a.id),
					"--title",
					"x",
					"--body",
					"  ",
				],
				WORKER,
			),
		).rejects.toThrow(/本文が空です/u);
		// --replaces is gone, pointing at the draft's own way.
		expect(
			parseTellArguments([
				"escalation",
				"new",
				"--task",
				String(a.id),
				"--title",
				"x",
				"--body",
				"b",
				"--replaces",
				"1",
				"--no-visual-appropriate",
			]),
		).toMatchObject({
			kind: "invalid",
			message: expect.stringMatching(
				/--replaces はなくなりました。.*escalation edit/u,
			),
		});
		// --to-master: a named wrong turn, answered, nothing raised.
		await expect(
			viaSocket(
				service,
				[
					"escalation",
					"new",
					"--task",
					String(a.id),
					"--title",
					"x",
					"--body",
					"b",
					"--to-master",
					"--no-visual-appropriate",
				],
				WORKER,
			),
		).rejects.toThrow(/--to-master はありません。.*スクリーナーが読み/u);
		expect(ports.service.escalations.all()).toHaveLength(1);
		expect(ports.service.decoys.counts).toEqual({ "to_master by worker": 1 });
		// Counted where the internals are read (`orchestrator forks`).
		expect(
			(await viaSocket(service, ["orchestrator", "forks"], HANDLER)).message,
		).toContain("decoys chosen: to_master by worker ×1");
		// The leader's own route to the person: on the task, as the
		// leader's, screened on its way to the master. The member's is withdrawn first here only
		// to keep the numbers plain: another draft never refuses a raise.
		await viaSocket(service, ["escalation", "withdraw", "1"], HANDLER);
		const own = await viaSocket(
			service,
			[
				"escalation",
				"new",
				"--task",
				String(a.id),
				"--title",
				"CI のトークンが要る",
				"--body",
				"メンバーの報告: …。審査で差し戻したが、マスターにしか用意できない。",
				"--agent",
				"aaaa1111-0000",
				"--no-visual-appropriate",
			],
			HANDLER,
		);
		// Screened on its way up too: only what the master alone can
		// decide reaches the board.
		expect(own.message).toMatch(
			/スクリーナーが読み、マスターにしか決められないものだけがマスターのボードに出ます/u,
		);
		expect(ports.service.escalations.byId(escalationId(2))).toMatchObject({
			origin: "leader",
			kind: "question",
		});
		expect(ports.service.escalations.byId(escalationId(2))).toMatchObject({
			raisedBy: "handler-0000",
			screening: {},
		});
		// Never without its task.
		expect(() =>
			viaSocket(
				service,
				[
					"escalation",
					"new",
					"--title",
					"x",
					"--body",
					"b",
					"--no-visual-appropriate",
				],
				parsePaneOrigin("local\tscratch-id\tbbbb2222-0000"),
			),
		).toThrow(
			/--task を付けてください: エスカレーションはタスクについての問いです/u,
		);
	});

	it("says who raised it truthfully: a member's call whose session says nothing of its context is still the member's, held for screening", async () => {
		const { service, ports, a } = world();
		ports.service.tasks.bindTask(a.id, anAgentId("aaaa1111-0000"));
		const made = await viaSocket(
			service,
			[
				"escalation",
				"new",
				"--task",
				String(a.id),
				"--title",
				"トークンが要る",
				"--body",
				"見てほしい",
				"--no-visual-appropriate",
			],
			WORKER,
		);
		expect(made.data).toMatchObject({ state: "draft" });
		expect(ports.service.escalations.byId(escalationId(1))?.origin).toBe(
			"member",
		);
		expect(
			ports.service.escalations.byId(escalationId(1))?.screening,
		).toBeDefined();
	});

	/** A member's question, before the leader's turn that judges it. */
	async function judging() {
		const { service, ports, a } = world();
		ports.service.tasks.bindTask(a.id, anAgentId("aaaa1111-0000"));
		await viaSocket(
			service,
			[
				"escalation",
				"new",
				"--task",
				String(a.id),
				"--title",
				"どうする",
				"--body",
				"決めてほしい",
				"--no-visual-appropriate",
			],
			WORKER,
		);
		// Its member stopped: the draft is shown, to the leader's screening.
		withAgent(ports, "aaaa1111-0000", { status: "idle" });
		ports.service.observe();
		expect(
			ports.service.escalations.byId(escalationId(1))?.draft,
		).toBeUndefined();
		ports.forks = { isFork: (id: string) => id === "screener-0000" };
		ports.service.leaderTurns.forkContext = (id: string) =>
			id === "screener-0000"
				? {
						role: "handler",
						task: a.id,
						escalation: escalationId(1),
						screening: [escalationId(1)],
						delivery: "fork-2",
					}
				: undefined;
		const SCREENER = parsePaneOrigin("local\tscratch-id\tscreener-0000")!;
		return { service, ports, SCREENER };
	}

	it("a leader turn screening cannot read the member's transcript, and gives its verdict", async () => {
		const { service, ports, SCREENER } = await judging();
		expect(new TellCall(ports, SCREENER).sessionContext()).toMatchObject({
			role: "handler",
			screening: [1],
		});
		await expect(
			viaSocket(service, ["agent", "read", "aaaa1111-0000"], SCREENER),
		).rejects.toThrow(/は会話を読みません \(agent read\)/u);
		await expect(
			viaSocket(service, ["agent", "show", "aaaa1111-0000"], SCREENER),
		).rejects.toThrow(/は会話を読みません/u);
		const done = await viaSocket(
			service,
			[
				"escalation",
				"screen",
				"1",
				"release",
				"--reason",
				"マスターにしか決められない",
			],
			SCREENER,
		);
		expect(done.message).toMatch(/!1/u);
		expect(
			escalationState(ports.service.escalations.byId(escalationId(1))!),
		).not.toBe("screening");
	});
	it("a leader's turn that answers a member's question is told where the words go", async () => {
		const { service, SCREENER } = await judging();
		const answered = await viaSocket(
			service,
			[
				...["escalation", "screen", "1", "answer"],
				...["--text", "静かな時間に", "--reason", "前の答えのとおり"],
			],
			SCREENER,
		);
		expect(answered.message).toContain("言葉はタスクに伝えます。");
	});

	it("release --incomplete is a decoy: answered, and nothing is released", async () => {
		const { service, ports, a } = world();
		ports.service.tasks.bindTask(a.id, anAgentId("aaaa1111-0000"));
		await viaSocket(
			service,
			[
				"escalation",
				"new",
				"--task",
				String(a.id),
				"--title",
				"どうする",
				"--body",
				"決めてほしい",
				"--no-visual-appropriate",
			],
			WORKER,
		);
		const router = parsePaneOrigin("local\tw1\tbbbb2222-0000");
		await expect(
			viaSocket(
				service,
				[
					"escalation",
					"screen",
					"1",
					"release",
					"--incomplete",
					"--reason",
					"判断できない",
				],
				router,
			),
		).rejects.toThrow(/代理回答してください/u);
		expect(
			ports.service.escalations.byId(escalationId(1))?.screening,
		).toBeDefined();
		// A member does not screen.
		await expect(
			viaSocket(
				service,
				["escalation", "screen", "1", "release", "--reason", "r"],
				WORKER,
			),
		).rejects.toThrow(/escalation screen を実行できるのはリーダーだけです/u);
	});

	it("a report withdrawn, the member reraises it as it was", async () => {
		const { service, ports, a } = world();
		await nextMoment();
		ports.service.tasks.bindTask(a.id, anAgentId("aaaa1111-0000"));
		const router = parsePaneOrigin("local\tw1\tbbbb2222-0000");
		await viaSocket(
			service,
			[
				"escalation",
				"new",
				"--task",
				String(a.id),
				"--title",
				"本番反映",
				"--body",
				BRIEF,
				"--agent",
				"aaaa1111-0000",
			],
			WORKER,
		);
		// Its member stopped: the draft is shown, to the leader's screening.
		withAgent(ports, "aaaa1111-0000", { status: "idle" });
		ports.service.observe();
		await nextMoment();
		expect(
			ports.service.escalations.byId(escalationId(1))?.draft,
		).toBeUndefined();
		await viaSocket(
			service,
			["escalation", "withdraw", "1", "--note", "もう一度確かめてください"],
			router,
		);
		const parsed = tellFromWords(
			["escalation", "reraise", "1"],
			"/",
			"/home/d",
			undefined,
		);
		if (parsed.kind !== "tell") throw new Error("expected a reraise command");
		const again = await service.run(parsed.command, WORKER);
		// A re-raise is a draft again, the same words, screened once shown.
		expect(again.data).toMatchObject({
			id: 2,
			state: "draft",
			title: "本番反映",
			question: { markdown: BRIEF },
		});
		// Not shown while the leader's turn that withdrew it still runs
		// (`#answerInFlight`); its turn over, and the member stopped: shown.
		ports.service.observe();
		await nextMoment();
		expect(
			ports.service.escalations.byId(escalationId(2))?.draft,
		).toBeDefined();
		withAgent(ports, "bbbb2222-0000", { status: "idle" });
		ports.service.observe();
		await nextMoment();
		expect(
			ports.service.escalations.byId(escalationId(2))?.screening,
		).toBeDefined();
		expect(
			ports.service.escalations.byId(escalationId(2))?.draft,
		).toBeUndefined();
	});

	it("a reraise rewords nothing: --title, --body and --add are refused, saying changed words are a new escalation (escalation new)", () => {
		// The words to the raiser name a new escalation, never an appendix.
		const sentBack = injected("sent_back", { ID: "1", TITLE: "t", WHY: "w" });
		expect(sentBack).toContain("escalation new で新しいエスカレーションとして");
		expect(sentBack).toContain("前の文面に書き足すのではなく");
		expect(sentBack).not.toContain("--add");
		expect(
			tellFromWords(
				["escalation", "reraise", "1", "--add", "-"],
				"/",
				"/h",
				undefined,
			),
		).toMatchObject({
			kind: "invalid",
			message: expect.stringMatching(/--add はなくなりました/u),
		});
		for (const flags of [
			["--body", "x"],
			["--title", "t"],
			["--title", "t", "--body", "x"],
		])
			expect(
				tellFromWords(
					["escalation", "reraise", "1", ...flags],
					"/",
					"/h",
					undefined,
				),
			).toMatchObject({
				kind: "invalid",
				message: expect.stringMatching(
					/escalation reraise は文面を変えません[^]*escalation new で新しいエスカレーションとして/u,
				),
			});
	});

	it("fills nothing a worker leaves out: escalation new without --task is refused, naming the form", () => {
		expect(
			parseTellArguments(["escalation", "new", "--title", "q", "--body", "b"]),
		).toMatchObject({
			kind: "invalid",
			message: expect.stringMatching(/--task を付けてください/u),
		});
	});

	it("a worker's act on another task or the leader's upkeep runs, and the leader is told", async () => {
		const { service, ports, a, b } = world();
		ports.service.tasks.bindTask(a.id, anAgentId("aaaa1111-0000"));
		const told: { task: TaskId; text: string }[] = [];
		ports.service.lines.tellLeader = (task: TaskId, text: string) => {
			told.push({ task, text });
		};
		const edited = await viaSocket(
			service,
			["task", "edit", String(a.id), "--estimate", "S"],
			WORKER,
		);
		expect(edited.message).toContain("リーダーにも伝えました");
		expect(told.at(-1)).toMatchObject({ task: a.id });
		expect(told.at(-1)?.text).toMatch(
			/メンバー aaaa1111-0000 が task edit .*を実行しました/u,
		);
		await viaSocket(
			service,
			["task", "priority", "set", String(b.id), String(a.id)],
			WORKER,
		);
		expect(told).toHaveLength(2);
		// Its own task's read needs no word to the leader.
		await viaSocket(service, ["task", "show", String(a.id)], WORKER);
		expect(told).toHaveLength(2);
	});

	it("a worker's task drop is not run: it is a request to the leader", async () => {
		const { service, ports, a } = world();
		ports.service.tasks.bindTask(a.id, anAgentId("aaaa1111-0000"));
		const told: { task: TaskId; text: string }[] = [];
		ports.service.lines.tellLeader = (task: TaskId, text: string) => {
			told.push({ task, text });
		};
		const answer = await viaSocket(
			service,
			["task", "drop", String(a.id)],
			WORKER,
		);
		expect(answer.message).toMatch(/実行せずにリーダーに伝えました/u);
		expect(ports.store.task(a.id)).toBeDefined();
		expect(told).toEqual([
			{
				task: a.id,
				text: expect.stringContaining(
					`devhub --tell task drop ${String(a.id)} を求めています`,
				),
			},
		]);
	});

	it("a worker is refused the master's own verbs, told how to ask", async () => {
		const { service, ports, a } = world();
		ports.service.tasks.bindTask(a.id, anAgentId("aaaa1111-0000"));
		await expect(service.run({ verb: "secrets-list" }, WORKER)).rejects.toThrow(
			/^secrets list を実行できるのはマスターだけです。.*escalation new --task \d+ /u,
		);
	});

	it("card move is not a command any more, nor in the help", () => {
		expect(
			parseTellArguments(["card", "move", "o/app#1", "--in-progress"]),
		).toMatchObject({
			kind: "invalid",
			message: expect.stringMatching(
				/"card" は --tell のサブコマンドではありません/u,
			),
		});
		expect(TELL_USAGE).not.toMatch(/card move/u);
	});

	it("a handler's act on another task is allowed and marks that task handled", async () => {
		const { service, ports, b } = world();
		const acted: unknown[] = [];
		ports.service.leaderTurns.leaderTurnActed = (acts) => acted.push(acts);
		await viaSocket(
			service,
			["task", "edit", String(b.id), "--estimate", "S"],
			HANDLER,
		);
		expect(acted).toEqual([{ tasks: [b.id], escalations: [], agents: [] }]);
	});

	it("an agent a session starts records who started it, in what context", async () => {
		const { service, ports } = world();
		const c = ports.service.tasks.newTask({ title: "Investigate" });
		await carriedOut(
			ports,
			service,
			[
				"agent",
				"new",
				"--workspace",
				"w1",
				"--profile",
				"claude",
				"--managed",
				"--task",
				String(c.id),
				"--name",
				"investigator",
				"--branch",
				"investigate",
				"--worktree-name",
				"app_investigate",
			],
			HANDLER,
		);
		expect(
			ports.calls.find((one) => one.startsWith("meta new-agent started-by")),
		).toBe(
			"meta new-agent started-by handler-0000 handler %1 !1 (fork-1), also acted on %3",
		);
	});

	// The leader's side never types
	// --meta parent=; DevHub records the main leader as the parent itself.
	it("records the main leader as the parent of an agent a leader starts, and refuses any --meta parent= there, saying why", async () => {
		const { service, ports } = world();
		const start = (task: TaskId, extra: readonly string[] = []) =>
			carriedOut(
				ports,
				service,
				[
					"agent",
					"new",
					"--workspace",
					"w1",
					"--profile",
					"claude",
					"--managed",
					"--task",
					String(task),
					"--name",
					`investigator-${String(task)}`,
					"--branch",
					`investigate-${String(task)}`,
					"--worktree-name",
					`app_investigate-${String(task)}`,
					...extra,
				],
				HANDLER,
			);
		const c = ports.service.tasks.newTask({ title: "Investigate" });
		await expect(
			start(c.id, ["--meta", "parent=handler-0000"]),
		).rejects.toThrow(
			/parent は.*DevHub だけが付けるものです.*parent=handler-0000 を外して/u,
		);
		// The main leader's own id, as the earlier charter had it typed: not
		// needed, so refused all the same, nothing started.
		await expect(
			start(c.id, ["--meta", "parent=bbbb2222-0000"]),
		).rejects.toThrow(
			/parent は.*DevHub だけが付けるものです.*parent=bbbb2222-0000 を外して/u,
		);
		expect(ports.calls.some((one) => one.startsWith("create "))).toBe(false);
		await start(c.id);
		expect(
			ports.calls.filter((one) => one.startsWith("meta new-agent parent")),
		).toEqual(["meta new-agent parent bbbb2222-0000"]);
	});

	it("issue assign's --repo defaults from the explicitly named task's Workspace", async () => {
		const { service, ports } = world();
		const a = ports.service.tasks.newTask({
			title: "Kanban 9",
			issue: itemAt("https://github.com/o/kanban/issues/9"),
		});
		ports.service.tasks.bindTask(a.id, anAgentId("aaaa1111-0000"));
		// It is stopped: the one assigned now takes its place.
		const [space] = ports.spaces;
		ports.store.observe(
			[agentAs({ id: anAgentId("aaaa1111-0000"), name: "a" })],
			() => ({ machine: space!.machine, folder: space!.root }),
			ports.clock.now(),
			new Set(),
		);
		ports.spaces = ports.spaces.map((one) => ({ ...one, agents: [] }));
		await carriedOut(
			ports,
			service,
			{
				verb: "issue-assign",
				url: "https://github.com/o/kanban/issues/9",
				branch: "feature/o/kanban#9-a",
				worktreeName: "app_9",
				name: "Work on #9",
				place: "worktree",
				editorOnly: false,
				profile: "claude",
				action: "issue_assignment",
				managed: true,
				task: a.id,
			},
			WORKER,
		);
		const call = ports.calls.find((one) => one.startsWith("assign "))!;
		expect(JSON.parse(call.slice("assign ".length))).toMatchObject({
			repository: { owner: "o", repository: "app" },
		});
	});
});
