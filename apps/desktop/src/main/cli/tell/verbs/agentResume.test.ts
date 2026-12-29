/**
 * `devhub --tell agent resume`: a session gone on with, by its id or by its task.
 */

import { itemAt } from "../../../../model/github.testKit.js";
import { aTaskAgent } from "../../../../model/taskAgents.testKit.js";
import type { PastSession } from "../../../../model/pastSession.js";
import { agentProfileId, sessionId } from "../../../../model/ids.js";
import {
	anAgentId,
	anAgentProfileId,
	aNode,
} from "../../../../model/ids.testKit.js";
import {
	observeAll,
	aRaise,
} from "../../../orchestrator/orchestratorWorld.testKit.js";
import { agentAs } from "../../../../model/agents.testKit.js";
import type { TaskAgent } from "../../../../model/taskAgents.js";
import { taskId } from "../../../../model/orchestrationIds.js";
import {
	ResumeRefused,
	obstacleSaid,
} from "../../../../model/resumeObstacle.js";
import { describe, expect, it } from "vitest";
import {
	agent,
	workspace,
	FakeConversation,
	type FakePorts,
	coordinator,
	readBlocked,
	setup,
	withWorkProfile,
	viaSocket,
	withAgent,
	self,
	PAST,
	liveWorld,
	bound,
	carriedOut,
	carryOut,
} from "../service.testKit.js";
import { THIS_MACHINE } from "../../../../model/machineId.js";
import { taskWireOf } from "../../../orchestrator/boardWire.testKit.js";

/** The orchestrator's own Agent, at rest beside the task's. */
const LEADER = agent({
	id: anAgentId("bbbb2222-0000"),
	name: "orchestrator",
	status: "idle",
});

describe("agent resume of a session of two profiles", () => {
	it("needs --profile for a session two profiles could go on with", async () => {
		const { service, ports } = setup();
		ports.past.set("claude", PAST["claude"]!);
		const profiles = ports.profiles.bind(ports);
		ports.profiles = () => [
			...profiles(),
			{
				id: agentProfileId("claude-fast"),
				displayName: "Claude (fast)",
				kind: "claude",
				presentation: "gui",
			},
		];
		await expect(
			viaSocket(
				service,
				["agent", "resume", "c1aa-0001", "--workspace", "w1"],
				coordinator,
			),
		).rejects.toThrow(
			"--profile を付けてください: セッション c1aa-0001 は claude のセッションで、claude, claude-fast のどれもが claude を動かします (devhub --tell profile list で確かめられます)",
		);
		expect(ports.calls.filter((call) => call.startsWith("resume"))).toEqual([]);
	});
});

/** A task's record of its stopped Agent. */
const LEFT_AGENT: TaskAgent = aTaskAgent({
	agentId: anAgentId("cccc3333-0000"),
	name: "Claude 1",
	kind: "claude",
	sessions: [sessionId("c1aa-0001")],
	folder: "/src/app_128",
	machine: THIS_MACHINE,
	profileId: anAgentProfileId("claude"),
});

/** Where the Agent resumed here ran (`TaskAgentPlace`). */
const BRANCHED = {
	machine: THIS_MACHINE,
	folder: "/src/app_128",
	branch: "128-fix",
};

