import { describe, expect, it } from "vitest";
import {
	DEFAULT_AUTO_OFF,
	DEFAULT_ORCHESTRATOR,
	type OrchestratorConfig,
} from "../../model/orchestratorSettings.js";
import { TaskStore } from "./taskStore.js";
import { taskRef } from "../../model/plan.js";
import type { Satisfier } from "../../model/gateConditions.js";
import type { InvariantAgent, ItemFacts, PullFacts } from "./invariant.js";
import { STALL_GRACE_MS } from "./invariant.js";
import { tasksFromJson } from "../../model/tasks.js";
import { latestAgentOf } from "../../model/escalations.js";
import {
	OrchestratorService,
	escalationsNamed,
	type LiveAgent,
} from "./orchestratorService.js";

const ORCH = "orch-0000";
const WORKER = "a1b2c3d4-0000-4000-8000-000000000000";
const OTHER = "e5f6a7b8-0000-4000-8000-000000000000";
const ISSUE_URL = "https://github.com/acme/app/issues/123";
const tick = () => new Promise((done) => setTimeout(done, 0));

/**
 * A service, its orchestrator free unless `busy`, its live agents (idle),
 * and what the invariant reads: the board's Issues and each agent's flag.
 */
function world(
	options: {
		cursor?: { value?: string; text?: string };
		prompt?: string;
		items?: ItemFacts[];
		managed?: boolean;
		/** WORKER as the first reading finds it (a restart restoring it). */
		worker?: { status: string; maintenance?: boolean };
		/** A clock for timers (`run.pass`); absent: none (told at once). */
		timers?: boolean;
		/** The person's messages, as `personMessages` reads them. */
		conversation?: { since: string; text: string }[];
		/** The orchestrator's context (`contextKey`); absent: unknown. */
		context?: string;
		/** The store it starts on (a restart); absent: a new one. */
		store?: TaskStore;
		/** `[orchestrator.auto_off]`; absent: disabled, so no test meets the night. */
		autoOff?: OrchestratorConfig["auto_off"];
		/** The clock's start; absent: 1_000_000. */
		start?: number;
		/** `max_running`; absent: the default, 5. */
		maxRunning?: number;
		/**
		 * Questions name their contact agent as the CLI requires; absent, a
		 * question raised without one takes the task's latest (the tests
		 * below were written before there was one).
		 */
		strictContact?: boolean;
		/** `[orchestrator.github] quiet_lanes`; absent: none. */
		quietLanes?: OrchestratorConfig["github"]["quiet_lanes"];
	} = {},
) {
	/** The wait commands run, each until the test settles it. */
	const commands: {
		command: string;
		machine?: string;
		folder?: string;
		cancelled: boolean;
		settle: (code: number | null) => void;
	}[] = [];
	const pending: { at: number; run: () => void; live: boolean }[] = [];
	const clock = { now: options.start ?? 1_000_000 };
	const sent: string[] = [];
	const read: [string, number][] = [];
	const state = { busy: false };
	const agents: LiveAgent[] = [ORCH, WORKER, OTHER].map((id) => ({
		id,
		name: id === ORCH ? "orchestrator" : `agent ${id.slice(0, 2)}`,
		workspaceId: "w",
		workspaceLabel: "w",
		status: "idle",
		stopping: false,
		...(id === WORKER ? options.worker : {}),
		...(id === ORCH && options.context !== undefined
			? { contextKey: options.context }
			: {}),
	}));
	const invariant = {
		items: options.items as ItemFacts[] | undefined,
		managed: new Set<string>(options.managed === true ? [WORKER] : []),
		links: new Map<string, string>(),
		/** Each agent's Workspace pull request, as the Sidebar reads it. */
		pulls: new Map<string, PullFacts>(),
	};
	const store = options.store ?? TaskStore.inMemory();
	const cursor = options.cursor ?? { value: "e39" };
	// The last of the conversation is the person's last message, when given.
	const last = () => options.conversation?.at(-1);
	const service = new OrchestratorService({
		store,
		agents: () => agents,
		settings: () => ({
			...DEFAULT_ORCHESTRATOR,
			events: ["*"],
			event_prompt: options.prompt ?? "{EVENT}",
			delivery_interval: "10s",
			auto_off: options.autoOff ?? { ...DEFAULT_AUTO_OFF, enabled: false },
			...(options.maxRunning === undefined
				? {}
				: { max_running: options.maxRunning }),
			...(options.quietLanes === undefined
				? {}
				: {
						github: {
							...DEFAULT_ORCHESTRATOR.github,
							quiet_lanes: options.quietLanes,
						},
					}),
		}),
		startProblem: () => undefined,
		deliver: (_agent, text) => sent.push(text),
		busy: () => state.busy,
		acknowledged: (agentId, id) => read.push([agentId, id]),
		publish: () => undefined,
		personMessage: () =>
			Promise.resolve(
				last() ?? {
					...(cursor.value === undefined ? {} : { since: cursor.value }),
					...(cursor.text === undefined ? {} : { text: cursor.text }),
				},
			),
		invariant: () => ({
			items: invariant.items,
			agents: agents.map(
				(agent): InvariantAgent => ({
					id: agent.id,
					name: agent.name,
					ws: agent.workspaceLabel,
					workspaceId: agent.workspaceId,
					managed: invariant.managed.has(agent.id),
					status: agent.status,
					stopping: agent.stopping,
					...(invariant.links.has(agent.id)
						? { issue: invariant.links.get(agent.id)! }
						: {}),
					...(invariant.pulls.has(agent.id)
						? { pull: invariant.pulls.get(agent.id)! }
						: {}),
				}),
			),
		}),
		...(options.conversation === undefined
			? {}
			: {
					personMessages: (_agent: string, from: string) => {
						const all = options.conversation!;
						const at = all.findIndex((one) => one.since === from);
						return at >= 0 ? all.slice(at) : all.slice(-1);
					},
				}),
		runWaitCommand: ({ command, machine, folder }) => {
			let settle: (code: number | null) => void = () => undefined;
			const exit = new Promise<number | null>((done) => {
				settle = done;
			});
			const run = {
				command,
				...(machine === undefined ? {} : { machine }),
				...(folder === undefined ? {} : { folder }),
				cancelled: false,
				settle: (code: number | null) => settle(code),
			};
			commands.push(run);
			return {
				exit,
				cancel: () => {
					run.cancelled = true;
					settle(null);
				},
			};
		},
		...(options.timers === true
			? {
					setTimer: (ms: number, run: () => void) => {
						const timer = { at: clock.now + ms, run, live: true };
						pending.push(timer);
						return {
							cancel: () => {
								timer.live = false;
							},
						};
					},
				}
			: {}),
		now: () => clock.now,
		// On, as the tests below were written; a launch starts off.
		mode: "full",
	});
	if (options.strictContact !== true) {
		const raise = service.raise.bind(service);
		service.raise = (request) => {
			const latest = latestAgentOf(store.task(request.taskId)?.agents ?? []);
			return raise({
				...request,
				...(request.agentId === undefined && latest !== undefined
					? { agentId: latest }
					: {}),
			});
		};
	}
	service.assign(ORCH);
	service.observe();
	sent.length = 0;
	const status = (id: string, to: string, maintenance = false) => {
		const agent = agents.find((one) => one.id === id) as {
			status: string;
			maintenance?: boolean;
		};
		agent.status = to;
		if (maintenance) agent.maintenance = true;
		else delete agent.maintenance;
		clock.now += 1_000;
		service.observe();
	};
	const later = (ms: number) => {
		clock.now += ms;
		service.observe();
		service.events.flush();
	};
	/** Time passes: the timers due run. */
	const pass = (ms: number) => {
		const until = clock.now + ms;
		for (;;) {
			const next = pending
				.filter((one) => one.live && one.at <= until)
				.sort((a, b) => a.at - b.at)[0];
			if (next === undefined) break;
			next.live = false;
			clock.now = next.at;
			next.run();
		}
		clock.now = until;
	};
	const of = (type: string) =>
		service.events.recent(200).filter((entry) => entry.event.type === type);
	return {
		service,
		store,
		sent,
		read,
		state,
		clock,
		status,
		later,
		pass,
		of,
		invariant,
		agents,
		commands,
		pending,
	};
}

function issue(overrides: Partial<ItemFacts> = {}): ItemFacts {
	return {
		item: { repo: "acme/app", number: 123, title: "API整理", url: ISSUE_URL },
		kind: "issue",
		state: "open",
		assignedToMe: true,
		projects: [{ project: "acme/7", lane: "Todo" }],
		...overrides,
	};
}

/** What "yes" does: a recommendation that touches nothing else. */
const REC = { text: "推奨どおりに進める", reversible: true } as const;

const BODY =
	"## 決めてほしいこと\nどうするか\n\n## 人に聞く理由\n本番の挙動が変わり、取り消せない";

