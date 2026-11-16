import { describe, expect, it } from "vitest";
import { DEFAULT_ORCHESTRATOR } from "../../model/orchestratorSettings.js";
import { TaskStore } from "./taskStore.js";
import type { WaitCondition } from "../../model/waitConditions.js";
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

const BODY =
	"## 決めてほしいこと\nどうするか\n\n## 人に聞く理由\n本番の挙動が変わり、取り消せない";

describe("a task", () => {
	it("is born 待機, goes 処理中 when a bound agent works, and stays so when it stops: then it needs action", () => {
		const run = world({ managed: true });
		const task = run.service.newTask({ title: "ログイン修正" });
		expect(run.service.statusOf(task)).toBe("waiting");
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

	it("is 回答待ち exactly while a question on it is open; the answer makes it 処理中", () => {
		const run = world();
		const task = run.service.newTask({ title: "移行" });
		run.service.setTaskStatus(task.id, "waiting", { note: "待つ" });
		const one = run.service.raise({
			taskId: task.id,
			title: "本番DB",
			markdown: BODY,
			options: ["承認する", "見送る"],
		});
		expect(run.service.statusOf(run.service.task(task.id)!)).toBe("answer");
		expect(run.service.wire().answer.map((t) => t.id)).toEqual([task.id]);
		run.service.answer(one.id, "承認する");
		const now = run.service.task(task.id)!;
		expect(run.service.statusOf(now)).toBe("in_progress");
		expect(now.waitNote).toBeUndefined();
		expect(run.service.escalation(one.id)?.answer).toMatchObject({
			markdown: "承認する",
			option: "承認する",
		});
		// A follow-up is a new escalation, never the old one again.
		expect(() => run.service.answer(one.id, "もう一度")).toThrow(/follow-up/u);
		const two = run.service.raise({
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

	it("never moves on a question by time: a 待機 task's --check-at only wakes the orchestrator", () => {
		const run = world();
		const task = run.service.newTask({ title: "移行" });
		const one = run.service.raise({
			taskId: task.id,
			title: "q",
			markdown: BODY,
		});
		run.later(30 * 24 * 3_600_000);
		expect(run.service.escalation(one.id)?.answer).toBeUndefined();
		expect(run.service.statusOf(run.service.task(task.id)!)).toBe("answer");
	});

	it("done withdraws a question still open on it, and leaves the board's open lanes", () => {
		const run = world();
		const task = run.service.newTask({ title: "移行" });
		const one = run.service.raise({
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
			run.service.raise({ taskId: task.id, title: "q", markdown: BODY }),
		).toThrow(/is done/u);
	});

	it("binds an agent to one open task at a time; resume finds the task's latest", () => {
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

	it("keeps a stopped agent's sessions, and takes a resumed one in its place", () => {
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
	it("an answer goes at once as their own words, not in the template, and counts as read", () => {
		const run = world({ prompt: "TEMPLATE {EVENT}" });
		const task = run.service.newTask({ title: "移行" });
		const one = run.service.raise({
			taskId: task.id,
			title: "本番DB",
			markdown: BODY,
		});
		run.service.answer(one.id, "月曜に");
		expect(run.sent).toEqual(["esc=1 「月曜に」"]);
		expect(run.read).toEqual([[ORCH, one.id]]);
	});

	it("an answer goes while off, as in full", () => {
		const run = world();
		run.service.setMode("off");
		const task = run.service.newTask({ title: "移行" });
		const one = run.service.raise({
			taskId: task.id,
			title: "q",
			markdown: BODY,
		});
		run.service.answer(one.id, "はい");
		expect(run.sent).toEqual(["esc=1 「はい」"]);
	});

	it("to an agent of a task with an open question, from its own composer, are told, and close the question as stale", async () => {
		const run = world({
			cursor: { value: "e39", text: "やっぱり staging だけで" },
		});
		const task = run.service.newTask({ title: "移行" });
		run.service.bindTask(task.id, [WORKER]);
		const one = run.service.raise({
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
		run.service.raise({ taskId: task.id, title: "q", markdown: BODY });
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
		const raise = (taskId: number, title: string) =>
			run.service.raise({ taskId, title, markdown: BODY });
		const one = raise(task.id, "本番も流すか");
		const two = raise(task.id, "いつ流すか");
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
			taskId: first.id,
			title: "a",
			markdown: BODY,
		});
		const now = run.service.raise({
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
		const task = run.service.newTask({ title: "移行" });
		const ids = ["a", "b", "c"].map(
			(title) =>
				run.service.raise({ taskId: task.id, title, markdown: BODY }).id,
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

	it("reads the escalations named in the words", () => {
		expect(
			escalationsNamed("esc=12 と devhub:escalation/7、esc=12 も"),
		).toEqual([12, 7]);
		expect(escalationsNamed("#12 issue=acme/app#3 xesc=4")).toEqual([]);
	});
});

describe("a task that may no longer be needed (task.obsolete)", () => {
	it("is told once when an Issue it links, seen open, closes — at once while off — and tells it to verify and close", () => {
		const run = world({ items: [issue()] });
		const task = run.service.newTask({ title: "API整理", links: [ISSUE_URL] });
		run.service.raise({ taskId: task.id, title: "q", markdown: BODY });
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

	it("is not told for an item closed when it was first read: the triage marks it", () => {
		const run = world({ items: [issue({ state: "closed" })] });
		run.service.newTask({ title: "API整理", links: [ISSUE_URL] });
		run.later(1_000);
		run.later(1_000);
		expect(run.of("task.obsolete")).toEqual([]);
	});
});

describe("待機 with --until: only what it names wakes it", () => {
	const WEB = "https://github.com/acme/app/issues/77";
	const waitFor = (run: ReturnType<typeof world>, until: WaitCondition[]) => {
		const task = run.service.newTask({ title: "依存待ち", links: [ISSUE_URL] });
		run.service.setTaskStatus(task.id, "waiting", { note: "#77 待ち", until });
		return task;
	};
	const changed = (run: ReturnType<typeof world>) =>
		run.of("task.changed").map((entry) => entry.event);

	it("wakes once when an item it names closes — read though the task does not link it — and says which", () => {
		const run = world({
			items: [
				issue(),
				issue({ item: { repo: "acme/app", number: 77, url: WEB } }),
			],
		});
		const task = waitFor(run, [{ kind: "issue-closed", item: WEB }]);
		expect(run.service.taskItemLinks()).toEqual([ISSUE_URL, WEB]);
		run.later(1_000);
		expect(changed(run)).toEqual([]);
		run.invariant.items = [
			issue(),
			issue({
				item: { repo: "acme/app", number: 77, url: WEB },
				state: "closed",
			}),
		];
		run.later(1_000);
		run.later(70_000);
		expect(changed(run)).toEqual([
			{
				type: "task.changed",
				taskId: task.id,
				reasons: ["met"],
				met: "issue-closed acme/app#77",
			},
		]);
		expect(run.sent.join("\n")).toContain(
			`[task.changed] task=${String(task.id)} — met: issue-closed acme/app#77`,
		);
		const wire = run.service.taskWire(run.service.task(task.id)!);
		expect(wire.until).toEqual([
			{
				words: "issue-closed acme/app#77",
				short: "#77 が閉じたら",
				condition: { kind: "issue-closed", item: WEB },
				met: true,
			},
		]);
		// Met: no longer read for it.
		expect(run.service.taskItemLinks()).toEqual([ISSUE_URL]);
	});

	it("is not woken by what else its links do, nor is a time-only wait; a plain wait still is", () => {
		const run = world({ items: [issue()] });
		const conditioned = waitFor(run, [
			{ kind: "pr-merged", item: "https://github.com/acme/app/pull/9" },
		]);
		const timed = run.service.newTask({
			title: "日付待ち",
			links: [ISSUE_URL],
		});
		run.service.setTaskStatus(timed.id, "waiting", {
			note: "11/20",
			checkAt: run.clock.now + 86_400_000,
		});
		const plain = run.service.newTask({
			title: "ただ待つ",
			links: [ISSUE_URL],
		});
		run.service.setTaskStatus(plain.id, "waiting", { note: "何か" });
		run.later(1_000);
		run.invariant.items = [
			issue({ projects: [{ project: "acme/7", lane: "Done" }] }),
		];
		run.later(1_000);
		expect(
			changed(run).map((one) => one.type === "task.changed" && one.taskId),
		).toEqual([plain.id]);
		expect(conditioned.id).not.toBe(timed.id);
	});

	it("reads a pull request's review and checks, and a reopened Issue", () => {
		const PR = "https://github.com/acme/app/pull/9";
		const pr = (patch: Partial<NonNullable<ItemFacts["pull"]>>): ItemFacts =>
			issue({
				item: { repo: "acme/app", number: 9, url: PR },
				kind: "pr",
				pull: {
					number: 9,
					url: PR,
					state: "open",
					review: "review_required",
					unresolved: 0,
					checks: "pending",
					...patch,
				},
			});
		const run = world({ items: [pr({})] });
		const approved = waitFor(run, [{ kind: "pr-approved", item: PR }]);
		const passed = waitFor(run, [{ kind: "checks-passed", item: PR }]);
		run.later(1_000);
		run.invariant.items = [pr({ review: "approved" })];
		run.later(1_000);
		expect(
			changed(run).map((one) => one.type === "task.changed" && one.met),
		).toEqual(["pr-approved acme/app#9"]);
		run.invariant.items = [pr({ review: "approved", checks: "passing" })];
		run.later(1_000);
		expect(run.service.task(passed.id)?.wakeMet?.condition).toBe(
			"checks-passed acme/app#9",
		);
		expect(run.service.task(approved.id)?.wakeMet?.condition).toBe(
			"pr-approved acme/app#9",
		);
	});

	it("says it once when the item it names is the one task.obsolete says closed", () => {
		const run = world({ items: [issue()] });
		const task = run.service.newTask({ title: "API整理", links: [ISSUE_URL] });
		run.service.setTaskStatus(task.id, "waiting", {
			note: "#123 待ち",
			until: [{ kind: "issue-closed", item: ISSUE_URL }],
		});
		run.later(1_000);
		run.invariant.items = [issue({ state: "closed" })];
		run.later(1_000);
		expect(run.of("task.obsolete")).toHaveLength(1);
		expect(changed(run)).toEqual([]);
		expect(run.service.task(task.id)?.wakeMet?.condition).toBe(
			"issue-closed acme/app#123",
		);
	});

	it("still lets the person's words through: a direct instruction to its agent goes at once", async () => {
		const run = world({ cursor: { value: "e1", text: "もう待たなくていい" } });
		const task = waitFor(run, [{ kind: "issue-closed", item: WEB }]);
		run.service.bindTask(task.id, [WORKER]);
		run.sent.length = 0;
		run.service.personSent(WORKER);
		run.status(WORKER, "working");
		await tick();
		expect(run.sent[0]).toMatch(
			/に人が直接送ったメッセージ:\nもう待たなくていい/u,
		);
	});

	it("keeps what was met across a restart: it is not said again", () => {
		const store = TaskStore.inMemory();
		const first = world({ store, items: [issue({ state: "closed" })] });
		const task = first.service.newTask({ title: "t" });
		first.service.setTaskStatus(task.id, "waiting", {
			until: [{ kind: "issue-closed", item: ISSUE_URL }],
		});
		first.later(1_000);
		expect(first.of("task.changed")).toHaveLength(1);
		first.service.dispose();
		const again = world({ store, items: [issue({ state: "closed" })] });
		again.later(1_000);
		expect(again.of("task.changed")).toEqual([]);
		expect(again.service.task(task.id)?.wakeMet).toBeDefined();
	});

	it("holds a met condition while off and delivers it on turning on; saving sends it with the batch", () => {
		for (const mode of ["off", "saving"] as const) {
			const run = world({ items: [issue()] });
			const task = waitFor(run, [{ kind: "issue-closed", item: ISSUE_URL }]);
			run.later(1_000);
			run.service.setMode(mode);
			run.sent.length = 0;
			run.invariant.items = [issue({ state: "closed" })];
			run.later(1_000);
			run.later(60 * 60_000);
			const said = () => run.sent.join("\n").includes("met: issue-closed");
			// task.obsolete names the closing (it links #123): the met line is that one.
			expect(run.service.task(task.id)?.wakeMet).toBeDefined();
			expect(said()).toBe(false);
		}
		const run = world({
			items: [issue({ item: { repo: "acme/app", number: 77, url: WEB } })],
		});
		const task = waitFor(run, [{ kind: "issue-closed", item: WEB }]);
		run.later(1_000);
		run.service.setMode("off");
		run.sent.length = 0;
		run.invariant.items = [
			issue({
				item: { repo: "acme/app", number: 77, url: WEB },
				state: "closed",
			}),
		];
		run.later(1_000);
		expect(run.sent).toEqual([]);
		expect(
			run.service.events.held().some((one) => one.type === "task.changed"),
		).toBe(true);
		run.service.setMode("full");
		expect(run.sent.join("\n")).toContain(
			`task=${String(task.id)} — met: issue-closed acme/app#77`,
		);
	});
});

describe("待機 with --until cmd:", () => {
	const cmd = (command: string, everyMs = 60_000): WaitCondition => ({
		kind: "cmd",
		command,
		everyMs,
	});

	it("runs every interval on its agent's machine, again on a failure, and wakes once on exit 0", async () => {
		const run = world({ timers: true });
		const task = run.service.newTask({ title: "deploy 待ち" });
		run.service.setTaskStatus(task.id, "waiting", {
			note: "deploy",
			until: [cmd("curl -fsS https://x/health")],
		});
		expect(run.service.commandsRunning).toBe(1);
		expect(run.commands).toEqual([]);
		run.pass(60_000);
		expect(run.commands.map((one) => one.command)).toEqual([
			"curl -fsS https://x/health",
		]);
		run.commands[0]!.settle(7);
		await tick();
		run.pass(60_000);
		expect(run.commands).toHaveLength(2);
		run.commands[1]!.settle(0);
		await tick();
		expect(run.service.task(task.id)?.wakeMet?.condition).toBe(
			"cmd 'curl -fsS https://x/health' every=1m",
		);
		run.later(1_000);
		expect(
			run
				.of("task.changed")
				.map((entry) => entry.event.type === "task.changed" && entry.event.met),
		).toEqual(["cmd 'curl -fsS https://x/health' every=1m"]);
		expect(run.service.commandsRunning).toBe(0);
		run.pass(10 * 60_000);
		expect(run.commands).toHaveLength(2);
	});

	it("is stopped — its run killed, its timer gone — when the task is done or its wait changes, and on dispose", async () => {
		const run = world({ timers: true });
		const done = run.service.newTask({ title: "a" });
		const moved = run.service.newTask({ title: "b" });
		const kept = run.service.newTask({ title: "c" });
		for (const id of [done.id, moved.id, kept.id])
			run.service.setTaskStatus(id, "waiting", {
				until: [cmd(`check ${String(id)}`)],
			});
		expect(run.service.commandsRunning).toBe(3);
		run.pass(60_000);
		expect(run.commands).toHaveLength(3);
		run.service.completeTask(done.id, "済み");
		run.service.setTaskStatus(moved.id, "in_progress", {});
		run.service.observe();
		expect(run.commands.map((one) => one.cancelled)).toEqual([
			true,
			true,
			false,
		]);
		expect(run.service.commandsRunning).toBe(1);
		run.service.dispose();
		expect(run.commands[2]!.cancelled).toBe(true);
		expect(run.service.commandsRunning).toBe(0);
		expect(run.pending.filter((one) => one.live).length).toBe(0);
	});
});

describe("待機 with a time to look again", () => {
	it("says task.changed due once when --check-at passes", () => {
		const run = world();
		const task = run.service.newTask({ title: "移行" });
		run.service.setTaskStatus(task.id, "waiting", {
			note: "15:00 に",
			checkAt: run.clock.now + 60_000,
		});
		run.later(59_000);
		expect(run.of("task.changed")).toEqual([]);
		run.later(2_000);
		run.later(60_000);
		expect(run.of("task.changed").map((entry) => entry.fate)).toEqual([
			"delivered",
		]);
		expect(run.sent.join("\n")).toContain("[task.changed] task=1 — due");
	});

	it("is left for 処理中 when a bound agent goes working, not on a maintenance turn", () => {
		const run = world();
		const task = run.service.newTask({ title: "移行" });
		run.service.bindTask(task.id, [WORKER]);
		run.status(WORKER, "working", true);
		expect(run.service.task(task.id)!.status).toBe("waiting");
		run.status(WORKER, "idle");
		run.status(WORKER, "working");
		expect(run.service.task(task.id)!.status).toBe("in_progress");
	});
});

describe("the invariant", () => {
	it("asks for a task for an item of mine no task links, and is settled by one", () => {
		const run = world({ items: [issue()] });
		run.later(61_000);
		expect(run.sent.join("\n")).toContain(
			"[needs_action] issue=acme/app#123 — no_task",
		);
		run.sent.length = 0;
		const task = run.service.newTask({ title: "API整理", links: [ISSUE_URL] });
		run.service.setTaskStatus(task.id, "waiting", { note: "後で" });
		run.later(61_000);
		expect(run.sent.join("\n")).not.toContain("acme/app#123");
	});

	it("asks for a task for a managed agent on none, and shows it on its row", () => {
		const run = world({ managed: true });
		expect(run.service.wire().agentStates[WORKER]).toEqual({
			needsAction: "no_task",
		});
		const task = run.service.newTask({ title: "A", status: "in_progress" });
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

	it("reads a task's whole state in one status call", () => {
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
			tasks: [{ id: task.id, status: "waiting" }],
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

describe("the orchestrator's skill, once per context", () => {
	it("invokes event_prompt's skill on the first batch after init and after a compaction, and points to it in between", () => {
		const { service, sent, later, agents } = world({
			prompt: "/make-progress {EVENT}",
			context: "s1:0",
		});
		const orchestrator = agents.find((one) => one.id === ORCH) as {
			contextKey?: string;
		};
		// init went in full at assign: what follows is in the same context.
		service.events.dispatch({ type: "custom.a", text: "a" });
		later(61_000);
		expect(sent.at(-1)).toMatch(/^\(DevHub: \/make-progress /u);
		expect(sent.at(-1)).toContain("[custom.a] — a");
		orchestrator.contextKey = "s1:1";
		service.events.dispatch({ type: "custom.b", text: "b" });
		later(61_000);
		expect(sent.at(-1)).toBe("/make-progress [custom.b] — b");
	});
});
