import type { LinkedBacklog } from "./githubItems.js";
import { DecisionLog } from "./decisions.js";
import { ANSWER_SPREAD, withoutStanding } from "./events.js";
import { describe, expect, it } from "vitest";
import {
	DEFAULT_AUTO_OFF,
	DEFAULT_ORCHESTRATOR,
	type OrchestratorConfig,
} from "../../model/orchestratorSettings.js";
import { TaskStore } from "./taskStore.js";
import type { ProjectLane } from "../../model/orchestratorSettings.js";

/** What a lane move is asked to move to. */

/** A bare lane name, as acme/7's (the board these tests' items are on). */
const onAcme = (lane: string | ProjectLane): ProjectLane =>
	typeof lane === "string" ? { project: "acme/7", status: lane } : lane;
import { taskRef } from "../../model/plan.js";
import type { QueuedStart } from "../../model/tasks.js";
import type { GateCondition } from "../../model/gateConditions.js";
import type { InvariantAgent, ItemFacts, PullFacts } from "./invariant.js";
import { DEFAULT_DEADLINE_MS, tasksFromJson } from "../../model/tasks.js";
import {
	escalationState,
	isOpen,
	isPending,
	latestAgentOf,
} from "../../model/escalations.js";
import {
	ADMIT_GRACE_MS,
	DIRECT_DONE,
	DIRECT_ENTER,
	DIRECT_LEAVE,
	OrchestratorService,
	SWEEP_INTERVAL_MS,
	escalationWire,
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
		worker?: { status: string; maintenance?: boolean; sending?: boolean };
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
		/** Whether the gate rule applies; absent: only when items or lanes are given. */
		gateRule?: boolean;
		/** The on-demand read of one card (`readCards`); absent: none. */
		readCard?: (url: string) => Promise<unknown>;
		/** `[orchestrator.github] blocked_lanes`; a bare name is acme/7's; absent: none. */
		blockingLanes?: (string | ProjectLane)[];
		/** `[orchestrator.github] quiet_lanes`; absent: none. */
		quietLanes?: OrchestratorConfig["github"]["quiet_lanes"];
		/** Carries out a queued start (`startQueued`); absent: none. */
		startQueued?: (task: number, start: QueuedStart) => Promise<string>;
		/** `[orchestrator] events`; absent: every type. */
		events?: string[];
		/** Fork handlers (`fork_deliveries` on); absent: the router takes every delivery. */
		forks?: ConstructorParameters<typeof OrchestratorService>[0]["forks"];
		/** Told each agent whose background work DevHub stops. */
		stopBackground?: (agentId: string) => void;
		/** `[orchestrator.purposes]`; absent: none. */
		purposes?: OrchestratorConfig["purposes"];
		/** The decision log; absent: none. */
		decisions?: DecisionLog;
		/** The `quick_text` pre-step (`relatedEscalations`); absent: none. */
		related?: (
			candidates: readonly { id: number }[],
		) => Promise<readonly number[] | undefined>;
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
	/** Each message with who it went to. */
	const to: { agent: string; text: string }[] = [];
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
		/** Linked items the GitHub source has not read (`backlog`). */
		unread: undefined as LinkedBacklog | undefined,
		/** The cards read on demand (`onDemandItems`). */
		cards: [] as ItemFacts[],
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
			events: options.events ?? ["*"],
			...(options.forks === undefined ? {} : { fork_deliveries: true }),
			event_prompt: options.prompt ?? "{EVENT}",
			auto_off: options.autoOff ?? { ...DEFAULT_AUTO_OFF, enabled: false },
			...(options.purposes === undefined ? {} : { purposes: options.purposes }),
			...(options.maxRunning === undefined
				? {}
				: { max_running: options.maxRunning }),
			github: {
				...DEFAULT_ORCHESTRATOR.github,
				quiet_lanes: options.quietLanes ?? [],
				blocked_lanes: (options.blockingLanes ?? []).map(onAcme),
			},
		}),
		gateRule: () =>
			options.gateRule ??
			(options.items !== undefined ||
				options.blockingLanes !== undefined ||
				options.quietLanes !== undefined),
		startProblem: () => undefined,
		...(options.readCard === undefined ? {} : { readCard: options.readCard }),
		...(options.forks === undefined ? {} : { forks: options.forks }),
		deliver: (agent, text) => {
			to.push({ agent, text });
			sent.push(withoutStanding(text));
		},
		...(options.decisions === undefined
			? {}
			: { decisions: options.decisions }),
		...(options.related === undefined
			? {}
			: {
					relatedEscalations: (_answer, candidates) =>
						options.related!(candidates),
				}),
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
			...(invariant.unread === undefined ? {} : { unread: invariant.unread }),
			items: invariant.items,
			cards: invariant.cards,
			agents: agents.map(
				(agent): InvariantAgent => ({
					id: agent.id,
					name: agent.name,
					ws: agent.workspaceLabel,
					workspaceId: agent.workspaceId,
					managed: invariant.managed.has(agent.id),
					status: agent.status,
					stopping: agent.stopping,
					...(agent.sending === true ? { sending: true } : {}),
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
		...(options.stopBackground === undefined
			? {}
			: { stopBackground: options.stopBackground }),
		...(options.startQueued === undefined
			? {}
			: { startQueued: options.startQueued }),
		// On, as the tests below were written; a launch starts off.
		mode: "full",
	});
	if (options.strictContact !== true) {
		const raise = service.raise.bind(service);
		service.raise = (request, raiseOptions) => {
			const latest = latestAgentOf(store.task(request.taskId)?.agents ?? []);
			return raise(
				{
					...request,
					...(request.agentId === undefined && latest !== undefined
						? { agentId: latest }
						: {}),
				},
				raiseOptions,
			);
		};
	}
	// The items are read from the first reading after the test's own setup:
	// an item of the population no task covers gets a task made for it
	// (`#adoptItems`), and the tests make theirs first.
	invariant.items = undefined;
	service.assign(ORCH);
	service.observe();
	invariant.items = options.items as ItemFacts[] | undefined;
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
		to,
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

/** acme/app#9, an Issue read as assigned to someone else (carol): a fair wait. */
const ISSUE_9_ELSEWHERE: ItemFacts = {
	item: {
		repo: "acme/app",
		number: 9,
		title: "upstream",
		url: "https://github.com/acme/app/issues/9",
	},
	kind: "issue",
	state: "open",
	assignedToMe: false,
	assignees: ["carol"],
	projects: [],
};

/** What "yes" does: a recommendation that touches nothing else. */
const REC = { text: "推奨どおりに進める", reversible: true } as const;

const BODY =
	"## 決めてほしいこと\nどうするか\n\n## マスターに聞く理由\n本番の挙動が変わり、取り消せない";

describe("a task", () => {
	it("is born runnable (処理中) with nothing before it, and needs action while no agent is at work on it", async () => {
		const run = world({ managed: true });
		const task = run.service.newTask({ title: "ログイン修正" });
		expect(run.service.statusOf(task)).toBe("in_progress");
		expect(run.service.taskWire(task).needsAction).toBe("not_blocked");
		run.service.bindTask(task.id, [WORKER]);
		run.status(WORKER, "working");
		expect(run.service.statusOf(run.service.task(task.id)!)).toBe(
			"in_progress",
		);
		expect(run.service.wire().inProgress.map((one) => one.id)).toEqual([
			task.id,
		]);
		run.status(WORKER, "idle");
		// Its agent stopped: 放置 at once — there is no grace.
		expect(run.service.taskWire(run.service.task(task.id)!).needsAction).toBe(
			"not_blocked",
		);
		// Past the pickup wait for the init the orchestrator was sent.
		run.later(61_000);
		expect(run.sent.join("\n")).toContain(
			"[task.needs_handling[not_blocked]] task=1「ログイン修正」 ws=w — 担当 (agent=a1b2c3d4:idle) が止まった",
		);
		// Said to the router itself: 確認中 while it has it (no 停滞 flag).
		const wire = run.service.taskWire(run.service.task(task.id)!);
		expect(wire.plan.risk).toBeUndefined();
		expect(wire.plan.place).toEqual({ kind: "checking" });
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
		// The answer just given is still with a handler (確認中 outranks
		// 回答待ち): the status and the list follow that one state.
		const state = run.service.taskStates().get(task.id);
		expect(state?.kind).toBe("checking");
		expect(run.service.statusOf(run.service.task(task.id)!)).toBe(
			"in_progress",
		);
		expect(run.service.wire().answer).toEqual([]);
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

	it("task done is a completion report: the task stays open until the person answers 完了 (or yes), which closes it with nothing merged by DevHub", async () => {
		const run = world();
		const task = run.service.newTask({ title: "移行" });
		run.service.bindTask(task.id, [WORKER]);
		const other = run.service.raise({
			recommendation: REC,
			taskId: task.id,
			title: "別の質問",
			markdown: BODY,
		});
		const report = run.service.reportDone(task.id, "直した");
		expect(report).toMatchObject({ rule: "task-done", review: true });
		expect(report.question.markdown).toContain("直した");
		// One escalation per task: it waits behind the open question.
		expect(run.service.escalation(other.id)?.withdrawn).toBeUndefined();
		expect(escalationState(report)).toBe("waiting");
		expect(report.after).toEqual([other.id]);
		expect(run.service.wire().done).toEqual([]);
		// Asked twice: the one report.
		expect(run.service.reportDone(task.id, "again").id).toBe(report.id);
		await run.service.answer(other.id, "はい");
		expect(isOpen(run.service.escalation(report.id)!)).toBe(true);
		await run.service.answer(report.id, "はい");
		expect(run.service.wire().done.map((t) => t.id)).toEqual([task.id]);
	});

	it("a completion report is refused while a linked pull request is open: the agent merges first", () => {
		const run = world();
		const task = run.service.newTask({ title: "移行" });
		run.service.linkTask(task.id, ["https://github.com/acme/app/pull/9"]);
		expect(() => run.service.reportDone(task.id, "直した")).toThrow(
			/完了報告にできない/u,
		);
	});

	it("a completion report answered in words is turned down: the words go to its agent as typed, and the task stays open", async () => {
		const run = world();
		const task = run.service.newTask({ title: "移行" });
		run.service.bindTask(task.id, [WORKER]);
		const report = run.service.reportDone(task.id, "直した");
		await run.service.answer(report.id, "テストが足りない");
		expect(run.service.wire().done).toEqual([]);
		expect(
			run.to.some(
				(one) => one.agent === WORKER && one.text.includes("テストが足りない"),
			),
		).toBe(true);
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

	it("a done task leaves the store for the decision log once nothing open comes after it", () => {
		const decisions = DecisionLog.inMemory();
		const run = world({ decisions });
		const first = run.service.newTask({ title: "土台" });
		const second = run.service.newTask({ title: "上物" });
		run.service.addEdges([{ from: taskRef(first.id), to: taskRef(second.id) }]);
		run.service.completeTask(first.id, "済み");
		// An open task comes after it: held, its finish what freed the next.
		expect(run.service.tasks().map((one) => one.id)).toEqual([
			first.id,
			second.id,
		]);
		expect(run.service.plan().taskState(second.id)).toBe("runnable");
		run.service.completeTask(second.id, "済み");
		// Both done, nothing open after them: both in the log, whole.
		expect(run.service.tasks()).toEqual([]);
		expect(run.store.file.edges).toEqual([]);
		expect(
			decisions
				.search({ limit: 50 })
				.filter((one) => one.kind === "task.closed")
				.map((one) => one.closedTask?.id),
		).toEqual([second.id, first.id]);
		// Still read by id (task show), and still done: nothing reopens it.
		expect(run.service.task(first.id)?.done?.note).toBe("済み");
		expect(() => run.service.completeTask(first.id, "again")).toThrow(
			/is done/u,
		);
		// An edge into a done task let go of holds nothing.
		const third = run.service.newTask({ title: "次" });
		run.service.addEdges([{ from: taskRef(first.id), to: taskRef(third.id) }]);
		expect(run.service.plan().taskState(third.id)).toBe("runnable");
		// The board's history reads the log, bounded.
		expect(run.service.wire().done.map((one) => one.id)).toEqual([
			second.id,
			first.id,
		]);
		expect(run.service.tasksWithClosed().map((one) => one.id)).toEqual([
			first.id,
			second.id,
			third.id,
		]);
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
		// Full sends the task's state line at once too; the answer is whole.
		expect(
			run.sent.filter((one) => !one.includes("[task.needs_handling")),
		).toEqual([`esc=1 「月曜に」\n${ANSWER_SPREAD}`]);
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
		expect(
			run.sent.filter((one) => !one.includes("[task.needs_handling")),
		).toEqual([
			`esc=1 「月曜に」\nこの質問を出したときに task=1 の前から外したゲート: gate=1 「Bob の承認」 (計画から外した。戻すなら task gate new --before 1 --until "external:'Bob の承認'")。答えを踏まえてまだ要るゲートだけ付け直す。\n${ANSWER_SPREAD}`,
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
			`esc=1 「はい」\n推奨どおりに進める (前提は変わっていない): 推奨どおりに進める\n${ANSWER_SPREAD}`,
		]);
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
		expect(run.service.isDirect(WORKER)).toBe(true);
	});
});

describe("the person's corrections, learned as rules in the decision log", () => {
	it("keeps a reversal of an answer DevHub gave for them, when they name it to the orchestrator", async () => {
		const decisions = DecisionLog.inMemory();
		const run = world({
			decisions,
			conversation: [{ since: "e1", text: "esc=1 は違う。期限は金曜にして" }],
		});
		const task = run.service.newTask({ title: "移行" });
		const one = run.service.raise({
			recommendation: { ...REC, reversible: true },
			taskId: task.id,
			title: "期限を月曜にする",
			markdown: BODY,
			byDevhub: true,
		});
		await run.service.answerFor(one.id, "はい", {
			agentId: "handler-1",
			reason: "前の答えから",
		});
		run.service.personSent(ORCH);
		run.status(ORCH, "working");
		await tick();
		const learned = decisions.search({ kind: "person.correction", limit: 5 });
		expect(learned).toHaveLength(1);
		expect(learned[0]).toMatchObject({ task: task.id, escalation: one.id });
		expect(learned[0]!.text).toMatch(
			/マスターによる訂正: esc=1「期限を月曜にする」に DevHub \(handler-1\) がマスターの代わりに[\s\S]*違った理由 \(マスターの言葉\): esc=1 は違う。期限は金曜にして[\s\S]*次からの規則/u,
		);
	});

	it("rule-based escalations ask the orchestrator to act; the person sees them only as a sign it has not", async () => {
		const run = world();
		const task = run.service.newTask({ title: "移行" });
		run.service.bindTask(task.id, [WORKER]);
		await run.service.handedOver(WORKER, false);
		const ruled = run.service
			.escalations()
			.find((one) => one.rule !== undefined)!;
		expect(ruled.question.markdown).toContain(
			"## リーダーが決めて実行すること",
		);
		expect(ruled.question.markdown).toContain(
			"リーダーがまだ対応していないという合図",
		);
		expect(ruled.question.markdown).not.toContain("マスターに聞く理由");
	});
});

describe("direct mode: the person talking to an agent the orchestrator manages", () => {
	const ruled = (run: ReturnType<typeof world>) =>
		run.service.escalations().filter((one) => one.byDevhub === true);

	it("writing to a task's agent starts direct mode: one escalation, the notice before their words, never an event", async () => {
		const run = world({ cursor: { value: "e2", text: "テストも足して" } });
		const task = run.service.newTask({ title: "移行" });
		run.service.bindTask(task.id, [WORKER, OTHER]);
		expect(run.service.wire().agentStates[WORKER]?.orchestrated).toBe(true);
		expect(run.service.personSent(WORKER)).toBe(DIRECT_ENTER);
		for (let i = 0; i < 3; i++) {
			// Already on: nothing more goes before their words.
			if (i > 0) expect(run.service.personSent(WORKER)).toBeUndefined();
			run.status(WORKER, "working");
			await tick();
			run.status(WORKER, "idle");
		}
		// Returned for the composer, not sent on its own.
		expect(run.to.filter((one) => one.agent === WORKER)).toEqual([]);
		expect(ruled(run)).toHaveLength(1);
		expect(ruled(run)[0]).toMatchObject({
			taskId: task.id,
			rule: `direct-mode agent=${WORKER}`,
			agentId: WORKER,
		});
		expect(run.service.isDirect(WORKER)).toBe(true);
		expect(run.service.wire().agentStates[WORKER]?.direct).toBe(true);
		expect(run.service.isDirect(OTHER)).toBe(false);
		// The escalation exempts not_blocked: the task is 回答待ち.
		expect(run.service.statusOf(run.service.task(task.id)!)).toBe("answer");
	});

	it("switched on from the banner, tells the agent; only the person ends it — the switch off withdraws its escalation, an answer switches it off", async () => {
		const run = world();
		const task = run.service.newTask({ title: "移行" });
		run.service.bindTask(task.id, [WORKER]);
		run.service.setDirect(WORKER, true);
		expect(run.to.filter((one) => one.agent === WORKER)).toEqual([
			{ agent: WORKER, text: DIRECT_ENTER },
		]);
		const held = ruled(run)[0]!;
		await expect(
			run.service.answerFor(held.id, DIRECT_DONE, {
				agentId: ORCH,
				reason: "済んだはず",
			}),
		).rejects.toThrow(/only the person ends it/u);
		expect(() => run.service.withdraw(held.id, undefined)).toThrow(
			/only the person ends it/u,
		);
		run.to.length = 0;
		run.service.setDirect(WORKER, false);
		await tick();
		expect(run.service.isDirect(WORKER)).toBe(false);
		expect(run.service.escalation(held.id)?.withdrawn).toBeDefined();
		expect(run.to.filter((one) => one.agent === WORKER)).toEqual([
			{ agent: WORKER, text: DIRECT_LEAVE },
		]);
		// The orchestrator is told it ended, to catch up.
		expect(run.of("human.answered").map((one) => one.event)).toMatchObject([
			{ escalationId: held.id, answers: [{ option: DIRECT_DONE }] },
		]);
		// Answered on the board instead: the same end.
		run.service.setDirect(WORKER, true);
		const again = ruled(run).find((one) => one.answer === undefined)!;
		run.to.length = 0;
		await run.service.answer(again.id, "はい");
		expect(run.service.isDirect(WORKER)).toBe(false);
		expect(run.to.some((one) => one.text === DIRECT_LEAVE)).toBe(true);
		expect(run.to.filter((one) => one.agent === WORKER)).toHaveLength(1);
	});

	it("holds back DevHub's messages to the agent and the events about its task while on", async () => {
		const run = world();
		const task = run.service.newTask({ title: "移行" });
		run.service.bindTask(task.id, [WORKER]);
		run.service.setDirect(WORKER, true);
		// One escalation per task: none beside the direct conversation.
		expect(() =>
			run.service.raise({
				recommendation: REC,
				taskId: task.id,
				title: "q",
				markdown: BODY,
				agentId: WORKER,
			}),
		).toThrow(/talking with its agent directly/u);
		run.to.length = 0;
		run.later(60 * 60_000);
		run.service.observe();
		expect(run.to.filter((one) => one.agent === WORKER)).toEqual([]);
		expect(run.of("task.needs_handling")).toEqual([]);
		// Off: messages reach it again.
		run.service.setDirect(WORKER, false);
		expect(run.to.filter((one) => one.agent === WORKER)).toEqual([
			{ agent: WORKER, text: DIRECT_LEAVE },
		]);
	});

	it("withdraws the task's open questions when switched on, and starts nothing for an agent neither managed nor bound, nor for the orchestrator", async () => {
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
		expect(run.service.escalation(one.id)?.withdrawn?.note).toMatch(
			/superseded by esc=/u,
		);
		// It takes its place: the one pending on the task.
		expect(
			run.service
				.escalations()
				.filter((e) => e.taskId === task.id && isPending(e))
				.map((e) => e.rule?.startsWith("direct-mode ")),
		).toEqual([true]);
		expect(run.service.isDirect(WORKER)).toBe(true);
		// Managed on no task: nothing to hold, the words just go.
		const loose = world();
		await loose.service.handedOver(WORKER, true);
		expect(loose.service.personSent(WORKER)).toBeUndefined();
		expect(loose.service.isDirect(WORKER)).toBe(false);
		const quiet = world();
		expect(quiet.service.personSent(OTHER)).toBeUndefined();
		quiet.status(OTHER, "working");
		expect(quiet.service.personSent(ORCH)).toBeUndefined();
		await tick();
		expect(ruled(quiet)).toEqual([]);
		expect(quiet.service.wire().agentStates[OTHER]).toBeUndefined();
	});

	it("raises one when the person takes an agent back, on its task: catch up, adjust the plan, close", async () => {
		const run = world();
		const task = run.service.newTask({ title: "移行" });
		run.service.bindTask(task.id, [WORKER]);
		await run.service.handedOver(WORKER, false);
		expect(ruled(run)).toMatchObject([
			{ taskId: task.id, rule: `unmanage agent=${WORKER}`, agentId: WORKER },
		]);
		expect(ruled(run)[0]!.recommendation?.text).toContain(
			"済んだらこのエスカレーションを閉じてください",
		);
		await run.service.handedOver(WORKER, false);
		expect(ruled(run)).toHaveLength(1);
	});
});

const H = 3_600_000;
const MIN = 60_000;

describe("task done with a link still open", () => {
	it("is refused, naming the open link, until it closes or is unlinked", () => {
		const run = world({ items: [issue()] });
		const task = run.service.newTask({ title: "API整理", links: [ISSUE_URL] });
		run.later(1_000);
		expect(() => run.service.completeTask(task.id, "PR を出した")).toThrow(
			/完了にできない.*Issue acme\/app#123 が開いている.*task unlink/u,
		);
		expect(run.service.task(task.id)?.done).toBeUndefined();
		run.invariant.items = [issue({ state: "closed" })];
		run.later(1_000);
		expect(run.service.completeTask(task.id, "済み").done).toBeDefined();
	});

	it("is refused for a link not read yet, and allowed once it is unlinked", () => {
		const run = world({ items: [] });
		const url = "https://github.com/acme/app/pull/9";
		const task = run.service.newTask({ title: "やめる", links: [url] });
		run.later(1_000);
		expect(() => run.service.completeTask(task.id, "重複")).toThrow(
			/pull\/9 は状態がまだ読めていない/u,
		);
		run.service.unlinkTask(task.id, [url]);
		expect(run.service.completeTask(task.id, "重複").done).toBeDefined();
	});
});

describe("a task whose links all closed (task.needs_handling: links_closed)", () => {
	it("says which closed at its onset, once — never re-sent — and stops once an open Issue is linked", () => {
		const run = world({ items: [issue()], timers: true });
		const task = run.service.newTask({ title: "API整理", links: [ISSUE_URL] });
		run.later(1_000);
		run.sent.length = 0;
		run.invariant.items = [issue({ state: "closed" })];
		run.later(1_000);
		run.pass(60_000);
		run.later(0);
		run.pass(60_000);
		run.later(0);
		const onset = run.sent.find((one) => one.includes("links_closed]]"))!;
		expect(onset).toMatch(
			/^\[task\.needs_handling\[links_closed\]\] task=1「API整理」 — Issue acme\/app#123 はクローズ済み: このタスクがリンクしたものがこれですべて閉じた。/u,
		);
		expect(onset).toContain(`task done ${String(task.id)} --note`);
		expect(onset).toContain("Issue に起票して");
		expect(onset).toContain(
			"解決: 完了するか、開いた Issue / PR がリンクされる",
		);
		// Not again on a clock.
		run.sent.length = 0;
		run.pass(30 * 60_000 + 1_000);
		run.later(1_000);
		expect(run.sent.filter((one) => one.includes("links_closed]]"))).toEqual(
			[],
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
		expect(run.sent.some((one) => one.includes("links_closed]]"))).toBe(false);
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
		expect(run.sent.join("\n").split("[task.needs_handling[")).toHaveLength(2);
	});
});

describe("the plan: waiting is derived, a gate names its satisfier", () => {
	it("makes a task after another wait until it is done, then says what freed it as task.idle's onset", async () => {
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
		// Its turn came: the onset of task.idle says what freed it.
		run.later(61_000);
		expect(run.sent.join("\n")).toContain(
			"[task.needs_handling[not_blocked]] task=2「UI」 — 前に置いたものがすべて満たされて実行できるようになった (task=1 完了)。",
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
			kind: "changed" as const,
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
		const run = world({
			gateRule: false,
			items: [issue({ assignedToMe: false, assignees: ["carol"] })],
		});
		const task = run.service.newTask({ title: "後続" });
		const gate = run.service.newGate({
			conditions: [{ kind: "changed", item: ISSUE_URL }],
			by: { kind: "party", name: "upstream maintainer" },
			before: [taskRef(task.id)],
		});
		expect(run.service.statusOf(run.service.task(task.id)!)).toBe("waiting");
		expect(run.service.taskItemLinks()).toContain(ISSUE_URL);
		run.invariant.items = [
			issue({ state: "closed", assignedToMe: false, assignees: ["carol"] }),
		];
		run.service.observe();
		// Gone from the plan: its task has nothing before it.
		expect(run.service.gates().map((one) => one.id)).not.toContain(gate.id);
		expect(run.service.plan().preds(taskRef(task.id))).toEqual([]);
		expect(run.service.statusOf(run.service.task(task.id)!)).toBe(
			"in_progress",
		);
		// Its record, on the task.
		expect(run.service.task(task.id)!.history).toMatchObject([
			{
				gate: gate.id,
				how: "changed acme/app#123 https://github.com/acme/app/issues/123: Issue #123: 状態 open→closed",
			},
		]);
		// The onset names the gate and what met it.
		run.later(61_000);
		expect(run.sent.join("\n")).toContain(
			"gate=1 #123 が変わったら が満たされて削除 (changed acme/app#123 https://github.com/acme/app/issues/123: Issue #123: 状態 open→closed)",
		);
		// Passing it again: it is gone, and the refusal says so.
		expect(() => run.service.passGate(gate.id, undefined)).toThrow(
			/gate=1 was met \(changed acme\/app#123 https:\/\/github\.com\/acme\/app\/issues\/123: Issue #123: 状態 open→closed\) and deleted/u,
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
		const task = run.service.newTask({
			title: "Bob の返事の後",
			deadline: run.clock.now + 60 * 24 * H,
		});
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
		// Made by the service itself (a request): placed by the default deadline.
		expect(run.service.taskWire(task).plan.unplaced).toBeUndefined();
		expect(task.deadline?.at).toBe(run.clock.now + DEFAULT_DEADLINE_MS);
		run.service.setDeadline(task.id, run.clock.now + 48 * H);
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

	it("never makes an unplaced task from the person's request: it gets the default deadline (#45)", async () => {
		const run = world();
		const made = run.service.request("ログインを直して\n詳しくは…");
		expect(made.deadline?.at).toBe(run.clock.now + DEFAULT_DEADLINE_MS);
		expect(run.service.taskWire(made).plan.unplaced).toBeUndefined();
		// One placed by a task after it keeps no deadline of its own.
		const before = run.service.newTask({
			title: "前段",
			before: [taskRef(made.id)],
		});
		expect(before.deadline).toBeUndefined();
		expect(run.service.taskWire(before).plan.latestFinish?.from).toBe(made.id);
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
		const run = world({ gateRule: false, items: [ISSUE_9_ELSEWHERE] });
		run.service.newTask({ title: "top", deadline: run.clock.now + 100 * H });
		run.service.newTask({ title: "mid", before: ["t1"] });
		run.service.newGate({
			conditions: [
				{ kind: "changed", item: "https://github.com/acme/app/issues/9" },
			],
			by: { kind: "party", name: "upstream maintainer" },
			before: ["t2"],
			expectMs: H,
		});
		run.later(2 * H);
		run.later(61_000);
		// A reason of each task it holds, the gate named and moved — not the
		// waiters' work.
		const lines = run.service
			.needsAction()
			.filter((one) => one.clause.includes("gate_overdue"))
			.map((one) => one.line);
		expect(lines).toHaveLength(2);
		for (const line of lines)
			expect(line).toMatch(
				/gate_overdue gate=1: このゲート \(#9 が変わったら; 満たすのは upstream maintainer\) が予定を過ぎても満たされていない \(past its expected time\)。待っている側ではなくここを動かす。.*解決: /u,
			);
		expect(run.sent.join("\n")).toContain("gate_overdue]] task=");
	});

	it("asks a gate DevHub cannot check at its slot (gate.check), records an answer and re-arms it; past its expected time still by gate.check, never gate_overdue", async () => {
		const run = world({ gateRule: false, items: [ISSUE_9_ELSEWHERE] });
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
		expect(run.sent.join("\n")).not.toContain("gate_overdue");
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
		// Past its expected time: still asked by gate.check, on its slots.
		run.sent.length = 0;
		run.later(2 * H);
		run.later(61_000);
		const told = run.sent.join("\n");
		expect(told).toContain("[gate.check]");
		expect(told).not.toContain("gate_overdue");
		expect(wire().stalled).toBe(true);
		// Only a gate DevHub cannot check takes it, and only an armed one.
		const mechanical = run.service.newGate({
			conditions: [
				{ kind: "changed", item: "https://github.com/acme/app/issues/9" },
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
	it("never withdraws a question itself when its task moves: it stays open, and a yes on the moved premise is not carried out", async () => {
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
		run.service.editTask(task.id, { title: "移行 (範囲変更)" });
		run.later(61_000);
		run.later(3_600_000);
		// Open, on the 質問 tab, for as long as nobody closes it.
		expect(run.service.escalation(one.id)?.withdrawn).toBeUndefined();
		expect(run.service.wire().answer.map((one) => one.id)).toEqual([task.id]);
		expect(run.sent.join("\n")).not.toContain("escalation.withdrawn");
		await run.service.answer(one.id, "はい");
		expect(run.service.task(task.id)!.deadline).toEqual(task.deadline);
		expect(run.sent.join("\n")).toContain(
			"esc=1 「はい」\n前提が変わっていた (task=1 が変わった (rev 1 → 2)): 何も実行していない。",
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
		expect(run.service.task(task.id)!.deadline).toEqual(task.deadline);
		const told = run.sent.join("\n");
		expect(told).toContain(
			"esc=1 「はい」\n前提が変わっていた (branch fix/login の先頭を読めない): 何も実行していない。マスターの答えは聞いたときの状態に対するもの。",
		);
		expect(told).not.toContain("escalation_withdrawn");
		expect(run.of("human.answered")).toHaveLength(1);
		// Not a withdrawal DevHub made before the answer: nothing stale to say.
		expect(run.service.needsAction().map((one) => one.clause)).not.toContain(
			"escalation_stale",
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
	it("makes a task for an item of mine no task's cards cover, once: its title, the item linked; never item.unowned", () => {
		const run = world({ items: [] });
		run.invariant.items = [issue()];
		run.later(61_000);
		expect(run.sent.join("\n")).not.toContain("item.unowned");
		const made = run.service.tasks().filter((one) => one.done === undefined);
		expect(made.map((one) => [one.title, one.links])).toEqual([
			["API整理", [ISSUE_URL]],
		]);
		run.later(61_000);
		run.later(61_000);
		expect(run.service.tasks()).toHaveLength(1);
	});

	it("does not make a task for an item a task's lane set already covers (a pull request under its Issue)", () => {
		const PR = "https://github.com/acme/app/pull/5";
		const run = world({ items: [] });
		run.service.newTask({ title: "API整理", links: [ISSUE_URL] });
		run.invariant.items = [
			issue({ related: [PR] }),
			{
				item: { repo: "acme/app", number: 5, title: "fix", url: PR },
				kind: "pr",
				state: "open",
				assignedToMe: true,
				projects: [{ project: "acme/7", lane: "Todo" }],
			},
		];
		run.later(61_000);
		expect(run.service.tasks()).toHaveLength(1);
	});

	it("does not make a task for a pull request of mine under an Issue: only roots start a task", () => {
		const PR = "https://github.com/acme/app/pull/5";
		const run = world({ items: [] });
		run.invariant.items = [
			issue({ assignedToMe: false, assignees: ["carol"], related: [PR] }),
			{
				item: { repo: "acme/app", number: 5, title: "fix", url: PR },
				kind: "pr",
				state: "open",
				assignedToMe: true,
				projects: [{ project: "acme/7", lane: "Todo" }],
				related: [ISSUE_URL],
			},
		];
		run.later(61_000);
		expect(run.service.tasks()).toHaveLength(0);
	});

	it("keeps the task when its item is unassigned later: waiting (担当が他のマスター), never nudged by not_blocked", () => {
		const run = world({ items: [] });
		run.invariant.items = [issue()];
		run.later(61_000);
		const [task] = run.service.tasks();
		run.invariant.items = [
			issue({ assignedToMe: false, assignees: ["carol"] }),
		];
		run.sent.length = 0;
		run.later(61_000);
		run.later(61_000);
		expect(run.service.tasks().map((one) => one.id)).toEqual([task!.id]);
		const wire = run.service.taskWire(run.service.task(task!.id)!);
		expect(wire.cardsHold).toBe("担当が他の人");
		expect(wire.issues?.[0]?.cardClass).toBe("not_mine");
		expect(
			run.service
				.needsAction()
				.filter((one) => one.key === `task ${String(task!.id)}`)
				.map((one) => one.line)
				.join("\n"),
		).not.toContain("not_blocked");
	});

	it.each(["full", "saving"] as const)(
		"climbs the same ladder in %s: the onset, one retry, then the rule's escalation",
		(mode) => {
			const PR = "https://github.com/acme/app/pull/42";
			const run = world();
			run.service.setMode(mode);
			run.service.newTask({ title: "API整理", links: [PR] });
			run.invariant.items = [
				{
					item: { repo: "acme/app", number: 42, title: "決済", url: PR },
					kind: "pr",
					state: "open",
					assignedToMe: true,
					projects: [],
					pull: {
						number: 42,
						url: PR,
						state: "open",
						review: "none",
						unresolved: 0,
						checks: "failing",
						additions: 1,
						deletions: 1,
					},
				},
			];
			run.later(61_000);
			const said = () =>
				run.sent.filter((text) => text.includes("ci_failing")).length;
			expect(said()).toBe(1);
			// The router's turn ends with nothing moved: the same retry in
			// every mode on, then the rule's escalation, then nothing.
			run.status(ORCH, "working");
			run.status(ORCH, "idle");
			run.later(0);
			expect(said()).toBe(2);
			run.status(ORCH, "working");
			run.status(ORCH, "idle");
			run.later(0);
			expect(said()).toBe(2);
			expect(
				run.service.escalations().filter((one) => one.byDevhub === true),
			).toHaveLength(1);
		},
	);

	it("asks for a task for a managed agent on none, and shows it on its row", async () => {
		const run = world({ managed: true });
		expect(run.service.wire().agentStates[WORKER]).toEqual({
			needsAction: "untasked",
		});
		const task = run.service.newTask({ title: "A" });
		run.service.bindTask(task.id, [WORKER]);
		run.service.observe();
		expect(run.service.wire().agentStates[WORKER]).toEqual({
			task: { id: task.id, title: "A", status: "in_progress" },
			needsAction: "not_blocked",
			orchestrated: true,
		});
		expect(run.service.status({ agentId: WORKER })).toMatchObject({
			subject: "agent",
			task: { id: task.id },
			needsAction: { clause: "not_blocked" },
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
			`マスターがエージェント agent=a1b2c3d4 (agent a1, ws=w, branch=fix/login) をあなたの管理下に移しました。devhub:agent/${WORKER}`,
		);
		expect(run.sent[0]).toContain("状態: idle。");
		expect(run.sent[0]).toContain(
			"マスターからの最後の依頼:「ログインの 500 を直して」",
		);
		expect(run.sent[0]).toContain("どのタスクにも紐づいていません");
		expect(run.sent[0]).toContain("task new");
		expect(run.of("human.manage_agent")[0]?.fate).toBe("delivered");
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
		expect(run.of("human.manage_agent")).toEqual([]);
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
		expect(run.of("human.manage_agent").at(-1)).toMatchObject({
			fate: "delivered",
		});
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
		// Words: a handler's (a recommended "yes" goes to the agent directly).
		await run.service.answer(one.id, "進めて");
		const answered = run.of("human.answered").at(-1)!.event;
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
				cardClass: "workable",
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

	it("runs at most max_running in full and 2 in saving and off: only the head is scheduled, and the rest are unowned too, told to hold a start", () => {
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
				.filter((one) => one.clause === "not_blocked")
				.map((one) => one.line),
		).toHaveLength(3);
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
		// At work, it holds the one slot: B waits its turn — and is said, since
		// nobody moves it by waiting (a start held for it quiets it).
		run.status(WORKER, "working");
		expect(run.service.runQueue()).toMatchObject({ running: [a.id], idle: [] });
		expect(ids([...run.service.runQueue().scheduled])).toEqual([]);
		expect(run.service.taskWire(run.service.task(b.id)!).needsAction).toBe(
			"not_blocked",
		);
		// Its turn ended: no slot, B is scheduled, and A is stalled at once.
		run.status(WORKER, "idle");
		expect(run.service.runQueue()).toMatchObject({ running: [], idle: [a.id] });
		expect(ids([...run.service.runQueue().scheduled])).toEqual([b.id]);
		expect(run.service.taskWire(run.service.task(a.id)!).needsAction).toBe(
			"not_blocked",
		);
		expect(run.service.wire().plan.run).toMatchObject({
			running: [],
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
			"not_blocked",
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
	it("lists each open gate with its age and condition, and asks whether it is still the right wait", () => {
		const run = world({ timers: true });
		const task = run.service.newTask({ title: "A" });
		run.service.newGate({
			conditions: [{ kind: "external", what: "Bob の返事" }],
			by: { kind: "party", name: "Bob" },
			before: [taskRef(task.id)],
		});
		run.pass(31 * MIN);
		run.later(0);
		const [review] = run.of("timer.review_plan");
		expect(review!.event).toMatchObject({
			gates: [
				{ id: 1, age: "30分", words: "「Bob の返事」, by Bob, task=1 の前" },
			],
		});
		expect(run.sent.join("\n")).toMatch(
			/開いているゲート: gate=1 \(30分前から; 「Bob の返事」, by Bob, task=1 の前\)。\*\*ゲートごとに、満たされたかではなく、まだ待つのが正しいかを問う\*\*/u,
		);
	});

	it("goes every state_resend while a task is open, and is skipped while nothing changed since the last", async () => {
		const run = world({ timers: true });
		const task = run.service.newTask({ title: "A" });
		run.service.bindTask(task.id, [WORKER]);
		run.status(WORKER, "working");
		run.pass(31 * MIN);
		run.later(0);
		expect(run.of("timer.review_plan")).toHaveLength(1);
		// Nothing moved: the next is not sent.
		run.pass(31 * MIN);
		run.later(0);
		run.pass(31 * MIN);
		run.later(0);
		expect(run.of("timer.review_plan")).toHaveLength(1);
		// The work moved (a task added): the next goes, with the queue.
		run.service.newTask({ title: "B" });
		run.pass(31 * MIN);
		run.later(0);
		const reviews = run.of("timer.review_plan");
		expect(reviews).toHaveLength(2);
		// It says what moved, not the plan: the fork reads that itself.
		expect(reviews[1]!.event).toEqual({
			type: "timer.review_plan",
			open: 2,
			changed: ["task=2 追加"],
		});
		// The person acting is a change too.
		run.pass(31 * MIN);
		run.later(0);
		expect(run.of("timer.review_plan")).toHaveLength(2);
		const q = run.service.raise({
			recommendation: REC,
			taskId: 2,
			title: "q",
			markdown: BODY,
		});
		await run.service.answer(q.id, "はい");
		run.pass(31 * MIN);
		run.later(0);
		expect(run.of("timer.review_plan")).toHaveLength(3);
	});
});

describe("no 放置: enqueued the instant processing ends", () => {
	const stalled = (run: ReturnType<typeof world>, id: number) =>
		run.service.taskWire(run.service.task(id)!).needsAction === "not_blocked";

	it("does not count the wait for an answer, and has no grace after it: delivered and nothing moving, it is 放置 at once", async () => {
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
		expect(run.service.taskStates().get(task.id)?.kind).toBe("answer");
		await run.service.answer(one.id, "はい");
		// The router has the answer (確認中); its turn ends with nothing
		// moved: the task is said again.
		expect(run.service.taskStates().get(task.id)?.kind).toBe("checking");
		run.status(ORCH, "working");
		run.later(1_000);
		run.status(ORCH, "idle");
		run.later(1_000);
		expect(stalled(run, task.id)).toBe(true);
	});

	it("enqueues its line exactly once on entering 放置, the slots and agents in it, and never again on a clock", () => {
		const run = world();
		const task = run.service.newTask({ title: "A" });
		run.service.bindTask(task.id, [WORKER]);
		run.status(WORKER, "working");
		run.later(1_000);
		run.status(WORKER, "idle");
		for (let i = 0; i < 5; i++) run.later(1_000);
		run.later(61_000);
		const said = () =>
			run.sent
				.join("\n")
				.split("[task.needs_handling[not_blocked]] task=1「A」").length - 1;
		expect(said()).toBe(1);
		expect(run.sent.join("\n")).toMatch(
			/担当 \(agent=a1b2c3d4:idle\) が止まった。実行枠 実行中 0\/5/u,
		);
		// Said to the router: 確認中, never a state of its own.
		expect(run.service.taskStates().get(task.id)).toBeDefined();
		run.later(31 * 60_000);
		expect(said()).toBe(1);
	});

	it("is 確認待ち, not 放置, while the answer waits in the event queue — for as long as it waits", async () => {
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
		await run.service.answer(one.id, "月曜に");
		run.later(3 * H);
		expect(stalled(run, task.id)).toBe(false);
		expect(run.service.taskStates().get(task.id)).toEqual({
			kind: "pending",
			order: 1,
		});
	});

	it("is no window for a gate met: the task's idle agents are its stall at once, the orchestrator's cue", () => {
		const run = world({
			gateRule: false,
			items: [issue({ assignedToMe: false, assignees: ["carol"] })],
		});
		const task = run.service.newTask({ title: "後続" });
		run.service.bindTask(task.id, [WORKER]);
		run.service.newGate({
			conditions: [{ kind: "changed", item: ISSUE_URL }],
			by: { kind: "party", name: "upstream maintainer" },
			before: [taskRef(task.id)],
		});
		run.later(8 * H);
		expect(run.service.statusOf(run.service.task(task.id)!)).toBe("waiting");
		expect(stalled(run, task.id)).toBe(false);
		run.invariant.items = [
			issue({ state: "closed", assignedToMe: false, assignees: ["carol"] }),
		];
		run.later(1_000);
		expect(run.service.statusOf(run.service.task(task.id)!)).toBe(
			"in_progress",
		);
		expect(stalled(run, task.id)).toBe(true);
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
				cardClass: "closed",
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
	it("says each task's state by the one function: 処理中, 放置 or 確認待ち N for one nobody moves, 回答待ち", () => {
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
		expect(place(working.id)).toEqual({ kind: "processing" });
		// Nobody on them: 確認待ち at once, their line queued in the same step.
		for (const one of ids.map(place)) expect(one?.kind).toBe("pending");
		// Waiting for the person's answer: no slot.
		expect(place(asking.id)).toEqual({ kind: "answer" });
	});
});

describe("a start queued for a slot", () => {
	const START = (prompt: string): QueuedStart => ({
		at: 1,
		verb: "agent-new",
		command: {
			verb: "agent-new",
			workspace: "w",
			profile: "claude",
			presentation: "gui",
			managed: true,
			task: 2,
			prompt,
		},
		caller: { agentId: ORCH, machine: "local" },
		profile: "claude",
		prompt,
	});
	/** One slot, held by task 1's agent at work; task 2 and 3 runnable. */
	const full = (started: [number, QueuedStart][], store?: TaskStore) => {
		const run = world({
			maxRunning: 1,
			...(store === undefined ? {} : { store }),
			startQueued: (task, start) => {
				started.push([task, start]);
				return Promise.resolve("Agent a1 is starting");
			},
		});
		if (store === undefined) {
			const one = run.service.newTask({ title: "動いている" });
			run.service.bindTask(one.id, [WORKER]);
			run.service.newTask({ title: "次" });
			run.service.newTask({ title: "その次" });
		}
		run.status(WORKER, "working");
		return run;
	};
	// The service waits on promises only, never on a timer: one turn of the
	// event loop lets them all through, without a 0 ms timer's millisecond.
	const settle = () => new Promise((resolve) => setImmediate(resolve));

	it("is held while the slots are full: the task is 処理待ち N, numbered among the queued starts, and never 放置", () => {
		const started: [number, QueuedStart][] = [];
		const run = full(started);
		run.service.queueStart(3, START("その次をやる"));
		run.service.queueStart(2, START("次をやる"));
		const place = (id: number) =>
			run.service.taskWire(run.service.task(id)!).plan.place;
		// In the plan order, not the order they were asked in.
		expect(place(2)).toEqual({ kind: "queued", order: 1 });
		expect(place(3)).toEqual({ kind: "queued", order: 2 });
		expect(run.service.wire().plan.run?.queued).toEqual([2, 3]);
		expect(run.service.wire().plan.run?.running).toEqual([1]);
		run.later(60 * 60_000);
		expect(
			run
				.of("task.needs_handling")
				.filter((one) =>
					[2, 3].includes(
						(one.event as { task?: { id?: number } }).task?.id ?? 0,
					),
				),
		).toEqual([]);
		expect(run.service.needsAction()).toEqual([]);
		expect(started).toEqual([]);
	});

	it("is carried out, exactly as asked, when a slot frees and it is its turn; then it is held no more", async () => {
		const started: [number, QueuedStart][] = [];
		const run = full(started);
		const start = START("次をやる");
		run.service.queueStart(2, start);
		run.service.completeTask(1, "済み");
		expect(started).toEqual([[2, start]]);
		await settle();
		expect(run.service.task(2)!.queuedStart).toBeUndefined();
	});

	it("waits while the mode is off, and while its task waits in the plan", () => {
		const started: [number, QueuedStart][] = [];
		const run = full(started);
		run.service.queueStart(2, START("次をやる"));
		run.service.setMode("off");
		run.service.completeTask(1, "済み");
		expect(started).toEqual([]);
		// Not runnable: a gate put before it holds it.
		const gate = run.service.newGate({
			conditions: [{ kind: "external", what: "Bob" }],
			by: { kind: "party", name: "human: Bob" },
			before: [taskRef(2)],
		});
		run.service.setMode("full");
		expect(started).toEqual([]);
		expect(run.service.task(2)!.queuedStart).toBeDefined();
		run.service.passGate(gate.id, undefined);
		run.service.observe();
		expect(started.map(([task]) => task)).toEqual([2]);
	});

	it("goes past the full slots and past off for a pinned task, and only for it", () => {
		const started: [number, QueuedStart][] = [];
		const run = full(started);
		run.service.setMode("off");
		run.service.queueStart(2, START("次をやる"));
		run.service.queueStart(3, START("その次をやる"));
		expect(started).toEqual([]);
		run.service.setPinned(3, true);
		expect(started.map(([task]) => task)).toEqual([3]);
		expect(run.service.taskWire(run.service.task(3)!).pinned).toBe(true);
		expect(run.service.task(2)!.queuedStart).toBeDefined();
	});

	it("schedules a pinned task past the slots and counts it: 3/2, then 2/2 holds the rest, 1/2 frees one", () => {
		const THIRD = "c9d0e1f2-0000-4000-8000-000000000000";
		const ids = (list: readonly number[]) => [...list];
		const run = world({ maxRunning: 2 });
		run.agents.push({
			id: THIRD,
			name: "agent c9",
			workspaceId: "w",
			workspaceLabel: "w",
			status: "idle",
			stopping: false,
		});
		const a = run.service.newTask({ title: "A" });
		const b = run.service.newTask({ title: "B" });
		const c = run.service.newTask({ title: "C" });
		const p = run.service.newTask({ title: "P" });
		run.service.bindTask(a.id, [WORKER]);
		run.service.bindTask(b.id, [OTHER]);
		run.status(WORKER, "working");
		run.status(OTHER, "working");
		expect(ids([...run.service.runQueue().scheduled])).toEqual([]);
		run.service.setPinned(p.id, true);
		expect(ids([...run.service.runQueue().scheduled])).toEqual([p.id]);
		run.service.bindTask(p.id, [THIRD]);
		run.status(THIRD, "working");
		expect(run.service.runQueue()).toMatchObject({
			running: [a.id, b.id, p.id],
			limit: 2,
		});
		// 2/2: C still waits.
		run.service.completeTask(a.id, "済み");
		expect(ids([...run.service.runQueue().scheduled])).toEqual([]);
		// 1/2: C's turn.
		run.service.completeTask(b.id, "済み");
		expect(ids([...run.service.runQueue().scheduled])).toEqual([c.id]);
		// Done drops the pin.
		run.service.completeTask(p.id, "済み");
		expect(run.service.task(p.id)!.pinned).toBeUndefined();
	});

	it("gives a pinned task a free slot first: the rest get what is left", () => {
		const ids = (list: readonly number[]) => [...list].sort((x, y) => x - y);
		const run = world({ maxRunning: 2 });
		const a = run.service.newTask({ title: "A" });
		const b = run.service.newTask({ title: "B" });
		const c = run.service.newTask({ title: "C" });
		run.service.setPinned(c.id, true);
		expect(ids([...run.service.runQueue().scheduled])).toEqual([a.id, c.id]);
		run.service.bindTask(a.id, [WORKER]);
		run.status(WORKER, "working");
		expect(ids([...run.service.runQueue().scheduled])).toEqual([c.id]);
		expect(b.id).toBe(2);
	});

	it("while off, tells the orchestrator of a pinned task at once and holds the rest; turning on does not tell it again", () => {
		const run = world();
		run.service.setMode("off");
		const a = run.service.newTask({ title: "ふつう" });
		const p = run.service.newTask({ title: "ピン" });
		run.sent.length = 0;
		run.service.setPinned(p.id, true);
		const about = (id: number) =>
			run.sent.filter(
				(text) =>
					text.includes("task.needs_handling") &&
					text.includes(`task=${String(id)}「`),
			);
		expect(about(p.id)).toHaveLength(1);
		expect(about(a.id)).toEqual([]);
		run.service.setMode("full");
		expect(about(a.id)).toHaveLength(1);
		expect(about(p.id)).toHaveLength(1);
	});

	it("refuses a pin on a task that does not exist", () => {
		const run = world();
		expect(() => run.service.setPinned(99, true)).toThrow();
	});

	it("is replaced by a new start for its task, and dropped by unqueue or task done", () => {
		const started: [number, QueuedStart][] = [];
		const run = full(started);
		run.service.queueStart(2, START("一"));
		expect(run.service.queueStart(2, START("二"))).toEqual({ replaced: true });
		expect(run.service.task(2)!.queuedStart?.prompt).toBe("二");
		expect(run.service.unqueueStart(2)).toBe(true);
		expect(run.service.unqueueStart(2)).toBe(false);
		run.service.queueStart(3, START("三"));
		run.service.completeTask(3, "要らなくなった");
		expect(run.service.task(3)!.queuedStart).toBeUndefined();
		run.service.completeTask(1, "済み");
		expect(started).toEqual([]);
	});

	it("that fails leaves its task as any with nobody on it: no start held, task.idle again", async () => {
		const run = world({
			maxRunning: 1,
			startQueued: () => Promise.reject(new Error("no such profile")),
		});
		const one = run.service.newTask({ title: "動いている" });
		run.service.bindTask(one.id, [WORKER]);
		const two = run.service.newTask({ title: "次" });
		run.status(WORKER, "working");
		run.service.queueStart(two.id, START("次をやる"));
		run.service.completeTask(one.id, "済み");
		await settle();
		expect(run.service.task(two.id)!.queuedStart).toBeUndefined();
		run.later(1_000);
		// Never swallowed: a DevHub bug, raised to the person on the task.
		const bugs = run.service
			.escalations()
			.filter((one) => one.title.startsWith("DevHub の不具合"));
		expect(bugs.map((one) => one.taskId)).toEqual([two.id]);
		expect(run.service.taskStates().get(two.id)?.kind).toBe("answer");
	});

	it("is kept across a restart, and carried out after it", () => {
		const before: [number, QueuedStart][] = [];
		const run = full(before);
		const start = START("次をやる");
		run.service.queueStart(2, start);
		const kept = TaskStore.inMemory(
			tasksFromJson(JSON.parse(JSON.stringify(run.store.file))),
		);
		expect(kept.task(2)!.queuedStart).toEqual(start);
		const after: [number, QueuedStart][] = [];
		const again = full(after, kept);
		again.service.completeTask(1, "済み");
		expect(after).toEqual([[2, start]]);
	});
});

describe("a changed: gate: any change to an Issue or pull request meets it", () => {
	const PULL = "https://github.com/acme/app/pull/9";
	const pull = (overrides: Partial<ItemFacts> = {}): ItemFacts => ({
		item: { repo: "acme/app", number: 9, title: "PR", url: PULL },
		kind: "pr",
		state: "open",
		assignedToMe: false,
		assignees: ["carol"],
		projects: [{ project: "acme/7", lane: "In Progress" }],
		updatedAt: "2026-11-18T10:00:00Z",
		pull: {
			number: 9,
			url: PULL,
			state: "open",
			review: "review_required",
			unresolved: 0,
			checks: "pending",
		},
		...overrides,
	});
	const gated = () => {
		const run = world({ gateRule: false, items: [pull()] });
		const task = run.service.newTask({ title: "後続" });
		const gate = run.service.newGate({
			conditions: [{ kind: "changed", item: PULL }],
			by: { kind: "party", name: "human: review" },
			before: [taskRef(task.id)],
		});
		return { run, task, gate };
	};

	it("holds while nothing changes, and is met by each kind of change, saying what changed", () => {
		const changes: [Partial<ItemFacts>, string][] = [
			[{ state: "merged" }, "PR #9: 状態 open→merged"],
			[
				{
					pull: {
						number: 9,
						url: PULL,
						state: "open",
						review: "changes_requested",
						unresolved: 2,
						checks: "pending",
					},
				},
				"PR #9: レビュー レビュー待ち→変更要求、未解決 0→2",
			],
			[
				{ projects: [{ project: "acme/7", lane: "Done" }] },
				"PR #9: レーン acme/7: In Progress→acme/7: Done",
			],
			[{ assignees: ["bob"] }, "PR #9: アサイン carol→bob"],
			[
				{ updatedAt: "2026-11-18T11:00:00Z" },
				"PR #9: 更新あり (コメント・コミット・ラベルなど)",
			],
		];
		for (const [change, words] of changes) {
			const { run, task, gate } = gated();
			run.invariant.items = [pull()];
			run.service.observe();
			expect(run.service.gates().map((one) => one.id)).toEqual([gate.id]);
			run.invariant.items = [pull(change)];
			run.service.observe();
			expect(run.service.gates()).toEqual([]);
			expect(run.service.task(task.id)!.history).toMatchObject([
				{
					gate: gate.id,
					how: `changed acme/app#9 https://github.com/acme/app/pull/9: ${words}`,
				},
			]);
		}
	});

	it("counts from when it is armed: a change before then is not one", () => {
		const run = world({ gateRule: false, items: [pull()] });
		const first = run.service.newTask({ title: "先" });
		const task = run.service.newTask({ title: "後続" });
		const gate = run.service.newGate({
			conditions: [{ kind: "changed", item: PULL }],
			by: { kind: "party", name: "human: review" },
			before: [taskRef(task.id)],
			after: [taskRef(first.id)],
		});
		run.invariant.items = [
			pull({ projects: [{ project: "acme/7", lane: "Review" }] }),
		];
		run.service.observe();
		run.service.completeTask(first.id, "済み");
		// Armed now: the PR in Review is what a change is from.
		expect(run.service.gates().map((one) => one.id)).toEqual([gate.id]);
		run.invariant.items = [
			pull({
				projects: [{ project: "acme/7", lane: "Review" }],
				assignees: ["bob"],
			}),
		];
		run.service.observe();
		expect(run.service.gates()).toEqual([]);
	});

	it("is what a stored one-outcome gate is read as", () => {
		const { run } = gated();
		const kept = JSON.stringify(run.store.file).replace(
			'"kind":"changed"',
			'"kind":"pr-approved"',
		);
		expect(kept).toContain('"kind":"pr-approved"');
		const file = tasksFromJson(JSON.parse(kept));
		expect(file.gates[0]!.conditions).toMatchObject([
			{ kind: "changed", item: PULL },
		]);
	});
});

describe("a gate never watches a closed item", () => {
	const PULL = "https://github.com/acme/app/pull/9";
	const pull = (state: "open" | "merged" | "closed"): ItemFacts => ({
		item: { repo: "acme/app", number: 9, title: "PR", url: PULL },
		kind: "pr",
		state,
		assignedToMe: false,
		assignees: ["carol"],
		projects: [{ project: "acme/7", lane: "ほぼ完了" }],
		pull: {
			number: 9,
			url: PULL,
			state: state === "open" ? "open" : state,
			review: "none",
			unresolved: 0,
			checks: "pending",
		},
	});
	const gateOn = (
		run: ReturnType<typeof world>,
		task: number,
		condition: GateCondition,
	) =>
		run.service.newGate({
			conditions: [condition],
			by: { kind: "party", name: "human" },
			before: [taskRef(task)],
		});

	it("is met at once when made on an item already closed or merged, with the record", () => {
		for (const [condition, facts] of [
			[
				{ kind: "changed", item: ISSUE_URL },
				issue({ state: "closed", assignedToMe: false, assignees: ["carol"] }),
			],
			[{ kind: "changed", item: PULL }, pull("merged")],
			[{ kind: "checks-passed", item: PULL }, pull("merged")],
		] as const) {
			const run = world({ gateRule: false, items: [facts as ItemFacts] });
			const task = run.service.newTask({ title: "後続" });
			const gate = gateOn(run, task.id, condition as GateCondition);
			expect(run.service.gates()).toEqual([]);
			expect(run.service.task(task.id)!.history).toMatchObject([
				{
					gate: gate.id,
					how: expect.stringMatching(
						/は既にクローズ済み \((closed|merged)\) のためゲートを即座に解除/u,
					),
				},
			]);
		}
	});

	it("is met when its item closes while it watches it, whatever its condition", () => {
		for (const condition of [
			{ kind: "changed", item: PULL },
			{ kind: "checks-passed", item: PULL },
			{ kind: "checks-failed", item: PULL },
		] as const) {
			const run = world({ gateRule: false, items: [pull("open")] });
			const task = run.service.newTask({ title: "後続" });
			gateOn(run, task.id, condition);
			run.service.observe();
			expect(run.service.gates()).toHaveLength(1);
			run.invariant.items = [pull("merged")];
			run.service.observe();
			expect(run.service.gates()).toEqual([]);
		}
	});

	it("waiting behind something else, or kept from before: met by the first read that finds it closed", () => {
		const run = world({ gateRule: false, items: [pull("open")] });
		const first = run.service.newTask({ title: "先" });
		const task = run.service.newTask({ title: "後続" });
		run.service.newGate({
			conditions: [{ kind: "changed", item: PULL }],
			by: { kind: "party", name: "human" },
			before: [taskRef(task.id)],
			after: [taskRef(first.id)],
		});
		// Behind something else: held.
		expect(run.service.gates()).toHaveLength(1);
		run.invariant.items = [pull("closed")];
		run.service.observe();
		// Not armed, and still never watched: met.
		expect(run.service.gates()).toEqual([]);
		// Kept from before (a restart): met on the first reading.
		const kept = world({ gateRule: false, items: [pull("open")] });
		const later = kept.service.newTask({ title: "後続" });
		gateOn(kept, later.id, { kind: "changed", item: PULL });
		const again = world({
			gateRule: false,
			items: [pull("merged")],
			store: TaskStore.inMemory(
				tasksFromJson(JSON.parse(JSON.stringify(kept.store.file))),
			),
		});
		again.service.observe();
		expect(again.service.gates()).toEqual([]);
	});
});

describe("a gate's targets, as links", () => {
	it("opens a pull request named short at its own URL once read, its checks at their page, and a command nowhere", () => {
		const PULL = "https://github.com/acme/app/pull/9";
		const run = world({
			gateRule: false,
			items: [
				{
					item: { repo: "acme/app", number: 9, title: "PR", url: PULL },
					kind: "pr",
					state: "open",
					assignedToMe: false,
					assignees: ["carol"],
					projects: [],
				},
			],
		});
		const task = run.service.newTask({ title: "後続" });
		run.service.newGate({
			conditions: [
				{ kind: "changed", item: "https://github.com/acme/app/issues/9" },
				{ kind: "checks-passed", item: PULL },
			],
			by: { kind: "party", name: "human" },
			before: [taskRef(task.id)],
		});
		run.service.newGate({
			conditions: [{ kind: "cmd", command: "make check", everyMs: 600_000 }],
			by: { kind: "party", name: "human" },
			before: [taskRef(task.id)],
		});
		const [items, command] = run.service.gates();
		expect(
			run.service.gateWire(items!).conditions.map((one) => one.urls),
		).toEqual([[PULL], [`${PULL}/checks`]]);
		expect(run.service.gateWire(command!).conditions[0]!.urls).toBeUndefined();
		const after = run.service.taskWire(run.service.task(task.id)!).plan.after;
		expect(after.map((one) => one.urls)).toEqual([
			[PULL, `${PULL}/checks`],
			undefined,
		]);
	});
});

describe("a runnable task always says where it stands", () => {
	it("an idle agent's task is 放置 and said; a start being made is no state of its own", () => {
		const run = world();
		const task = run.service.newTask({ title: "A" });
		run.service.bindTask(task.id, [WORKER]);
		run.status(WORKER, "idle");
		const wire = run.service.taskWire(run.service.task(task.id)!);
		expect(["pending", "checking"]).toContain(wire.plan.place?.kind);
		expect(wire.needsAction).toBe("not_blocked");
		const other = run.service.newTask({ title: "B" });
		const end = run.service.beginStart(other.id);
		run.service.observe();
		// Only the queues say it is in hand: a start in flight is not one.
		expect(run.service.taskWire(run.service.task(other.id)!).needsAction).toBe(
			"not_blocked",
		);
		end();
		expect(run.service.taskWire(run.service.task(other.id)!).needsAction).toBe(
			"not_blocked",
		);
	});
});

describe("a task's state is computed from the facts, by the one function (Issue #36)", () => {
	const bugs = (run: ReturnType<typeof world>) =>
		run.service
			.escalations()
			.filter((one) => one.rule?.startsWith("devhub-bug unqueued") === true);
	/** The counts the header and the lists draw, from the one state. */
	const consistent = (run: ReturnType<typeof world>) => {
		const wire = run.service.wire();
		const states = run.service.taskStates();
		const of = (kind: string) =>
			[...states].filter(([, state]) => state.kind === kind).map(([id]) => id);
		expect(wire.answer.map((one) => one.id).sort()).toEqual(
			of("answer").sort(),
		);
		expect(wire.waiting.map((one) => one.id).sort()).toEqual(
			of("waiting").sort(),
		);
		expect(wire.inProgressTasks).toBe(wire.inProgress.length);
		expect([...(wire.plan?.run?.running ?? [])].sort()).toEqual(
			of("processing").sort(),
		);
		expect([...(wire.plan?.run?.pending ?? [])].sort()).toEqual(
			of("pending").sort(),
		);
	};

	it("right after a start: an idle agent with its first message still to send is at work, no bug, whenever it is read", () => {
		const run = world({
			worker: { status: "idle", sending: true },
			events: ["*", "!task.needs_handling"],
		});
		const task = run.service.newTask({ title: "A" });
		run.service.bindTask(task.id, [WORKER]);
		run.service.observe();
		run.later(5_000);
		expect(run.service.taskStates().get(task.id)).toEqual({
			kind: "processing",
		});
		expect(bugs(run)).toHaveLength(0);
		consistent(run);
	});

	it("an agent whose sending stalls forever is not a bug either: with nothing at work and its line filtered out, the task is 放置", () => {
		const run = world({ events: ["*", "!task.needs_handling"] });
		const task = run.service.newTask({ title: "A" });
		run.service.bindTask(task.id, [WORKER]);
		run.status(WORKER, "idle");
		run.later(600_000);
		expect(bugs(run)).toHaveLength(0);
		expect(run.service.taskStates().get(task.id)?.kind).toBe("neglected");
		consistent(run);
	});

	it("right after a rule's escalation is withdrawn, the task is in a state and no bug is raised", () => {
		const run = world({ worker: { status: "working" } });
		const task = run.service.newTask({ title: "A" });
		run.service.bindTask(task.id, [WORKER]);
		const one = run.service.raise({
			recommendation: REC,
			taskId: task.id,
			title: "ルール",
			markdown: BODY,
		});
		run.service.withdraw(one.id, "取り下げ");
		run.later(120_000);
		expect(run.service.taskStates().get(task.id)).toEqual({
			kind: "processing",
		});
		expect(bugs(run)).toHaveLength(0);
		consistent(run);
	});

	it("a task at work with a question open is 処理中 in the list and the count alike (status = state)", () => {
		const run = world({ worker: { status: "working" } });
		const task = run.service.newTask({ title: "A" });
		run.service.bindTask(task.id, [WORKER]);
		run.service.raise({
			recommendation: REC,
			taskId: task.id,
			title: "問い",
			markdown: BODY,
		});
		expect(run.service.taskStates().get(task.id)?.kind).toBe("processing");
		expect(run.service.statusOf(run.service.task(task.id)!)).toBe(
			"in_progress",
		);
		expect(run.service.wire().answer).toEqual([]);
		consistent(run);
	});

	it("counts and lists agree across a mix of tasks", () => {
		const run = world({ worker: { status: "working" } });
		const a = run.service.newTask({ title: "A" });
		run.service.bindTask(a.id, [WORKER]);
		const b = run.service.newTask({ title: "B" });
		run.service.raise({
			recommendation: REC,
			taskId: b.id,
			title: "問い",
			markdown: BODY,
		});
		run.service.newTask({ title: "C" });
		consistent(run);
	});
});

describe("never swallowed: a DevHub bug is the person's, as a rule-based escalation", () => {
	const bugs = (run: ReturnType<typeof world>) =>
		run.service
			.escalations()
			.filter((one) => one.title.startsWith("DevHub の不具合"));

	it("never raises a runnable task nothing holds as an escalation: with its line filtered out it is 放置", () => {
		// Its line filtered out: nothing queues it, and it is still a state.
		const run = world({ events: ["*", "!task.needs_handling"] });
		const task = run.service.newTask({ title: "A" });
		run.service.bindTask(task.id, [WORKER]);
		run.status(WORKER, "idle");
		expect(bugs(run)).toHaveLength(0);
		expect(run.service.taskStates().get(task.id)).toEqual({
			kind: "neglected",
		});
		expect(run.service.wire().plan?.run?.pending).toBeUndefined();
	});

	// The service waits on promises only, never on a timer: one turn of the
	// event loop lets them all through, without a 0 ms timer's millisecond.
	const settle = () => new Promise((resolve) => setImmediate(resolve));
	const START = (prompt: string): QueuedStart => ({
		at: 1,
		verb: "agent-new",
		command: {
			verb: "agent-new",
			workspace: "w",
			profile: "claude",
			presentation: "gui",
			managed: true,
			task: 2,
			prompt,
		},
		caller: { agentId: ORCH, machine: "local" },
		profile: "claude",
		prompt,
	});

	it("raises a queued start that failed to launch, on its task", async () => {
		const run = world({
			maxRunning: 1,
			startQueued: () => Promise.reject(new Error("no such profile")),
		});
		const one = run.service.newTask({ title: "動いている" });
		run.service.bindTask(one.id, [WORKER]);
		const two = run.service.newTask({ title: "次" });
		run.status(WORKER, "working");
		run.service.queueStart(two.id, START("次をやる"));
		run.service.completeTask(one.id, "済み");
		await settle();
		expect(bugs(run).map((bug) => bug.rule)).toEqual([
			`devhub-bug start_failed task=${String(two.id)}`,
		]);
		expect(bugs(run)[0]!.question.markdown).toContain("no such profile");
	});

	it("is never left in no queue when a handler's act made its waiting line stale and its agent stayed idle", async () => {
		// The agent is on an SSH host whose sending stalled: the handler's
		// nudge never sets it working, so it stays idle.
		const started: string[] = [];
		const ends = new Map<string, (summary: string) => void>();
		const run: ReturnType<typeof world> = world({
			forks: {
				problem: () => undefined,
				forkable: () => true,
				start: () => {
					const id = `f${String(started.length)}${"0".repeat(30)}`;
					started.push(id);
					run.agents.push({
						id,
						name: "fork",
						workspaceId: "w",
						workspaceLabel: "w",
						status: "idle",
						stopping: false,
					});
					return Promise.resolve(id);
				},
				finished: (id) =>
					new Promise((resolve) => {
						ends.set(id, resolve as (summary: string) => void);
					}),
				close: () => undefined,
			},
		});
		const task = run.service.newTask({ title: "A" });
		run.service.bindTask(task.id, [WORKER]);
		run.status(WORKER, "working");
		run.status(WORKER, "idle");
		await settle();
		expect(started).toHaveLength(1);
		// A second line about the task waits behind the first handler.
		run.service.events.dispatch({
			type: "task.needs_handling",
			subject: { kind: "task", task: { id: task.id, title: "A" } },
			breach: {
				clause: "needs_handling",
				reasons: ["not_blocked"],
				marks: { not_blocked: 1 },
			},
		});
		// The first handler nudges the agent (it stays idle) and ends.
		run.later(1_000);
		run.service.handlerActed({ tasks: [task.id] });
		run.status(started[0]!, "working");
		run.status(started[0]!, "idle");
		ends.get(started[0]!)!("nudged");
		await settle();
		await settle();
		run.later(1_000);
		await settle();
		expect(bugs(run)).toEqual([]);
		expect(run.service.taskStates().has(task.id)).toBe(true);
	});

	it.each([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])(
		"never finds a runnable task in no queue with fork handlers on, across random work, handler passes and failures (seed %i)",
		async (first) => {
			let seed = first;
			const random = (n: number) => {
				seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
				return (seed >> 8) % n;
			};
			const started: string[] = [];
			const ends = new Map<
				string,
				{ done: (text: string) => void; fail: (why: Error) => void }
			>();
			const run: ReturnType<typeof world> = world({
				forks: {
					problem: () => undefined,
					forkable: () => true,
					start: () => {
						if (random(5) === 0)
							return Promise.reject(new Error("ssh stalled"));
						const id = `f${String(started.length)}${"0".repeat(30)}`;
						started.push(id);
						run.agents.push({
							id,
							name: "fork",
							workspaceId: "w",
							workspaceLabel: "w",
							status: "idle",
							stopping: false,
						});
						return Promise.resolve(id);
					},
					finished: (id) =>
						new Promise((done, fail) => {
							ends.set(id, { done, fail });
						}),
					close: () => undefined,
				},
			});
			const tasks = [run.service.newTask({ title: "A" }).id];
			run.service.bindTask(tasks[0]!, [WORKER]);
			const live = () => started.filter((id) => ends.has(id));
			for (let step = 0; step < 200; step++) {
				const open = tasks.filter(
					(id) => run.service.task(id)?.done === undefined,
				);
				switch (random(9)) {
					case 0:
						run.status(WORKER, "working");
						break;
					case 1:
						run.status(WORKER, "idle");
						break;
					case 2: {
						const id = live()[random(Math.max(1, live().length))];
						if (id === undefined) break;
						const end = ends.get(id)!;
						ends.delete(id);
						run.status(id, "working");
						run.status(id, "idle");
						if (random(4) === 0) end.fail(new Error("gone"));
						else end.done("did");
						break;
					}
					case 3: {
						const id = open[random(Math.max(1, open.length))];
						if (id !== undefined) run.service.handlerActed({ tasks: [id] });
						break;
					}
					case 4:
						if (tasks.length < 3)
							tasks.push(run.service.newTask({ title: `T${String(step)}` }).id);
						break;
					case 5: {
						const id = open[random(Math.max(1, open.length))];
						if (id === undefined) break;
						run.service.events.dispatch({
							type: "task.needs_handling",
							subject: { kind: "task", task: { id, title: "x" } },
							breach: {
								clause: "needs_handling",
								reasons: ["not_blocked"],
								marks: { not_blocked: 1 },
							},
						});
						break;
					}
					case 6:
						run.status(ORCH, random(2) === 0 ? "working" : "idle");
						break;
					default:
						run.later(random(4) * 60_000);
				}
				await settle();
				run.later(0);
				await settle();
				expect(
					bugs(run)
						.filter((b) => b.rule?.startsWith("devhub-bug unqueued") === true)
						.map((b) => b.title),
					`step ${String(step)}`,
				).toEqual([]);
			}
		},
	);

	it("raises nothing on an ordinary run: work, a question answered, the mode switched", async () => {
		const run = world();
		const task = run.service.newTask({ title: "A" });
		run.service.bindTask(task.id, [WORKER]);
		run.status(WORKER, "working");
		run.status(WORKER, "idle");
		const q = run.service.raise({
			recommendation: REC,
			taskId: task.id,
			title: "q",
			markdown: BODY,
		});
		await run.service.answer(q.id, "はい");
		run.service.setMode("saving");
		run.service.setMode("off");
		run.service.setMode("full");
		run.later(60_000);
		expect(bugs(run)).toEqual([]);
	});

	it("never finds a runnable task in no queue, across random work, questions, modes, router turns and restarts", async () => {
		let seed = 7;
		const random = (n: number) => {
			seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
			return seed % n;
		};
		let run = world();
		const tasks = [run.service.newTask({ title: "A" }).id];
		run.service.bindTask(tasks[0]!, [WORKER]);
		for (let step = 0; step < 300; step++) {
			const open = tasks.filter(
				(id) => run.service.task(id)?.done === undefined,
			);
			switch (random(10)) {
				case 0:
					run.status(WORKER, "working");
					break;
				case 1:
					run.status(WORKER, "idle");
					break;
				case 2:
					run.status(ORCH, random(2) === 0 ? "working" : "idle");
					break;
				case 3: {
					const id = open[random(Math.max(1, open.length))];
					if (
						id !== undefined &&
						!run.service
							.escalations()
							.some((one) => one.taskId === id && isOpen(one))
					)
						run.service.raise({
							recommendation: REC,
							taskId: id,
							title: `q${String(step)}`,
							markdown: BODY,
						});
					break;
				}
				case 4: {
					const asked = run.service.escalations().find(isOpen);
					if (asked !== undefined) await run.service.answer(asked.id, "はい");
					break;
				}
				case 5:
					run.service.setMode((["full", "saving", "off"] as const)[random(3)]!);
					break;
				case 6:
					if (tasks.length < 4)
						tasks.push(run.service.newTask({ title: `T${String(step)}` }).id);
					break;
				case 7:
					if (open.length > 1) run.service.completeTask(open.at(-1)!, "済み");
					break;
				case 8:
					// A restart of DevHub, on the same store.
					run = world({ store: run.store });
					break;
				default:
					run.later(random(5) * 60_000);
			}
			run.later(0);
			const states = run.service.taskStates();
			for (const id of tasks)
				if (run.service.task(id)?.done === undefined)
					expect(
						states.has(id),
						`step ${String(step)} task=${String(id)}`,
					).toBe(true);
			expect(bugs(run), `step ${String(step)}`).toEqual([]);
		}
	});
});

describe("the plan order: the one priority list", () => {
	it("sends each at once in full and saving alike: nothing waits", () => {
		for (const mode of ["full", "saving"] as const) {
			const run = world();
			run.service.setMode(mode);
			const a = run.service.newTask({ title: "A" });
			const b = run.service.newTask({ title: "B", rank: { at: 1 } });
			run.later(0);
			for (const id of [a.id, b.id])
				expect(run.service.taskStates().get(id)?.kind).toBe("checking");
		}
	});
});

describe("the router waiting on its background work", () => {
	it("is nudged once after 60s, then stopped 60s later", () => {
		const stopped: string[] = [];
		const run = world({
			timers: true,
			stopBackground: (id) => stopped.push(id),
		});
		run.status(ORCH, "background");
		run.pass(59_000);
		expect(run.sent.filter((one) => one.includes("TaskStop"))).toEqual([]);
		run.pass(2_000);
		expect(run.sent.filter((one) => one.includes("TaskStop"))).toHaveLength(1);
		expect(stopped).toEqual([]);
		run.pass(61_000);
		expect(stopped).toEqual([ORCH]);
		expect(run.sent.filter((one) => one.includes("TaskStop"))).toHaveLength(1);
	});

	it("is left alone while it works in the foreground", () => {
		const stopped: string[] = [];
		const run = world({
			timers: true,
			stopBackground: (id) => stopped.push(id),
		});
		run.status(ORCH, "working");
		run.later(5 * 60_000);
		expect(run.sent.filter((one) => one.includes("TaskStop"))).toEqual([]);
		expect(stopped).toEqual([]);
	});
});

describe("the person's answer: straight to the agent, or to a handler", () => {
	const raiseOn = (run: ReturnType<typeof world>, title: string) => {
		const task = run.service.newTask({ title });
		run.service.bindTask(task.id, [WORKER]);
		return run.service.raise({
			recommendation: REC,
			taskId: task.id,
			agentId: WORKER,
			title,
			markdown: BODY,
		});
	};

	it("a recommended yes goes to the contact agent, carried out and logged, with no handler", async () => {
		const run = world({ strictContact: true });
		const one = raiseOn(run, "移行");
		await run.service.answer(one.id, "はい");
		await tick();
		const direct = run.to.filter((one) => one.text.includes("は推奨どおりに"));
		expect(direct.map((one) => one.agent)).toEqual([WORKER]);
		expect(run.sent.filter((text) => text.startsWith("esc=1 "))).toEqual([]);
		expect(direct[0]!.text).toMatch(
			/マスターより: esc=1「移行」は推奨どおりに/u,
		);
		expect(direct[0]!.text).toContain("は推奨どおりに: 推奨どおりに進める");
		expect(run.of("human.answered")).toEqual([]);
		expect(run.service.escalation(one.id)?.answer?.accepted).toBe(true);
	});

	it("a worded answer goes to the handler with the other open escalations, all of them without quick_text", async () => {
		const run = world({ strictContact: false });
		const one = raiseOn(run, "移行");
		const task2 = run.service.newTask({ title: "別件" });
		const other = run.service.raise({
			recommendation: REC,
			taskId: task2.id,
			title: "別件の確認",
			markdown: BODY,
		});
		await run.service.answer(one.id, "月曜にして");
		expect(run.to.filter((one) => one.agent === WORKER)).toEqual([]);
		const answer = run.sent.find((text) => text.startsWith("esc=1 "))!;
		expect(answer).toContain(
			`ほかの開いているエスカレーション: esc=${String(other.id)} task=${String(task2.id)}「別件の確認」`,
		);
		expect(answer).toMatch(
			/同じ理由が当てはまるものは、このセッションでマスターの代わりに同じように答える/u,
		);
	});

	it("with quick_text set, only the escalations its pass picks go; unset, the pass is skipped", async () => {
		const asked: number[][] = [];
		const related = (candidates: readonly { id: number }[]) => {
			asked.push(candidates.map((one) => one.id));
			return Promise.resolve([] as number[]);
		};
		const off = world({ related });
		raiseOn(off, "移行");
		const t = off.service.newTask({ title: "別件" });
		off.service.raise({
			recommendation: REC,
			taskId: t.id,
			title: "別件の確認",
			markdown: BODY,
		});
		await off.service.answer(1, "月曜にして");
		expect(asked).toEqual([]);
		expect(off.sent.find((text) => text.startsWith("esc=1 "))).toContain(
			"ほかの開いているエスカレーション: esc=2",
		);

		const on = world({ related, purposes: { quick_text: ["luna"] } });
		raiseOn(on, "移行");
		const t2 = on.service.newTask({ title: "別件" });
		on.service.raise({
			recommendation: REC,
			taskId: t2.id,
			title: "別件の確認",
			markdown: BODY,
		});
		await on.service.answer(1, "月曜にして");
		expect(asked).toEqual([[2]]);
		const onAnswer = on.sent.find((text) => text.startsWith("esc=1 "))!;
		expect(onAnswer).not.toContain("esc=2 task=");
		expect(onAnswer).toContain(
			"ほかに関係しそうな開いているエスカレーションはない",
		);
	});
});

describe("the periodic sweep: 放置 goes into the event queue (Issue #48)", () => {
	const said = (run: ReturnType<typeof world>) =>
		run.sent.join("\n").split("[task.needs_handling[not_blocked]] task=1「A」")
			.length - 1;

	it("is never 放置 along the ladder: onset, retry, then the rule's escalation", () => {
		const run = world();
		const task = run.service.newTask({ title: "A" });
		run.service.bindTask(task.id, [WORKER]);
		run.status(WORKER, "working");
		run.status(WORKER, "idle");
		const kind = () => run.service.taskStates().get(task.id)?.kind;
		for (let pass = 0; pass < 3; pass++) {
			expect(kind()).not.toBe("neglected");
			run.status(ORCH, "working");
			expect(kind()).not.toBe("neglected");
			run.status(ORCH, "idle");
		}
		expect(kind()).toBe("answer");
	});

	it("puts a task the ladder left (turned off mid-pass) back in the queue: held, 確認待ち N", () => {
		const run = world();
		const task = run.service.newTask({ title: "A" });
		run.service.bindTask(task.id, [WORKER]);
		run.status(WORKER, "working");
		run.status(WORKER, "idle");
		expect(said(run)).toBe(1);
		run.status(ORCH, "working");
		run.service.setMode("off");
		run.status(ORCH, "idle");
		run.later(SWEEP_INTERVAL_MS);
		expect(run.service.taskStates().get(task.id)).toEqual({
			kind: "pending",
			order: 1,
		});
	});

	it("holds what it puts in while off: 確認待ち N, never 放置", () => {
		const run = world();
		const task = run.service.newTask({ title: "A" });
		run.service.bindTask(task.id, [WORKER]);
		run.service.setMode("off");
		run.status(WORKER, "idle");
		run.later(SWEEP_INTERVAL_MS);
		expect(run.service.taskStates().get(task.id)?.kind).toBe("pending");
	});
});

describe("the queue book: one count of 処理中, one gate for every start (project-items#50)", () => {
	const overruns = (run: ReturnType<typeof world>) =>
		run.service.eventLog(100).filter((one) => one.type === "run.overrun");

	it("counts an agent at work on a task awaiting an answer: it holds a slot, in the header and the state alike", () => {
		const run = world({ maxRunning: 1 });
		const task = run.service.newTask({ title: "質問中" });
		run.service.bindTask(task.id, [WORKER]);
		run.service.raise({
			recommendation: REC,
			taskId: task.id,
			title: "問い",
			markdown: BODY,
		});
		run.status(WORKER, "working");
		const book = run.service.book();
		expect(book.running).toEqual([task.id]);
		expect(run.service.taskStates().get(task.id)?.kind).toBe("processing");
		expect(run.service.wire().plan?.run?.running).toEqual([task.id]);
		// The slot is taken: another task's start is held.
		const next = run.service.newTask({ title: "次" });
		expect(run.service.admit(next.id, "agent new --task")).toBe(false);
	});

	it("holds a resume of a task awaiting an answer when the slots are full", () => {
		const run = world({ maxRunning: 1 });
		const busy = run.service.newTask({ title: "動いている" });
		run.service.bindTask(busy.id, [WORKER]);
		run.status(WORKER, "working");
		const asked = run.service.newTask({ title: "回答待ち" });
		run.service.bindTask(asked.id, [OTHER]);
		run.service.raise({
			recommendation: REC,
			taskId: asked.id,
			title: "問い",
			markdown: BODY,
		});
		expect(run.service.admit(asked.id, "agent resume")).toBe(false);
	});

	it("gives one free slot to the first of two starts asked together", () => {
		const run = world({ maxRunning: 1 });
		const a = run.service.newTask({ title: "A" });
		const b = run.service.newTask({ title: "B" });
		expect(run.service.admit(a.id, "agent new --task")).toBe(true);
		// Admitted: 処理中 at once, before its agent works.
		expect(run.service.taskStates().get(a.id)?.kind).toBe("processing");
		expect(run.service.admit(b.id, "agent new --task")).toBe(false);
		// Its agent never came: the slot frees after the grace, and A, ahead
		// in the run queue, still has the turn.
		run.later(ADMIT_GRACE_MS + 1);
		expect(run.service.book().running).toEqual([]);
		expect(run.service.admit(b.id, "agent new --task")).toBe(false);
		expect(run.service.admit(a.id, "agent new --task")).toBe(true);
	});

	it("lets a task holding a slot go on (the next instruction), and holds a send to a task that holds none", () => {
		const run = world({ maxRunning: 1 });
		const busy = run.service.newTask({ title: "動いている" });
		run.service.bindTask(busy.id, [WORKER]);
		run.status(WORKER, "working");
		expect(run.service.admit(busy.id, "agent send")).toBe(true);
		const idle = run.service.newTask({ title: "止まっている" });
		run.service.bindTask(idle.id, [OTHER]);
		expect(run.service.admit(idle.id, "agent send")).toBe(false);
	});

	it("reports an overrun once, with each task's path, when an agent starts past the gate", () => {
		const run = world({ maxRunning: 1 });
		const a = run.service.newTask({ title: "A" });
		run.service.bindTask(a.id, [WORKER]);
		expect(run.service.admit(a.id, "agent new --task")).toBe(true);
		run.status(WORKER, "working");
		const b = run.service.newTask({ title: "B" });
		run.service.bindTask(b.id, [OTHER]);
		// The person types to OTHER in the window: no gate on that path.
		run.status(OTHER, "working");
		run.later(1_000);
		const noted = overruns(run);
		expect(noted).toHaveLength(1);
		expect(noted[0]!.line).toContain("処理中 2/1");
		expect(noted[0]!.line).toContain(`task=${String(a.id)}: agent new --task`);
		expect(noted[0]!.line).toContain(
			`task=${String(b.id)}: DevHub の実行枠を通らずに動き出した`,
		);
		// Once per episode.
		run.later(1_000);
		expect(overruns(run)).toHaveLength(1);
		expect(run.service.book().over).toBe(true);
	});
});

describe("a blocked task starts as any other: DevHub moves no lane", () => {
	const blocked = () =>
		issue({ projects: [{ project: "acme/7", lane: "Blocked" }] });
	const settle = () => new Promise((resolve) => setImmediate(resolve));
	const queue = (run: ReturnType<typeof world>, id: number) =>
		run.service.queueStart(id, {
			at: 1,
			verb: "agent-new",
			command: {
				verb: "agent-new",
				workspace: "w",
				profile: "claude",
				presentation: "gui",
				managed: true,
				task: id,
			},
			caller: { agentId: ORCH, machine: "local" },
			profile: "claude",
		} as never);

	it("admits a start of a task whose card is in a blocked lane", () => {
		const run = world({ items: [blocked()], blockingLanes: ["Blocked"] });
		const task = run.service.newTask({ title: "API", links: [ISSUE_URL] });
		run.service.observe();
		expect(run.service.admit(task.id, "agent new --task")).toBe(true);
	});

	it("carries out a queued start of a blocked task as of any other", async () => {
		const started: number[] = [];
		const run = world({
			items: [blocked()],
			blockingLanes: ["Blocked"],
			startQueued: (task) => {
				started.push(task);
				return Promise.resolve("started");
			},
		});
		const task = run.service.newTask({ title: "API", links: [ISSUE_URL] });
		queue(run, task.id);
		await settle();
		run.service.observe();
		await settle();
		await settle();
		expect(started).toEqual([task.id]);
	});

	it("has no port or method that writes a lane", () => {
		const run = world({ items: [blocked()], blockingLanes: ["Blocked"] });
		const service = run.service as unknown as Record<string, unknown>;
		for (const name of ["moveCard", "refuseBlockedStart", "tasksWithCard"])
			expect(service[name]).toBeUndefined();
	});
});

describe("closed escalations: removed from the store, kept in the decision log", () => {
	const closedRecords = (decisions: DecisionLog) =>
		decisions.search({ kind: "escalation.closed", limit: 100 });

	it("an answer or a withdrawal removes it, and the log keeps the whole of it", async () => {
		const decisions = DecisionLog.inMemory();
		const run = world({ decisions });
		const task = run.service.newTask({ title: "移行" });
		const asked = run.service.raise({
			recommendation: { ...REC, option: "進める", undo: "戻す" },
			taskId: task.id,
			title: "進めるか",
			markdown: BODY,
			options: ["進める", "止める"],
		});
		run.clock.now += 5_000;
		await run.service.answer(asked.id, "止める");
		expect(run.service.escalations()).toEqual([]);
		const [record] = closedRecords(decisions);
		expect(record).toMatchObject({
			task: task.id,
			escalation: asked.id,
			at: run.clock.now,
			closed: {
				id: asked.id,
				title: "進めるか",
				question: { markdown: BODY, options: ["進める", "止める"] },
				recommendation: { text: REC.text, option: "進める", undo: "戻す" },
				answer: { markdown: "止める", at: run.clock.now },
			},
		});
		expect(record!.text).toMatch(
			/esc=1「進めるか」を閉じた: マスターが答えた: 止める/u,
		);
		const withdrawn = run.service.raise({
			recommendation: REC,
			taskId: task.id,
			title: "取り下げるもの",
			markdown: BODY,
		});
		run.service.withdraw(withdrawn.id, "要らなくなった");
		expect(run.service.escalations()).toEqual([]);
		expect(closedRecords(decisions)[0]).toMatchObject({
			escalation: withdrawn.id,
			closed: { withdrawn: { note: "要らなくなった" } },
		});
		// Still read by id, from the log (`escalation show`).
		expect(run.service.escalation(asked.id)?.answer?.markdown).toBe("止める");
		expect(run.service.escalationsWithClosed().map((one) => one.id)).toEqual([
			asked.id,
			withdrawn.id,
		]);
	});

	it("a handler's answer is recorded with who, why, the decision and the undo, and the board still shows it", async () => {
		const decisions = DecisionLog.inMemory();
		const run = world({ decisions });
		const task = run.service.newTask({ title: "移行" });
		const asked = run.service.raise({
			recommendation: { ...REC, undo: "期限を戻す" },
			taskId: task.id,
			title: "期限を月曜にする",
			markdown: BODY,
			byDevhub: true,
		});
		await run.service.answerFor(asked.id, "はい", {
			agentId: "handler-1",
			reason: "前の答えから",
			decision: "7",
		});
		expect(run.service.escalations()).toEqual([]);
		expect(closedRecords(decisions)[0]!.closed?.answer?.by).toEqual({
			kind: "handler",
			agentId: "handler-1",
			reason: "前の答えから",
			decision: "7",
			undo: "期限を戻す",
		});
		// The board's 「DevHub (処理役) が回答」, read from the log.
		const wire = run.service.taskWire(run.service.task(task.id)!);
		expect(wire.escalations).toHaveLength(1);
		expect(wire.escalations[0]).toMatchObject({
			id: asked.id,
			state: "answered",
			answer: { by: { kind: "handler", reason: "前の答えから" } },
		});
		expect(run.service.statusOf(run.service.task(task.id)!)).not.toBe("answer");
	});

	it("an answer to an id no longer held does nothing: already closed", async () => {
		const decisions = DecisionLog.inMemory();
		const run = world({ decisions });
		const task = run.service.newTask({ title: "移行" });
		const asked = run.service.raise({
			recommendation: REC,
			taskId: task.id,
			title: "進めるか",
			markdown: BODY,
		});
		await run.service.answer(asked.id, "止める");
		await tick();
		const told = run.sent.length;
		const records = decisions.search({ limit: 100 }).length;
		const again = await run.service.answer(asked.id, "進める");
		expect(again.answer?.markdown).toBe("止める");
		const forThem = await run.service.answerFor(asked.id, "はい", {
			agentId: "handler-1",
			reason: "r",
		});
		expect(forThem.outcome.kind).toBe("unchanged");
		await tick();
		expect(run.sent.length).toBe(told);
		expect(decisions.search({ limit: 100 })).toHaveLength(records);
		// No record at all (no log, restarted): still known closed, by the counter.
		const store = TaskStore.inMemory();
		const first = world({ store });
		const other = first.service.newTask({ title: "B" });
		const gone = first.service.raise({
			recommendation: REC,
			taskId: other.id,
			title: "q",
			markdown: BODY,
		});
		first.service.withdraw(gone.id, undefined);
		const bare = world({ store });
		await expect(bare.service.answer(gone.id, "はい")).rejects.toThrow(
			/already closed/u,
		);
		await expect(bare.service.answer(99, "はい")).rejects.toThrow(
			/there is no escalation #99/u,
		);
	});

	it("--after a closed one is satisfied: asked on its own, now", async () => {
		const run = world({ decisions: DecisionLog.inMemory() });
		const task = run.service.newTask({ title: "移行" });
		const first = run.service.raise({
			recommendation: REC,
			taskId: task.id,
			title: "一つ目",
			markdown: BODY,
		});
		await run.service.answer(first.id, "止める");
		const next = run.service.raise({
			recommendation: REC,
			taskId: task.id,
			title: "二つ目",
			markdown: BODY,
			after: [first.id],
		});
		const other = run.service.newTask({ title: "別" });
		expect(next.after).toBeUndefined();
		expect(run.service.escalation(next.id)?.activatedAt).toBeUndefined();
		expect(isOpen(next)).toBe(true);
		expect(() =>
			run.service.raise({
				recommendation: REC,
				taskId: other.id,
				title: "三つ目",
				markdown: BODY,
				after: [42],
			}),
		).toThrow(/--after esc=42: there is no such escalation/u);
	});

	it("one waiting after another is shown once that is answered and gone", async () => {
		const run = world({ decisions: DecisionLog.inMemory() });
		const task = run.service.newTask({ title: "移行" });
		const first = run.service.raise({
			recommendation: REC,
			taskId: task.id,
			title: "一つ目",
			markdown: BODY,
		});
		const other = run.service.newTask({ title: "別" });
		const second = run.service.raise({
			recommendation: REC,
			taskId: other.id,
			about: [task.id],
			title: "二つ目",
			markdown: BODY,
			after: [first.id],
		});
		expect(run.service.escalation(second.id)).toMatchObject({
			after: [first.id],
		});
		await run.service.answer(first.id, "止める");
		const shown = run.service.escalation(second.id)!;
		expect(isOpen(shown)).toBe(true);
		expect(shown.after).toBeUndefined();
		expect(run.service.escalations().map((one) => one.id)).toEqual([second.id]);
	});

	it("prunes the closed ones in the file on load, once, deduped against the log", () => {
		const store = TaskStore.inMemory();
		const task = store.createTask({ title: "移行" }, 1);
		const ask = (title: string) =>
			store.raise(
				{ taskId: task.id, title, markdown: BODY, recommendation: REC },
				2,
				{ autoAfter: true },
			);
		const answered = ask("答えたもの");
		store.answer(answered.id, "止める", 3);
		const withdrawn = ask("取り下げたもの");
		store.withdraw(withdrawn.id, "古い", 4);
		const open = ask("開いているもの");
		// A store on its own keeps them (nowhere to record them).
		expect(store.escalations()).toHaveLength(3);
		const decisions = DecisionLog.inMemory();
		// Recorded already: the file was not written after it closed.
		decisions.append(
			{
				kind: "escalation.closed",
				task: task.id,
				escalation: answered.id,
				text: "esc=1 を閉じた",
				closed: store.escalation(answered.id)!,
			},
			3,
		);
		const run = world({ store, decisions });
		expect(run.service.escalations().map((one) => one.id)).toEqual([open.id]);
		const records = closedRecords(decisions);
		expect(records.map((one) => one.escalation).sort()).toEqual([
			answered.id,
			withdrawn.id,
		]);
		expect(
			records.find((one) => one.escalation === withdrawn.id),
		).toMatchObject({ at: 4, closed: { withdrawn: { note: "古い" } } });
		// Read back as before: by id, and on the board.
		expect(run.service.escalation(answered.id)?.answer?.markdown).toBe(
			"止める",
		);
		expect(
			run.service
				.taskWire(run.service.task(task.id)!)
				.escalations.map((one) => one.id),
		).toEqual([answered.id, withdrawn.id, open.id]);
		// A restart on the same log records nothing again.
		world({ store, decisions });
		expect(closedRecords(decisions)).toHaveLength(2);
	});
});

describe("a worker's escalation: the router judges it before the person sees it", () => {
	const raised = (run: ReturnType<typeof world>) => {
		const task = run.service.newTask({ title: "移行" });
		run.service.bindTask(task.id, [WORKER]);
		return run.service.raise({
			recommendation: { ...REC, reversible: false },
			taskId: task.id,
			title: "本番の移行を実行してよいか",
			markdown: BODY,
			agentId: WORKER,
			screeningBy: WORKER,
		});
	};

	it("is a line in the one event queue: its task is 確認待ち while the router is at work, and never read as stuck", () => {
		const run = world();
		run.status(ORCH, "working");
		const one = raised(run);
		expect(run.service.taskStates().get(one.taskId)).toEqual({
			kind: "pending",
			order: 1,
		});
		run.status(ORCH, "idle");
		expect(run.sent.join("\n")).toContain("[custom.escalation_screening]");
		expect(run.sent.join("\n")).not.toContain("not_blocked");
	});

	it("is 確認待ち still once the router has read it and not decided, and 回答待ち only when passed to the person", () => {
		const run = world();
		const one = raised(run);
		run.status(ORCH, "working");
		run.status(ORCH, "idle");
		const kind = () => run.service.taskStates().get(one.taskId)?.kind;
		expect(kind()).toBe("pending");
		run.service.screen(one.id, "release", ORCH, "取り消せない");
		expect(kind()).toBe("answer");
	});

	it("is held off the person's board, and the task is not 回答待ち", () => {
		const run = world();
		const one = raised(run);
		expect(one.screening).toEqual({ by: WORKER });
		expect(escalationState(one)).toBe("screening");
		expect(isOpen(one)).toBe(false);
		const wire = escalationWire(one);
		expect(wire.state).toBe("screening");
	});

	it("is sent back with a reason: closed, never shown, logged, and the worker is told", () => {
		const decisions = DecisionLog.inMemory();
		const run = world({ decisions });
		const one = raised(run);
		const done = run.service.screen(one.id, "return", ORCH, "根拠がない");
		expect(escalationState(done)).toBe("withdrawn");
		expect(done.withdrawn?.returned).toEqual({
			by: ORCH,
			reason: "根拠がない",
		});
		expect(
			decisions.search({ kind: "escalation.return", limit: 5 }),
		).toHaveLength(1);
		expect(run.sent.join("\n")).toMatch(/差し戻します[\s\S]*根拠がない/u);
		// Closed, so out of the store: read as closed, not as waiting.
		expect(() => run.service.screen(one.id, "return", ORCH, "again")).toThrow(
			/already closed/u,
		);
	});

	it("is passed to the person only with a reason, and then it is open", () => {
		const decisions = DecisionLog.inMemory();
		const run = world({ decisions });
		const one = raised(run);
		expect(() => run.service.screen(one.id, "release", ORCH, " ")).toThrow(
			/--reason is required/u,
		);
		const done = run.service.screen(one.id, "release", ORCH, "取り消せない");
		expect(escalationState(done)).toBe("open");
		expect(done.screened).toMatchObject({ by: ORCH, reason: "取り消せない" });
		expect(
			decisions.search({ kind: "escalation.release", limit: 5 }),
		).toHaveLength(1);
	});

	it("the person's answer to it goes to the worker as typed, with no handler between; the router is only told, as of a fork", async () => {
		const run = world();
		const one = raised(run);
		run.service.screen(one.id, "release", ORCH, "取り消せない");
		await tick();
		const before = run.to.length;
		await run.service.answer(one.id, "夜間にやってください");
		await tick();
		const sent = run.to.slice(before);
		const toWorker = sent.filter((one) => one.agent === WORKER);
		expect(toWorker).toHaveLength(1);
		expect(toWorker[0]!.text).toContain("\n夜間にやってください\n");
		// The router gets the content as a fork's summary line, nothing to relay.
		const told = sent.filter((one) => one.agent === ORCH);
		expect(told.map((one) => one.text).join("\n")).toMatch(
			/\[fork\] esc=1: マスターが .* に直接答えた[^\n]*夜間にやってください/u,
		);
		// No handler's delivery: not the person's answer as an event, no spread.
		expect(
			sent.some((one) => one.text.includes("マスターが回答しました")),
		).toBe(false);
		expect(
			run.service.eventLog(20).some((event) => event.type === "human.answered"),
		).toBe(false);
	});

	it("can be answered for the person by the router while it is held", async () => {
		const run = world();
		const task = run.service.newTask({ title: "移行" });
		run.service.bindTask(task.id, [WORKER]);
		const one = run.service.raise({
			recommendation: { ...REC, reversible: true },
			taskId: task.id,
			title: "名前を決める",
			markdown: BODY,
			agentId: WORKER,
			screeningBy: WORKER,
		});
		const done = await run.service.answerFor(one.id, "はい", {
			agentId: ORCH,
			reason: "決定 12 による",
		});
		expect(done.escalation.answer?.by?.kind).toBe("router");
	});
});

describe("the task's cards: one lane set for state, gates, nudges and the start", () => {
	const PR5 = "https://github.com/acme/app/pull/5";
	const FOREIGN = "https://github.com/other/lib/issues/3";
	const card = (
		url: string,
		over: Partial<ItemFacts> & { lane?: string } = {},
	): ItemFacts => {
		const pull = /\/pull\//u.test(url);
		const number = Number(/(\d+)$/u.exec(url)![1]);
		const { lane, ...rest } = over;
		return {
			item: { repo: "acme/app", number, title: `#${String(number)}`, url },
			kind: pull ? "pr" : "issue",
			state: "open",
			assignedToMe: true,
			projects: [{ project: "acme/7", lane: lane ?? "Todo" }],
			...rest,
		};
	};
	const cards = (
		items: ItemFacts[],
		extra: Parameters<typeof world>[0] = {},
	) => {
		const decisions = DecisionLog.inMemory();
		const run = world({
			items,
			blockingLanes: ["Blocked"],
			quietLanes: [{ project: "acme/7", status: "ほぼ完了" }],
			decisions,
			...extra,
		});
		return { run, decisions };
	};
	const external = (task: number, expectMs?: number) => ({
		conditions: [{ kind: "external" as const, what: "Bob の返事" }],
		by: { kind: "party" as const, name: "upstream maintainer" },
		before: [taskRef(task)],
		...(expectMs === undefined ? {} : { expectMs }),
	});
	const lines = (run: ReturnType<typeof world>, id: number) =>
		run.service
			.needsAction()
			.filter((one) => one.key === `task ${String(id)}`)
			.map((one) => one.line)
			.join("\n");

	it("allows a gate on a blocked task and on one with no card, and refuses it on a workable one", () => {
		const { run } = cards([card(ISSUE_URL, { lane: "Blocked" })]);
		const blocked = run.service.newTask({ title: "B", links: [ISSUE_URL] });
		run.service.observe();
		expect(run.service.newGate(external(blocked.id)).id).toBe(1);
		const plain = run.service.newTask({ title: "plain" });
		expect(run.service.newGate(external(plain.id)).id).toBe(2);
		run.invariant.items = [card(ISSUE_URL), card(PR5)];
		const workable = run.service.newTask({ title: "W", links: [PR5] });
		run.service.observe();
		expect(() => run.service.newGate(external(workable.id))).toThrow(
			/has a workable card/u,
		);
	});

	it("refuses changed: on the task's own card (its lane set, a related pull request too), and takes it on a foreign item", () => {
		const { run } = cards([
			card(ISSUE_URL, { lane: "Blocked", related: [PR5] }),
			card(PR5, { lane: "Blocked" }),
			card(FOREIGN, { assignedToMe: false, projects: [] }),
		]);
		const task = run.service.newTask({ title: "B", links: [ISSUE_URL] });
		run.service.observe();
		const changed = (item: string) => ({
			...external(task.id),
			conditions: [{ kind: "changed" as const, item }],
		});
		expect(() => run.service.newGate(changed(PR5))).toThrow(
			/the task's own card: waiting on our own change is not waiting/u,
		);
		expect(run.service.newGate(changed(FOREIGN)).id).toBe(1);
	});

	it("refuses a satisfier whose own waits lead back to the task it holds, and keeps task edges free", () => {
		const run = world();
		const held = run.service.newTask({ title: "held" });
		const other = run.service.newTask({ title: "other" });
		// other waits on a gate only held can satisfy.
		run.service.newGate({
			...external(other.id),
			by: { kind: "task", task: held.id },
		});
		expect(() =>
			run.service.newGate({
				...external(held.id),
				by: { kind: "task", task: other.id },
			}),
		).toThrow(/itself waits on task=1, which the gate holds/u);
		// An edge is free whatever the lanes.
		const third = run.service.newTask({ title: "third" });
		run.service.addEdges([{ from: taskRef(third.id), to: taskRef(other.id) }]);
		expect(run.service.plan().preds(taskRef(other.id))).toContain(
			taskRef(third.id),
		);
	});

	it("says a blocked task with no gate (blocked_no_gate), and nothing of not_blocked", () => {
		const { run } = cards([card(ISSUE_URL, { lane: "Blocked" })]);
		const task = run.service.newTask({ title: "B", links: [ISSUE_URL] });
		run.later(61_000);
		const line = lines(run, task.id);
		expect(line).toContain("blocked_no_gate");
		expect(line).toContain("何を待っているかが記録されていない");
		expect(line).not.toContain("not_blocked");
		expect(run.service.taskWire(run.service.task(task.id)!).cardsHold).toBe(
			"ブロック中",
		);
	});

	it("does not say blocked_no_gate while a task before it is not done", () => {
		const { run } = cards([card(ISSUE_URL, { lane: "Blocked" })]);
		const before = run.service.newTask({ title: "A" });
		const task = run.service.newTask({ title: "B", links: [ISSUE_URL] });
		run.service.addEdges([{ from: taskRef(before.id), to: taskRef(task.id) }]);
		run.later(61_000);
		expect(lines(run, task.id)).not.toContain("blocked_no_gate");
	});

	it("takes the gates off a task no longer blocked, in the decision log", () => {
		const { run, decisions } = cards([card(ISSUE_URL, { lane: "Blocked" })]);
		const task = run.service.newTask({ title: "B", links: [ISSUE_URL] });
		run.service.observe();
		run.service.newGate(external(task.id));
		run.later(1_000);
		expect(run.service.gates()).toHaveLength(1);
		run.invariant.items = [card(ISSUE_URL, { lane: "In Progress" })];
		run.later(1_000);
		expect(run.service.gates()).toEqual([]);
		expect(
			decisions.search({ kind: "plan.gate" }).map((one) => one.text),
		).toContainEqual(
			expect.stringMatching(
				/を task=1 から外した: カードがもうブロックされていない \(作業できるカードがある\)/u,
			),
		);
	});

	it("raises the line when every gate is met while the card is still blocked", () => {
		const { run } = cards([card(ISSUE_URL, { lane: "Blocked" })]);
		const task = run.service.newTask({ title: "B", links: [ISSUE_URL] });
		run.service.observe();
		const gate = run.service.newGate(external(task.id));
		run.later(61_000);
		expect(lines(run, task.id)).not.toContain("blocked_no_gate");
		run.service.passGate(gate.id, "来た");
		run.later(61_000);
		expect(lines(run, task.id)).toContain("blocked_no_gate");
	});

	it("a blocked task with an agent at work is 処理中, and blocked_no_gate waits until it stops", () => {
		const { run } = cards([card(ISSUE_URL, { lane: "Blocked" })], {
			worker: { status: "working" },
		});
		const task = run.service.newTask({ title: "B", links: [ISSUE_URL] });
		run.service.bindTask(task.id, [WORKER]);
		run.later(61_000);
		expect(run.service.taskStates().get(task.id)).toEqual({
			kind: "processing",
		});
		expect(lines(run, task.id)).not.toContain("blocked_no_gate");
		run.status(WORKER, "idle");
		run.later(61_000);
		expect(lines(run, task.id)).toContain("blocked_no_gate");
	});

	it("judges by the roots: a pull request under my Issue changes nothing, whether unassigned, someone else's, closed, blocked or on no board", () => {
		const prUnder = (over: Parameters<typeof card>[1]) => [
			card(ISSUE_URL, { related: [PR5] }),
			card(PR5, over),
		];
		for (const items of [
			prUnder({ assignedToMe: false, assignees: [] }),
			prUnder({ assignedToMe: false, assignees: ["carol"] }),
			prUnder({ state: "closed" }),
			prUnder({ lane: "Blocked" }),
			prUnder({ lane: "ほぼ完了" }),
			[
				card(ISSUE_URL, { related: [PR5] }),
				{ ...card(PR5, { assignedToMe: false }), projects: [] },
			],
		]) {
			const { run } = cards(items);
			const task = run.service.newTask({ title: "M", links: [ISSUE_URL] });
			run.service.observe();
			const wire = run.service.taskWire(run.service.task(task.id)!);
			expect(wire.cardsHold).toBeUndefined();
			expect(wire.issues?.[0]?.cardClass).toBe("workable");
			expect(wire.pulls?.[0]?.cardClass).toBeUndefined();
		}
	});

	it("a pull request of mine under someone else's Issue does not make the task mine", () => {
		const { run } = cards([
			card(ISSUE_URL, {
				assignedToMe: false,
				assignees: ["carol"],
				related: [PR5],
			}),
			card(PR5),
		]);
		const task = run.service.newTask({ title: "T", links: [ISSUE_URL] });
		run.service.observe();
		expect(run.service.taskWire(run.service.task(task.id)!).cardsHold).toBe(
			"担当が他の人",
		);
	});

	it("a top-level pull request is mine by its assignees only: authored by me and unassigned is not mine", () => {
		const { run } = cards([card(PR5, { assignedToMe: false, assignees: [] })]);
		const task = run.service.newTask({ title: "T", links: [PR5] });
		run.service.observe();
		expect(run.service.taskWire(run.service.task(task.id)!).cardsHold).toBe(
			"担当が他の人",
		);
		run.invariant.items = [card(PR5)];
		run.later(61_000);
		expect(
			run.service.taskWire(run.service.task(task.id)!).cardsHold,
		).toBeUndefined();
	});

	it("still says ci_failing of my pull request under my Issue", () => {
		const { run } = cards([
			card(ISSUE_URL, { related: [PR5] }),
			card(PR5, {
				projects: [],
				pull: {
					number: 5,
					url: PR5,
					state: "open",
					review: "none",
					unresolved: 0,
					checks: "failing",
					head: "abc1234",
				},
			} as never),
		]);
		const task = run.service.newTask({ title: "M", links: [ISSUE_URL] });
		run.later(61_000);
		expect(lines(run, task.id)).toContain("ci_failing");
	});

	it("does not nudge (not_blocked) a task whose cards are only parked or not the person's, and does once one is workable", () => {
		const { run } = cards([
			card(ISSUE_URL, { lane: "ほぼ完了" }),
			card(PR5, { assignedToMe: false, assignees: ["carol"] }),
		]);
		const parked = run.service.newTask({ title: "P", links: [ISSUE_URL] });
		const theirs = run.service.newTask({ title: "T", links: [PR5] });
		run.later(61_000);
		expect(lines(run, parked.id)).not.toContain("not_blocked");
		expect(lines(run, theirs.id)).not.toContain("not_blocked");
		expect(run.service.taskWire(run.service.task(parked.id)!).cardsHold).toBe(
			"寝かせ中",
		);
		run.invariant.items = [card(ISSUE_URL), card(PR5, { assignedToMe: false })];
		run.later(61_000);
		expect(lines(run, parked.id)).toContain("not_blocked");
	});

	it("still says ci_failing and links_closed of a task whose cards are not the person's: only not_blocked is silenced", () => {
		const failing = card(PR5, {
			assignedToMe: false,
			assignees: ["carol"],
			pull: {
				number: 5,
				url: PR5,
				state: "open",
				review: "none",
				unresolved: 0,
				checks: "failing",
				head: "abc1234",
			},
		});
		const { run } = cards([failing]);
		const task = run.service.newTask({ title: "T", links: [PR5] });
		run.later(61_000);
		expect(lines(run, task.id)).toContain("ci_failing");
		expect(lines(run, task.id)).not.toContain("not_blocked");
		run.invariant.items = [
			{
				...failing,
				state: "merged",
				pull: { ...failing.pull!, state: "merged" },
			},
		];
		run.later(61_000);
		run.later(61_000);
		expect(lines(run, task.id)).toContain("links_closed");
	});

	it("still says gate_overdue of a task behind a gate", () => {
		const { run } = cards([card(ISSUE_URL, { lane: "Blocked" })]);
		const task = run.service.newTask({ title: "B", links: [ISSUE_URL] });
		run.service.observe();
		run.service.newGate({
			...external(task.id, H),
			conditions: [{ kind: "cmd", command: "false", everyMs: 600_000 }],
		});
		run.later(2 * H);
		run.later(61_000);
		expect(lines(run, task.id)).toContain("gate_overdue");
	});
});

describe("off: the notices held, a pinned task's go as in full", () => {
	it("holds every task line, gate.check and the plan review with no pin; the person's words still go", async () => {
		const run = world({ timers: true });
		const task = run.service.newTask({ title: "A" });
		run.service.newGate({
			conditions: [{ kind: "external", what: "Bob" }],
			by: { kind: "party", name: "upstream" },
			before: [taskRef(task.id)],
		});
		const free = run.service.newTask({ title: "B" });
		run.service.setMode("off");
		run.sent.length = 0;
		for (let step = 0; step < 6; step += 1) {
			run.pass(30 * MIN);
			run.later(0);
		}
		const told = run.sent.join("\n");
		expect(told).not.toContain(`task=${String(free.id)}`);
		expect(told).not.toContain("[gate.check]");
		expect(told).not.toContain("[timer.review_plan]");
		run.service.request("ログを見て");
		expect(run.sent.join("\n")).toContain("ログを見て");
	});

	it("with a pin, delivers the pinned task's notices, gate.check for its gates and the plan review — and nothing of the rest", () => {
		const run = world({ timers: true });
		const pinned = run.service.newTask({ title: "A" });
		run.service.newGate({
			conditions: [{ kind: "external", what: "Bob" }],
			by: { kind: "party", name: "upstream" },
			before: [taskRef(pinned.id)],
		});
		const other = run.service.newTask({ title: "B" });
		run.service.newGate({
			conditions: [{ kind: "external", what: "Carol" }],
			by: { kind: "party", name: "upstream" },
			before: [taskRef(other.id)],
		});
		const rest = run.service.newTask({ title: "C" });
		run.service.setMode("off");
		run.sent.length = 0;
		const pinnedFree = run.service.newTask({ title: "A2" });
		run.service.setPinned(pinned.id, true);
		run.service.setPinned(pinnedFree.id, true);
		for (let step = 0; step < 6; step += 1) {
			run.pass(30 * MIN);
			run.later(0);
		}
		const told = run.sent.join("\n");
		expect(told).toContain(`task=${String(pinnedFree.id)}`);
		expect(told).toContain("[gate.check]");
		// The check carries the pinned task's gates only; the review is whole.
		const checks = run.sent.filter((one) => one.startsWith("[gate.check]"));
		expect(checks.join("\n")).toContain("Bob");
		expect(checks.join("\n")).not.toContain("Carol");
		expect(told).not.toContain(
			`[task.needs_handling[not_blocked]] task=${String(rest.id)}`,
		);
		expect(told).toContain("[timer.review_plan]");
	});
});

describe("cards unread for DevHub's own limits", () => {
	const OTHER = "https://github.com/acme/app/issues/777";
	const backlog = (why = "1 パスで読む上限 (20 件) を超える 200 件") => ({
		unread: [OTHER],
		starved: [],
		why,
		when: "遅くとも 10 パス以内に",
	});
	const bugs = (run: ReturnType<typeof world>) =>
		run.service
			.escalations()
			.filter((one) => one.rule === "devhub-bug github-unread linked-cards");

	it("never nudges a task for a card it could not read; says once what, why and when, and withdraws it once read", () => {
		const run = world({ items: [] });
		const task = run.service.newTask({ title: "API整理", links: [OTHER] });
		run.invariant.unread = backlog();
		run.later(61_000);
		const wire = run.service.taskWire(run.service.task(task.id)!);
		expect(wire.cardsHold).toBe("カード未読");
		expect(wire.needsAction).not.toBe("not_blocked");
		// Never 放置 for it (here 回答待ち: the bug is asked on it).
		expect(run.service.taskStates().get(task.id)?.kind).not.toBe("neglected");
		expect(run.sent.join("\n")).not.toContain("not_blocked");
		const [bug] = bugs(run);
		expect(bug?.taskId).toBe(task.id);
		expect(bug?.title).toContain("DevHub の不具合:");
		expect(bug?.title).toContain("1 枚のカード");
		expect(bug?.question.markdown).toContain(OTHER);
		expect(bug?.question.markdown).toContain(`task=${String(task.id)}`);
		expect(bug?.question.markdown).toContain("理由: 1 パスで読む上限");
		expect(bug?.question.markdown).toContain(
			"読める見込み: 遅くとも 10 パス以内に",
		);
		// The same state again: no second escalation, no repeat counted.
		run.later(61_000);
		run.later(61_000);
		expect(bugs(run)).toHaveLength(1);
		expect(bugs(run)[0]?.repeats ?? 0).toBe(0);
		// Read at last: withdrawn.
		run.invariant.unread = undefined;
		run.later(61_000);
		expect(bugs(run).filter((one) => one.withdrawn === undefined)).toEqual([]);
	});

	it("still nudges a task that has another, workable card", () => {
		const run = world({ items: [] });
		// The unread card's own task carries the escalation; the other is free.
		run.service.newTask({ title: "未読だけ", links: [OTHER] });
		const task = run.service.newTask({
			title: "API整理",
			links: [ISSUE_URL, OTHER],
		});
		run.invariant.items = [issue()];
		run.invariant.unread = backlog();
		run.later(61_000);
		expect(run.service.taskWire(run.service.task(task.id)!).needsAction).toBe(
			"not_blocked",
		);
	});

	it("says the rate limit and its reset when that is why", () => {
		const run = world({ items: [] });
		run.service.newTask({ title: "API整理", links: [OTHER] });
		run.invariant.unread = {
			...backlog(
				"GitHub の rate limit: 残り 12/5000 points、2026-11-05T01:00:00.000Z にリセット",
			),
			when: "rate limit のリセット (2026-11-05T01:00:00.000Z) の後のパスで",
		};
		run.later(61_000);
		const [bug] = bugs(run);
		expect(bug?.question.markdown).toContain("残り 12/5000");
		expect(bug?.question.markdown).toContain(
			"リセット (2026-11-05T01:00:00.000Z) の後",
		);
	});
});

describe("cards read on demand (readCards)", () => {
	const OTHER = "https://github.com/acme/app/issues/777";

	it("never reads on demand from the observe loop: an unread card stays unknown", () => {
		const reads: string[] = [];
		const run = world({
			items: [],
			readCard: (url) => {
				reads.push(url);
				return Promise.resolve();
			},
		});
		const task = run.service.newTask({ title: "API整理", links: [OTHER] });
		for (let pass = 0; pass < 5; pass += 1) {
			run.service.observe();
			run.later(61_000);
		}
		expect(reads).toEqual([]);
		expect(run.service.taskWire(run.service.task(task.id)!).cardsHold).toBe(
			"カード未読",
		);
	});

	it("reads each unread root card of the tasks once, and the links about to be linked", async () => {
		const reads: string[] = [];
		const run = world({
			items: [],
			readCard: (url) => {
				reads.push(url);
				return Promise.resolve();
			},
		});
		const task = run.service.newTask({ title: "API整理", links: [OTHER] });
		await run.service.readCards({
			operation: "task link",
			tasks: [task.id],
			links: [OTHER, `${ISSUE_URL}#issuecomment-1`],
		});
		expect(reads.sort()).toEqual([ISSUE_URL, OTHER].sort());
		// Read cards are not read again.
		reads.length = 0;
		run.invariant.items = [issue()];
		await run.service.readCards({ operation: "task link", links: [ISSUE_URL] });
		expect(reads).toEqual([]);
	});
});

describe("before GitHub's first complete pass", () => {
	const blockedIssue = (overrides: Partial<ItemFacts> = {}) =>
		issue({ projects: [{ project: "acme/7", lane: "Blocked" }], ...overrides });

	it("reads a card on demand and makes the gate on it; makes nothing from cards until the pass lands", async () => {
		const reads: string[] = [];
		const run = world({
			blockingLanes: ["Blocked"],
			readCard: (url) => {
				reads.push(url);
				run.invariant.cards = [blockedIssue()];
				return Promise.resolve();
			},
		});
		expect(run.invariant.items).toBeUndefined();
		const task = run.service.newTask({ title: "API整理", links: [ISSUE_URL] });
		await run.service.readCards({
			operation: "task gate new",
			tasks: [task.id],
		});
		expect(reads).toEqual([ISSUE_URL]);
		const gate = run.service.newGate({
			conditions: [{ kind: "external", what: "Bob" }],
			by: { kind: "party", name: "Bob" },
			before: [taskRef(task.id)],
		});
		expect(gate.id).toBe(1);
		// A workable card read on demand, an Issue nobody covers: nothing yet.
		const workable = run.service.newTask({
			title: "W",
			links: ["https://github.com/acme/app/issues/5"],
		});
		run.invariant.cards = [
			blockedIssue(),
			issue({
				item: {
					repo: "acme/app",
					number: 5,
					url: "https://github.com/acme/app/issues/5",
				},
			}),
		];
		for (let pass = 0; pass < 3; pass += 1) run.later(61_000);
		const wire = run.service.taskWire(run.service.task(workable.id)!);
		expect(wire.needsAction).not.toBe("not_blocked");
		expect(wire.cardsHold).toBe("カード未読");
		expect(run.sent.join("\n")).not.toMatch(
			/not_blocked|blocked_no_gate|links_closed/u,
		);
		expect(run.service.gates().map((one) => one.id)).toEqual([1]);
		const before = run.service.tasks().length;
		// The pass lands, with an Issue of the person's no task covers.
		run.invariant.items = [
			blockedIssue(),
			issue({
				item: {
					repo: "acme/app",
					number: 5,
					url: "https://github.com/acme/app/issues/5",
				},
			}),
			issue({
				item: {
					repo: "acme/app",
					number: 77,
					title: "新しい",
					url: "https://github.com/acme/app/issues/77",
				},
			}),
		];
		run.later(61_000);
		expect(run.service.tasks().length).toBe(before + 1);
		expect(
			run.service.taskWire(run.service.task(workable.id)!).needsAction,
		).toBe("not_blocked");
	});

	it("makes no task for an Issue before the pass", () => {
		const run = world({});
		run.invariant.cards = [issue()];
		for (let pass = 0; pass < 3; pass += 1) run.later(61_000);
		expect(run.service.tasks()).toEqual([]);
	});
});