describe("a task", () => {
	it("is born runnable (処理中) with nothing before it, and needs action while no agent is at work on it", async () => {
		const run = world({ managed: true });
		const task = run.service.newTask({ title: "ログイン修正" });
		expect(run.service.statusOf(task)).toBe("in_progress");
		expect(run.service.taskWire(task).needsAction).toBe("unowned");
		run.service.bindTask(task.id, [WORKER]);
		run.status(WORKER, "working");
		expect(run.service.statusOf(run.service.task(task.id)!)).toBe(
			"in_progress",
		);
		expect(run.service.wire().inProgress.map((one) => one.id)).toEqual([
			task.id,
		]);
		run.status(WORKER, "idle");
		// Able to move since it was made: stalled once the grace has gone by.
		run.later(STALL_GRACE_MS);
		expect(run.service.taskWire(run.service.task(task.id)!).needsAction).toBe(
			"stalled",
		);
		// Past the pickup wait for the init the orchestrator was sent.
		run.later(61_000);
		expect(run.sent.join("\n")).toContain(
			"[task.stalled] task=1「ログイン修正」 ws=w — 担当 (agent=a1b2c3d4) が止まっていて、誰も進めていない。",
		);
		// The graph flags it 停滞: nobody moves it.
		expect(run.service.taskWire(run.service.task(task.id)!).plan.risk).toBe(
			"stalled",
		);
	});

	it("is 回答待ち exactly while a question on it is open; answered, it is as the plan says", async () => {
		const run = world();
		const task = run.service.newTask({ title: "移行" });
		const one = run.service.raise({
			recommendation: REC,
			taskId: task.id,
			title: "本番DB",
			markdown: BODY,
			options: ["承認する", "見送る"],
		});
		expect(run.service.statusOf(run.service.task(task.id)!)).toBe("answer");
		expect(run.service.wire().answer.map((t) => t.id)).toEqual([task.id]);
		await run.service.answer(one.id, "承認する");
		const now = run.service.task(task.id)!;
		expect(run.service.statusOf(now)).toBe("in_progress");
		expect(run.service.escalation(one.id)?.answer).toMatchObject({
			markdown: "承認する",
			option: "承認する",
		});
		// A follow-up is a new escalation; an answer again changes nothing.
		await run.service.answer(one.id, "もう一度");
		expect(run.service.escalation(one.id)?.answer?.markdown).toBe("承認する");
		const two = run.service.raise({
			recommendation: REC,
			taskId: task.id,
			title: "追加",
			markdown: BODY,
		});
		expect(two.id).toBe(one.id + 1);
		expect(run.service.statusOf(run.service.task(task.id)!)).toBe("answer");
		run.service.withdraw(two.id, "不要になった");
		expect(run.service.statusOf(run.service.task(task.id)!)).toBe(
			"in_progress",
		);
	});

	it("never moves on a question by time", async () => {
		const run = world();
		const task = run.service.newTask({ title: "移行" });
		const one = run.service.raise({
			recommendation: REC,
			taskId: task.id,
			title: "q",
			markdown: BODY,
		});
		run.later(30 * 24 * 3_600_000);
		expect(run.service.escalation(one.id)?.answer).toBeUndefined();
		expect(run.service.statusOf(run.service.task(task.id)!)).toBe("answer");
	});

	it("done withdraws a question still open on it, and leaves the board's open lanes", async () => {
		const run = world();
		const task = run.service.newTask({ title: "移行" });
		const one = run.service.raise({
			recommendation: REC,
			taskId: task.id,
			title: "q",
			markdown: BODY,
		});
		run.service.completeTask(task.id, "やめた");
		expect(run.service.escalation(one.id)?.withdrawn?.note).toBe(
			"タスク完了で取り下げ",
		);
		expect(run.service.wire().done.map((t) => t.id)).toEqual([task.id]);
		expect(() =>
			run.service.raise({
				recommendation: REC,
				taskId: task.id,
				title: "q",
				markdown: BODY,
			}),
		).toThrow(/is done/u);
	});

	it("binds an agent to one open task at a time; resume finds the task's latest", async () => {
		const run = world();
		const a = run.service.newTask({ title: "A" });
		const b = run.service.newTask({ title: "B" });
		run.service.bindTask(a.id, [WORKER]);
		run.service.bindTask(b.id, [WORKER]);
		expect(run.service.task(a.id)!.agents).toEqual([]);
		expect(run.service.taskOfAgent(WORKER)?.id).toBe(b.id);
		expect(run.service.resumeTarget(`task=${String(b.id)}`)).toMatchObject({
			task: { id: b.id },
			agent: { agentId: WORKER },
			live: WORKER,
		});
		expect(() => run.service.resumeTarget(`task=${String(a.id)}`)).toThrow(
			/no agent has worked on task/u,
		);
		// A session id names no task's agent: the caller resumes it as a session.
		expect(run.service.resumeTarget("ses-1234")).toBeUndefined();
	});

	it("names the agent of a task with several by what they did, not by the order they were bound", () => {
		const run = world();
		const task = run.service.newTask({ title: "A" });
		run.service.bindTask(task.id, [WORKER]);
		run.service.bindTask(task.id, [OTHER]);
		// No work seen yet: the one bound last.
		expect(run.service.resumeTarget(`task=${String(task.id)}`)).toMatchObject({
			agent: { agentId: OTHER },
			pick: { why: "bound" },
		});
		// WORKER does a turn of work: it is the one, though bound first.
		run.status(WORKER, "working");
		run.status(WORKER, "idle");
		expect(run.service.resumeTarget(`task=${String(task.id)}`)).toMatchObject({
			agent: { agentId: WORKER },
			pick: { why: "worked" },
		});
		// Upkeep is not work.
		run.status(OTHER, "working", true);
		run.status(OTHER, "idle", true);
		expect(run.service.pickAgent(task.id)?.agent.agentId).toBe(WORKER);
		// The contact of the latest question comes first.
		run.service.raise({
			recommendation: REC,
			taskId: task.id,
			title: "q",
			markdown: BODY,
			agentId: OTHER,
		});
		expect(run.service.resumeTarget(`task=${String(task.id)}`)).toMatchObject({
			agent: { agentId: OTHER },
			pick: { why: "contact", escalationId: 1 },
		});
		expect(run.service.taskWire(run.service.task(task.id)!).pickedAgentId).toBe(
			OTHER,
		);
	});

	it("keeps a stopped agent's sessions, and takes a resumed one in its place", async () => {
		const run = world();
		const task = run.service.newTask({ title: "A" });
		run.service.bindTask(task.id, [WORKER]);
		const live = {
			agentId: WORKER,
			name: "fix",
			named: true,
			profileId: "claude",
			kind: "claude",
			presentation: "gui" as const,
			machine: "local",
			folder: "/w",
			session: "s1",
		};
		run.service.observeWork([live]);
		run.service.observeWork([]);
		const stopped = run.service.task(task.id)!.agents[0]!;
		expect(stopped).toMatchObject({ sessions: ["s1"], folder: "/w" });
		expect(stopped.stoppedAt).toBeDefined();
		run.service.observeWork([{ ...live, agentId: "new-id", session: "s1" }]);
		expect(run.service.task(task.id)!.agents.map((one) => one.agentId)).toEqual(
			["new-id"],
		);
	});
});

describe("the person's words", () => {
	it("an answer goes at once as their own words, not in the template, and counts as read", async () => {
		const run = world({ prompt: "TEMPLATE {EVENT}" });
		const task = run.service.newTask({ title: "移行" });
		const one = run.service.raise({
			recommendation: REC,
			taskId: task.id,
			title: "本番DB",
			markdown: BODY,
		});
		await run.service.answer(one.id, "月曜に");
		expect(run.sent).toEqual(["esc=1 「月曜に」"]);
		expect(run.read).toEqual([[ORCH, one.id]]);
	});

	it("an answer names the gates its question took off the task, with how to put each back", async () => {
		const run = world();
		const task = run.service.newTask({ title: "移行" });
		run.service.newGate({
			conditions: [{ kind: "external", what: "Bob の承認" }],
			by: { kind: "party", name: "human: Bob" },
			before: [taskRef(task.id)],
		});
		const one = run.service.raise({
			recommendation: REC,
			taskId: task.id,
			title: "本番DB",
			markdown: BODY,
		});
		expect(one.gatesReleased).toMatchObject([
			{ id: 1, words: "「Bob の承認」", whole: true },
		]);
		expect(run.service.escalation(one.id)?.gatesReleased).toHaveLength(1);
		await run.service.answer(one.id, "月曜に");
		expect(run.sent).toEqual([
			`esc=1 「月曜に」\nこの質問を出したときに task=1 の前から外したゲート: gate=1 「Bob の承認」 (計画から外した。戻すなら task gate new --before 1 --until "external:'Bob の承認'" --by "human: Bob")。答えを踏まえてまだ要るゲートだけ付け直す。`,
		]);
	});

	it("an answer goes while off, as in full", async () => {
		const run = world();
		run.service.setMode("off");
		const task = run.service.newTask({ title: "移行" });
		const one = run.service.raise({
			recommendation: REC,
			taskId: task.id,
			title: "q",
			markdown: BODY,
		});
		await run.service.answer(one.id, "はい");
		expect(run.sent).toEqual([
			"esc=1 「はい」\n推奨どおりに進める (前提は変わっていない): 推奨どおりに進める",
		]);
	});

	it("to an agent of a task with an open question, from its own composer, are told, and close the question as stale", async () => {
		const run = world({
			cursor: { value: "e39", text: "やっぱり staging だけで" },
		});
		const task = run.service.newTask({ title: "移行" });
		run.service.bindTask(task.id, [WORKER]);
		const one = run.service.raise({
			recommendation: REC,
			taskId: task.id,
			title: "q",
			markdown: BODY,
		});
		run.service.personSent(WORKER);
		run.status(WORKER, "working");
		await tick();
		expect(run.sent).toHaveLength(1);
		expect(run.sent[0]).toMatch(
			/^task=1 agent=a1b2c3d4 に人が直接送ったメッセージ:\nやっぱり staging だけで\n\n整理してください/u,
		);
		expect(run.sent[0]).toContain("esc=1 は人の直接の会話で閉じた");
		expect(run.sent[0]).not.toContain("escalation resolve");
		expect(run.service.escalation(one.id)?.answer?.markdown).toBe(
			"やっぱり staging だけで",
		);
		expect(run.service.statusOf(run.service.task(task.id)!)).toBe(
			"in_progress",
		);
	});

	it("are not told for a maintenance turn, or for an agent the orchestrator set going", async () => {
		const run = world();
		const task = run.service.newTask({ title: "移行" });
		run.service.bindTask(task.id, [WORKER]);
		run.service.raise({
			recommendation: REC,
			taskId: task.id,
			title: "q",
			markdown: BODY,
		});
		run.service.personSent(WORKER);
		run.status(WORKER, "working", true);
		run.status(WORKER, "idle");
		run.status(WORKER, "working");
		await tick();
		expect(run.of("task.human_direct")).toEqual([]);
		// Not the person's words: the question stays open.
		expect(
			run.service.escalations().every((one) => one.answer === undefined),
		).toBe(true);
	});
});

describe("the person's direct instructions (task.human_direct)", () => {
	const direct = (run: ReturnType<typeof world>) =>
		run.of("task.human_direct").map((entry) => entry.event);

	it("are told for a managed agent on no task, keyed on the agent", async () => {
		const run = world({
			managed: true,
			cursor: { value: "e1", text: "README を直して" },
		});
		run.service.personSent(WORKER);
		run.status(WORKER, "working");
		await tick();
		expect(direct(run)).toEqual([
			{
				type: "task.human_direct",
				agent: { id: WORKER, name: "agent a1" },
				since: "e1",
				messages: [{ text: "README を直して" }],
			},
		]);
		expect(run.sent[0]).toContain("どのタスクにも紐づいていません");
	});

	it("are told for an agent bound to an open task with no question open, naming its other agents", async () => {
		const run = world({ cursor: { value: "e2", text: "テストも足して" } });
		const task = run.service.newTask({ title: "移行" });
		run.service.bindTask(task.id, [WORKER, OTHER]);
		run.service.personSent(WORKER);
		run.status(WORKER, "working");
		await tick();
		expect(direct(run)).toEqual([
			{
				type: "task.human_direct",
				task: { id: task.id, title: "移行" },
				agent: { id: WORKER, name: "agent a1" },
				since: "e2",
				messages: [{ text: "テストも足して" }],
				others: [{ id: OTHER, name: "agent e5" }],
			},
		]);
		expect(run.sent[0]).toContain("agent=e5f6a7b8 (agent e5)");
		expect(run.sent[0]).not.toContain("escalation resolve");
	});

	it("are not told for an agent neither managed nor bound, nor for a maintenance turn", async () => {
		const run = world({ managed: true });
		run.service.personSent(OTHER);
		run.status(OTHER, "working");
		run.service.personSent(WORKER);
		run.status(WORKER, "working", true);
		await tick();
		expect(direct(run)).toEqual([]);
	});

	it("gather a burst to one agent into one event, the messages in order", async () => {
		const conversation = [{ since: "e1", text: "staging だけで" }];
		const run = world({ managed: true, timers: true, conversation });
		const task = run.service.newTask({ title: "移行" });
		run.service.bindTask(task.id, [WORKER]);
		run.service.personSent(WORKER);
		run.status(WORKER, "working");
		run.status(WORKER, "idle");
		conversation.push({ since: "e2", text: "あ、本番は来週" });
		run.service.personSent(WORKER);
		run.status(WORKER, "working");
		await tick();
		expect(direct(run)).toEqual([]);
		run.pass(10_000);
		await tick();
		expect(direct(run)).toHaveLength(1);
		expect(direct(run)[0]).toMatchObject({
			since: "e1",
			messages: [{ text: "staging だけで" }, { text: "あ、本番は来週" }],
		});
		expect(run.sent).toHaveLength(1);
		expect(run.sent[0]).toContain("(2 通、送った順)");
		// The next one is its own, and only what came after.
		run.status(WORKER, "idle");
		conversation.push({ since: "e3", text: "やっぱり今日" });
		run.service.personSent(WORKER);
		run.status(WORKER, "working");
		run.pass(10_000);
		await tick();
		expect(direct(run).at(-1)).toMatchObject({
			since: "e3",
			messages: [{ text: "やっぱり今日" }],
		});
	});

	it("are told at most DIRECT_BURST_MS after the first, however the burst goes on", async () => {
		const conversation = [{ since: "e1", text: "一" }];
		const run = world({ managed: true, timers: true, conversation });
		for (let index = 0; index < 5; index += 1) {
			run.service.personSent(WORKER);
			run.status(WORKER, "working");
			run.pass(8_000);
			run.status(WORKER, "idle");
		}
		await tick();
		expect(direct(run)).toHaveLength(1);
	});

	it("go at once in saving and off, as in full", async () => {
		for (const mode of ["saving", "off"] as const) {
			const run = world({
				managed: true,
				cursor: { value: "e1", text: "止めて" },
			});
			run.service.setMode(mode);
			run.sent.length = 0;
			run.service.personSent(WORKER);
			run.status(WORKER, "working");
			await tick();
			expect(run.sent).toHaveLength(1);
			expect(run.sent[0]).toMatch(
				/^agent=a1b2c3d4 に人が直接送ったメッセージ:\n止めて/u,
			);
		}
	});
});

