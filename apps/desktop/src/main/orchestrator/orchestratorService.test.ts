import { describe, expect, it } from "vitest";
import { DEFAULT_ORCHESTRATOR } from "../../model/orchestratorSettings.js";
import { TaskStore } from "./taskStore.js";
import { taskRef } from "../../model/plan.js";
import type { InvariantAgent, ItemFacts } from "./invariant.js";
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
	const clock = { now: 1_000_000 };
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
		expect(run.service.taskWire(task).needsAction).toBe("no_agent");
		run.service.bindTask(task.id, [WORKER]);
		run.status(WORKER, "working");
		expect(run.service.statusOf(run.service.task(task.id)!)).toBe(
			"in_progress",
		);
		expect(run.service.wire().inProgress.map((one) => one.id)).toEqual([
			task.id,
		]);
		run.status(WORKER, "idle");
		expect(run.service.taskWire(run.service.task(task.id)!).needsAction).toBe(
			"idle",
		);
		// Past the pickup wait for the init the orchestrator was sent.
		run.later(61_000);
		expect(run.sent.join("\n")).toContain(
			"[needs_action] task=1「ログイン修正」 ws=w — idle",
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

describe("a task that may no longer be needed (task.obsolete)", () => {
	it("is told once when an Issue it links, seen open, closes — at once while off — and tells it to verify and close", async () => {
		const run = world({ items: [issue()] });
		const task = run.service.newTask({ title: "API整理", links: [ISSUE_URL] });
		run.service.raise({
			recommendation: REC,
			taskId: task.id,
			title: "q",
			markdown: BODY,
		});
		run.service.setMode("off");
		run.later(1_000);
		run.sent.length = 0;
		expect(run.of("task.obsolete")).toEqual([]);
		run.invariant.items = [issue({ state: "closed" })];
		run.later(1_000);
		run.later(1_000);
		expect(run.of("task.obsolete").map((entry) => entry.event)).toEqual([
			{
				type: "task.obsolete",
				task: { id: task.id, title: "API整理" },
				reasons: [{ kind: "issue_closed", ref: "acme/app#123" }],
				allDone: true,
				escalations: [{ id: 1, title: "q" }],
			},
		]);
		expect(run.sent).toHaveLength(1);
		expect(run.sent[0]).toMatch(
			/^\[task\.obsolete\] task=1「API整理」 — もう要らないかもしれません: Issue acme\/app#123 がクローズされた \(リンクしたものはすべて閉じた\)。/u,
		);
		expect(run.sent[0]).toContain('devhub --tell task done 1 --note "<結果>"');
		expect(run.sent[0]).toContain("escalation withdraw <ID>");
		expect(run.sent[0]).toContain("task edit 1 --memo");
	});

	it("is told once, with the next batch, for an item closed already when it was first read: the may-be-stale mark as one event", async () => {
		const run = world({ items: [issue({ state: "closed" })] });
		const task = run.service.newTask({ title: "API整理", links: [ISSUE_URL] });
		run.later(1_000);
		run.later(1_000);
		run.later(60_000);
		const told = run.of("task.obsolete");
		expect(told).toHaveLength(1);
		expect(told[0]!.event).toMatchObject({
			type: "task.obsolete",
			task: { id: task.id },
			reasons: [{ kind: "issue_closed", ref: "acme/app#123" }],
			allDone: true,
			firstRead: true,
		});
		expect(told[0]!.fate).toBe("delivered");
		// The mark stays on the board; it is not told again.
		run.later(60_000);
		expect(run.of("task.obsolete")).toHaveLength(1);
		expect(
			run.service.wire().inProgress.find((one) => one.id === task.id)
				?.mayBeStale,
		).toBeDefined();
	});

	it("is not told again after a restart, but a reopen and a close again is new", async () => {
		// The tasks file, in memory: what one launch writes, the next reads.
		const disk = new Map<string, string>();
		const io = {
			exists: (path: string) => disk.has(path),
			read: (path: string) => disk.get(path)!,
			write: (path: string, text: string) => {
				disk.set(path, text);
			},
			moveAside: () => undefined,
		};
		const first = world({
			items: [issue({ state: "closed" })],
			store: TaskStore.load("/u", io).store,
		});
		const task = first.service.newTask({
			title: "API整理",
			links: [ISSUE_URL],
		});
		first.later(1_000);
		first.later(60_000);
		expect(first.of("task.obsolete")).toHaveLength(1);
		expect(first.store.obsoleteTold).toEqual({
			[String(task.id)]: [`${ISSUE_URL} closed`],
		});
		// A restart on the same file (read back as written): the
		// orchestrator kept the task.
		const again = world({
			items: [issue({ state: "closed" })],
			store: TaskStore.load("/u", io).store,
		});
		again.later(1_000);
		again.later(60_000);
		expect(again.of("task.obsolete")).toEqual([]);
		// Reopened, then closed again: a new closing, said.
		again.invariant.items = [issue()];
		again.later(60_000);
		expect(again.store.obsoleteTold).toEqual({});
		again.invariant.items = [issue({ state: "closed" })];
		again.later(60_000);
		again.later(60_000);
		const told = again.of("task.obsolete");
		expect(told).toHaveLength(1);
		expect(told[0]!.event).not.toHaveProperty("firstRead");
		// Done: forgotten from the file.
		again.service.completeTask(task.id, "完了");
		again.later(1_000);
		expect(again.store.obsoleteTold).toEqual({});
	});

	it("tells a first-read closed item with the next batch while off, not alone at once", async () => {
		const run = world({ items: [issue({ state: "closed" })] });
		run.service.setMode("off");
		run.sent.length = 0;
		run.service.newTask({ title: "API整理", links: [ISSUE_URL] });
		run.later(1_000);
		expect(run.sent.join("\n")).not.toContain("[task.obsolete]");
		expect(run.of("task.obsolete")[0]!.fate).toBe("pending");
		run.service.setMode("full");
		expect(run.sent.join("\n")).toContain("[task.obsolete]");
	});
});

const H = 3_600_000;

describe("the plan: waiting is derived, a gate names its satisfier", () => {
	it("makes a task after another wait until it is done, then says it is runnable, once", async () => {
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
		const runnable = run.of("task.runnable");
		expect(runnable).toHaveLength(1);
		expect(runnable[0]!.event).toMatchObject({
			task: { id: ui.id },
			via: ["task=1 完了"],
		});
		run.later(61_000);
		expect(run.sent.join("\n")).toContain("[task.runnable] task=2「UI」");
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

	it("meets an item gate when DevHub reads its state, and frees what waits on it", async () => {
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
		expect(
			run.service.gates().find((one) => one.id === gate.id)?.satisfied?.how,
		).toBe("issue-closed acme/app#123");
		expect(run.service.statusOf(run.service.task(task.id)!)).toBe(
			"in_progress",
		);
		expect(run.of("task.runnable")[0]!.event).toMatchObject({
			via: ["gate=1 met (issue-closed acme/app#123)"],
		});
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

describe("the plan's nudges: unplaced, behind, stalled roots, scope conflicts", () => {
	it("nudges an unplaced task, on its edge, and not once it has a deadline", async () => {
		const run = world();
		const task = run.service.newTask({ title: "A" });
		run.later(61_000);
		expect(run.sent.join("\n")).toContain(
			"[needs_action] task=1「A」 — unplaced: 期限がなく",
		);
		expect(run.service.taskWire(task).plan.unplaced).toBe(true);
		run.sent.length = 0;
		run.service.setDeadline(task.id, run.clock.now + 48 * H);
		expect(
			run.service.taskWire(run.service.task(task.id)!).plan.unplaced,
		).toBeUndefined();
		// A task before it is placed by the deadline after it.
		const before = run.service.newTask({ title: "前段", before: ["t1"] });
		expect(run.service.taskWire(before).plan.latestFinish?.from).toBe(task.id);
		expect(run.service.needsAction().map((one) => one.clause)).not.toContain(
			"unplaced",
		);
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
		expect(run.service.needsAction().map((one) => one.clause)).not.toContain(
			"behind",
		);
		run.pass(1_100);
		expect(run.service.needsAction().map((one) => one.clause)).toContain(
			"behind",
		);
		expect(run.service.taskWire(run.service.task(goal.id)!).plan.risk).toBe(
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
		expect(run.service.needsAction().map((one) => one.clause)).toContain(
			"overdue",
		);
		// "Yes" moves the deadline, as recommended.
		await run.service.answer(asked!.id, "延ばす");
		const moved = run.service.task(goal.id)!.deadline!;
		expect(moved.at).toBeGreaterThan(run.clock.now);
		expect(moved.setAt).toBe(run.clock.now);
		expect(run.service.needsAction().map((one) => one.clause)).not.toContain(
			"overdue",
		);
	});

	it("nudges the deepest stalled node a chain waits on, never the waiters", async () => {
		const run = world();
		const root = run.service.newTask({
			title: "root",
			deadline: run.clock.now + 100 * H,
		});
		void root;
		run.service.newTask({ title: "mid", after: ["t1"] });
		run.service.newTask({ title: "top", after: ["t2"] });
		run.later(3 * H);
		const stalled = run.service
			.needsAction()
			.filter((one) => one.clause === "stalled");
		expect(stalled.map((one) => one.line)).toEqual([
			expect.stringMatching(
				/^task=1「root」 — stalled: task=2,task=3 がこれを待っている/u,
			),
		]);
		for (const id of [2, 3])
			expect(
				run.service.taskWire(run.service.task(id)!).needsAction,
			).toBeUndefined();
	});

	it("flags tasks that may run at once on the same paths, until an edge orders them", async () => {
		const run = world();
		run.service.newTask({
			title: "A",
			scope: ["apps/desktop/src/main/orchestrator/"],
		});
		run.service.newTask({
			title: "B",
			scope: ["apps/desktop/src/main/orchestrator/events.ts"],
		});
		expect(
			run.service
				.needsAction()
				.filter((one) => one.clause === "scope_conflict"),
		).toHaveLength(1);
		run.service.addEdges([{ from: "t1", to: "t2" }]);
		expect(
			run.service
				.needsAction()
				.filter((one) => one.clause === "scope_conflict"),
		).toHaveLength(0);
	});

	it("turns a reported merge conflict into an integration task owned by an agent, the open side after it", async () => {
		const run = world();
		const a = run.service.newTask({ title: "A", scope: ["src/x.ts"] });
		const b = run.service.newTask({
			title: "B",
			scope: ["src/x.ts"],
			after: ["t1"],
		});
		run.service.completeTask(a.id, "merged");
		run.service.bindTask(b.id, [WORKER]);
		const made = run.service.integrate({ a: a.id, b: b.id, scopes: [] });
		expect(made).toMatchObject({
			integrates: [a.id, b.id],
			owner: WORKER,
			scope: ["src/x.ts"],
		});
		expect(made.agents.map((one) => one.agentId)).toEqual([WORKER]);
		expect(run.service.statusOf(run.service.task(b.id)!)).toBe("waiting");
		expect(
			run.service
				.taskWire(run.service.task(made.id)!)
				.plan.after.map((one) => one.ref),
		).toEqual(["t1"]);
		expect(run.of("task.integration")[0]!.event).toMatchObject({
			task: { id: made.id },
			owner: { id: WORKER },
		});
	});
});

describe("escalations: yes in any order", () => {
	it("withdraws a yes whose task moved since it was asked, says so at once, and carries nothing out", async () => {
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
		run.service.editTask(task.id, { title: "移行 (範囲変更)" });
		await run.service.answer(one.id, "はい");
		expect(run.service.escalation(one.id)?.withdrawn?.stale).toEqual([
			"task=1 が変わった (rev 1 → 2)",
		]);
		expect(run.service.task(task.id)!.deadline).toBeUndefined();
		expect(run.sent.join("\n")).toContain(
			"esc=1 に人が「はい」と答えましたが、聞いたときから前提が変わっていたので実行せず DevHub が取り下げました",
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
			"[needs_action] issue=acme/app#123 — no_task",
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
			needsAction: "no_task",
		});
		const task = run.service.newTask({ title: "A" });
		run.service.bindTask(task.id, [WORKER]);
		expect(run.service.wire().agentStates[WORKER]).toEqual({
			task: { id: task.id, title: "A", status: "in_progress" },
			needsAction: "idle",
		});
		expect(run.service.status({ agentId: WORKER })).toMatchObject({
			subject: "agent",
			task: { id: task.id },
			needsAction: { clause: "idle" },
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
		expect(sent.at(-1)).toBe("/make-progress [custom.a] — a");
		// init went in full at assign: what follows is in the same context.
		service.setMode("saving");
		service.events.dispatch({ type: "custom.b", text: "b" });
		later(200_000);
		expect(sent.at(-1)).toMatch(/^\(DevHub: \/make-progress /u);
		expect(sent.at(-1)).toContain("[custom.b] — b");
		orchestrator.contextKey = "s1:1";
		service.events.dispatch({ type: "custom.c", text: "c" });
		later(200_000);
		expect(sent.at(-1)).toBe("/make-progress [custom.c] — c");
	});
});