describe("resuming the agent that did a task's work", () => {
	const ISSUE = "https://github.com/acme/app/issues/128";

	const live = {
		id: anAgentId("dddd4444-0000"),
		name: "128 login fix",
		session: sessionId("c1aa-0001"),
	};

	/** Task 1, linked to the Issue (`issue: false`: to none), its agent stopped on a session. */
	function worked(ports: FakePorts, { issue = true } = {}) {
		const task = ports.service.tasks.newTask({
			title: "ログイン修正",
			...(issue ? { issue: itemAt(ISSUE) } : {}),
		});
		ports.service.tasks.bindTask(task.id, live.id);
		observeAll(ports, [agentAs(live)], BRANCHED);
		observeAll(ports, []);
		return task;
	}

	it("resumes a task's agent on its latest session, in its folder, with the prompt", async () => {
		const { service, ports } = setup();
		worked(ports);
		ports.paths.set("/src/app_128", "directory");
		ports.pastIn.set("here /src/app_128 claude", [
			{ ...PAST.claude![0]!, cwd: "/src/app_128" },
		]);
		const answer = await carriedOut(
			ports,
			service,
			["--json", "agent", "resume", "%1", "--prompt", "指摘に対応して"],
			self,
		);
		expect(ports.calls).toContain(
			"resume-in local:/src/app_128 claude c1aa-0001",
		);
		expect(answer.data).toMatchObject({
			agentId: "resumed-agent",
			task: 1,
			was: "dddd4444-0000",
		});
		const [to, text] = ports.queued.at(-1)!;
		expect(to).toBe("resumed-agent");
		expect(text).toBe("指摘に対応して");
		// The resumed agent is bound to the task again.
		expect(
			ports.store.task(taskId(1))!.agents.map((one) => one.agentId),
		).toContain("resumed-agent");
	});

	// A task waiting on a gate is resumed
	// all the same; its wait is said with the answer, never a refusal.
	it("resumes the agent of a task that waits on a gate, saying what it waits on", async () => {
		const { service, ports } = setup();
		worked(ports, { issue: false });
		ports.service.gates.newGate({
			conditions: [{ kind: "external", what: "Bob の返事" }],
			by: { kind: "party", name: "Bob" },
			before: [aNode("t1")],
			expect: { kind: "within", ms: 86_400_000 },
		});
		expect(
			(await viaSocket(service, ["task", "show", "1"], self)).message,
		).toContain("plan: 前が未了 (gate=1 external 'Bob の返事')");
		ports.paths.set("/src/app_128", "directory");
		ports.pastIn.set("here /src/app_128 claude", [
			{ ...PAST.claude![0]!, cwd: "/src/app_128" },
		]);
		const answer = await viaSocket(service, ["agent", "resume", "%1"], self);
		expect(ports.calls).toContain(
			"resume-in local:/src/app_128 claude c1aa-0001",
		);
		expect(answer.message).toMatch(
			/%1 は、計画でその前にある gate=1 external 'Bob の返事' が未了のまま進みます/u,
		);
	});

	it("hands a waiting task's resume with a prompt to run_background, and carries it out", async () => {
		const { service, ports } = setup();
		worked(ports, { issue: false });
		ports.service.gates.newGate({
			conditions: [{ kind: "external", what: "Bob の返事" }],
			by: { kind: "party", name: "Bob" },
			before: [aNode("t1")],
			expect: { kind: "within", ms: 86_400_000 },
		});
		ports.paths.set("/src/app_128", "directory");
		ports.pastIn.set("here /src/app_128 claude", [
			{ ...PAST.claude![0]!, cwd: "/src/app_128" },
		]);
		const held = await viaSocket(
			service,
			["agent", "resume", "%1", "--prompt", "指摘に対応して"],
			self,
		);
		expect(held.message).toMatch(
			/^開始しました: DevHub が %1 の agent resume を実行し/u,
		);
		expect(held.message).toContain(
			"%1 は、計画でその前にある gate=1 external 'Bob の返事' が未了のまま進みます",
		);
		await carryOut(ports, service);
		expect(ports.calls).toContain(
			"resume-in local:/src/app_128 claude c1aa-0001",
		);
	});

	it("sends the leader's words to another agent of a task (not its member) directly, never as the task's instruction", async () => {
		const { service, ports } = setup();
		ports.spaces = [
			workspace({
				agents: [
					LEADER,
					agent({
						id: anAgentId("cccc3333-0000"),
						name: "reviewer",
						status: "idle",
					}),
					agent({ status: "idle" }),
				],
			}),
		];
		const task = ports.service.tasks.newTask({ title: "二人" });
		ports.store.bind(
			task.id,
			{ agentId: anAgentId("cccc3333-0000"), name: "b" },
			ports.clock.now(),
		);
		ports.store.bind(
			task.id,
			{ agentId: anAgentId("aaaa1111-0000"), name: "a" },
			ports.clock.now(),
		);
		ports.service.leaderTurns.assign(anAgentId("bbbb2222-0000"));
		ports.conversations.set("cccc3333-0000", new FakeConversation());
		expect(taskWireOf(ports, task.id).memberAgentId).toBe("aaaa1111-0000");
		const sent = await viaSocket(
			service,
			["agent", "send", "cccc", "--text", "ここを見て"],
			coordinator,
		);
		expect(sent.message).not.toMatch(
			/に渡しました。DevHub が次の入力の区切りで/u,
		);
		expect(ports.store.task(task.id)?.instruction).toBeUndefined();
	});

	it("gives the leader's words to a task's member as the task's instruction, sent by the loop even while it works", async () => {
		const { service, ports } = setup();
		ports.spaces = [
			workspace({
				agents: [
					LEADER,
					agent({
						id: anAgentId("cccc3333-0000"),
						name: "C",
						status: "working",
						presentation: "gui",
						managed: true,
					}),
					agent({ status: "idle", managed: true }),
				],
			}),
		];
		const busy = ports.service.tasks.newTask({ title: "C" });
		ports.service.tasks.bindTask(busy.id, anAgentId("cccc3333-0000"));
		const idle = ports.service.tasks.newTask({ title: "止まっている" });
		ports.service.tasks.bindTask(idle.id, anAgentId("aaaa1111-0000"));
		ports.service.leaderTurns.assign(anAgentId("bbbb2222-0000"));
		for (const [who, words] of [
			["cccc", "次へ"],
			["aaaa", "続きをやって"],
		] as const) {
			const given = await viaSocket(
				service,
				["agent", "send", who, "--text", words],
				coordinator,
			);
			expect(given.message).toMatch(/^%\d+ のメンバー .* に渡しました/u);
			expect(given.message).not.toMatch(/queue/u);
		}
		// Both went: the working one's at its next input point.
		for (const words of ["次へ", "続きをやって"])
			expect(ports.delivered.some(([, text]) => text.includes(words))).toBe(
				true,
			);
	});

	it("refuses the leader's words to a terminal a task holds from before, saying why, and the person's agent send to it too", async () => {
		const { service, ports } = setup();
		ports.spaces = [
			workspace({
				agents: [LEADER, agent({ status: "idle", presentation: "tui" })],
			}),
		];
		const task = ports.service.tasks.newTask({ title: "端末" });
		// Bound before a terminal was refused (the store kept it).
		ports.store.bind(
			task.id,
			{ agentId: anAgentId("aaaa1111-0000"), name: "A" },
			0,
		);
		ports.service.leaderTurns.assign(anAgentId("bbbb2222-0000"));
		await expect(
			viaSocket(
				service,
				["agent", "send", "aaaa", "--text", "続きをやって"],
				coordinator,
			),
		).rejects.toThrow(
			/^%\d+ のメンバーへの言葉は届けられません: .*リーダーからは何も送らず、.*何も変えていません。$/u,
		);
		expect(ports.queued).toEqual([]);
		expect(ports.store.task(task.id)?.instruction).toBeUndefined();
		await expect(
			viaSocket(
				service,
				["agent", "send", "aaaa", "--text", "ここを見て"],
				undefined,
			),
		).rejects.toThrow(/^Claude 1 には送れません: /u);
		expect(ports.queued).toEqual([]);
		expect(ports.store.task(task.id)?.instruction).toBeUndefined();
	});

	it("keeps the leader's words for a member DevHub does not follow on the task, saying truthfully that they wait", async () => {
		const { service, ports } = setup();
		ports.spaces = [
			workspace({
				agents: [LEADER, agent({ status: "idle", presentation: "gui" })],
			}),
		];
		const task = ports.service.tasks.newTask({ title: "管理外" });
		ports.store.bind(
			task.id,
			{ agentId: anAgentId("aaaa1111-0000"), name: "A" },
			0,
		);
		ports.service.leaderTurns.assign(anAgentId("bbbb2222-0000"));
		// Its agent is open, but not managed (`followOf`): the member the
		// task names all the same.
		const wire = taskWireOf(ports, task.id);
		expect(wire.memberAgentId).toBe("aaaa1111-0000");
		const kept = await viaSocket(
			service,
			["agent", "send", "aaaa", "--text", "続きをやって"],
			coordinator,
		);
		expect(kept.message).toBe(
			`%${String(task.id)} への指示として取っておきました (まだ何も送っていません)。DevHub は Claude 1 を追っていません (管理下でないか、追えない種類です)。追えるようになるまで言葉はタスクで待ちます。`,
		);
		expect(kept.message).not.toMatch(/next input point|is stopped/u);
		expect(kept.data).toMatchObject({ task: task.id, reach: "unfollowed" });
		expect(ports.store.task(task.id)?.instruction).toEqual([
			expect.objectContaining({ text: "続きをやって" }),
		]);
		expect(ports.queued).toEqual([]);
		expect(ports.delivered.filter(([to]) => to === "aaaa1111-0000")).toEqual(
			[],
		);
	});

	it("resumes a task whose card is in a blocked lane, and sends to its idle agent, as for any task", async () => {
		const { service, ports } = setup();
		worked(ports);
		ports.paths.set("/src/app_128", "directory");
		ports.pastIn.set("here /src/app_128 claude", [
			{ ...PAST.claude![0]!, cwd: "/src/app_128" },
		]);
		readBlocked(ports, ISSUE);
		expect(taskWireOf(ports, taskId(1)).cardsHold).toBe("ブロック中");
		const resumed = await viaSocket(service, ["agent", "resume", "%1"], self);
		expect(resumed.message).not.toMatch(/cannot start|^queued:/u);
		expect(ports.calls).toContain(
			"resume-in local:/src/app_128 claude c1aa-0001",
		);
	});

	it("hands a resume with a prompt to run_background whole; a resume with no prompt runs now", async () => {
		const { service, ports } = setup();
		worked(ports);
		ports.paths.set("/src/app_128", "directory");
		ports.pastIn.set("here /src/app_128 claude", [
			{ ...PAST.claude![0]!, cwd: "/src/app_128" },
		]);
		const held = await viaSocket(
			service,
			["agent", "resume", "%1", "--prompt", "指摘に対応して"],
			self,
		);
		expect(held.message).toMatch(
			/^開始しました: DevHub が %1 の agent resume を実行し/u,
		);
		expect(ports.accepted).toEqual([
			expect.objectContaining({
				command: expect.objectContaining({
					verb: "agent-resume",
					prompt: "指摘に対応して",
				}),
			}),
		]);
		// Carried out: resumed, its prompt its first message.
		await carryOut(ports, service);
		expect(ports.calls).toContain(
			"resume-in local:/src/app_128 claude c1aa-0001",
		);
	});

	it("never holds the person's own resume with no prompt: opening is not a turn", async () => {
		const { service, ports } = setup();
		worked(ports);
		ports.paths.set("/src/app_128", "directory");
		ports.pastIn.set("here /src/app_128 claude", [
			{ ...PAST.claude![0]!, cwd: "/src/app_128" },
		]);
		ports.service.tasks.newTask({ title: "先" });
		ports.service.tasks.newTask({ title: "その次" });
		ports.service.tasks.setPriorityOrder([taskId(2), taskId(3), taskId(1)]);
		ports.service.modes.setMode("saving");
		ports.service.memberWords.runBackground = () => {
			throw new Error("the person's resume never goes through run_background");
		};
		await service.resumeTaskAgent(anAgentId("%1"));
		expect(ports.calls).toContain(
			"resume-in local:/src/app_128 claude c1aa-0001",
		);
	});

	it("names the agent by its id or name too, and says when there is nothing to resume", async () => {
		const { service, ports } = setup();
		const task = ports.service.tasks.newTask({ title: "ログイン修正" });
		ports.service.tasks.bindTask(task.id, anAgentId("aaaa1111-0000"));
		observeAll(
			ports,
			[agentAs({ ...live, id: anAgentId("aaaa1111-0000") })],
			BRANCHED,
		);
		withAgent(ports, "aaaa1111-0000", {});
		// Open now: nothing to resume.
		const open = await viaSocket(service, ["agent", "resume", "%1"], self);
		expect(open.message).toMatch(/は起動中で、再開するものはない/u);
		expect(open.message).not.toContain("使わず");
		// What was given for the resume goes nowhere: said.
		const words = await viaSocket(
			service,
			["agent", "resume", "%1", "--prompt", "続けて", "--model", "opus"],
			self,
		);
		expect(words.message).toContain(
			"付けた --prompt、--model は使わず、何も伝えていない。",
		);
		// Its profile changes in place, by the switch; its model through a
		// stop and a resume.
		expect(open.message).toContain(
			"プロファイルを替えるには devhub --tell agent restart aaaa1111 --profile <プロファイル>",
		);
		expect(open.message).toContain(
			"モデルを替えるには devhub --tell agent stop aaaa1111 で止めてから、devhub --tell agent resume aaaa1111 --model <モデル> で再開する",
		);
		const other = setup();
		worked(other.ports);
		other.ports.paths.set("/src/app_128", "directory");
		// The session gone from the CLI: refused, with what to do instead.
		await expect(
			viaSocket(other.service, ["agent", "resume", "128 login fix"], self),
		).rejects.toThrow(
			/CLI にもうありません .*新しいエージェントを始めてください/su,
		);
		other.ports.service.tasks.newTask({ title: "空" });
		await expect(
			viaSocket(other.service, ["agent", "resume", "%2"], self),
		).rejects.toThrow(/%2 にはエージェントがいません。始めてください/u);
		expect(
			other.ports.calls.filter((call) => call.startsWith("resume")),
		).toEqual([]);
	});

	it("names which of a task's agents %T chose and why, the same for resume and send", async () => {
		const { service, ports } = setup();
		const task = ports.service.tasks.newTask({ title: "ログイン修正" });
		withAgent(ports, "aaaa1111-0000", {});
		withAgent(ports, "bbbb2222-0000", {});
		ports.store.bind(
			task.id,
			{ agentId: anAgentId("bbbb2222-0000"), name: "b" },
			ports.clock.now(),
		);
		ports.store.bind(
			task.id,
			{ agentId: anAgentId("aaaa1111-0000"), name: "a" },
			ports.clock.now(),
		);
		// The member, whoever the latest escalation's contact is.
		ports.service.escalations.raise(
			aRaise(task.id, {
				recommendation: { text: "r", reversible: true },
				title: "q",
				markdown: "## 決めてほしいこと\nq",
				agentId: anAgentId("bbbb2222-0000"),
			}),
		);
		const open = await viaSocket(service, ["agent", "resume", "%1"], self);
		expect(open.message).toMatch(
			/^agent=aaaa1111 \(.*\) は開いている: 担当。タスクの前のエージェント \(指定するなら id で\): agent=bbbb2222 \(.*\) \(agent resume <id> か agent send <id> --text "…"\)。\n/u,
		);
		// agent send %T: the same one.
		const sent = await viaSocket(
			service,
			["--json", "agent", "send", "%1", "--text", "続けて"],
			self,
		);
		expect(sent.data).toMatchObject({ agentId: "aaaa1111-0000" });
	});

	it("resumes on the model the session ran on, carried on rather than chosen, or the stronger one asked for, chosen", async () => {
		const { service, ports } = setup();
		worked(ports);
		ports.paths.set("/src/app_128", "directory");
		ports.pastIn.set("here /src/app_128 claude", [
			{ ...PAST.claude![0]!, cwd: "/src/app_128", model: "haiku" },
		]);
		// Without --model: main starts it on the session's own, carried on
		// rather than chosen (no `--model` provenance), and the answer says which.
		const kept = await viaSocket(
			service,
			["--json", "agent", "resume", "%1"],
			self,
		);
		expect(ports.calls).toContain(
			"resume-in local:/src/app_128 claude c1aa-0001 model haiku (carried on)",
		);
		expect(kept.data).toMatchObject({ model: "haiku" });
		// Escalated: --model wins over what it ran on.
		const other = setup();
		worked(other.ports);
		other.ports.paths.set("/src/app_128", "directory");
		other.ports.pastIn.set("here /src/app_128 claude", [
			{ ...PAST.claude![0]!, cwd: "/src/app_128", model: "haiku" },
		]);
		const stronger = await viaSocket(
			other.service,
			["--json", "agent", "resume", "%1", "--model", "opus"],
			self,
		);
		expect(other.ports.calls).toContain(
			"resume-in local:/src/app_128 claude c1aa-0001 model opus (chosen)",
		);
		expect(stronger.message).toContain("(claude、モデル opus)");
		// A Codex session cannot be given one.
		const codex = setup();
		codex.ports.past.set("codex", PAST["codex"]!);
		await expect(
			viaSocket(
				codex.service,
				[
					"agent",
					"resume",
					"x1dd-0001",
					"--workspace",
					"w1",
					"--model",
					"haiku",
				],
				self,
			),
		).rejects.toThrow(/--model は Claude のプロファイル用です。'codex'/u);
		expect(
			codex.ports.calls.filter((call) => call.startsWith("resume")),
		).toEqual([]);
	});

	it("resumes a session under the --profile it names on that profile's model, saying the one it ran on is not carried over", async () => {
		const { service, ports } = setup();
		ports.past.set("claude", [{ ...PAST.claude![0]!, model: "haiku" }]);
		ports.switchedModels.set("claude", "opus");
		const answer = await viaSocket(
			service,
			[
				"--json",
				"agent",
				"resume",
				"c1aa-0001",
				"--workspace",
				"w1",
				"--profile",
				"claude",
			],
			self,
		);
		expect(ports.calls).toContain(
			"resume w1 claude c1aa-0001 model opus (carried on)",
		);
		expect(answer.message).toContain(
			"セッションが動いていたモデル haiku は引き継がず、プロファイル claude のモデル opus で動きます。",
		);
		expect(answer.data).toMatchObject({ dropped: "haiku" });
		// Without --profile it goes on on the model it ran on.
		const kept = setup();
		kept.ports.past.set("claude", [{ ...PAST.claude![0]!, model: "haiku" }]);
		await viaSocket(
			kept.service,
			["agent", "resume", "c1aa-0001", "--workspace", "w1"],
			self,
		);
		expect(kept.ports.calls).toContain(
			"resume w1 claude c1aa-0001 model haiku (carried on)",
		);
	});

	it("resumes a stopped agent under another profile on that profile's model, never the one it ran on", async () => {
		const { service, ports } = setup();
		worked(ports);
		ports.paths.set("/src/app_128", "directory");
		ports.pastIn.set("here /src/app_128 claude", [
			{ ...PAST.claude![0]!, cwd: "/src/app_128", model: "haiku" },
		]);
		withWorkProfile(ports);
		ports.switchedModels.set("claude-work", "sonnet");
		// agent stop, then agent restart --profile: the task's agent is
		// resumed under the profile, on its model, not the session's haiku.
		await viaSocket(
			service,
			["--json", "agent", "restart", "%1", "--profile", "claude-work"],
			self,
		);
		expect(ports.calls).toContain(
			"resume-in local:/src/app_128 claude-work c1aa-0001 model sonnet (carried on)",
		);
	});
});