describe("the person's direct words close the task's questions", () => {
	const direct = (run: ReturnType<typeof world>) =>
		run.of("task.human_direct").map((entry) => entry.event);

	it("closes every open one of the agent's task at once, as answered by the person — never withdrawn — and the board shows them gone", async () => {
		const run = world({
			cursor: { value: "e9", text: "staging だけで進めて" },
		});
		const task = run.service.newTask({ title: "移行" });
		const other = run.service.newTask({ title: "別件" });
		run.service.bindTask(task.id, [WORKER]);
		const raise = (taskId: number, title: string, after?: number) =>
			run.service.raise({
				recommendation: REC,
				taskId,
				title,
				markdown: BODY,
				...(after === undefined ? {} : { after: [after] }),
			});
		const one = raise(task.id, "本番も流すか");
		// The same task: asked after the first (a waiting one is stale too).
		const two = raise(task.id, "いつ流すか", one.id);
		const elsewhere = raise(other.id, "別の質問");
		run.service.personSent(WORKER);
		run.status(WORKER, "working");
		await tick();
		for (const id of [one.id, two.id]) {
			const closed = run.service.escalation(id)!;
			expect(closed.withdrawn).toBeUndefined();
			expect(closed.answer).toMatchObject({
				markdown: "staging だけで進めて",
				direct: {
					agentId: WORKER,
					note: "人の直接の会話で閉じた (古くなった前提)",
				},
			});
		}
		// Another task's question is not this agent's.
		expect(run.service.escalation(elsewhere.id)?.answer).toBeUndefined();
		expect(direct(run)[0]).toMatchObject({
			closed: [
				{ id: one.id, title: "本番も流すか" },
				{ id: two.id, title: "いつ流すか" },
			],
		});
		expect(run.sent[0]).toContain("esc=1, esc=2 は人の直接の会話で閉じた");
		const board = run.service.wire();
		expect(board.answer.map((card) => card.id)).toEqual([other.id]);
		const card = board.inProgress.find((one) => one.id === task.id)!;
		expect(card.escalations.map((one) => one.state)).toEqual([
			"answered",
			"answered",
		]);
		// Told in the message: not owed to agent wait --any.
		expect(run.read).toEqual([
			[ORCH, one.id],
			[ORCH, two.id],
		]);
	});

	it("closes only the questions of the task the agent is on now (an agent is on one open task: binding moves it)", async () => {
		const run = world({ cursor: { value: "e9", text: "こっちを先に" } });
		const first = run.service.newTask({ title: "一" });
		const second = run.service.newTask({ title: "二" });
		run.service.bindTask(first.id, [WORKER]);
		run.service.bindTask(second.id, [WORKER]);
		const left = run.service.raise({
			recommendation: REC,
			taskId: first.id,
			title: "a",
			markdown: BODY,
		});
		const now = run.service.raise({
			recommendation: REC,
			taskId: second.id,
			title: "b",
			markdown: BODY,
		});
		run.service.personSent(WORKER);
		run.status(WORKER, "working");
		await tick();
		expect(run.service.escalation(left.id)?.answer).toBeUndefined();
		expect(run.service.escalation(now.id)?.answer?.direct?.agentId).toBe(
			WORKER,
		);
	});

	it("closes them in saving and off too, the message going at once", async () => {
		for (const mode of ["saving", "off"] as const) {
			const run = world({ cursor: { value: "e1", text: "止めて" } });
			const task = run.service.newTask({ title: "移行" });
			run.service.bindTask(task.id, [WORKER]);
			const one = run.service.raise({
				recommendation: REC,
				taskId: task.id,
				title: "q",
				markdown: BODY,
			});
			run.service.setMode(mode);
			run.sent.length = 0;
			run.service.personSent(WORKER);
			run.status(WORKER, "working");
			await tick();
			expect(run.service.escalation(one.id)?.answer?.direct).toBeDefined();
			expect(run.sent).toHaveLength(1);
			expect(run.sent[0]).toContain("esc=1 は人の直接の会話で閉じた");
		}
	});

	it("keeps where to read the words when they could not be read", async () => {
		const run = world({ cursor: { value: "e4" } });
		const task = run.service.newTask({ title: "移行" });
		run.service.bindTask(task.id, [WORKER]);
		const one = run.service.raise({
			recommendation: REC,
			taskId: task.id,
			title: "q",
			markdown: BODY,
		});
		run.service.personSent(WORKER);
		run.status(WORKER, "working");
		await tick();
		expect(run.service.escalation(one.id)?.answer?.markdown).toBe(
			"(人が agent=a1b2c3d4 に直接話しかけました。言葉は devhub --tell agent read a1b2c3d4 --since e4 で読む)",
		);
	});

	it("to the orchestrator itself: closes only the questions the words name (esc=N, devhub:escalation/N), and tells nothing", async () => {
		const run = world({
			cursor: {
				value: "o1",
				text: "esc=1 は B で。devhub:escalation/3 も要らない。#2 は別",
			},
		});
		const ids = ["a", "b", "c"].map(
			(title) =>
				run.service.raise({
					recommendation: REC,
					taskId: run.service.newTask({ title: `移行 ${title}` }).id,
					title,
					markdown: BODY,
				}).id,
		);
		run.sent.length = 0;
		run.service.personSent(ORCH);
		run.status(ORCH, "working");
		await tick();
		expect(
			ids.map((id) => run.service.escalation(id)?.answer?.markdown),
		).toEqual([
			"esc=1 は B で。devhub:escalation/3 も要らない。#2 は別",
			undefined,
			"esc=1 は B で。devhub:escalation/3 も要らない。#2 は別",
		]);
		expect(run.service.escalation(1)?.answer?.direct?.agentId).toBe(ORCH);
		expect(direct(run)).toEqual([]);
		expect(run.sent).toEqual([]);
	});

	it("reads the escalations named in the words", async () => {
		expect(
			escalationsNamed("esc=12 と devhub:escalation/7、esc=12 も"),
		).toEqual([12, 7]);
		expect(escalationsNamed("#12 issue=acme/app#3 xesc=4")).toEqual([]);
	});
});

const H = 3_600_000;
const MIN = 60_000;

describe("a task whose links all closed (task.maybe_done: both)", () => {
	it("says which closed at its onset, re-sends the plain state every state_resend while it holds, and stops once an open Issue is linked", () => {
		const run = world({ items: [issue()], timers: true });
		const task = run.service.newTask({ title: "API整理", links: [ISSUE_URL] });
		run.later(1_000);
		run.sent.length = 0;
		expect(run.of("task.maybe_done")).toEqual([]);
		run.invariant.items = [issue({ state: "closed" })];
		run.later(1_000);
		run.pass(60_000);
		run.later(0);
		run.pass(60_000);
		run.later(0);
		const onset = run.sent.find((one) => one.startsWith("[task.maybe_done]"))!;
		expect(onset).toMatch(
			/^\[task\.maybe_done\] task=1「API整理」 — Issue acme\/app#123 はクローズ済み: このタスクがリンクしたものがこれですべて閉じた。/u,
		);
		expect(onset).toContain(`task done ${String(task.id)} --note`);
		expect(onset).toContain("Issue に起票して");
		expect(onset).toContain(
			"解決: 完了するか、開いた Issue / PR がリンクされる",
		);
		// Again after state_resend, as the plain state: no onset.
		run.sent.length = 0;
		run.pass(30 * 60_000 + 1_000);
		run.later(1_000);
		const again = run.sent.find((one) => one.startsWith("[task.maybe_done]"))!;
		expect(again).toMatch(
			/^\[task\.maybe_done\] task=1「API整理」 — このタスクがリンクした Issue \/ PR はすべて閉じた/u,
		);
		// The rest of the work filed as an Issue and linked: it no longer holds.
		run.invariant.items = [
			issue({ state: "closed" }),
			issue({
				item: {
					repo: "acme/app",
					number: 124,
					title: "続き",
					url: "https://github.com/acme/app/issues/124",
				},
			}),
		];
		run.service.linkTask(task.id, ["https://github.com/acme/app/issues/124"]);
		run.later(1_000);
		run.sent.length = 0;
		run.pass(30 * 60_000 + 1_000);
		run.later(1_000);
		expect(run.sent.some((one) => one.startsWith("[task.maybe_done]"))).toBe(
			false,
		);
	});

	it("is held while off and goes once on turning on, however many re-sends fell due", () => {
		const run = world({ items: [issue()], timers: true });
		run.service.newTask({ title: "API整理", links: [ISSUE_URL] });
		run.later(1_000);
		run.service.setMode("off");
		run.sent.length = 0;
		run.invariant.items = [issue({ state: "closed" })];
		run.later(1_000);
		run.pass(2 * 60 * 60_000);
		run.later(1_000);
		expect(run.sent).toEqual([]);
		run.service.setMode("full");
		for (let step = 0; step < 4; step += 1) {
			run.pass(60_000);
			run.later(0);
		}
		// One line, however many re-sends fell due while off.
		expect(run.sent.join("\n").split("[task.maybe_done]")).toHaveLength(2);
	});
});