describe("agent resume %T", () => {
	it("agent resume %T", async () => {
		const { ports, service, task } = liveWorld();
		const was = {
			id: anAgentId("dddd4444-0000"),
			name: "128 login fix",
			session: sessionId("c1aa-0001"),
		};
		ports.service.tasks.bindTask(task.id, was.id);
		observeAll(ports, [agentAs(was)], BRANCHED);
		observeAll(ports, []);
		ports.paths.set("/src/app_128", "directory");
		ports.pastIn.set("here /src/app_128 claude", [
			{ ...PAST.claude![0]!, cwd: "/src/app_128" },
		]);
		const answer = await viaSocket(
			service,
			["agent", "resume", `%${String(task.id)}`],
			coordinator,
		);
		// The leader's from here on, whoever's its session was.
		expect(answer.data).toMatchObject({ managed: true });
		expect(bound(ports, task.id)).toContain("resumed-agent");
		expect(ports.fired).toEqual([]);
	});

	/** The session of a removed worktree `folder`, as its clone lists it. */
	const left = (folder: string, branch: string | undefined): PastSession => ({
		...PAST.claude![0]!,
		cwd: folder,
		branch,
		resumableHere: false,
		worktree: {
			path: folder,
			...(branch === undefined ? {} : { branch }),
			present: false,
		},
	});

	/** A task's agent that ran in `folder` and left, its session listed by its clone. */
	function leftIn(folder: string, branch: string | undefined) {
		const built = liveWorld();
		const { ports, task } = built;
		const was = {
			id: anAgentId("dddd4444-0000"),
			name: "128 login fix",
			session: sessionId("c1aa-0001"),
		};
		ports.service.tasks.bindTask(task.id, was.id);
		observeAll(ports, [agentAs(was)], {
			machine: THIS_MACHINE,
			folder,
			...(branch === undefined ? {} : { branch }),
		});
		observeAll(ports, []);
		// The folder is gone, and a folder that is not there lists nothing:
		// its session is listed by the clone it was a worktree of (the open
		// workspace /src/app), as a removed worktree's.
		ports.past.set("claude", [left(folder, branch)]);
		return built;
	}

	const resumeTask = (built: ReturnType<typeof leftIn>) =>
		viaSocket(
			built.service,
			["agent", "resume", `%${String(built.task.id)}`],
			coordinator,
		);

	it("agent resume %T --profile goes on under that profile", async () => {
		const built = leftIn("/src/app_128", "128-fix");
		const base = built.ports.profiles();
		built.ports.profiles = () => [
			...base,
			{ ...base[0]!, id: agentProfileId("claude-b"), name: "Claude B" },
		];
		built.ports.past.set("claude-b", [left("/src/app_128", "128-fix")]);
		const answer = await viaSocket(
			built.service,
			["agent", "resume", `%${String(built.task.id)}`, "--profile", "claude-b"],
			coordinator,
		);
		expect(JSON.stringify(answer)).toContain("claude-b");
		expect(built.ports.calls.join("\n")).toMatch(/claude-b c1aa-0001/);
	});

	it("agent resume %T --workspace makes its folder again from the clone it names, as the refusal asks for", async () => {
		const built = leftIn("/elsewhere/proj_128", "128-fix");
		const answer = await viaSocket(
			built.service,
			[
				"agent",
				"resume",
				`%${String(built.task.id)}`,
				"--workspace",
				"/src/app",
			],
			coordinator,
		);
		expect(answer.message).toContain("(前は dddd4444-0000)");
	});

	it("agent resume %T --profile refuses an unknown profile by name", async () => {
		const built = leftIn("/src/app_128", "128-fix");
		await expect(
			viaSocket(
				built.service,
				["agent", "resume", `%${String(built.task.id)}`, "--profile", "nope"],
				coordinator,
			),
		).rejects.toThrow(/「nope」というエージェントプロファイルはありません/);
		await expect(
			viaSocket(
				built.service,
				[
					"agent",
					"resume",
					`%${String(built.task.id)}`,
					"--profile",
					"nope",
					"--model",
					"opus",
				],
				coordinator,
			),
		).rejects.toThrow(/「nope」というエージェントプロファイルはありません/);
	});

	it("agent resume %T --profile refuses a profile of another CLI", async () => {
		const built = leftIn("/src/app_128", "128-fix");
		await expect(
			viaSocket(
				built.service,
				["agent", "resume", `%${String(built.task.id)}`, "--profile", "codex"],
				coordinator,
			),
		).rejects.toThrow(/セッションは別の CLI では続けられません/);
		expect(built.ports.calls.join("\n")).not.toMatch(/resume/);
	});

	it("says what is in the way of resuming a task's stopped agent from its record alone, as one typed answer the board and the resume share", () => {
		const agent = LEFT_AGENT;
		const { ports } = leftIn("/src/app_128", "128-fix");
		const asked = ports.calls.length;
		const pathsAsked = ports.pathsAsked;
		// Nothing on record: nothing known in the way, whatever is on disk.
		expect(ports.folders.taskAgentObstacle(agent)).toBeUndefined();
		ports.paths.set("/src/app_128", "file");
		expect(ports.folders.taskAgentObstacle(agent)).toBeUndefined();
		// Its folder found a file (at its stop, or by a resume).
		expect(
			ports.folders.taskAgentObstacle({
				...agent,
				folderGone: { kind: "folder_file", folder: "/src/app_128/" },
			}),
		).toEqual({ kind: "folder_file", folder: "/src/app_128" });
		// Found gone with no clone to make it again.
		const noClone = {
			...agent,
			folder: "/elsewhere/proj_128",
			folderGone: {
				kind: "clone_unknown",
				folder: "/elsewhere/proj_128",
				clones: [],
			},
		} as const;
		expect(ports.folders.taskAgentObstacle(noClone)).toEqual({
			kind: "clone_unknown",
			folder: "/elsewhere/proj_128",
			clones: [],
		});
		// A record of another folder than the one it ran in says nothing.
		expect(
			ports.folders.taskAgentObstacle({ ...noClone, folder: "/src/app_128" }),
		).toBeUndefined();
		// The clone known now in memory counts: the workspace /src/app is open,
		// so a worktree of it found gone is made again from it.
		expect(
			ports.folders.taskAgentObstacle({
				...agent,
				folderGone: {
					kind: "clone_unknown",
					folder: "/src/app_128",
					clones: [],
				},
			}),
		).toBeUndefined();
		// A worktree DevHub removed is on its record, whatever it was named.
		ports.removed.set("/elsewhere/proj_128", "/src/elsewhere");
		expect(ports.folders.taskAgentObstacle(noClone)).toBeUndefined();
		ports.removed.delete("/elsewhere/proj_128");
		expect(
			ports.folders.taskAgentObstacle({
				...agent,
				profileId: anAgentProfileId("retired"),
			}),
		).toEqual({ kind: "profile_gone", profile: "retired" });
		// Whether the CLI keeps the session is the record's too.
		ports.present.set("c1aa-0001", false);
		expect(ports.folders.taskAgentObstacle(agent)).toBeUndefined();
		expect(
			ports.folders.taskAgentObstacle({
				...agent,
				sessionGone: sessionId("c1aa-0001"),
			}),
		).toEqual({
			kind: "session_gone",
			cli: expect.any(String),
			folder: "/src/app_128",
		});
		expect(ports.folders.taskAgentObstacle({ ...agent, sessions: [] })).toEqual(
			{ kind: "no_session", agent: "Claude 1" },
		);
		// A record from before DevHub kept where it ran.
		const { folder: _folder, profileId: _profile, ...placeless } = agent;
		expect(ports.folders.taskAgentObstacle(placeless)).toEqual({
			kind: "place_unknown",
			agent: "Claude 1",
		});
		expect(
			ports.folders.taskAgentObstacle({ ...agent, kind: "cursor" }),
		).toEqual({
			kind: "cli_unresumable",
			cli: "Cursor",
		});
		// Neither the filesystem nor the CLI's store was asked.
		expect(ports.pathsAsked).toBe(pathsAsked);
		expect(ports.calls.slice(asked)).toEqual([]);
	});

	it("asks what a stopped task agent's folder is once, of the filesystem, for its record", async () => {
		const { ports } = leftIn("/src/app_128", "128-fix");
		// Gone, and its one clone (the open workspace /src/app) makes it again.
		expect(
			await ports.folders.folderObstacle({
				machine: THIS_MACHINE,
				root: "/src/app_128",
			}),
		).toBeUndefined();
		ports.paths.set("/src/app_128", "directory");
		expect(
			await ports.folders.folderObstacle({
				machine: THIS_MACHINE,
				root: "/src/app_128",
			}),
		).toBeUndefined();
		ports.paths.set("/src/app_128", "file");
		expect(
			await ports.folders.folderObstacle({
				machine: THIS_MACHINE,
				root: "/src/app_128/",
			}),
		).toEqual({
			kind: "folder_file",
			folder: "/src/app_128",
		});
		expect(
			await ports.folders.folderObstacle({
				machine: THIS_MACHINE,
				root: "/elsewhere/proj_128",
			}),
		).toEqual({
			kind: "clone_unknown",
			folder: "/elsewhere/proj_128",
			clones: [],
		});
		ports.paths.set("/src/my", "directory");
		ports.paths.set("/src/my_app", "directory");
		expect(
			await ports.folders.folderObstacle({
				machine: THIS_MACHINE,
				root: "/src/my_app_128",
			}),
		).toEqual({
			kind: "clone_unknown",
			folder: "/src/my_app_128",
			clones: ["/src/my", "/src/my_app"],
		});
	});

	it("carries a stopped agent with something in the way as not resumable, with what, on the board", () => {
		const { ports, task } = leftIn("/src/app_128", "128-fix");
		const member = () =>
			ports.service.board
				.taskWires()
				.find((one) => one.id === task.id)!
				.agents.find((one) => one.agentId === "dddd4444-0000")!;
		expect(member()).toMatchObject({ live: false, resumable: true });
		expect(member().obstacle).toBeUndefined();

		const obstacle = { kind: "profile_gone", profile: "retired" } as const;
		ports.service.members.setResumeObstacles(
			new Map([[anAgentId("dddd4444-0000"), obstacle]]),
		);
		expect(member()).toMatchObject({ resumable: false, obstacle });

		// Read again with nothing in the way: offered again.
		ports.service.members.setResumeObstacles(new Map());
		expect(member()).toMatchObject({ resumable: true });
		expect(member().obstacle).toBeUndefined();
	});

	it("refuses agent resume %T with the obstacle typed, the CLI's sentence its message", async () => {
		const refusal = async (built: ReturnType<typeof leftIn>) =>
			(await resumeTask(built).catch(
				(error: unknown) => error,
			)) as ResumeRefused;

		const noClone = await refusal(leftIn("/elsewhere/proj_128", "128-fix"));
		expect(noClone).toBeInstanceOf(ResumeRefused);
		expect(noClone.obstacle).toEqual({
			kind: "clone_unknown",
			folder: "/elsewhere/proj_128",
			clones: [],
		});
		expect(noClone.message).toMatch(/はこのマシンにもうなく/u);

		// Asked by the id, its CLI no longer keeps the session.
		const dropped = leftIn("/src/app_128", "128-fix");
		dropped.ports.present.set("c1aa-0001", false);
		const gone = await refusal(dropped);
		expect(gone).toBeInstanceOf(ResumeRefused);
		expect(gone.obstacle).toMatchObject({
			kind: "session_gone",
			folder: "/src/app_128",
		});
		expect(gone.message).toMatch(/CLI にもうありません/u);
		// The record says so now: the board's pill stops offering it.
		expect(
			dropped.ports.store
				.tasks()
				.flatMap((task) => task.agents)
				.find((one) => one.agentId === "dddd4444-0000")?.sessionGone,
		).toBe("c1aa-0001");
	});

	it("refuses agent resume %T of a record without its folder or profile with the obstacle typed, said in Japanese", async () => {
		// A record written before DevHub kept where its agent ran.
		const built = leftIn("/src/app_128", "128-fix");
		const plan = built.ports.service.tasks;
		const target = plan.resumeTarget.bind(plan);
		plan.resumeTarget = (text) => {
			const found = target(text);
			if (found === undefined) return undefined;
			const {
				folder: _folder,
				machine: _machine,
				profileId: _profile,
				...agent
			} = found.agent;
			return { ...found, agent };
		};
		const refused = (await resumeTask(built).catch(
			(error: unknown) => error,
		)) as ResumeRefused;
		expect(refused).toBeInstanceOf(ResumeRefused);
		expect(refused.obstacle).toEqual({
			kind: "place_unknown",
			agent: "128 login fix",
		});
		expect(obstacleSaid(refused.obstacle)).toMatch(
			/記録されていないため、会話を続けられません/u,
		);
		expect(refused.message).toMatch(
			/はフォルダかプロファイルなしで記録された/u,
		);
	});

	it("agent resume %T goes on with a session no listing shows: the CLI is asked by its id", async () => {
		// Older than the newest a listing offers: no listing has it, and the
		// CLI still keeps it.
		const built = leftIn("/src/app_128", "128-fix");
		built.ports.past.set("claude", []);
		built.ports.present.set("c1aa-0001", true);
		await resumeTask(built);
		expect(built.ports.calls).toContain(
			"present local:/src/app_128 claude c1aa-0001",
		);
		expect(built.ports.calls).toContain("resume w1 claude c1aa-0001");
		expect(bound(built.ports, built.task.id)).toContain("resumed-agent");
	});

	it("agent resume %T tears down a broken row on the session first, then starts it afresh on the id", async () => {
		const built = leftIn("/src/app_128", "128-fix");
		built.ports.past.set("claude", [
			{
				...left("/src/app_128", "128-fix"),
				liveAgentId: anAgentId("eeee5555-0000"),
			},
		]);
		built.ports.spaces = built.ports.spaces.map((space, at) =>
			at === 0
				? {
						...space,
						agents: [
							...space.agents,
							agent({
								id: anAgentId("eeee5555-0000"),
								name: "128 login fix",
								failure: { code: "conversation_failed" },
							}),
						],
					}
				: space,
		);
		await resumeTask(built);
		const stop = built.ports.calls.indexOf("stop eeee5555-0000");
		const resume = built.ports.calls.indexOf("resume w1 claude c1aa-0001");
		expect(stop).toBeGreaterThanOrEqual(0);
		expect(resume).toBeGreaterThan(stop);
	});

	it("agent resume %T leaves a broken row that came up while the person was asked, and says so", async () => {
		const broken = anAgentId("eeee5555-0000");
		const built = leftIn("/src/app_128", "128-fix");
		const { ports } = built;
		ports.past.set("claude", [
			{ ...left("/src/app_128", "128-fix"), liveAgentId: broken },
		]);
		const row = (well: boolean) =>
			agent({
				id: broken,
				...(well
					? { name: "起き直した", status: "idle" as const }
					: {
							name: "128 login fix",
							failure: { code: "conversation_failed" as const },
						}),
			});
		const own = ports.spaces[0]!.agents;
		const show = (well: boolean) => {
			ports.spaces = ports.spaces.map((space, at) =>
				at === 0 ? { ...space, agents: [...own, row(well)] } : space,
			);
		};
		show(false);
		const asked = ports.panes.permitOverAgents;
		Object.assign(ports.panes, {
			permitOverAgents: async (...of: Parameters<typeof asked>) => {
				await asked(...of);
				show(true);
			},
		});
		await expect(resumeTask(built)).rejects.toThrow(
			"確認を待つあいだに動き出しました",
		);
		expect(ports.calls).not.toContain("stop eeee5555-0000");
		expect(ports.calls).not.toContain("resume w1 claude c1aa-0001");
	});

	it("agent resume starts none beside an Agent that went on with the session while its CLI was asked", async () => {
		const built = leftIn("/src/app_128", "128-fix");
		const { ports } = built;
		const well = agent({
			id: anAgentId("eeee5555-0000"),
			name: "別の再開",
			status: "idle",
		});
		const present = ports.sessionPresent.bind(ports);
		Object.assign(ports, {
			sessionPresent: async (...of: Parameters<typeof present>) => {
				const there = await present(...of);
				ports.spaces = ports.spaces.map((space, at) =>
					at === 0 ? { ...space, agents: [...space.agents, well] } : space,
				);
				ports.past.set("claude", [
					{ ...left("/src/app_128", "128-fix"), liveAgentId: well.id },
				]);
				return there;
			},
		});
		await expect(resumeTask(built)).rejects.toThrow("動き出しました");
		expect(ports.calls.filter((one) => one.startsWith("resume"))).toEqual([]);
	});

	it("agent resume of a session an open agent is on starts none beside it, and tells it nothing", async () => {
		const built = leftIn("/src/app_128", "128-fix");
		built.ports.past.set("claude", [
			{
				...left("/src/app_128", "128-fix"),
				id: sessionId("d4dd-0004"),
				liveAgentId: anAgentId("eeee5555-0000"),
			},
		]);
		built.ports.spaces = built.ports.spaces.map((space, at) =>
			at === 0
				? {
						...space,
						agents: [
							...space.agents,
							agent({ id: anAgentId("eeee5555-0000") }),
						],
					}
				: space,
		);
		const answer = await viaSocket(
			built.service,
			["agent", "resume", "d4dd-0004", "--prompt", "go on"],
			coordinator,
		);
		expect(JSON.stringify(answer)).toContain("alreadyRunning");
		expect(JSON.stringify(answer)).toContain("--prompt は使わず");
		expect(built.ports.calls.join("\n")).not.toMatch(/^resume /mu);
		expect(built.ports.queued).toEqual([]);
	});

	it("agent resume %T leaves a well row on the session alone, and says it is open", async () => {
		const built = leftIn("/src/app_128", "128-fix");
		built.ports.past.set("claude", [
			{
				...left("/src/app_128", "128-fix"),
				liveAgentId: anAgentId("eeee5555-0000"),
			},
		]);
		built.ports.spaces = built.ports.spaces.map((space, at) =>
			at === 0
				? {
						...space,
						agents: [
							...space.agents,
							agent({ id: anAgentId("eeee5555-0000"), name: "128 login fix" }),
						],
					}
				: space,
		);
		const answer = await resumeTask(built);
		expect(JSON.stringify(answer)).toContain("alreadyRunning");
		expect(built.ports.calls.join("\n")).not.toMatch(/^stop |^resume /mu);
	});

	it("agent resume %T checks the worktree out again when its folder is gone", async () => {
		// /src/app is an open workspace's repository: the worktree comes from it.
		const built = leftIn("/src/app_128", "128-fix");
		await resumeTask(built);
		// Asked of the clone's open workspace, as its removed worktree's.
		expect(built.ports.calls).toContain("resume w1 claude c1aa-0001");
		expect(built.ports.resumed.at(-1)?.worktree).toEqual({
			path: "/src/app_128",
			branch: "128-fix",
			present: false,
		});
		expect(
			built.ports.calls.some((call) => call.startsWith("sessions-in")),
		).toBe(false);
		expect(bound(built.ports, built.task.id)).toContain("resumed-agent");
	});

	it("agent resume %T makes a worktree whose branch is gone again: the branch is the record's, cut again where it is gone", async () => {
		// The task's record says 128-fix, which may be gone; the session's own
		// last line says main. The worktree is made again on 128-fix
		// (`sessionWorktree` cuts it from the default branch when it is gone),
		// never resumed in the clone's main checkout.
		const built = leftIn("/src/app_128", "128-fix");
		built.ports.past.set("claude", [left("/src/app_128", "main")]);
		expect(built.ports.folders.taskAgentObstacle(LEFT_AGENT)).toBeUndefined();
		await resumeTask(built);
		expect(built.ports.calls).toContain("resume w1 claude c1aa-0001");
		expect(built.ports.resumed.at(-1)?.worktree).toEqual({
			path: "/src/app_128",
			branch: "128-fix",
			present: false,
		});
	});

	it("agent resume %T makes a worktree whose session recorded no branch again", async () => {
		const built = leftIn("/src/app_128", undefined);
		await resumeTask(built);
		expect(built.ports.calls).toContain("resume w1 claude c1aa-0001");
		expect(built.ports.resumed.at(-1)?.worktree).toEqual({
			path: "/src/app_128",
			present: false,
		});
	});

	it("agent resume %T makes the worktree again on the branch the task's record names, not the one the CLI last wrote", async () => {
		const built = leftIn("/src/app_128", "128-fix");
		built.ports.past.set("claude", [left("/src/app_128", "main")]);
		await resumeTask(built);
		expect(built.ports.resumed.at(-1)?.worktree).toEqual({
			path: "/src/app_128",
			branch: "128-fix",
			present: false,
		});
	});

	it("agent resume %T finds the clone of a worktree DevHub removed by the record of it, whatever the folder was named", async () => {
		// Named by its caller: nothing in the name says whose worktree it was.
		const built = leftIn("/elsewhere/named", "128-fix");
		built.ports.removed.set("/elsewhere/named", "/src/app");
		expect(
			built.ports.folders.taskAgentObstacle({
				...LEFT_AGENT,
				folderGone: {
					kind: "clone_unknown",
					folder: "/elsewhere/named",
					clones: [],
				},
				folder: "/elsewhere/named",
				machine: THIS_MACHINE,
				profileId: anAgentProfileId("claude"),
			}),
		).toBeUndefined();
		await resumeTask(built);
		expect(built.ports.calls).toContain("resume w1 claude c1aa-0001");
		expect(built.ports.resumed.at(-1)?.worktree).toEqual({
			path: "/elsewhere/named",
			branch: "128-fix",
			present: false,
		});
	});

	it("agent resume %T says why a gone folder cannot be checked out again", async () => {
		const noClone = leftIn("/elsewhere/proj_128", "128-fix");
		await expect(resumeTask(noClone)).rejects.toThrow(
			/が動いた \/elsewhere\/proj_128 はこのマシンにもうなく、DevHub が見つけられるクローン/,
		);
		const many = leftIn("/src/my_app_128", "128-fix");
		many.ports.paths.set("/src/my", "directory");
		many.ports.paths.set("/src/my_app", "directory");
		await expect(resumeTask(many)).rejects.toThrow(
			/--workspace を付けてください: セッション c1aa-0001 が動いた \/src\/my_app_128 はもうなく/,
		);
		const file = leftIn("/src/app_128", "128-fix");
		file.ports.paths.set("/src/app_128", "file");
		await expect(resumeTask(file)).rejects.toThrow(
			/が動いた \/src\/app_128 はいまはファイル/,
		);
		for (const built of [noClone, many, file]) {
			expect(built.ports.calls.some((c) => c.startsWith("resume"))).toBe(false);
			// A folder that is not there is never asked for its sessions.
			expect(built.ports.calls.some((c) => c.startsWith("sessions-in"))).toBe(
				false,
			);
		}
		// What the resume found is the record's now: the board's pill reads it.
		const recorded = (built: ReturnType<typeof leftIn>) =>
			built.ports.store
				.tasks()
				.flatMap((task) => task.agents)
				.find((one) => one.agentId === "dddd4444-0000")?.folderGone;
		expect(recorded(noClone)).toEqual({
			kind: "clone_unknown",
			folder: "/elsewhere/proj_128",
			clones: [],
		});
		expect(recorded(many)).toEqual({
			kind: "clone_unknown",
			folder: "/src/my_app_128",
			clones: ["/src/my", "/src/my_app"],
		});
		expect(recorded(file)).toEqual({
			kind: "folder_file",
			folder: "/src/app_128",
		});
	});

	it("agent resume %T drops a folder record the folder no longer bears out", async () => {
		const built = leftIn("/src/app_128", "128-fix");
		built.ports.store.folderGone(anAgentId("dddd4444-0000"), "/src/app_128", {
			kind: "folder_file",
			folder: "/src/app_128",
		});
		built.ports.paths.set("/src/app_128", "directory");
		await resumeTask(built);
		expect(
			built.ports.store
				.tasks()
				.flatMap((task) => task.agents)
				.some((one) => one.folderGone !== undefined),
		).toBe(false);
	});
});