describe("the plan: waiting is derived, a gate names its satisfier", () => {
	it("makes a task after another wait until it is done, then says what freed it as task.unowned's onset", async () => {
		const run = world();
		const api = run.service.newTask({ title: "API" });
		const ui = run.service.newTask({ title: "UI", after: ["t1"] });
		expect(run.service.statusOf(ui)).toBe("waiting");
		expect(run.service.wire().waiting.map((one) => one.id)).toEqual([ui.id]);
		expect(run.service.taskWire(ui).plan).toMatchObject({
			state: "waiting",
			after: [{ ref: "t1", kind: "task", satisfied: false, short: "#1 の後" }],
		});
		// A waiting task is settled: it is never the one nudged.
		expect(run.service.taskWire(ui).needsAction).toBeUndefined();
		// Only a runnable task is dispatched.
		expect(() => run.service.requireRunnable(ui.id)).toThrow(
			/waiting in the plan, on task=1「API」: only a runnable task is dispatched/u,
		);
		run.service.completeTask(api.id, "済み");
		expect(run.service.statusOf(run.service.task(ui.id)!)).toBe("in_progress");
		// Its turn came: the onset of task.unowned says what freed it.
		run.later(61_000);
		expect(run.sent.join("\n")).toContain(
			"[task.unowned] task=2「UI」 — 前に置いたものがすべて満たされて実行できるようになった (task=1 完了)。",
		);
	});

	it("refuses a cycle when the edge is registered", async () => {
		const run = world();
		run.service.newTask({ title: "A" });
		run.service.newTask({ title: "B", after: ["t1"] });
		expect(() => {
			run.service.addEdges([{ from: "t2", to: "t1" }]);
		}).toThrow(/task=1 after task=2 makes a cycle: task=1 → task=2 → task=1/u);
	});

	it("refuses a gate with no satisfier, and one that holds nothing", async () => {
		const run = world();
		run.service.newTask({ title: "release" });
		const condition = {
			kind: "pr-merged" as const,
			item: "https://github.com/acme/app/pull/9",
		};
		expect(() =>
			run.service.newGate({
				conditions: [condition],
				by: undefined,
				before: ["t1"],
			}),
		).toThrow(/a gate names who satisfies it/u);
		expect(() =>
			run.service.newGate({
				conditions: [condition],
				by: { kind: "party", name: "upstream maintainer" },
				before: [],
			}),
		).toThrow(/a gate holds something/u);
		// A time alone is the clock's.
		const timed = run.service.newGate({
			conditions: [{ kind: "time", at: run.clock.now + H }],
			by: undefined,
			before: ["t1"],
		});
		expect(timed.by).toEqual({ kind: "clock" });
	});

	it("meets an item gate when DevHub reads its state: deletes it, its task a root, the record on the task", async () => {
		const run = world({ items: [issue()] });
		const task = run.service.newTask({ title: "後続" });
		const gate = run.service.newGate({
			conditions: [{ kind: "issue-closed", item: ISSUE_URL }],
			by: { kind: "party", name: "upstream maintainer" },
			before: [taskRef(task.id)],
		});
		expect(run.service.statusOf(run.service.task(task.id)!)).toBe("waiting");
		expect(run.service.taskItemLinks()).toContain(ISSUE_URL);
		run.invariant.items = [issue({ state: "closed" })];
		run.service.observe();
		// Gone from the plan: its task has nothing before it.
		expect(run.service.gates().map((one) => one.id)).not.toContain(gate.id);
		expect(run.service.plan().preds(taskRef(task.id))).toEqual([]);
		expect(run.service.statusOf(run.service.task(task.id)!)).toBe(
			"in_progress",
		);
		// Its record, on the task.
		expect(run.service.task(task.id)!.history).toMatchObject([
			{ gate: gate.id, how: "issue-closed acme/app#123" },
		]);
		// The onset names the gate and what met it.
		run.later(61_000);
		expect(run.sent.join("\n")).toContain(
			"gate=1 #123 が閉じたら が満たされて削除 (issue-closed acme/app#123)",
		);
		// Passing it again: it is gone, and the refusal says so.
		expect(() => run.service.passGate(gate.id, undefined)).toThrow(
			/gate=1 was met \(issue-closed acme\/app#123\) and deleted/u,
		);
	});

	it("keeps a task waiting when a gate met was not all that held it", () => {
		const run = world();
		const task = run.service.newTask({ title: "後続" });
		const one = run.service.newGate({
			conditions: [{ kind: "external", what: "Bob の承認" }],
			by: { kind: "party", name: "human: Bob" },
			before: [taskRef(task.id)],
		});
		run.service.newGate({
			conditions: [{ kind: "external", what: "Carol の承認" }],
			by: { kind: "party", name: "human: Carol" },
			before: [taskRef(task.id)],
		});
		run.service.passGate(one.id, "OK が来た");
		expect(run.service.statusOf(run.service.task(task.id)!)).toBe("waiting");
		expect(run.service.gates().map((gate) => gate.id)).toEqual([2]);
		expect(run.service.task(task.id)!.history).toMatchObject([
			{
				gate: 1,
				words: "「Bob の承認」",
				how: "passed by the orchestrator: OK が来た",
			},
		]);
	});

	it("meets a time gate when its time comes, on the one timer armed for it", async () => {
		const run = world({ timers: true });
		const task = run.service.newTask({ title: "11/20 のリリース後" });
		run.service.newGate({
			conditions: [{ kind: "time", at: run.clock.now + 5 * H }],
			by: undefined,
			before: [taskRef(task.id)],
		});
		expect(run.service.planNextAt(run.clock.now)).toBe(run.clock.now + 5 * H);
		run.pass(5 * H + 100);
		expect(run.service.statusOf(run.service.task(task.id)!)).toBe(
			"in_progress",
		);
	});

	it("meets an external gate only when the orchestrator passes it", async () => {
		const run = world();
		const task = run.service.newTask({ title: "Bob の返事の後" });
		const gate = run.service.newGate({
			conditions: [{ kind: "external", what: "Bob の返事" }],
			by: { kind: "party", name: "human: Bob" },
			before: [taskRef(task.id)],
		});
		run.later(30 * 24 * H);
		expect(run.service.statusOf(run.service.task(task.id)!)).toBe("waiting");
		run.service.passGate(gate.id, "Slack で OK が来た");
		expect(run.service.statusOf(run.service.task(task.id)!)).toBe(
			"in_progress",
		);
	});

	it("runs a cmd gate on its satisfier's machine, and stops it when met or removed", async () => {
		const run = world({ timers: true });
		const owner = run.service.newTask({ title: "deploy" });
		run.service.bindTask(owner.id, [WORKER]);
		run.service.observeWork([
			{
				agentId: WORKER,
				name: "w",
				named: false,
				profileId: "claude",
				kind: "claude",
				presentation: "gui",
				machine: "ssh:box",
				folder: "/srv",
			},
		]);
		const task = run.service.newTask({ title: "確認" });
		run.service.newGate({
			conditions: [
				{ kind: "cmd", command: "curl -fsS https://x", everyMs: 60_000 },
			],
			by: { kind: "task", task: owner.id },
			before: [taskRef(task.id)],
		});
		run.pass(61_000);
		expect(run.commands).toHaveLength(1);
		expect(run.commands[0]).toMatchObject({
			machine: "ssh:box",
			folder: "/srv",
		});
		run.commands[0]!.settle(1);
		await tick();
		run.pass(61_000);
		expect(run.commands).toHaveLength(2);
		run.commands[1]!.settle(0);
		await tick();
		expect(run.service.statusOf(run.service.task(task.id)!)).toBe(
			"in_progress",
		);
		expect(run.service.commandsRunning).toBe(0);
	});
});

describe("the plan: unplaced and scope conflicts refused, deadlines at risk, stalled roots, external gates", () => {
	it("refuses an unplaced task or an unordered scope overlap as task new would make it, and flags one left unplaced", async () => {
		const run = world();
		expect(run.service.placementProblem({ title: "A" })).toMatch(
			/期限|deadline/u,
		);
		const task = run.service.newTask({ title: "A" });
		// Made by the service itself (a request): flagged, never a line.
		expect(run.service.taskWire(task).plan.unplaced).toBe(true);
		run.later(61_000);
		expect(run.sent.join("\n")).not.toContain("[plan.unplaced]");
		run.service.setDeadline(task.id, run.clock.now + 48 * H);
		expect(
			run.service.taskWire(run.service.task(task.id)!).plan.unplaced,
		).toBeUndefined();
		// A task before it is placed by the deadline after it.
		expect(
			run.service.placementProblem({ title: "前段", before: ["t1"] }),
		).toBeUndefined();
		const before = run.service.newTask({ title: "前段", before: ["t1"] });
		expect(run.service.taskWire(before).plan.latestFinish?.from).toBe(task.id);
		// Two that may run at once on the same paths: refused until ordered.
		run.service.editTask(task.id, { scope: ["src/x.ts"] });
		expect(
			run.service.placementProblem({
				title: "B",
				scope: ["src/x.ts"],
				deadline: run.clock.now + 24 * H,
			}),
		).toMatch(/scope|範囲/u);
		expect(
			run.service.placementProblem({
				title: "B",
				scope: ["src/x.ts"],
				after: ["t1"],
				deadline: run.clock.now + 72 * H,
			}),
		).toBeUndefined();
	});

	it("arms one timer for the moment a deadline falls behind, nudges then, and asks the person once it passes", async () => {
		const run = world({ timers: true });
		const goal = run.service.newTask({
			title: "goal",
			deadline: run.clock.now + 20 * H,
		});
		run.service.bindTask(goal.id, [WORKER]);
		run.status(WORKER, "working");
		// One task of one unit: behind once half its time is gone.
		const at = run.service.planNextAt(run.clock.now)!;
		expect(at - run.clock.now).toBeGreaterThan(9 * H);
		expect(at - run.clock.now).toBeLessThan(11 * H);
		// Nothing is polled: before the moment, nothing; the one timer then.
		run.pass(at - run.clock.now - 1_000);
		expect(
			run.service.taskWire(run.service.task(goal.id)!).plan.risk,
		).toBeUndefined();
		run.pass(1_100);
		// Behind is no line of its own: the graph's flag, and the review's.
		expect(run.service.taskWire(run.service.task(goal.id)!).plan.risk).toBe(
			"behind",
		);
		expect(run.service.needsAction().map((one) => one.clause)).not.toContain(
			"behind",
		);
		run.pass(11 * H);
		const asked = run.service
			.escalations()
			.find((one) => one.byDevhub === true);
		expect(asked).toMatchObject({
			taskId: goal.id,
			recommendation: {
				reversible: true,
				action: { kind: "deadline", task: goal.id },
			},
		});
		expect(run.service.taskWire(run.service.task(goal.id)!).plan.risk).toBe(
			"overdue",
		);
		// "Yes" moves the deadline, as recommended.
		await run.service.answer(asked!.id, "延ばす");
		const moved = run.service.task(goal.id)!.deadline!;
		expect(moved.at).toBeGreaterThan(run.clock.now);
		expect(moved.setAt).toBe(run.clock.now);
		expect(run.service.taskWire(run.service.task(goal.id)!).plan.risk).not.toBe(
			"overdue",
		);
	});

	it("nudges the deepest stalled gate a chain waits on, never the waiters", async () => {
		const run = world();
		run.service.newTask({ title: "top", deadline: run.clock.now + 100 * H });
		run.service.newTask({ title: "mid", before: ["t1"] });
		run.service.newGate({
			conditions: [
				{ kind: "issue-closed", item: "https://github.com/acme/app/issues/9" },
			],
			by: { kind: "party", name: "upstream maintainer" },
			before: ["t2"],
			expectMs: H,
		});
		run.later(2 * H);
		run.later(61_000);
		const stalled = run.service
			.needsAction()
			.filter((one) => one.clause === "stalled");
		expect(stalled.map((one) => one.line)).toEqual([
			expect.stringMatching(
				/^gate=1 — このゲート \(#9 が閉じたら; 満たすのは upstream maintainer\) が予定を過ぎても満たされていない \(past its expected time\)。task=1,task=2 がこれを待って止まっている: 待っている側ではなくここを動かす。.*解決: /u,
			),
		]);
		expect(run.sent.join("\n")).toContain("[gate.stalled] gate=1 — ");
		for (const id of [1, 2])
			expect(
				run.service.taskWire(run.service.task(id)!).needsAction,
			).toBeUndefined();
	});

	it("asks a gate DevHub cannot check at its slot (gate.check), records an answer and re-arms it; past its expected time it is gate.stalled alone", async () => {
		const run = world();
		run.service.newTask({
			title: "release",
			deadline: run.clock.now + 100 * H,
		});
		const gate = run.service.newGate({
			conditions: [{ kind: "external", what: "Bob の承認" }],
			by: { kind: "party", name: "human: Bob" },
			before: ["t1"],
			expectMs: 2 * H,
		});
		const wire = () =>
			run.service.wire().plan.gates.find((one) => one.id === gate.id)!;
		const slot = (from: number) =>
			Math.ceil((from + 15 * MIN) / (30 * MIN)) * 30 * MIN;
		const due = slot(run.clock.now);
		expect(wire().check).toEqual({ everyMs: 30 * MIN, nextAt: due });
		// One timer for its moment: nothing polls.
		expect(run.service.planNextAt(run.clock.now)).toBe(due);
		run.later(due - run.clock.now - 1_000);
		expect(run.sent.join("\n")).not.toContain("[gate.check]");
		run.later(1_000);
		run.later(61_000);
		run.later(61_000);
		expect(run.sent.join("\n")).toMatch(
			/\[gate\.check\] — 外のこと \(DevHub からは見えないもの\) を待つゲート 1 件の確認の時期: 満たされていますか？ .*\n {2}gate=1 「Bob の承認」 by human: Bob — 待っているもの: task=1。前回の確認: まだ一度もない。/u,
		);
		expect(run.sent.join("\n")).not.toContain("[gate.stalled]");
		// Checked, not met: recorded, re-armed to its next slot, settled.
		run.service.waitGate(gate.id, "Slack を確認: まだ");
		expect(wire()).toMatchObject({
			check: {
				lastAt: run.clock.now,
				lastNote: "Slack を確認: まだ",
				nextAt: slot(run.clock.now),
			},
		});
		expect(run.service.needsAction().map((one) => one.clause)).not.toContain(
			"check_due",
		);
		// Past its expected time: gate.stalled, and its check is not asked as
		// well at the same moment — the stalled line asks it.
		run.sent.length = 0;
		run.later(2 * H);
		run.later(61_000);
		const told = run.sent.join("\n");
		expect(told).toMatch(
			/\[gate\.stalled\] gate=1 — このゲート \(「Bob の承認」; 満たすのは human: Bob\) が予定を過ぎても満たされていない.*task=1 がこれを待って止まっている.*task gate wait 1 --note .*解決: /u,
		);
		expect(told).not.toContain("[gate.check]");
		expect(wire().stalled).toBe(true);
		// Only a gate DevHub cannot check takes it, and only an armed one.
		const mechanical = run.service.newGate({
			conditions: [
				{ kind: "issue-closed", item: "https://github.com/acme/app/issues/9" },
			],
			by: { kind: "party", name: "upstream maintainer" },
			before: ["t1"],
		});
		expect(() => run.service.waitGate(mechanical.id, "x")).toThrow(
			/read by DevHub itself/u,
		);
		expect(mechanical).not.toHaveProperty("checked");
		expect(wire().check?.everyMs).toBe(30 * MIN);
	});
});

describe("escalations: yes in any order", () => {
	it("withdraws a question as soon as its task moves, before the person answers, and says so once (escalation.withdrawn)", async () => {
		const run = world();
		const task = run.service.newTask({ title: "移行" });
		const one = run.service.raise({
			recommendation: {
				text: "期限を延ばす",
				reversible: true,
				action: { kind: "deadline", task: task.id, at: run.clock.now + 99 * H },
			},
			taskId: task.id,
			title: "期限",
			markdown: BODY,
		});
		run.later(61_000);
		run.sent.length = 0;
		run.service.editTask(task.id, { title: "移行 (範囲変更)" });
		// Withdrawn at once: off the 質問 tab.
		expect(run.service.escalation(one.id)?.withdrawn?.stale).toEqual([
			"task=1 が変わった (rev 1 → 2)",
		]);
		expect(run.service.wire().answer).toEqual([]);
		run.later(61_000);
		expect(run.sent.join("\n")).toContain(
			"[escalation.withdrawn] task=1「移行 (範囲変更)」 esc=1「期限」 — 人に聞いていたこの質問を、人が答える前に DevHub が取り下げた: 前提が変わった (task=1 が変わった (rev 1 → 2))。",
		);
		// An event: said once, never again.
		run.later(61_000);
		run.later(61_000);
		expect(
			run.sent.filter((text) => text.includes("[escalation.withdrawn]")),
		).toHaveLength(1);
		expect(run.service.task(task.id)!.deadline).toBeUndefined();
	});

	it("keeps a question open through the plan's bookkeeping, and withdraws it when the task's substance moves", () => {
		const run = world();
		const task = run.service.newTask({ title: "移行" });
		const other = run.service.newTask({ title: "前段" });
		const ask = () =>
			run.service.raise({
				recommendation: REC,
				taskId: task.id,
				title: "q",
				markdown: BODY,
			});
		const one = ask();
		const open = () => run.service.escalation(one.id)?.withdrawn === undefined;
		// The plan review's re-sort, a deadline, an estimate, edges.
		run.service.orderQueue([other.id, task.id]);
		run.service.setDeadline(task.id, run.clock.now + 48 * H);
		run.service.setDeadline(task.id, undefined);
		run.service.editTask(task.id, { estimate: "L" });
		run.service.addEdges([{ from: taskRef(other.id), to: taskRef(task.id) }]);
		run.service.removeEdges([
			{ from: taskRef(other.id), to: taskRef(task.id) },
		]);
		// The orchestrator's note is its own, not the question's ground.
		run.service.editTask(task.id, { memo: "回答待ち" });
		run.later(61_000);
		expect(open()).toBe(true);
		expect(run.sent.join("\n")).not.toContain("[escalation.withdrawn]");
		// Its title moves: withdrawn.
		run.service.editTask(task.id, { title: "移行 (別案)" });
		expect(open()).toBe(false);
		// A linked item added or taken away moves it too.
		const two = ask();
		run.service.linkTask(
			task.id,
			["https://github.com/acme/app/issues/9"],
			undefined,
		);
		expect(run.service.escalation(two.id)?.withdrawn?.stale).toEqual([
			"task=1 が変わった (rev 2 → 3)",
		]);
	});

	it("names the gates a withdrawn question took off its task, and does not put them back", () => {
		const run = world();
		const task = run.service.newTask({ title: "移行" });
		run.service.newTask({ title: "後" });
		run.service.newGate({
			conditions: [{ kind: "external", what: "Bob の承認" }],
			by: { kind: "party", name: "human: Bob" },
			before: ["t1", "t2"],
		});
		const one = run.service.raise({
			recommendation: REC,
			taskId: task.id,
			title: "期限",
			markdown: BODY,
		});
		expect(one.gatesReleased).toMatchObject([{ id: 1, whole: false }]);
		run.later(61_000);
		run.sent.length = 0;
		run.service.editTask(task.id, { title: "移行 (範囲変更)" });
		expect(run.service.escalation(one.id)?.withdrawn?.stale).toHaveLength(1);
		run.later(61_000);
		expect(run.sent.join("\n")).toContain(
			"この質問を出したときに task=1 の前から外したゲート: gate=1 「Bob の承認」 (task=1 の前から外した。戻すなら task after 1 g1)。DevHub は戻していない: 今の状態でまだ要るゲートだけ付け直す。",
		);
	});

	it("tells an answer that came in the race as the person's answer, saying what moved and that nothing was carried out", async () => {
		const run = world();
		const task = run.service.newTask({ title: "移行" });
		// Its branch's head cannot be read when "yes" comes: the premise is
		// not as it was asked, and DevHub had not withdrawn it yet.
		const one = run.service.raise({
			recommendation: {
				text: "期限を延ばす",
				reversible: true,
				action: { kind: "deadline", task: task.id, at: run.clock.now + 99 * H },
			},
			taskId: task.id,
			title: "期限",
			markdown: BODY,
			branches: ["fix/login@abc1234"],
		});
		await run.service.answer(one.id, "はい");
		expect(run.service.escalation(one.id)?.withdrawn?.stale).toEqual([
			"branch fix/login の先頭を読めない",
		]);
		expect(run.service.task(task.id)!.deadline).toBeUndefined();
		const told = run.sent.join("\n");
		expect(told).toContain(
			"esc=1 「はい」\n前提が変わっていた (branch fix/login の先頭を読めない): 何も実行していない。人の答えは聞いたときの状態に対するもの。",
		);
		expect(told).not.toContain("escalation_withdrawn");
		expect(run.of("escalation_answered")).toHaveLength(1);
		// Not a withdrawal DevHub made before the answer: nothing stale to say.
		expect(run.service.needsAction().map((one) => one.clause)).not.toContain(
			"escalation_stale",
		);
	});

	it("still tells an answer to a question DevHub had just withdrawn, once, with what moved", async () => {
		const run = world();
		const task = run.service.newTask({ title: "移行" });
		const one = run.service.raise({
			recommendation: REC,
			taskId: task.id,
			title: "順序",
			markdown: BODY,
		});
		run.service.editTask(task.id, { title: "移行 2" });
		expect(run.service.escalation(one.id)?.withdrawn).toBeDefined();
		await run.service.answer(one.id, "はい");
		await run.service.answer(one.id, "はい");
		expect(run.of("escalation_answered")).toHaveLength(1);
		expect(run.sent.join("\n")).toContain(
			"esc=1 「はい」\n前提が変わっていた (task=1 が変わった (rev 1 → 2)): 何も実行していない。",
		);
	});

	it("carries out a yes on a premise that holds, and tells the orchestrator what to do", async () => {
		const run = world();
		const task = run.service.newTask({ title: "移行" });
		const one = run.service.raise({
			recommendation: { text: "staging で先に流す", reversible: true },
			taskId: task.id,
			title: "順序",
			markdown: BODY,
		});
		await run.service.answer(one.id, "はい (推奨どおり)");
		expect(run.service.escalation(one.id)?.answer?.accepted).toBe(true);
		expect(run.sent.join("\n")).toContain(
			"推奨どおりに進める (前提は変わっていない): staging で先に流す",
		);
	});
});

describe("the invariant", () => {
	it("asks for a task for an item of mine no task links, once, and is settled by one", async () => {
		const run = world({ items: [] });
		run.invariant.items = [issue()];
		run.later(61_000);
		expect(run.sent.join("\n")).toContain(
			"[item.unowned] issue=acme/app#123 — 自分に割り当てられた Issue を扱う開いたタスクがない。",
		);
		run.sent.length = 0;
		// Standing as it was: not said again.
		run.later(61_000);
		run.later(61_000);
		expect(run.sent.join("\n")).not.toContain("acme/app#123");
		run.sent.length = 0;
		run.service.newTask({ title: "API整理", links: [ISSUE_URL] });
		run.later(61_000);
		expect(run.sent.join("\n")).not.toContain("acme/app#123");
	});

	it("asks for a task for a managed agent on none, and shows it on its row", async () => {
		const run = world({ managed: true });
		expect(run.service.wire().agentStates[WORKER]).toEqual({
			needsAction: "untasked",
		});
		const task = run.service.newTask({ title: "A" });
		run.service.bindTask(task.id, [WORKER]);
		run.later(STALL_GRACE_MS);
		expect(run.service.wire().agentStates[WORKER]).toEqual({
			task: { id: task.id, title: "A", status: "in_progress" },
			needsAction: "stalled",
		});
		expect(run.service.status({ agentId: WORKER })).toMatchObject({
			subject: "agent",
			task: { id: task.id },
			needsAction: { clause: "stalled" },
		});
	});

	it("reads a task's whole state in one status call", async () => {
		const run = world({ items: [issue()] });
		const task = run.service.newTask({
			title: "API整理",
			links: [ISSUE_URL],
			memo: "CI が通ったら頼む",
		});
		expect(run.service.status({ task: task.id })).toMatchObject({
			subject: "task",
			task: { id: task.id, memo: { text: "CI が通ったら頼む" } },
			items: [{ ref: "issue=acme/app#123", state: "open" }],
		});
		expect(run.service.status({ item: "acme/app#123" })).toMatchObject({
			subject: "item",
			tasks: [{ id: task.id, status: "in_progress" }],
		});
	});
});

describe("an agent the person hands over from the window", () => {
	it("tells the orchestrator at once who it is, where, what it was doing, and to adopt it", async () => {
		const run = world({
			cursor: { value: "e7", text: "ログインの 500 を直して" },
		});
		run.invariant.managed.add(WORKER);
		await run.service.handedOver(WORKER, true, "fix/login");
		expect(run.sent).toHaveLength(1);
		expect(run.sent[0]).toContain(
			`人がエージェント agent=a1b2c3d4 (agent a1, ws=w, branch=fix/login) をあなたの管理下に移しました。devhub:agent/${WORKER}`,
		);
		expect(run.sent[0]).toContain("状態: idle。");
		expect(run.sent[0]).toContain(
			"人からの最後の依頼:「ログインの 500 を直して」",
		);
		expect(run.sent[0]).toContain("どのタスクにも紐づいていません");
		expect(run.sent[0]).toContain("task new");
		expect(run.of("agent_managed")[0]?.fate).toBe("delivered");
	});

	it("tells it to let go of one taken back, naming the task to unbind", async () => {
		const run = world({ managed: true });
		const task = run.service.newTask({ title: "ログイン修正" });
		run.service.bindTask(task.id, [WORKER]);
		run.sent.length = 0;
		run.invariant.managed.delete(WORKER);
		await run.service.handedOver(WORKER, false);
		expect(run.sent).toHaveLength(1);
		expect(run.sent[0]).toContain("をあなたの管理から外しました");
		expect(run.sent[0]).toContain(
			`task=${String(task.id)}「ログイン修正」 に紐づいています`,
		);
		expect(run.sent[0]).toContain(
			`devhub --tell task unbind ${String(task.id)} a1b2c3d4`,
		);
	});

	it("says nothing about the orchestrator itself", async () => {
		const run = world();
		await run.service.handedOver(ORCH, true);
		expect(run.sent).toEqual([]);
		expect(run.of("agent_managed")).toEqual([]);
	});

	it("is not held by saving, nor while off: the person did it", async () => {
		const run = world();
		run.invariant.managed.add(WORKER);
		run.service.setMode("saving");
		run.sent.length = 0;
		await run.service.handedOver(WORKER, true);
		expect(
			run.sent.filter((text) => text.includes("管理下に移しました")),
		).toHaveLength(1);
		run.service.setMode("off");
		run.sent.length = 0;
		await run.service.handedOver(WORKER, true);
		expect(
			run.sent.filter((text) => text.includes("管理下に移しました")),
		).toHaveLength(1);
		expect(run.of("agent_managed").at(-1)).toMatchObject({
			fate: "delivered",
		});
	});
});

describe("the orchestrator's skill: every time in full, once per context in saving", () => {
	it("invokes event_prompt's skill with every batch in full; in saving, on the first after init and after a compaction, and points to it in between", async () => {
		const { service, sent, later, agents } = world({
			prompt: "/make-progress {EVENT}",
			context: "s1:0",
		});
		const orchestrator = agents.find((one) => one.id === ORCH) as {
			contextKey?: string;
		};
		service.events.dispatch({ type: "custom.a", text: "a" });
		later(61_000);
		expect(sent.at(-1)).toBe(
			"/make-progress [custom.a] — スクリプトか別のツールが送った知らせ (custom.a): a",
		);
		// init went in full at assign: what follows is in the same context.
		service.setMode("saving");
		service.events.dispatch({ type: "custom.b", text: "b" });
		later(200_000);
		expect(sent.at(-1)).toMatch(/^\(DevHub: \/make-progress /u);
		expect(sent.at(-1)).toContain(
			"[custom.b] — スクリプトか別のツールが送った知らせ (custom.b): b",
		);
		orchestrator.contextKey = "s1:1";
		service.events.dispatch({ type: "custom.c", text: "c" });
		later(200_000);
		expect(sent.at(-1)).toBe(
			"/make-progress [custom.c] — スクリプトか別のツールが送った知らせ (custom.c): c",
		);
	});
});

describe("the nightly switch to off (auto_off)", () => {
	const at = (hour: number, minute = 0, day = 17) =>
		new Date(2026, 10, day, hour, minute).getTime();
	const ON = { enabled: true, from: "20:00", until: "05:00" };

	it("turns it off at the window's first hour, by the same path as the person choosing off", () => {
		const run = world({ timers: true, autoOff: ON, start: at(19, 10) });
		expect(run.service.mode).toBe("full");
		expect(run.service.wire().autoOff).toEqual({ nextAt: at(20) });
		run.pass(at(19, 59) + 30_000 - run.clock.now);
		expect(run.service.mode).toBe("full");
		run.pass(at(20) + 30_000 - run.clock.now);
		expect(run.service.mode).toBe("off");
		expect(run.service.wire()).toMatchObject({
			paused: true,
			autoOff: { at: at(20) },
		});
		// Listed with the events, never delivered.
		const note = run.service
			.eventLog(50)
			.find((one) => one.type === "mode.auto_off")!;
		expect(note).toMatchObject({ fate: "noted", event: { from: "full" } });
		expect(note.line).toContain("20:00 に夜間の自動 Off");
	});

	it("turns it off again at the next hour when the person turns it back on, and never on", () => {
		const run = world({ timers: true, autoOff: ON, start: at(20) + 5_000 });
		// Launched in the 20:00 hour: that hour counts as done.
		expect(run.service.mode).toBe("full");
		run.pass(at(21) + 1_000 - run.clock.now);
		expect(run.service.mode).toBe("off");
		run.pass(at(21, 30) - run.clock.now);
		run.service.setMode("full");
		// The note goes with the person's choice.
		expect(run.service.wire().autoOff?.at).toBeUndefined();
		run.pass(at(21, 59) - run.clock.now);
		expect(run.service.mode).toBe("full");
		run.pass(at(22) + 1_000 - run.clock.now);
		expect(run.service.mode).toBe("off");
		// Through the rest of the night and the morning it stays off: nothing
		// turns it on.
		run.pass(at(9, 0, 18) - run.clock.now);
		expect(run.service.mode).toBe("off");
	});

	it("goes through the hours up to the window's end, not included, across midnight", () => {
		const run = world({ timers: true, autoOff: ON, start: at(23, 30) });
		const offs: number[] = [];
		for (let hour = 0; hour <= 6; hour += 1) {
			run.service.setMode("full");
			run.pass(at(hour, 0, 18) + 1_000 - run.clock.now);
			if (run.service.mode === "off") offs.push(hour);
		}
		expect(offs).toEqual([0, 1, 2, 3, 4]);
	});

	it("does nothing when disabled", () => {
		const run = world({
			timers: true,
			autoOff: { ...ON, enabled: false },
			start: at(19, 30),
		});
		run.pass(at(23) - run.clock.now);
		expect(run.service.mode).toBe("full");
		expect(run.service.wire().autoOff).toEqual({});
	});

	it("switches at a wake inside the window when the hour passed in the sleep, not after it", () => {
		// No timers: a sleeping machine's timer has not run.
		const run = world({ autoOff: ON, start: at(19, 50) });
		run.clock.now = at(22, 40);
		run.service.wake();
		expect(run.service.mode).toBe("off");
		// Woken after the window: nothing to switch.
		const late = world({ autoOff: ON, start: at(19, 50) });
		late.clock.now = at(5, 20, 18);
		late.service.wake();
		expect(late.service.mode).toBe("full");
	});
});

describe("a question's contact agent", () => {
	const ask = (
		run: ReturnType<typeof world>,
		taskId: number,
		agentId?: string,
	) =>
		run.service.raise({
			recommendation: REC,
			taskId,
			title: "本番DB",
			markdown: BODY,
			...(agentId === undefined ? {} : { agentId }),
		});

	it("is required on a task with agents, one of the task's, and named to the orchestrator with the answer", async () => {
		const run = world({ strictContact: true });
		const task = run.service.newTask({ title: "移行" });
		// No agent: none to name, and naming one is refused.
		expect(ask(run, task.id).agentId).toBeUndefined();
		const other = run.service.newTask({ title: "別件" });
		run.service.bindTask(other.id, [WORKER, OTHER]);
		expect(() => ask(run, other.id)).toThrow(/--agent is required/u);
		expect(() => ask(run, other.id, ORCH)).toThrow(/not an agent of task/u);
		const one = ask(run, other.id, OTHER);
		expect(one.agentId).toBe(OTHER);
		run.sent.length = 0;
		await run.service.answer(one.id, "はい");
		const answered = run.of("escalation_answered").at(-1)!.event;
		expect(answered).toMatchObject({
			contact: OTHER,
			agents: [{ id: OTHER }],
		});
		expect(run.service.events.line(answered)).toContain(`agent send ${OTHER}`);
	});

	it("changes with escalation edit while the question is open, to another of the task's agents", () => {
		const run = world();
		const task = run.service.newTask({ title: "別件" });
		run.service.bindTask(task.id, [WORKER, OTHER]);
		const one = ask(run, task.id, WORKER);
		expect(run.service.editEscalation(one.id, { agentId: OTHER }).agentId).toBe(
			OTHER,
		);
		expect(
			run.service.taskWire(run.service.task(task.id)!).escalations[0],
		).toMatchObject({
			agentId: OTHER,
		});
		expect(() => run.service.editEscalation(one.id, { agentId: ORCH })).toThrow(
			/not an agent of task/u,
		);
		run.service.withdraw(one.id, "要らない");
		expect(() =>
			run.service.editEscalation(one.id, { agentId: WORKER }),
		).toThrow(/closed/u);
	});

	it("is the task's most recently active agent for a question kept from before it existed", () => {
		const store = TaskStore.inMemory();
		const run = world({ store });
		const task = run.service.newTask({ title: "別件" });
		run.clock.now += 1_000;
		run.service.bindTask(task.id, [WORKER]);
		run.clock.now += 1_000;
		run.service.bindTask(task.id, [OTHER]);
		const one = ask(run, task.id, WORKER);
		// The file as an older DevHub wrote it: no contact agent.
		const json = JSON.parse(JSON.stringify(store.file)) as {
			escalations: Record<string, unknown>[];
		};
		delete json.escalations[0]!["agentId"];
		const read = tasksFromJson(json);
		expect(read.escalations.find((e) => e.id === one.id)?.agentId).toBe(OTHER);
	});
});

describe("a task's pull requests", () => {
	const PR = "https://github.com/acme/app/pull/42";

	it("links, by itself and without a rev, the pull request out of its agent's branch and the one closing an Issue it links", () => {
		const run = world();
		const task = run.service.newTask({ title: "API整理", links: [ISSUE_URL] });
		run.service.bindTask(task.id, [WORKER]);
		const rev = run.service.task(task.id)!.rev;
		run.invariant.items = [
			issue({
				pull: {
					number: 77,
					url: "https://github.com/acme/app/pull/77",
					state: "open",
					review: "none",
					unresolved: 0,
					checks: "passing",
				},
			}),
		];
		run.invariant.pulls.set(WORKER, {
			number: 42,
			url: PR,
			state: "open",
			review: "none",
			unresolved: 0,
			checks: "pending",
		});
		run.service.observe();
		const linked = run.service.task(task.id)!;
		expect(linked.links).toEqual([
			ISSUE_URL,
			PR,
			"https://github.com/acme/app/pull/77",
		]);
		expect(linked.rev).toBe(rev);
		// Unlinked by the orchestrator: it stays unlinked.
		run.service.unlinkTask(task.id, ["https://github.com/acme/app/pull/77"]);
		run.service.observe();
		expect(run.service.task(task.id)!.links).not.toContain(
			"https://github.com/acme/app/pull/77",
		);
	});

	it("carries each one's title, state, CI and size for its row", () => {
		const run = world();
		const task = run.service.newTask({ title: "API整理", links: [PR] });
		run.invariant.items = [
			{
				item: { repo: "acme/app", number: 42, title: "決済リトライ", url: PR },
				kind: "pr",
				state: "open",
				assignedToMe: true,
				projects: [],
				pull: {
					number: 42,
					url: PR,
					state: "draft",
					review: "none",
					unresolved: 0,
					checks: "failing",
					additions: 120,
					deletions: 8,
				},
			},
		];
		run.service.observe();
		expect(run.service.taskWire(run.service.task(task.id)!).pulls).toEqual([
			{
				url: PR,
				repo: "acme/app",
				number: 42,
				title: "決済リトライ",
				state: "draft",
				checks: "failing",
				additions: 120,
				deletions: 8,
			},
		]);
	});
});

describe("the run queue", () => {
	const ids = (list: readonly number[]) => [...list];

	it("waits the runnable tasks nobody is on in the plan order, which task order moves to the front", () => {
		const run = world();
		for (const title of ["A", "B", "C", "D"]) run.service.newTask({ title });
		expect(ids(run.service.runQueue().queue)).toEqual([1, 2, 3, 4]);
		expect(ids(run.service.orderQueue([3, 1]))).toEqual([3, 1, 2, 4]);
		expect(ids(run.service.runQueue().queue)).toEqual([3, 1, 2, 4]);
		expect(run.service.wire().plan.run).toMatchObject({
			order: [3, 1, 2, 4],
			queue: [3, 1, 2, 4],
			limit: 5,
		});
		// A new task goes last.
		run.service.newTask({ title: "E" });
		expect(run.service.runQueue().order.at(-1)).toBe(5);
	});

	it("runs at most max_running in full and 2 in saving and off: only the head is scheduled, and only it is unowned", () => {
		const run = world();
		for (const title of ["A", "B", "C"]) run.service.newTask({ title });
		expect(ids([...run.service.runQueue().scheduled])).toEqual([1, 2, 3]);
		run.service.setMode("saving");
		expect(run.service.runQueue().limit).toBe(2);
		expect(ids([...run.service.runQueue().scheduled])).toEqual([1, 2]);
		run.service.observe();
		expect(
			run.service
				.needsAction()
				.filter((one) => one.clause === "unowned")
				.map((one) => one.line),
		).toHaveLength(2);
		run.service.setMode("off");
		expect(run.service.runQueue().limit).toBe(2);
		const small = world({ maxRunning: 1 });
		small.service.newTask({ title: "A" });
		small.service.newTask({ title: "B" });
		expect(small.service.runQueue()).toMatchObject({ limit: 1 });
		expect(ids([...small.service.runQueue().scheduled])).toEqual([1]);
	});

	it("gives a slot only to a task an agent of which is at work; idle, it is stalled at once and holds none; a task awaiting an answer takes none", () => {
		const run = world({ maxRunning: 1 });
		const a = run.service.newTask({ title: "A" });
		const b = run.service.newTask({ title: "B" });
		run.service.bindTask(a.id, [WORKER]);
		// At work, it holds the one slot: B waits its turn, and is no problem.
		run.status(WORKER, "working");
		expect(run.service.runQueue()).toMatchObject({ running: [a.id], idle: [] });
		expect(ids([...run.service.runQueue().scheduled])).toEqual([]);
		expect(
			run.service.taskWire(run.service.task(b.id)!).needsAction,
		).toBeUndefined();
		// Its turn ended: no slot, B is scheduled, and A is stalled at once.
		run.status(WORKER, "idle");
		expect(run.service.runQueue()).toMatchObject({ running: [], idle: [a.id] });
		expect(ids([...run.service.runQueue().scheduled])).toEqual([b.id]);
		expect(run.service.taskWire(run.service.task(a.id)!).needsAction).toBe(
			"stalled",
		);
		expect(run.service.wire().plan.run).toMatchObject({
			running: [],
			stalled: [a.id],
			limit: 1,
		});
		// Upkeep is not work: /compact holds no slot.
		run.status(WORKER, "working", true);
		expect(run.service.runQueue().running).toEqual([]);
		// A asks the person: no slot, no stall.
		run.status(WORKER, "idle");
		const one = run.service.raise({
			recommendation: REC,
			taskId: a.id,
			title: "本番DB",
			markdown: BODY,
		});
		expect(run.service.runQueue()).toMatchObject({ running: [], idle: [] });
		expect(ids([...run.service.runQueue().scheduled])).toEqual([b.id]);
		expect(run.service.taskWire(run.service.task(b.id)!).needsAction).toBe(
			"unowned",
		);
		run.service.withdraw(one.id, "要らない");
		// B starts (its turn), and A's agent is told to go on: work A already
		// has is never refused, and counts — over the limit, shown so, and
		// nothing new is scheduled until it is back under.
		run.service.bindTask(b.id, [OTHER]);
		run.status(OTHER, "working");
		run.status(WORKER, "working");
		expect(run.service.runQueue()).toMatchObject({
			running: [a.id, b.id],
			limit: 1,
		});
		const c = run.service.newTask({ title: "C" });
		expect(run.service.runQueue().queue).toEqual([c.id]);
		expect(ids([...run.service.runQueue().scheduled])).toEqual([]);
		run.status(OTHER, "idle");
		run.service.completeTask(b.id, "済み");
		run.status(WORKER, "idle");
		expect(ids([...run.service.runQueue().scheduled])).toEqual([c.id]);
	});

	it("puts the 質問 in the plan order", () => {
		const run = world();
		const a = run.service.newTask({ title: "A" });
		const b = run.service.newTask({ title: "B" });
		run.service.raise({
			recommendation: REC,
			taskId: a.id,
			title: "q1",
			markdown: BODY,
		});
		run.service.raise({
			recommendation: REC,
			taskId: b.id,
			title: "q2",
			markdown: BODY,
		});
		run.service.orderQueue([b.id]);
		expect(run.service.wire().plan.run?.order).toEqual([b.id, a.id]);
	});
});

describe("the plan review's skip", () => {
	it("goes every state_resend while a task is open, and is skipped while nothing changed since the last", async () => {
		const run = world({ timers: true });
		const task = run.service.newTask({ title: "A" });
		run.service.bindTask(task.id, [WORKER]);
		run.status(WORKER, "working");
		run.pass(31 * MIN);
		run.later(0);
		expect(run.of("plan.review")).toHaveLength(1);
		// Nothing moved: the next is not sent.
		run.pass(31 * MIN);
		run.later(0);
		run.pass(31 * MIN);
		run.later(0);
		expect(run.of("plan.review")).toHaveLength(1);
		// The work moved (a task added): the next goes, with the queue.
		run.service.newTask({ title: "B" });
		run.pass(31 * MIN);
		run.later(0);
		const reviews = run.of("plan.review");
		expect(reviews).toHaveLength(2);
		// It says what moved, not the plan: the fork reads that itself.
		expect(reviews[1]!.event).toEqual({
			type: "plan.review",
			open: 2,
			changed: ["task=2 追加"],
		});
		// The person acting is a change too.
		run.pass(31 * MIN);
		run.later(0);
		expect(run.of("plan.review")).toHaveLength(2);
		const q = run.service.raise({
			recommendation: REC,
			taskId: 2,
			title: "q",
			markdown: BODY,
		});
		await run.service.answer(q.id, "はい");
		run.pass(31 * MIN);
		run.later(0);
		expect(run.of("plan.review")).toHaveLength(3);
	});
});

describe("the stall clock: from when a task can move", () => {
	const stalled = (run: ReturnType<typeof world>, id: number) =>
		run.service.taskWire(run.service.task(id)!).needsAction === "stalled";

	it("does not count the wait for an answer: after five hours of it, stalled only a grace after the answer", async () => {
		const run = world();
		const task = run.service.newTask({ title: "移行" });
		run.service.bindTask(task.id, [WORKER]);
		const one = run.service.raise({
			recommendation: REC,
			taskId: task.id,
			title: "本番DB",
			markdown: BODY,
		});
		run.later(5 * H);
		expect(stalled(run, task.id)).toBe(false);
		await run.service.answer(one.id, "はい");
		run.later(1_000);
		expect(stalled(run, task.id)).toBe(false);
		run.later(STALL_GRACE_MS - 5_000);
		expect(stalled(run, task.id)).toBe(false);
		run.later(5_000);
		expect(stalled(run, task.id)).toBe(true);
	});

	it("does not start while the answer is still on its way: held with nobody to take it", async () => {
		const run = world();
		const task = run.service.newTask({ title: "移行" });
		run.service.bindTask(task.id, [WORKER]);
		const one = run.service.raise({
			recommendation: REC,
			taskId: task.id,
			title: "本番DB",
			markdown: BODY,
		});
		run.service.release();
		await run.service.answer(one.id, "はい");
		run.later(STALL_GRACE_MS * 3);
		expect(stalled(run, task.id)).toBe(false);
	});

	it("is no window for a gate met: the task's idle agents are its stall at once, the orchestrator's cue", () => {
		const run = world({ items: [issue()] });
		const task = run.service.newTask({ title: "後続" });
		run.service.bindTask(task.id, [WORKER]);
		run.service.newGate({
			conditions: [{ kind: "issue-closed", item: ISSUE_URL }],
			by: { kind: "party", name: "upstream maintainer" },
			before: [taskRef(task.id)],
		});
		run.later(8 * H);
		expect(run.service.statusOf(run.service.task(task.id)!)).toBe("waiting");
		expect(stalled(run, task.id)).toBe(false);
		run.invariant.items = [issue({ state: "closed" })];
		run.later(1_000);
		expect(run.service.statusOf(run.service.task(task.id)!)).toBe(
			"in_progress",
		);
		expect(stalled(run, task.id)).toBe(true);
	});
});

describe("a gate on a task's own work", () => {
	const PR = "https://github.com/acme/app/pull/42";
	const OTHER_PR = "https://github.com/acme/app/pull/77";
	const gateBefore = (
		run: ReturnType<typeof world>,
		before: number,
		condition: { kind: string; item: string },
		by: Satisfier = { kind: "party", name: "human: review" },
	) =>
		run.service.newGate({
			conditions: [condition as never],
			by,
			before: [taskRef(before)],
		});

	it("is refused: its own PR, its own Issue, its PR's checks, a later task's item, a satisfier that is the task or one after it", () => {
		const run = world();
		const task = run.service.newTask({ title: "API", links: [PR, ISSUE_URL] });
		const later = run.service.newTask({
			title: "リリース",
			after: [taskRef(task.id)],
			links: [OTHER_PR],
		});
		for (const condition of [
			{ kind: "pr-merged", item: PR },
			{ kind: "issue-closed", item: ISSUE_URL },
			{ kind: "checks-passed", item: `${PR}/files` },
			{ kind: "pr-merged", item: OTHER_PR },
		])
			expect(() => gateBefore(run, task.id, condition)).toThrow(
				/would wait on the work it holds: .*Waiting is always on someone else/u,
			);
		expect(() =>
			gateBefore(
				run,
				task.id,
				{ kind: "pr-approved", item: "https://github.com/acme/web/pull/1" },
				{ kind: "task", task: task.id },
			),
		).toThrow(/its satisfier \(--by task=1\) is the task it holds/u);
		expect(() =>
			gateBefore(
				run,
				task.id,
				{ kind: "pr-approved", item: "https://github.com/acme/web/pull/1" },
				{ kind: "task", task: later.id },
			),
		).toThrow(/comes after the task it holds/u);
		expect(run.service.gates()).toEqual([]);
	});

	it("is accepted on someone else's work: another task's PR before it, an outside party, the checks of a PR not its own", () => {
		const run = world();
		const before = run.service.newTask({ title: "上流", links: [OTHER_PR] });
		const task = run.service.newTask({ title: "API", links: [PR] });
		gateBefore(
			run,
			task.id,
			{ kind: "pr-merged", item: OTHER_PR },
			{
				kind: "task",
				task: before.id,
			},
		);
		gateBefore(run, task.id, {
			kind: "checks-passed",
			item: "https://github.com/acme/web/pull/9",
		});
		run.service.newGate({
			conditions: [{ kind: "external", what: "Bob の承認" }],
			by: { kind: "party", name: "human: Bob" },
			before: [taskRef(task.id)],
		});
		expect(run.service.gates()).toHaveLength(3);
		expect(run.service.statusOf(run.service.task(task.id)!)).toBe("waiting");
	});

	it("holds nothing once a later link makes it the task's own: the task is runnable again, and its line says why", () => {
		const run = world();
		const task = run.service.newTask({ title: "API" });
		run.service.bindTask(task.id, [WORKER]);
		gateBefore(run, task.id, { kind: "pr-merged", item: PR });
		expect(run.service.statusOf(run.service.task(task.id)!)).toBe("waiting");
		run.service.linkTask(task.id, [PR]);
		expect(run.service.statusOf(run.service.task(task.id)!)).toBe(
			"in_progress",
		);
		const wire = run.service.taskWire(run.service.task(task.id)!);
		expect(wire.plan.voidGates).toEqual([1]);
		run.later(STALL_GRACE_MS + 1_000);
		expect(
			run.service.needsAction().find((one) => one.clause === "stalled")?.line,
		).toContain("自分の仕事待ちのゲートは無効 (gate=1");
	});
});

describe("lane gates: a task parked where the person put its card", () => {
	const QUIET = [{ project: "acme/7", status: "ほぼ完了" }];
	const PR_URL = "https://github.com/acme/app/pull/9";
	const parkedIssue = (lane = "ほぼ完了") =>
		issue({ projects: [{ project: "acme/7", lane }] });
	const pr: ItemFacts = {
		item: { repo: "acme/app", number: 9, title: "PR", url: PR_URL },
		kind: "pr",
		state: "open",
		assignedToMe: true,
		projects: [],
	};
	const laneGate = (
		run: ReturnType<typeof world>,
		task: number,
		item = ISSUE_URL,
	) =>
		run.service.newGate({
			conditions: [{ kind: "lane-left", item }],
			by: undefined,
			before: [taskRef(task)],
		});

	it("is accepted while the card is in a quiet lane: the person its satisfier, never stalled or asked about", () => {
		const run = world({ items: [parkedIssue(), pr], quietLanes: QUIET });
		const task = run.service.newTask({
			title: "API整理",
			links: [ISSUE_URL, PR_URL],
		});
		const gate = laneGate(run, task.id);
		expect(gate).toMatchObject({
			conditions: [{ kind: "lane-left", item: ISSUE_URL, lane: "ほぼ完了" }],
			by: { kind: "party", name: "human" },
		});
		// The self-held rule's one exception: it names the task's own Issue.
		expect(run.service.plan().selfHeld(gate.id)).toBeUndefined();
		expect(run.service.statusOf(run.service.task(task.id)!)).toBe("waiting");
		expect(run.service.plan().expectAt(gate.id)).toBeUndefined();
		expect(run.service.plan().checkEvery(gate.id)).toBeUndefined();
		run.later(60 * 24 * H);
		expect(run.sent.join("\n")).not.toMatch(/gate\.stalled|gate\.check/u);
		expect(run.service.gates().map((one) => one.id)).toEqual([gate.id]);
	});

	it("is refused for a card in no quiet lane, on no Project, or with no quiet lanes at all", () => {
		const active = world({
			items: [parkedIssue("In Progress")],
			quietLanes: QUIET,
		});
		const one = active.service.newTask({ title: "x", links: [ISSUE_URL] });
		expect(() => laneGate(active, one.id)).toThrow(
			/is not in a quiet lane \(「In Progress」にある.*The person decides the lane, on the board/u,
		);
		const off = world({ items: [pr], quietLanes: QUIET });
		const two = off.service.newTask({ title: "x", links: [PR_URL] });
		expect(() => laneGate(off, two.id, PR_URL)).toThrow(
			/is on no registered Project/u,
		);
		const none = world({ items: [parkedIssue()] });
		const three = none.service.newTask({ title: "x", links: [ISSUE_URL] });
		expect(() => laneGate(none, three.id)).toThrow(/quiet_lanes is empty/u);
		// Nothing was made.
		for (const run of [active, off, none])
			expect(run.service.gates()).toEqual([]);
	});

	it("keeps the self-held rule for everything but lane-left: its satisfier may not be the task", () => {
		const run = world({ items: [parkedIssue()], quietLanes: QUIET });
		const task = run.service.newTask({ title: "x", links: [ISSUE_URL] });
		expect(() =>
			run.service.newGate({
				conditions: [{ kind: "issue-closed", item: ISSUE_URL }],
				by: { kind: "party", name: "human" },
				before: [taskRef(task.id)],
			}),
		).toThrow(/would wait on the work it holds/u);
		expect(() =>
			run.service.newGate({
				conditions: [{ kind: "lane-left", item: ISSUE_URL }],
				by: { kind: "task", task: task.id },
				before: [taskRef(task.id)],
			}),
		).toThrow(/would wait on the work it holds/u);
		expect(() =>
			run.service.newGate({
				conditions: [
					{ kind: "lane-left", item: ISSUE_URL },
					{ kind: "external", what: "Bob" },
				],
				by: { kind: "party", name: "human" },
				before: [taskRef(task.id)],
			}),
		).toThrow(/lane-left: is a lane gate's alone/u);
	});

	it("slips through on a card not read yet, and is met and deleted at once when it is read out of the lanes", () => {
		const run = world({ items: [], quietLanes: QUIET });
		const task = run.service.newTask({ title: "x", links: [ISSUE_URL] });
		const gate = laneGate(run, task.id);
		expect(run.service.statusOf(run.service.task(task.id)!)).toBe("waiting");
		run.invariant.items = [parkedIssue("Todo")];
		run.service.observe();
		expect(run.service.gates().map((one) => one.id)).not.toContain(gate.id);
		expect(run.service.statusOf(run.service.task(task.id)!)).toBe(
			"in_progress",
		);
	});

	it("is met and deleted when the card leaves the lane, and the task's onset names it", () => {
		const run = world({ items: [parkedIssue()], quietLanes: QUIET });
		const task = run.service.newTask({ title: "x", links: [ISSUE_URL] });
		const gate = laneGate(run, task.id);
		run.later(61_000);
		run.sent.length = 0;
		run.invariant.items = [parkedIssue("In Progress")];
		run.service.observe();
		expect(run.service.gates()).toEqual([]);
		expect(run.service.task(task.id)!.history).toMatchObject([
			{
				gate: gate.id,
				how: "lane-left acme/app#123 (ほぼ完了): 「In Progress」にある",
			},
		]);
		run.later(61_000);
		expect(run.sent.join("\n")).toContain(
			"gate=1 #123 が「ほぼ完了」から外れたら が満たされて削除 (lane-left acme/app#123 (ほぼ完了): 「In Progress」にある)",
		);
	});

	it("is not taken off its task by a question, as other gates are", () => {
		const run = world({ items: [parkedIssue()], quietLanes: QUIET });
		const task = run.service.newTask({ title: "x", links: [ISSUE_URL] });
		laneGate(run, task.id);
		const one = run.service.raise({
			recommendation: REC,
			taskId: task.id,
			title: "本番DB",
			markdown: BODY,
		});
		expect(one.gatesReleased ?? []).toEqual([]);
		expect(run.service.gates()).toHaveLength(1);
	});

	it("is the hint's to suggest: a parked task with no gate is nudged with it, never left alone", () => {
		const run = world({ items: [parkedIssue(), pr], quietLanes: QUIET });
		run.service.newTask({ title: "x", links: [ISSUE_URL, PR_URL] });
		run.later(61_000);
		expect(run.sent.join("\n")).toContain(
			"リンクしたカードがすべて静観レーン (ほぼ完了) にある: 人が置いたものなので、task gate new --before 1 --until lane-left:acme/app#123 で静観ゲートを付けて待つ",
		);
		expect(run.service.gates()).toEqual([]);
	});
});

describe("a task's Issues, on rows of their own", () => {
	it("carries each linked Issue with what was read: title, state and why it closed, assignees, its lane", () => {
		const run = world({
			items: [
				issue({
					state: "closed",
					stateReason: "not_planned",
					assignees: ["me", "bob"],
					projects: [{ project: "acme/7", lane: "ほぼ完了" }],
				}),
			],
		});
		const task = run.service.newTask({
			title: "x",
			links: [ISSUE_URL, "https://github.com/acme/app/issues/77"],
		});
		expect(run.service.taskWire(run.service.task(task.id)!).issues).toEqual([
			{
				url: ISSUE_URL,
				repo: "acme/app",
				number: 123,
				title: "API整理",
				state: "closed",
				reason: "not_planned",
				assignees: ["me", "bob"],
				lanes: ["ほぼ完了"],
			},
			// Not read yet: what its link says.
			{
				url: "https://github.com/acme/app/issues/77",
				repo: "acme/app",
				number: 77,
			},
		]);
	});

	it("gives a gate's conditions in full beside the cut words", () => {
		const run = world();
		const task = run.service.newTask({ title: "x" });
		const what = "Bob が ".concat("ステージングで確認して ".repeat(6));
		const gate = run.service.newGate({
			conditions: [{ kind: "external", what }],
			by: { kind: "party", name: "human: Bob" },
			before: [taskRef(task.id)],
		});
		const wire = run.service.gateWire(
			run.service.gates().find((one) => one.id === gate.id)!,
		);
		expect(wire.conditions[0]!.full).toBe(`「${what}」`);
		expect(wire.conditions[0]!.short.length).toBeLessThan(what.length);
	});
});

describe("a task's place in the execution order", () => {
	it("says 実行中, 着手待ち, or 実行予定 N番目 counted from the next to start; none for a task waiting", () => {
		const run = world({ maxRunning: 2 });
		const working = run.service.newTask({ title: "動いている" });
		run.service.bindTask(working.id, [WORKER]);
		run.status(WORKER, "working");
		const ids = ["一", "二", "三"].map(
			(title) => run.service.newTask({ title }).id,
		);
		const asking = run.service.newTask({ title: "聞いている" });
		run.service.raise({
			recommendation: REC,
			taskId: asking.id,
			title: "q",
			markdown: BODY,
		});
		const place = (id: number) =>
			run.service.taskWire(run.service.task(id)!).plan.place;
		expect(place(working.id)).toEqual({ kind: "running" });
		expect(ids.map(place)).toEqual([
			{ kind: "starting" },
			{ kind: "queued", order: 1 },
			{ kind: "queued", order: 2 },
		]);
		// Waiting for the person's answer: no slot, no place.
		expect(place(asking.id)).toBeUndefined();
	});
});
