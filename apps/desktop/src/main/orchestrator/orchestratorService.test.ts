import { SAVING_FORK_CAP } from "./mode.js";
import type { BlockedByWrite, LinkedBacklog } from "./githubItems.js";
import { FORK_CAP, routerSummaryMessage, summaryLine } from "./forks.js";
import { DecisionLog } from "./decisions.js";
import { ANSWER_SPREAD } from "./events.js";
import { directEnterMessage, directLeaveMessage } from "./workerMessages.js";
import { describe, expect, it } from "vitest";
import type {
	PermissionAsk,
	QuestionAsk,
	RequestAnswer,
} from "../../model/conversation.js";
import {
	DEFAULT_AUTO_OFF,
	DEFAULT_ORCHESTRATOR,
	type OrchestratorConfig,
} from "../../model/orchestratorSettings.js";
import { TASKS_FILE, TaskStore } from "./taskStore.js";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eventLine } from "./events.js";

/**
 * What the lane lists were, as acme/7's workflow (the board these tests'
 * items are on): a blocked lane is a `waiting` state, a quiet one `paused`,
 * any other lane `active` (docs/orchestrator.md, "From the lane lists").
 */
const laneWorkflows = (
	blocked: readonly string[],
	quiet: readonly string[],
) => ({
	"acme/7": [
		...blocked.map((lane) => ({
			name: `blocked ${lane}`,
			work: "waiting" as const,
			when: [
				{ fact: "issue.state" as const, equals: "open" },
				{ fact: "issue.lane" as const, equals: lane },
			],
		})),
		...quiet.map((lane) => ({
			name: `parked ${lane}`,
			work: "paused" as const,
			when: [
				{ fact: "issue.state" as const, equals: "open" },
				{ fact: "issue.lane" as const, equals: lane },
			],
		})),
		{ name: "work", work: "active" as const, when: [] },
	],
});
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
	SCREENING_TRIES,
	DIRECT_DONE,
	LISTED_WITHOUT_NARROWING,
	OrchestratorService,
	escalationWire,
	type LiveAgent,
} from "./orchestratorService.js";
import { WAIT_CHECK_MS } from "./waitWatch.js";

/** The controlling Issue a task links beside its pull requests. */
const ISSUE1 = "https://github.com/acme/app/issues/1";

const ORCH = "orch-0000";
const WORKER = "a1b2c3d4-0000-4000-8000-000000000000";
const OTHER = "e5f6a7b8-0000-4000-8000-000000000000";
const ISSUE_URL = "https://github.com/acme/app/issues/123";
const tick = () => new Promise((done) => setTimeout(done, 0));

/**
 * A service, its live agents (idle),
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
		/** The `quick_text` pick of an answer's related escalations. */
		related?: ConstructorParameters<
			typeof OrchestratorService
		>[0]["relatedEscalations"];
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
		/** GitHub's blocked-by written (a fake GitHub); absent: never written. */
		writeBlockedBy?: ConstructorParameters<
			typeof OrchestratorService
		>[0]["writeBlockedBy"];
		/** Why the blockers are not read; absent: they are. */
		blockedByProblem?: () => string | undefined;
		/** Lanes of acme/7 read as a `waiting` workflow state (`laneWorkflows`); absent: none. */
		blockingLanes?: string[];
		/** Lanes of acme/7 read as a `paused` workflow state; absent: none. */
		quietLanes?: string[];
		/** Carries out a queued start (`startQueued`); absent: none. */
		startQueued?: (task: number, start: QueuedStart) => Promise<string>;
		/** `[orchestrator] events`; absent: every type. */
		events?: string[];
		/** Fork handlers (`fork_deliveries` on); absent: the router takes every delivery. */
		forks?: ConstructorParameters<typeof OrchestratorService>[0]["forks"];
		/** Told each agent whose background work DevHub stops. */
		stopBackground?: (agentId: string) => void;
		/** Puts a finished task's work away (`finishTaskWork`); absent: none. */
		finishTaskWork?: ConstructorParameters<
			typeof OrchestratorService
		>[0]["finishTaskWork"];
		/** Answers a permission prompt (`answerRequest`); absent: none. */
		answerRequest?: ConstructorParameters<
			typeof OrchestratorService
		>[0]["answerRequest"];
		/** `[orchestrator.purposes]`; absent: none. */
		purposes?: OrchestratorConfig["purposes"];
		/** The decision log; absent: none. */
		decisions?: DecisionLog;
		/** DevHub's version now (`devhubVersion`); absent: not known. */
		version?: () => string | undefined;
		/** The decision summary step (`summarize`); absent: none. */
		summarize?: (prompt: string) => Promise<string>;
		/** What a member is doing (`activity`); absent: not read. */
		activity?: (agentId: string) => string | undefined;
		workflows?: OrchestratorConfig["github"]["workflows"];
		changeWorkflowPlacement?: ConstructorParameters<
			typeof OrchestratorService
		>[0]["changeWorkflowPlacement"];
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
	const logs: string[] = [];
	/** Each message with who it went to. */
	const to: { agent: string; text: string }[] = [];
	const read: [string, number][] = [];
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
			auto_off: options.autoOff ?? DEFAULT_AUTO_OFF,
			...(options.purposes === undefined ? {} : { purposes: options.purposes }),
			...(options.maxRunning === undefined
				? {}
				: { max_running: options.maxRunning }),
			github: {
				...DEFAULT_ORCHESTRATOR.github,
				...(options.workflows === undefined
					? options.blockingLanes === undefined &&
						options.quietLanes === undefined
						? {}
						: {
								projects: ["acme/7"],
								workflows: laneWorkflows(
									options.blockingLanes ?? [],
									options.quietLanes ?? [],
								),
							}
					: { projects: ["acme/7"], workflows: options.workflows }),
			},
		}),
		gateRule: () =>
			options.gateRule ??
			(options.items !== undefined ||
				options.blockingLanes !== undefined ||
				options.quietLanes !== undefined),
		startProblem: () => undefined,
		...(options.readCard === undefined ? {} : { readCard: options.readCard }),
		...(options.writeBlockedBy === undefined
			? {}
			: { writeBlockedBy: options.writeBlockedBy }),
		...(options.blockedByProblem === undefined
			? {}
			: { blockedByProblem: options.blockedByProblem }),
		...(options.related === undefined
			? {}
			: { relatedEscalations: options.related }),
		...(options.forks === undefined ? {} : { forks: options.forks }),
		deliver: (agent, text) => {
			to.push({ agent, text });
			sent.push(text);
		},
		...(options.decisions === undefined
			? {}
			: { decisions: options.decisions }),
		log: (line: string) => {
			logs.push(line);
		},
		...(options.version === undefined
			? {}
			: { devhubVersion: options.version }),
		...(options.summarize === undefined
			? {}
			: { summarize: options.summarize }),
		...(options.activity === undefined ? {} : { activity: options.activity }),
		...(options.changeWorkflowPlacement === undefined
			? {}
			: { changeWorkflowPlacement: options.changeWorkflowPlacement }),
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
		...(options.answerRequest === undefined
			? {}
			: { answerRequest: options.answerRequest }),
		...(options.finishTaskWork === undefined
			? {}
			: { finishTaskWork: options.finishTaskWork }),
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
		clock,
		status,
		later,
		pass,
		of,
		invariant,
		agents,
		commands,
		pending,
		logs,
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

describe("observed Project workflows", () => {
	it("admits an approval-gated state only after the review button is selected", async () => {
		const card = issue({
			projects: [{ project: "acme/7", lane: "Preparation" }],
		});
		const run = world({
			items: [card],
			workflows: {
				"acme/7": [
					{
						name: "prepare",
						work: "active",
						when: [{ fact: "issue.lane", equals: "Preparation" }],
					},
					{
						name: "publish",
						work: "active",
						entry: { lane: "Publishing" },
						when: [
							{ fact: "issue.lane", equals: "Publishing" },
							{ fact: "report.accepted", equals: true },
						],
					},
				],
			},
			changeWorkflowPlacement: async () => {
				run.invariant.items = [
					{
						...card,
						projects: [{ project: "acme/7", lane: "Publishing" }],
					},
				];
			},
		});
		const task = run.service.newTask({ title: "Work", links: [ISSUE_URL] });
		run.service.observe();
		await expect(run.service.enterWorkflow(task.id, "publish")).rejects.toThrow(
			/eligible entry point/u,
		);
		const report = run.service.raise({
			taskId: task.id,
			title: "レビューに出してよいか",
			markdown: BODY,
			recommendation: REC,
			options: ["完了", "直してほしい"],
			review: true,
		});
		await expect(run.service.answer(report.id, "完了")).rejects.toThrow(
			/ボタン/u,
		);
		expect(run.service.escalation(report.id)).toBeDefined();
		await expect(
			run.service.answer(report.id, "完了", "別の選択肢"),
		).rejects.toThrow(/quick reply/u);
		await run.service.answer(report.id, "完了\n\n確認済み", "完了");
		expect(run.service.task(task.id)?.lastReview?.approvedByButton).toBe(true);
		await expect(run.service.enterWorkflow(task.id, "publish")).resolves.toBe(
			"publish",
		);
	});

	const workflows: OrchestratorConfig["github"]["workflows"] = {
		"acme/7": [
			{
				name: "done",
				work: "complete",
				when: [{ fact: "issue.state", equals: "closed" }],
			},
			{
				name: "work",
				work: "active",
				entry: { lane: "Workbench", assign_to_me: true },
				when: [
					{ fact: "issue.state", equals: "open" },
					{ fact: "issue.lane", equals: "Workbench" },
					{ fact: "issue.assigned_to_me", equals: true },
				],
			},
		],
	};
	const working = issue({
		assignees: ["alice"],
		projects: [{ project: "acme/7", lane: "Workbench" }],
	});

	it("refreshes the controlling Issue when a bound member ends a turn, even without a workflow", async () => {
		const reads: string[] = [];
		const run = world({
			items: [working],
			readCard: async (url) => {
				reads.push(url);
			},
		});
		const task = run.service.newTask({ title: "A", links: [ISSUE_URL] });
		run.service.bindTask(task.id, [WORKER]);
		run.status(WORKER, "working");
		expect(reads).toEqual([]);
		run.status(WORKER, "idle");
		await new Promise<void>((done) => setImmediate(done));
		expect(reads).toEqual([ISSUE_URL]);
	});

	it("projects a closure observed outside DevHub without requiring the earlier stages", () => {
		const run = world({ workflows, items: [working] });
		const task = run.service.newTask({ title: "A", links: [ISSUE_URL] });
		run.service.observe();
		expect(run.service.taskWire(task).workflow).toMatchObject({ name: "work" });
		run.invariant.items = [
			{ ...working, state: "closed", assignedToMe: false },
		];
		run.service.githubPolled();
		expect(run.service.taskFinished(task.id)).toBe(true);
	});

	it("applies only eligible entry adjustments and observes the resulting state", async () => {
		const run = world({
			workflows,
			items: [
				issue({
					assignedToMe: false,
					projects: [{ project: "acme/7", lane: "Inbox" }],
				}),
			],
			changeWorkflowPlacement: async (url, project, change) => {
				expect([url, project, change]).toEqual([
					ISSUE_URL,
					"acme/7",
					{
						kind: "entry",
						entry: { lane: "Workbench", assign_to_me: true },
						expected: { lane: "Inbox", assignees: [] },
						onProject: true,
					},
				]);
				run.invariant.items = [working];
			},
		});
		const task = run.service.newTask({ title: "A", links: [ISSUE_URL] });
		run.service.observe();
		await expect(run.service.enterWorkflow(task.id, "done")).rejects.toThrow(
			/eligible entry point/u,
		);
		await expect(run.service.enterWorkflow(task.id, "work")).resolves.toBe(
			"work",
		);
		expect(run.service.taskWire(task).workflow).toMatchObject({ name: "work" });
	});

	it("puts every task its workflow does not match at the primary entry point at the start, saying each, and the ones it could not", async () => {
		const OTHER_URL = "https://github.com/acme/app/issues/124";
		const primary: OrchestratorConfig["github"]["workflows"] = {
			"acme/7": workflows["acme/7"]!.map((state) =>
				state.name === "work"
					? { ...state, primary_entry_point: true as const }
					: state,
			),
		};
		const inbox = issue({
			assignedToMe: false,
			projects: [{ project: "acme/7", lane: "Inbox" }],
		});
		const bobs = issue({
			item: { repo: "acme/app", number: 124, title: "B", url: OTHER_URL },
			assignedToMe: false,
			assignees: ["bob"],
			projects: [{ project: "acme/7", lane: "Inbox" }],
		});
		const entered: string[] = [];
		const store = TaskStore.inMemory();
		// Made before the launch: DevHub starts with them unmatched.
		const a = store.createTask({ title: "A", links: [ISSUE_URL] }, 1);
		const b = store.createTask({ title: "B", links: [OTHER_URL] }, 1);
		const done = store.createTask({ title: "C" }, 1);
		const run = world({
			store,
			workflows: primary,
			items: [inbox, bobs],
			changeWorkflowPlacement: async (url) => {
				entered.push(url);
				run.invariant.items = [working, bobs];
			},
		});
		run.service.observe();
		for (let i = 0; i < 5; i += 1)
			await new Promise<void>((settle) => setImmediate(settle));
		expect(entered).toEqual([ISSUE_URL]);
		expect(
			run.service.taskWire(run.service.task(a.id)!).workflow,
		).toMatchObject({ name: "work" });
		const said = run.logs.filter((one) =>
			one.startsWith("[devhub] workflow reset at start:"),
		);
		expect(said).toHaveLength(2);
		expect(said.join("\n")).toContain(
			`%${String(a.id)}「A」: どの工程にも当てはまらなかったので、入口の工程「work」に入れた`,
		);
		expect(said.join("\n")).toMatch(
			new RegExp(
				`%${String(b.id)}「B」: どの工程にも当てはまらず、入口の工程「work」に入れられなかった \\(`,
				"u",
			),
		);
		expect(said.join("\n")).not.toContain(`%${String(done.id)}「C」`);
		// And the main leader is told the list.
		run.later(1_000);
		expect(run.sent.join("\n")).toMatch(
			/workflow_reset[\s\S]*入口の工程[\s\S]*%1「A」[\s\S]*%2「B」/u,
		);
		// Once per launch: a later reading does not do it again.
		entered.length = 0;
		run.invariant.items = [inbox, bobs];
		run.service.observe();
		await new Promise<void>((settle) => setImmediate(settle));
		expect(entered).toEqual([]);
	});

	it("restores the lane and assignment after a member ends in an unmatched state", async () => {
		const changes: unknown[] = [];
		const reads: string[] = [];
		let remote = working;
		const run = world({
			workflows,
			items: [working],
			readCard: async (url) => {
				reads.push(url);
				run.invariant.items = [remote];
			},
			changeWorkflowPlacement: async (_url, _project, change) => {
				changes.push(change);
				remote = working;
			},
		});
		const task = run.service.newTask({ title: "A", links: [ISSUE_URL] });
		run.service.bindTask(task.id, [WORKER]);
		run.status(WORKER, "working");
		remote = {
			...working,
			assignedToMe: false,
			assignees: ["bob"],
			projects: [{ project: "acme/7", lane: "Other" }],
		};
		run.status(WORKER, "idle");
		await new Promise<void>((done) => setImmediate(done));
		expect(reads).toEqual([ISSUE_URL, ISSUE_URL]);
		expect(changes).toEqual([
			{
				kind: "restore",
				start: { lane: "Workbench", assignees: ["alice"] },
				expected: { lane: "Other", assignees: ["bob"] },
			},
		]);
		expect(run.to).toContainEqual({
			agent: WORKER,
			text: expect.stringContaining(
				"レーンとアサインをターン開始時の状態に戻しました",
			),
		});
	});

	it("uses the lightweight model only to break a tie between matching states", async () => {
		const prompts: string[] = [];
		const open = { fact: "issue.state", equals: "open" } as const;
		const run = world({
			items: [working],
			workflows: {
				"acme/7": [
					{ name: "first", work: "active", when: [open] },
					{ name: "second", work: "active", when: [open] },
				],
			},
			purposes: { quick_text: ["quick"] },
			summarize: async (prompt) => {
				prompts.push(prompt);
				return "2";
			},
		});
		const task = run.service.newTask({ title: "A", links: [ISSUE_URL] });
		run.service.observe();
		await new Promise<void>((done) => setImmediate(done));
		expect(run.service.taskWire(task).workflow).toMatchObject({
			name: "second",
		});
		expect(prompts).toHaveLength(1);
	});
});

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
	it("asks the idle member to continue or report when work stops", () => {
		const run = world({ managed: true });
		const task = run.service.newTask({ title: "ログイン修正" });
		expect(run.service.taskWire(task).needsAction).toBe("not_blocked");
		run.service.bindTask(task.id, [WORKER]);
		run.status(WORKER, "working");
		expect(run.service.wire().inProgress.map((one) => one.id)).toEqual([
			task.id,
		]);
		run.status(WORKER, "idle");
		expect(run.to).toContainEqual({
			agent: WORKER,
			text: expect.stringContaining("完了報告"),
		});
		expect(run.sent.join("\n")).not.toContain("[task.needs_handling");
	});

	it("is 回答待ち exactly while a question on it is open; answered, it is as the plan says", async () => {
		const run = world();
		const task = run.service.newTask({ title: "移行" });
		const one = run.service.raise({
			recommendation: { ...REC, option: "承認する" },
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
		// Answered, it is closed and gone.
		expect(run.service.escalation(one.id)).toBeUndefined();
		// A follow-up is a new escalation; an answer again is refused.
		await expect(run.service.answer(one.id, "もう一度")).rejects.toThrow(
			/already closed/u,
		);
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

	it("closes a ready task when the master accepts its latest completion report", async () => {
		const run = world();
		const task = run.service.newTask({ title: "移行" });
		run.service.bindTask(task.id, [WORKER]);
		expect(() => run.service.finishTask(task.id, "直した")).toThrow(
			/完了報告がない/u,
		);
		const review = (title: string) =>
			run.service.raise({
				recommendation: REC,
				taskId: task.id,
				title,
				markdown: BODY,
				options: ["完了", "直してほしい"],
				review: true,
			});
		const first = review("移行の成果物で完了としてよいか");
		await run.service.answer(first.id, "直してほしい");
		expect(() => run.service.finishTask(task.id, "直した")).toThrow(
			/「完了」と答えていない/u,
		);
		const second = review("直した移行の成果物で完了としてよいか");
		await run.service.answer(second.id, "完了");
		expect(run.service.task(task.id)).toBeUndefined();
		expect(run.service.taskFinished(task.id)).toBe(true);
	});

	it("task done is refused while a linked pull request is open: the member merges first", async () => {
		const run = world({
			items: [
				issue({
					item: {
						repo: "acme/app",
						number: 1,
						title: "移行",
						url: "https://github.com/acme/app/issues/1",
					},
					state: "closed",
				}),
			],
		});
		const task = run.service.newTask({ title: "移行" });
		run.service.linkTask(task.id, [
			"https://github.com/acme/app/issues/1",
			"https://github.com/acme/app/pull/9",
		]);
		const review = run.service.raise({
			recommendation: REC,
			taskId: task.id,
			title: "移行の成果物で完了としてよいか",
			markdown: BODY,
			options: ["完了", "直してほしい"],
			review: true,
		});
		await run.service.answer(review.id, "完了");
		expect(run.service.task(task.id)).toBeDefined();
		expect(() => run.service.finishTask(task.id, "直した")).toThrow(
			/完了にできない/u,
		);
	});

	it("an ephemeral task stays off the board, escalates like any task, and closes by task done once nothing is open on it", () => {
		const run = world();
		const task = run.service.newTask({ title: "定時の確認", ephemeral: true });
		const wire = run.service.wire();
		expect(
			[...wire.answer, ...wire.inProgress, ...wire.waiting].map((t) => t.id),
		).not.toContain(task.id);
		const asked = run.service.raise({
			recommendation: REC,
			taskId: task.id,
			title: "確認結果を出してよいか",
			markdown: BODY,
		});
		expect(run.service.escalations().map((one) => one.id)).toContain(asked.id);
		// Open on it: the task stays until the master answers (or it is withdrawn).
		expect(() => run.service.finishTask(task.id, undefined)).toThrow(
			/エスカレーションが開いている/u,
		);
		run.service.withdraw(asked.id, undefined);
		expect(run.service.finishTask(task.id, undefined).done).toBeDefined();
		expect(run.service.task(task.id)).toBeUndefined();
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
		expect(run.service.escalation(one.id)).toBeUndefined();
		expect(run.service.tasks()).toEqual([]);
		expect(() =>
			run.service.raise({
				recommendation: REC,
				taskId: task.id,
				title: "q",
				markdown: BODY,
			}),
		).toThrow(/is finished/u);
	});

	it("a done task leaves the store at once; a done predecessor is just an edge gone", () => {
		const run = world();
		const first = run.service.newTask({ title: "土台" });
		const second = run.service.newTask({ title: "上物" });
		run.service.addEdges([{ from: taskRef(first.id), to: taskRef(second.id) }]);
		run.service.completeTask(first.id, "済み");
		// Gone with its edge: the next is free.
		expect(run.service.tasks().map((one) => one.id)).toEqual([second.id]);
		expect(run.store.file.edges).toEqual([]);
		expect(run.service.plan().taskState(second.id)).toBe("runnable");
		expect(() => run.service.completeTask(first.id, "again")).toThrow(
			/is finished/u,
		);
		// An edge from a finished task holds nothing.
		const third = run.service.newTask({ title: "次" });
		run.service.addEdges([{ from: taskRef(first.id), to: taskRef(third.id) }]);
		expect(run.service.plan().taskState(third.id)).toBe("runnable");
	});

	it("binds an agent to one open task at a time; resume finds the task's latest", async () => {
		const run = world();
		const a = run.service.newTask({ title: "A" });
		const b = run.service.newTask({ title: "B" });
		run.service.bindTask(a.id, [WORKER]);
		run.service.bindTask(b.id, [WORKER]);
		expect(run.service.task(a.id)!.agents).toEqual([]);
		expect(run.service.taskOfAgent(WORKER)?.id).toBe(b.id);
		expect(run.service.resumeTarget(`%${String(b.id)}`)).toMatchObject({
			task: { id: b.id },
			agent: { agentId: WORKER },
			live: WORKER,
		});
		expect(() => run.service.resumeTarget(`%${String(a.id)}`)).toThrow(
			/no agent has worked on %/u,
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
		expect(run.service.resumeTarget(`%${String(task.id)}`)).toMatchObject({
			agent: { agentId: OTHER },
			pick: { why: "bound" },
		});
		// WORKER does a turn of work: it is the one, though bound first.
		run.status(WORKER, "working");
		run.status(WORKER, "idle");
		expect(run.service.resumeTarget(`%${String(task.id)}`)).toMatchObject({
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
		expect(run.service.resumeTarget(`%${String(task.id)}`)).toMatchObject({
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
		).toEqual([`!1 「月曜に」\n${ANSWER_SPREAD}`]);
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
			`!1 「月曜に」\nこの質問を出したときに %1 の前から外したゲート: gate=1 「Bob の承認」 (計画から外した。戻すなら task gate new --before 1 --until "external:'Bob の承認'")。答えを踏まえてまだ要るゲートだけ付け直す。\n${ANSWER_SPREAD}`,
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
			`!1 「はい」\n推奨どおりに進める (前提は変わっていない): 推奨どおりに進める\n${ANSWER_SPREAD}`,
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

describe("the decision log: the master's decisions only, summarised", () => {
	it("records the master's answer as summarised by quick_text, and nothing a leader does", async () => {
		const decisions = DecisionLog.inMemory();
		const prompts: string[] = [];
		// The summary comes when the test says: the record is there before it.
		let reply: (text: string) => void = () => undefined;
		const run = world({
			decisions,
			purposes: { quick_text: ["quick"] },
			summarize: (prompt) => {
				prompts.push(prompt);
				return new Promise<string>((resolve) => {
					reply = resolve;
				});
			},
		});
		const task = run.service.newTask({ title: "移行" });
		run.service.setPriorityOrder([
			task.id,
			...run.service.runQueue().order.filter((id) => id !== task.id),
		]);
		const one = run.service.raise({
			recommendation: REC,
			taskId: task.id,
			title: "いつ出すか",
			markdown: BODY,
		});
		await run.service.answer(one.id, "金曜にして");
		// Searchable the moment it is said, as written, before its summary.
		expect(decisions.search({ words: ["金曜にして"] })).toEqual([
			expect.objectContaining({
				kind: "answer",
				escalation: one.id,
				summarizing: true,
				text: expect.stringMatching(
					/^決定 \(マスターの言葉のまま\): 金曜にして/u,
				),
			}),
		]);
		reply("決定: 金曜に出す\n範囲: このタスクだけ");
		await tick();
		expect(prompts).toHaveLength(1);
		expect(prompts[0]).toContain("金曜にして");
		expect(prompts[0]).toContain("いつ出すか");
		expect(decisions.search({ limit: 50 })).toEqual([
			expect.objectContaining({
				kind: "answer",
				task: task.id,
				escalation: one.id,
				text: "決定: 金曜に出す\n範囲: このタスクだけ",
				words: "金曜にして",
			}),
		]);
		// The summary replaced the record: one record, still found by the words.
		expect(decisions.search({ words: ["金曜にして"] })).toHaveLength(1);
		expect(decisions.search()[0]!.summarizing).toBeUndefined();
	});

	it("keeps the words as written, and says why, when there is no quick_text step or it fails", async () => {
		const decisions = DecisionLog.inMemory();
		const run = world({
			decisions,
			purposes: { quick_text: ["quick"] },
			summarize: () => Promise.reject(new Error("timed out")),
		});
		const task = run.service.newTask({ title: "移行" });
		const one = run.service.raise({
			recommendation: REC,
			taskId: task.id,
			title: "いつ出すか",
			markdown: BODY,
		});
		await run.service.answer(one.id, "金曜にして");
		await tick();
		const [kept] = decisions.search();
		expect(kept?.text).toMatch(/^決定 \(マスターの言葉のまま\): 金曜にして/u);
		expect(
			run.logs.some((line) => /summary failed \(timed out\)/u.test(line)),
		).toBe(true);
	});

	it("records the master's words to the leader as an instruction", async () => {
		const decisions = DecisionLog.inMemory();
		const run = world({
			decisions,
			conversation: [{ since: "e1", text: "テストは毎回 CI で回して" }],
		});
		run.service.personSent(ORCH);
		run.status(ORCH, "working");
		await tick();
		expect(decisions.search()).toEqual([
			expect.objectContaining({ kind: "instruction" }),
		]);
		expect(decisions.search()[0]!.text).toContain("テストは毎回 CI で回して");
	});

	// Naming !N is neither an answer nor a withdrawal: what the leader's
	// session reads as the master's words closes nothing (project-items#114).
	// A fork's summary is read so once the session is resumed: the CLI's
	// history does not say who wrote a message.
	it.each([
		[
			"the master's question",
			(id: number) =>
				`!${id}はこれさっきなんか返事しなかったっけ。また来てる？`,
		],
		[
			"a fork's summary",
			(id: number) =>
				routerSummaryMessage([
					summaryLine(
						"%1",
						`!${id} は答えずに回した (devhub:escalation/${id})`,
					),
				]),
		],
	])("leaves the escalation %s names open", async (_what, words) => {
		const decisions = DecisionLog.inMemory();
		const conversation: { since: string; text: string }[] = [];
		const run = world({ decisions, conversation });
		const task = run.service.newTask({ title: "移行" });
		run.service.bindTask(task.id, [WORKER]);
		const one = run.service.raise({
			recommendation: REC,
			taskId: task.id,
			title: "q",
			markdown: BODY,
		});
		conversation.push({ since: "e1", text: words(one.id) });
		run.service.personSent(ORCH);
		run.status(ORCH, "working");
		await tick();
		expect(run.service.escalation(one.id)).toEqual(one);
		expect(run.read).toEqual([]);
		expect(decisions.search({ kind: "answer" })).toEqual([]);
	});

	it("rule-based escalations take the one shape: the problem, then リトライ", async () => {
		const run = world();
		const task = run.service.newTask({ title: "移行" });
		run.service.bindTask(task.id, [WORKER]);
		await run.service.handedOver(WORKER, false);
		const ruled = run.service
			.escalations()
			.find((one) => one.rule !== undefined)!;
		expect(ruled.question.markdown).toMatch(/^## 問題\n/u);
		expect(ruled.question.markdown).toContain("## リトライ (推奨)");
		expect(ruled.question.options).toEqual(["リトライ"]);
		expect(ruled.question.markdown).not.toContain("マスターに聞く理由");
	});
});

describe("DevHub's version", () => {
	it("is kept, and a change is told to the main leader at its start", () => {
		let version = "1.0";
		const store = TaskStore.inMemory();
		world({ store, version: () => version });
		expect(store.devhubVersion).toBe("1.0");
		version = "1.1";
		world({ store, version: () => version });
		expect(store.devhubVersion).toBe("1.1");
		const line = eventLine(
			{ type: "devhub.init", upgraded: { from: "1.0", to: "1.1" } },
			0,
		);
		expect(line).toContain("1.0 から 1.1 に更新された");
		expect(line).toContain("「DevHub への要望:」");
		expect(eventLine({ type: "devhub.init" }, 0)).not.toContain("更新");
	});

	it("tells the main leader, once, of the tasks split into one per Issue", () => {
		const dir = mkdtempSync(join(tmpdir(), "split-"));
		const first = TaskStore.load(dir).store;
		first.createTask(
			{ title: "A", links: ["https://github.com/acme/app/issues/1"] },
			1,
		);
		first.flush();
		const path = join(dir, TASKS_FILE);
		const raw = JSON.parse(readFileSync(path, "utf8")) as {
			tasks: { links: string[] }[];
		};
		raw.tasks[0]!.links.push("https://github.com/acme/app/issues/2");
		writeFileSync(path, JSON.stringify(raw));
		const store = TaskStore.load(dir).store;
		const run = world({ store });
		const told = run.to.filter(
			(one) => one.agent === ORCH && one.text.includes("Issue は 1 つになった"),
		);
		expect(told).toHaveLength(1);
		expect(told[0]!.text).toContain(
			"- %1「A」: acme/app#1 のまま。%2 に acme/app#2",
		);
		run.service.assign(ORCH);
		expect(
			run.to.filter((one) => one.text.includes("Issue は 1 つになった")),
		).toHaveLength(1);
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
		expect(run.service.personSent(WORKER)).toBe(directEnterMessage());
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
			{ agent: WORKER, text: directEnterMessage() },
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
		expect(run.service.escalation(held.id)).toBeUndefined();
		expect(run.to.filter((one) => one.agent === WORKER)).toEqual([
			{ agent: WORKER, text: directLeaveMessage() },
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
		expect(run.to.some((one) => one.text === directLeaveMessage())).toBe(true);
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
			{ agent: WORKER, text: directLeaveMessage() },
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
		expect(run.service.escalation(one.id)).toBeUndefined();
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
		expect(ruled(run)[0]!.question.markdown).toContain("計画を合わせて");
		expect(ruled(run)[0]!.recommendation?.option).toBe("リトライ");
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
		const task = run.service.newTask({
			title: "やめる",
			links: ["https://github.com/acme/app/issues/1", url],
		});
		run.later(1_000);
		expect(() => run.service.completeTask(task.id, "重複")).toThrow(
			/pull\/9 は状態がまだ読めていない/u,
		);
		run.service.unlinkTask(task.id, [
			"https://github.com/acme/app/issues/1",
			url,
		]);
		expect(run.service.completeTask(task.id, "重複").done).toBeDefined();
	});
});

describe("cards read again before a refusal by state (readCards fresh)", () => {
	it("reads every card of the task again, read or not, and the refusal then runs on what GitHub says now", async () => {
		const reads: string[] = [];
		const run = world({
			items: [issue()],
			readCard: (url) => {
				reads.push(url);
				run.invariant.items = [issue({ state: "closed" })];
				run.service.observe();
				return Promise.resolve();
			},
		});
		const task = run.service.newTask({ title: "API整理", links: [ISSUE_URL] });
		run.later(1_000);
		// The cache still says open: refused on it.
		expect(() => run.service.completeTask(task.id, "済み")).toThrow(
			/が開いている/u,
		);
		await run.service.readCards({
			operation: "task done",
			tasks: [task.id],
			fresh: true,
		});
		expect(reads).toEqual([ISSUE_URL]);
		expect(run.service.completeTask(task.id, "済み").done).toBeDefined();
	});

	it("does not read a card that is already read when not fresh", async () => {
		const reads: string[] = [];
		const run = world({
			items: [issue()],
			readCard: (url) => {
				reads.push(url);
				return Promise.resolve();
			},
		});
		const task = run.service.newTask({ title: "API整理", links: [ISSUE_URL] });
		run.later(1_000);
		await run.service.readCards({ operation: "task done", tasks: [task.id] });
		expect(reads).toEqual([]);
	});

	it("fails with GitHub's reason when a card cannot be read again, instead of judging on the old reading", async () => {
		const run = world({
			items: [issue()],
			readCard: () => Promise.reject(new Error("GitHub rate limit: 0/5000")),
		});
		const task = run.service.newTask({ title: "API整理", links: [ISSUE_URL] });
		run.later(1_000);
		await expect(
			run.service.readCards({
				operation: "task done",
				tasks: [task.id],
				fresh: true,
			}),
		).rejects.toThrow(/task done: DevHub could not read .*rate limit/u);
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
		const onset = run.service
			.needsAction()
			.find((one) => one.key === "task 1")!.line;
		expect(onset).toMatch(
			/^%1「API整理」 — .*Issue acme\/app#123 はクローズ済み: このタスクがリンクしたものがこれですべて閉じた。/u,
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
		// One Issue per task: a second one is refused, the closed one let go first.
		expect(() =>
			run.service.linkTask(task.id, ["https://github.com/acme/app/issues/124"]),
		).toThrow(/a task links one Issue/u);
		run.service.unlinkTask(task.id, [ISSUE_URL]);
		run.service.linkTask(task.id, ["https://github.com/acme/app/issues/124"]);
		run.later(1_000);
		run.sent.length = 0;
		run.pass(30 * 60_000 + 1_000);
		run.later(1_000);
		expect(
			run.service.needsAction().find((one) => one.key === "task 1")?.line,
		).not.toContain("links_closed");
	});

	it("hands an unassigned closed-card task to the leader, to have its completion report raised", () => {
		const run = world({ items: [issue({ state: "closed" })], timers: true });
		const task = run.service.newTask({ title: "API整理", links: [ISSUE_URL] });
		run.later(1_000);
		expect(run.service.taskWire(task).needsAction).toContain("not_blocked");
		expect(run.service.taskStates().get(task.id)?.kind).not.toBe("neglected");
		expect(run.sent.join("\n")).toMatch(
			/\[task\.needs_handling[^\n]*完了報告 \(escalation new --review\)/u,
		);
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
			/waiting in the plan, on %1「API」: only a runnable task is dispatched/u,
		);
		run.service.completeTask(api.id, "済み");
		expect(run.service.statusOf(run.service.task(ui.id)!)).toBe("in_progress");
		// Its turn came: the predecessor is gone with its edge.
		expect(run.service.task(api.id)).toBeUndefined();
		run.later(61_000);
		expect(run.service.taskWire(run.service.task(ui.id)!).needsAction).toBe(
			"not_blocked",
		);
	});

	it("refuses a cycle when the edge is registered", async () => {
		const run = world();
		run.service.newTask({ title: "A" });
		run.service.newTask({ title: "B", after: ["t1"] });
		expect(() => {
			run.service.addEdges([{ from: "t2", to: "t1" }]);
		}).toThrow(/%1 after %2 makes a cycle: %1 → %2 → %1/u);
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
		// Its record, on the file.
		expect(run.store.file.emptiedGates).toMatchObject([
			{
				gate: gate.id,
				how: "changed acme/app#123 https://github.com/acme/app/issues/123: Issue #123: 状態 open→closed",
			},
		]);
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
		expect(run.store.file.emptiedGates).toMatchObject([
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
		expect(
			run.service
				.needsAction()
				.some((one) => one.line.includes("gate_overdue")),
		).toBe(true);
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
			/\[gate\.check\] — 外のこと \(DevHub からは見えないもの\) を待つゲート 1 件の確認の時期: 満たされていますか？ .*\n {2}gate=1 「Bob の承認」 by human: Bob — 待っているもの: %1。前回の確認: まだ一度もない。/u,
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
			"!1 「はい」\n前提が変わっていた (%1 が変わった (rev 1 → 2)): 何も実行していない。",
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
		expect(run.service.escalation(one.id)).toBeUndefined();
		expect(run.sent.join("\n")).toContain("branch fix/login の先頭を読めない");
		expect(run.service.task(task.id)!.deadline).toEqual(task.deadline);
		const told = run.sent.join("\n");
		expect(told).toContain(
			"!1 「はい」\n前提が変わっていた (branch fix/login の先頭を読めない): 何も実行していない。マスターの答えは聞いたときの状態に対するもの。",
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
		expect(run.service.escalation(one.id)).toBeUndefined();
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
		"hands failing CI on an unassigned task to the leader, to start a member, in %s",
		(mode) => {
			const PR = "https://github.com/acme/app/pull/42";
			const run = world();
			run.service.setMode(mode);
			run.service.newTask({ title: "API整理", links: [ISSUE1, PR] });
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
			expect(
				run.service
					.needsAction()
					.some((one) => one.line.includes("ci_failing")),
			).toBe(true);
			expect(run.sent.join("\n")).toMatch(
				/\[task\.needs_handling\[not_blocked,ci_failing\]\]/u,
			);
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
		});
		expect(run.service.status({ task: task.id })).toMatchObject({
			subject: "task",
			task: { id: task.id, title: "API整理" },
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
			`%${String(task.id)}「ログイン修正」 に紐づいています`,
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
		expect(() => ask(run, other.id, ORCH)).toThrow(/not an agent of %/u);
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
			/not an agent of %/u,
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
		const task = run.service.newTask({ title: "API整理", links: [ISSUE1, PR] });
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

	it("waits the runnable tasks nobody is on in descending priority, which task priority changes", () => {
		const run = world();
		for (const title of ["A", "B", "C", "D"]) run.service.newTask({ title });
		// Each new one below the lowest: 0, -1, -2, -3.
		expect(
			run.service.wire().inProgress.map((one) => one.plan.priority),
		).toEqual([0, -1, -2, -3]);
		expect(ids(run.service.runQueue().queue)).toEqual([1, 2, 3, 4]);
		run.service.setPriorityOrder([3, 2, 4, 1]);
		expect(() => run.service.setPriorityOrder([4, 4, 2, 1])).toThrow(
			/every open task exactly once/u,
		);
		expect(ids(run.service.runQueue().queue)).toEqual([3, 2, 4, 1]);
		expect(run.service.wire().plan.run).toMatchObject({
			order: [3, 2, 4, 1],
			queue: [3, 2, 4, 1],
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
		const run = world({ maxRunning: 1, events: ["agent.untasked"] });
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
		run.service.setPriorityOrder([
			b.id,
			a.id,
			...run.service
				.runQueue()
				.order.filter((id) => id !== a.id && id !== b.id),
		]);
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
			gates: [{ id: 1, age: "30分", words: "「Bob の返事」, by Bob, %1 の前" }],
		});
		expect(run.sent.join("\n")).toMatch(
			/開いているゲート: gate=1 \(30分前から; 「Bob の返事」, by Bob, %1 の前\)。\*\*ゲートごとに、満たされたかではなく、まだ待つのが正しいかを問う\*\*/u,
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
			changed: ["%2 追加"],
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
	const settle = () => new Promise((resolve) => setImmediate(resolve));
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
		expect(["checking", "neglected"]).toContain(
			run.service.taskStates().get(task.id)?.kind,
		);
		run.status(ORCH, "working");
		run.later(1_000);
		run.status(ORCH, "idle");
		run.later(1_000);
		expect(stalled(run, task.id)).toBe(true);
	});

	it("wakes an idle member at once, again after each turn of its own, never twice without one, and never while an escalation is open", async () => {
		const run = world();
		const task = run.service.newTask({ title: "A" });
		run.service.bindTask(task.id, [WORKER]);
		const reminders = () =>
			run.to.filter(
				(one) => one.agent === WORKER && one.text.includes("が止まったままで"),
			);
		run.status(WORKER, "working");
		run.status(WORKER, "idle");
		await settle();
		expect(reminders()).toHaveLength(1);
		// The way out is named: continue, escalate for the master, report a DevHub bug.
		expect(reminders()[0]!.text).toContain(
			`escalation new --task ${String(task.id)} --title … --body - --recommend`,
		);
		expect(reminders()[0]!.text).toContain("DevHub への要望");
		expect(reminders()[0]!.text).toContain("バックグラウンドのタスク");
		// No turn of its own since: no second wake, however long it sits.
		run.later(3 * H);
		run.service.observe();
		await settle();
		expect(reminders()).toHaveLength(1);
		// While it works: none; the moment it is idle after a turn: at once.
		run.status(WORKER, "working");
		run.service.observe();
		await settle();
		expect(reminders()).toHaveLength(1);
		run.status(WORKER, "idle");
		await settle();
		expect(reminders()).toHaveLength(2);
		run.status(WORKER, "working");
		run.status(WORKER, "idle");
		await settle();
		expect(reminders()).toHaveLength(3);
		// An open escalation exempts the task from the nagging.
		run.service.raise({
			recommendation: REC,
			taskId: task.id,
			title: "確認",
			markdown: BODY,
		});
		run.status(WORKER, "working");
		run.status(WORKER, "idle");
		await settle();
		expect(reminders()).toHaveLength(3);
		expect(
			run.service.escalations().filter((one) => one.rule !== undefined),
		).toEqual([]);
	});

	it("is 確認中, not 放置, while the answer waits in the event queue — for as long as it waits", async () => {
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
			kind: "checking",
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
		const task = run.service.newTask({ title: "x", links: [ISSUE_URL] });
		const other = run.service.newTask({
			title: "y",
			links: ["https://github.com/acme/app/issues/77"],
		});
		expect(run.service.taskWire(run.service.task(other.id)!).issues).toEqual([
			// Not read yet: what its link says.
			{
				url: "https://github.com/acme/app/issues/77",
				repo: "acme/app",
				number: 77,
			},
		]);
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
		// Tasks with no owner go to the leader to start one: never 放置.
		for (const one of ids.map(place))
			expect(["pending", "checking"]).toContain(one?.kind);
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

	it("is held while the slots are full: the task is 処理中 as with a slot free — no queue state, no number — and never 放置", () => {
		const started: [number, QueuedStart][] = [];
		const run = full(started);
		run.service.queueStart(3, START("その次をやる"));
		run.service.queueStart(2, START("次をやる"));
		const place = (id: number) =>
			run.service.taskWire(run.service.task(id)!).plan.place;
		// The state an admitted start gives (task 1: 処理中), and nothing more.
		expect(place(1)).toEqual({ kind: "processing" });
		expect(place(2)).toEqual({ kind: "processing" });
		expect(place(3)).toEqual({ kind: "processing" });
		expect(run.service.taskWire(run.service.task(2)!).queuedStart).toEqual({
			at: 1,
			verb: "agent-new",
			profile: "claude",
			prompt: "次をやる",
		});
		// The global capacity count alone says they wait, in the plan order.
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

	// The queue is transparent (docs/orchestrator.md): a start typed with a
	// slot free goes at once, whatever an escalation open on the task or a
	// gate put before it later. Kept for a slot, it goes when the slot
	// frees, past the same two: only later.
	it("waits only for the slot: an escalation open on its task or a gate put before it later never hold it", () => {
		for (const meanwhile of ["escalation", "gate"] as const) {
			const started: [number, QueuedStart][] = [];
			const run = full(started);
			run.service.queueStart(2, START("次をやる"));
			if (meanwhile === "escalation") {
				run.service.raise({
					recommendation: REC,
					taskId: 2,
					title: "本番DB",
					markdown: BODY,
				});
				run.service.release();
			}
			if (meanwhile === "gate")
				run.service.newGate({
					conditions: [{ kind: "external", what: "Bob" }],
					by: { kind: "party", name: "human: Bob" },
					before: [taskRef(2)],
				});
			expect(started, meanwhile).toEqual([]);
			run.service.completeTask(1, "済み");
			expect(
				started.map(([task]) => task),
				meanwhile,
			).toEqual([2]);
		}
	});

	// Off is the person's stop, not a slot: DevHub launches off, and a start
	// kept in tasks.json must not fire before the person turns it on.
	it("waits while the mode is off, and goes once it is on", () => {
		const started: [number, QueuedStart][] = [];
		const run = full(started);
		run.service.queueStart(2, START("次をやる"));
		run.service.setMode("off");
		run.service.completeTask(1, "済み");
		run.service.observe();
		expect(started).toEqual([]);
		run.service.setMode("full");
		expect(started.map(([task]) => task)).toEqual([2]);
	});

	it("goes the same with the slots free as with them full, only later (the same start, the same call)", () => {
		for (const meanwhile of ["none", "escalation"] as const) {
			const direct: number[] = [];
			const free = world({ maxRunning: 1 });
			const task = free.service.newTask({ title: "次" });
			if (meanwhile === "escalation") {
				free.service.raise({
					recommendation: REC,
					taskId: task.id,
					title: "本番DB",
					markdown: BODY,
				});
				free.service.release();
			}
			// Typed with a slot free: admitted at once, 処理中.
			if (free.service.admit(task.id, "agent new --task")) direct.push(task.id);
			const viaQueue: [number, QueuedStart][] = [];
			const run = full(viaQueue);
			if (meanwhile === "escalation") {
				run.service.raise({
					recommendation: REC,
					taskId: 2,
					title: "本番DB",
					markdown: BODY,
				});
				run.service.release();
			}
			run.service.queueStart(2, START("次をやる"));
			const before = run.service.taskStates().get(2);
			run.service.completeTask(1, "済み");
			expect(direct, meanwhile).toEqual([task.id]);
			expect(
				viaQueue.map(([id]) => id),
				meanwhile,
			).toEqual([2]);
			// The same state as the admitted start's, before and after.
			expect(before, meanwhile).toEqual(free.service.taskStates().get(task.id));
		}
	});

	it("goes past the full slots for a pinned task, and only for it", () => {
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
		// No task says it waits in a queue: 処理中, as the pinned one.
		expect(run.service.taskStates().get(2)).toEqual({ kind: "processing" });
		expect(
			run.service.taskWire(run.service.task(2)!).queuedStart,
		).not.toHaveProperty("held");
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
		expect(run.service.task(p.id)).toBeUndefined();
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

	it("prompts a pinned member while off and holds other prompts until resumed", async () => {
		const run = world();
		run.service.setMode("off");
		const a = run.service.newTask({ title: "ふつう" });
		const p = run.service.newTask({ title: "ピン" });
		run.service.bindTask(a.id, [WORKER]);
		run.service.bindTask(p.id, [OTHER]);
		run.status(WORKER, "working");
		run.status(OTHER, "working");
		run.status(WORKER, "idle");
		run.status(OTHER, "idle");
		run.service.setPinned(p.id, true);
		await settle();
		expect(
			run.to
				.filter((one) => one.text.includes("が止まったままで"))
				.map((one) => one.agent),
		).toEqual([OTHER]);
		run.service.setMode("full");
		await settle();
		expect(
			run.to
				.filter((one) => one.text.includes("が止まったままで"))
				.map((one) => one.agent),
		).toEqual([OTHER, WORKER]);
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
		expect(run.service.task(3)).toBeUndefined();
		run.service.completeTask(1, "済み");
		expect(started).toEqual([]);
	});

	it("that fails leaves its task as any with nobody on it: no start held, back to the leader with the reason", async () => {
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
		// Not a bug of DevHub's: nothing is raised to the person's board, the
		// failure and its reason are the task's, and the leader is told, to
		// start a member again (the loop: no member, the leader's).
		expect(
			run.service
				.escalations()
				.filter((one) => one.title.startsWith("DevHub の不具合")),
		).toEqual([]);
		expect(run.service.task(two.id)!.startFailure).toMatchObject({
			verb: "agent-new",
			reason: "no such profile",
		});
		expect(run.service.taskStates().get(two.id)?.kind).toBe("checking");
		expect(run.sent.join("\n")).toMatch(
			/\[task\.needs_handling\[not_blocked,start_failed\]\][^\n]*no such profile/u,
		);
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
			const { run, gate } = gated();
			run.invariant.items = [pull()];
			run.service.observe();
			expect(run.service.gates().map((one) => one.id)).toEqual([gate.id]);
			run.invariant.items = [pull(change)];
			run.service.observe();
			expect(run.service.gates()).toEqual([]);
			expect(run.store.file.emptiedGates).toMatchObject([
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
			expect(run.store.file.emptiedGates).toMatchObject([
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
	it("an idle agent's task that it never worked on is said to the leader; a start being made is no state of its own", () => {
		const run = world();
		const task = run.service.newTask({ title: "A" });
		run.service.bindTask(task.id, [WORKER]);
		run.status(WORKER, "idle");
		const wire = run.service.taskWire(run.service.task(task.id)!);
		expect(wire.plan.place?.kind).toBe("checking");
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
		// The slots and the global counts: every task in them is 処理中 or
		// 確認中 — no state of its own for waiting in a queue.
		const processing = of("processing");
		for (const id of wire.plan?.run?.running ?? [])
			expect(processing).toContain(id);
		for (const id of wire.plan?.run?.queued ?? [])
			expect(processing).toContain(id);
		const checking = of("checking");
		for (const id of wire.plan?.run?.pending ?? [])
			expect([...processing, ...checking]).toContain(id);
		for (const [, state] of states)
			expect(["queued", "pending"]).not.toContain(state.kind);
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

	it("does not raise a queued start that failed to launch as a DevHub bug: it goes back to its handler with the reason", async () => {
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
		expect(bugs(run)).toEqual([]);
		expect(run.service.task(two.id)!.startFailure?.reason).toBe(
			"no such profile",
		);
	});

	it("sends a runnable task back for assignment when its last agent disappears", () => {
		const run = world();
		const task = run.service.newTask({ title: "移行の続き" });
		run.service.bindTask(task.id, [WORKER]);
		run.agents.splice(
			run.agents.findIndex((agent) => agent.id === WORKER),
			1,
		);
		run.service.observe();
		expect(run.sent.join("\n")).toMatch(/task\.needs_handling.*移行の続き/u);
		expect(run.sent.join("\n")).toContain("エージェントを付けて進める");
	});

	it("hands a task with no member to the leader, not to the person as a bug", () => {
		const run = world();
		const task = run.service.newTask({ title: "A" });
		run.service.observe();
		expect(run.service.taskStates().get(task.id)?.kind).toBe("checking");
		expect(run.service.taskWire(task).needsAction).toBe("not_blocked");
		expect(run.sent.join("\n")).toContain("エージェントを付けて進める");
		expect(bugs(run)).toEqual([]);
	});

	/** A world whose fork handlers start at once and end when told. */
	const forkWorld = () => {
		const started: string[] = [];
		/** Each fork's first message, by its id. */
		const firsts = new Map<string, string>();
		const ends = new Map<string, (summary: string) => void>();
		const run: ReturnType<typeof world> = world({
			forks: {
				problem: () => undefined,
				start: (request) => {
					const id = `f${String(started.length)}${"0".repeat(30)}`;
					started.push(id);
					firsts.set(id, request.text);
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
		return { run, started, ends, firsts };
	};

	// Saving may cut new work; it must never keep a worker's question from
	// the leader that screens it (it is on no board until then).
	it("in saving, a worker's escalation to screen gets full's handlers, past saving's cap", async () => {
		const { run, started, firsts } = forkWorld();
		run.service.setMode("saving");
		for (const title of ["A", "B", "C"]) {
			const task = run.service.newTask({ title });
			run.service.events.dispatch({
				type: "task.needs_handling",
				subject: { kind: "task", task: { id: task.id, title } },
				breach: {
					clause: "needs_handling",
					reasons: ["not_blocked"],
					marks: { not_blocked: 1 },
				},
			});
		}
		await settle();
		expect(started).toHaveLength(SAVING_FORK_CAP);
		const held = run.service.forkList().filter((one) => one.state === "queued");
		expect(held.length).toBeGreaterThan(0);
		expect(held[0]!.held).toBe(
			`every leader slot is taken (${String(SAVING_FORK_CAP)}/${String(SAVING_FORK_CAP)})`,
		);
		const task = run.service.newTask({ title: "移行" });
		run.service.bindTask(task.id, [WORKER]);
		const one = run.service.raise({
			recommendation: { ...REC, reversible: false },
			taskId: task.id,
			title: "本番の移行を実行してよいか",
			markdown: BODY,
			agentId: WORKER,
			screeningBy: WORKER,
		});
		await settle();
		expect(started).toHaveLength(SAVING_FORK_CAP + 1);
		expect(firsts.get(started.at(-1)!)).toContain(`!${String(one.id)}`);
	});

	it("copies the person's every answer to the main leader, to answer 「了解」, unless it is the addressee", async () => {
		const { run, started } = forkWorld();
		const task = run.service.newTask({ title: "A" });
		run.service.bindTask(task.id, [WORKER]);
		const copies = () =>
			run.to
				.filter(
					(one) => one.agent === ORCH && one.text.includes("マスターが答えた"),
				)
				.map((one) => one.text);
		// In words, to a fork: the main leader is told who handles it.
		const words = run.service.raise({
			recommendation: REC,
			taskId: task.id,
			title: "q1",
			markdown: BODY,
			agentId: WORKER,
		});
		await run.service.answer(words.id, "B 案にして");
		await settle();
		expect(started.length).toBeGreaterThan(0);
		expect(copies()).toHaveLength(1);
		expect(copies()[0]).toMatch(
			/^\[リーダー\] [^\n]*「了解」とだけ返す。\n\[リーダー\] !1: マスターが答えた \(別のリーダーが処理する。中継は要らない\): 「B 案にして」$/u,
		);
		// The recommendation taken, straight to the member: told too.
		const yes = run.service.raise({
			recommendation: REC,
			taskId: task.id,
			title: "q2",
			markdown: BODY,
			agentId: WORKER,
		});
		await run.service.answer(yes.id, "はい");
		await settle();
		expect(copies()).toHaveLength(2);
		expect(copies()[1]).toContain("推奨どおり: DevHub が実行し");
		// No fork took it: the main leader is its addressee, sent it once.
		const plain = world();
		const other = plain.service.newTask({ title: "B" });
		plain.service.bindTask(other.id, [WORKER]);
		const own = plain.service.raise({
			recommendation: REC,
			taskId: other.id,
			title: "q3",
			markdown: BODY,
			agentId: WORKER,
		});
		await plain.service.answer(own.id, "C 案にして");
		await settle();
		const atRouter = plain.to.filter(
			(one) => one.agent === ORCH && one.text.includes("C 案にして"),
		);
		expect(atRouter).toHaveLength(1);
		expect(atRouter[0]!.text).not.toContain("マスターが答えた");
	});

	it("keeps a task a handler made its own until its pass ends: no not_blocked to another handler meanwhile", async () => {
		const { run, started, ends } = forkWorld();
		run.service.events.dispatch({
			type: "timer.elapsed",
			name: "slack",
			interval: "1h",
			source: "settings",
		});
		await settle();
		expect(started).toHaveLength(1);
		expect(run.service.forkContext(started[0]!)).toMatchObject({
			role: "handler",
			delivery: "fork-1",
			timer: true,
		});
		run.status(started[0]!, "working");
		// The fork makes the timer's task; before it gives it an owner...
		const made = run.service.newTask(
			{ title: "Slack を読む", ephemeral: true },
			"fork-1",
		);
		await settle();
		run.later(1_000);
		await settle();
		// ...the task is the fork's (確認中), and nothing about it goes elsewhere.
		expect(run.service.taskStates().get(made.id)?.kind).toBe("checking");
		expect(started).toHaveLength(1);
		// The fork's pass ends with the task still ownerless: the loop hands
		// it to a leader to start a member — never left 放置.
		run.status(started[0]!, "idle");
		ends.get(started[0]!)!("済み");
		await settle();
		await settle();
		run.later(1_000);
		await settle();
		expect(run.service.taskStates().get(made.id)?.kind).not.toBe("neglected");
		expect(started).toHaveLength(2);
	});

	it("keeps a task the router made its own until its turn ends; a timer sent to it lets it make an ephemeral one", async () => {
		const run = world();
		expect(run.service.routerContext()).toEqual({ role: "router" });
		run.service.events.dispatch({
			type: "timer.elapsed",
			name: "slack",
			interval: "1h",
			source: "settings",
		});
		await settle();
		expect(run.service.routerContext()).toEqual({
			role: "router",
			timer: true,
		});
		run.status(ORCH, "working");
		const made = run.service.newTask({ title: "Slack を読む" }, "router");
		const aboutIt = () =>
			run.to.filter(
				(one) =>
					one.agent === ORCH &&
					one.text.includes("task.needs_handling") &&
					one.text.includes(`%${String(made.id)}`),
			);
		await settle();
		expect(run.service.taskStates().get(made.id)?.kind).toBe("checking");
		expect(aboutIt()).toEqual([]);
		run.status(ORCH, "idle");
		await settle();
		// Its turn over and the task still ownerless: the loop says it to the
		// leader, to start a member — never 放置.
		expect(run.service.taskStates().get(made.id)?.kind).not.toBe("neglected");
		expect(aboutIt()).toHaveLength(1);
		// Its turn on the timer is over: a later turn makes no ephemeral task.
		expect(run.service.routerContext()).toEqual({ role: "router" });
	});

	it("says a task's needs_handling once, after the person's direct talk with its agent, not twice in it", async () => {
		const { run, started, ends } = forkWorld();
		const PR = "https://github.com/acme/app/pull/42";
		const task = run.service.newTask({ title: "API整理", links: [ISSUE1, PR] });
		run.service.bindTask(task.id, [WORKER]);
		const pull = (unresolved: number, head: string) => {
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
						unresolved,
						checks: "failing",
						head,
						additions: 1,
						deletions: 1,
					},
				},
			];
		};
		run.status(WORKER, "working");
		const aboutIt = () =>
			run.to
				.filter(
					(one) => one.agent === WORKER && one.text.includes("未解決スレッド"),
				)
				.map((one) => one.text);
		run.service.setDirect(WORKER, true);
		run.status(WORKER, "idle");
		// While they talk: the state, then a real change of it (a new head).
		pull(2, "aaaaaaa");
		run.later(61_000);
		await settle();
		pull(3, "bbbbbbb");
		run.later(61_000);
		await settle();
		expect(aboutIt()).toEqual([]);
		// The talk over: said once, as it stands now.
		run.service.setDirect(WORKER, false);
		run.later(1_000);
		await settle();
		for (const id of [...started]) {
			run.status(id, "working");
			run.status(id, "idle");
			ends.get(id)?.("済み");
		}
		await settle();
		run.later(1_000);
		await settle();
		const said = aboutIt();
		expect(said).toHaveLength(1);
		expect(said[0]).toContain("bbbbbbb");
	});

	it("takes the person's instruction about a task: a fork handles it, the main leader acknowledges a copy, the log keeps it at once", async () => {
		const decisions = DecisionLog.inMemory();
		const started: string[] = [];
		const firsts: string[] = [];
		const run: ReturnType<typeof world> = world({
			decisions,
			forks: {
				problem: () => undefined,
				start: (request) => {
					const id = `f${String(started.length)}${"0".repeat(30)}`;
					started.push(id);
					firsts.push(request.text);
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
				finished: () => new Promise(() => undefined),
				close: () => undefined,
			},
		});
		const task = run.service.newTask({ title: "古い移行" });
		run.service.bindTask(task.id, [WORKER]);
		run.service.instruct(task.id, " このタスクはもう要らない ");
		expect(decisions.search({ task: task.id })).toEqual([
			expect.objectContaining({
				kind: "instruction",
				words: "このタスクはもう要らない",
			}),
		]);
		await settle();
		expect(firsts).toHaveLength(1);
		expect(firsts[0]).toMatch(
			/^%1「古い移行」へのマスターの指示 \(マスターの決定。[^\n]*\nこのタスクはもう要らない/u,
		);
		expect(
			run.to.filter(
				(one) =>
					one.agent === ORCH &&
					one.text.includes(
						"[リーダー] %1: マスターが %1 に指示した (別のリーダーが処理する。中継は要らない): 「このタスクはもう要らない」",
					),
			),
		).toHaveLength(1);
		expect(() => run.service.instruct(99, "x")).toThrow(
			"%99 is not an open task",
		);
		expect(() => run.service.instruct(task.id, "  ")).toThrow(
			"an instruction needs words",
		);
	});

	// The queue is transparent: the person's words about a task wait for its
	// member's turn the same whether its start went at once or was kept for
	// a slot — and reach the handler at the same logical moment, the turn's
	// end. A start held by off alone holds no words.
	it("holds the person's words about a task through its member's turn alike, its start admitted at once or kept for a slot", async () => {
		const forked = (full: boolean, off = false) => {
			const firsts: string[] = [];
			const run: ReturnType<typeof world> = world({
				maxRunning: 1,
				// Only the person's words fork here: no line about 放置 tasks.
				events: ["*", "!task.needs_handling"],
				startQueued: (id) => {
					// The kept start launches: its member goes to work.
					run.service.bindTask(id, [WORKER]);
					run.status(WORKER, "working");
					return Promise.resolve("started");
				},
				forks: {
					problem: () => undefined,
					start: (request) => {
						firsts.push(request.text);
						const id = `f${String(firsts.length)}${"0".repeat(30)}`;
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
					finished: () => new Promise(() => undefined),
					close: () => undefined,
				},
			});
			const task = run.service.newTask({ title: "次" });
			const other = run.service.newTask({ title: "動いている" });
			if (full) {
				run.service.bindTask(other.id, [OTHER]);
				run.status(OTHER, "working");
				run.service.queueStart(task.id, {
					at: 1,
					verb: "agent-new",
					command: { verb: "agent-new", task: task.id, prompt: "やる" },
					caller: { agentId: ORCH, machine: "local" },
					prompt: "やる",
				});
				if (off) run.service.setMode("off");
			} else {
				expect(run.service.admit(task.id, "agent new --task")).toBe(true);
				run.service.bindTask(task.id, [WORKER]);
				run.status(WORKER, "working");
			}
			const said = () => firsts.filter((one) => one.includes("やめて")).length;
			return { run, task, other, said };
		};
		const steps = async (full: boolean) => {
			const { run, task, other, said } = forked(full);
			const seen: number[] = [];
			run.service.instruct(task.id, "やめて");
			await settle();
			seen.push(said()); // the start given: held
			if (full) {
				run.service.completeTask(other.id, "済み"); // the slot frees: it launches
				await settle();
			}
			seen.push(said()); // its member at work: held
			run.status(WORKER, "idle"); // its turn ends
			run.service.observe();
			await settle();
			seen.push(said()); // now it goes
			return seen;
		};
		const free = await steps(false);
		expect(free).toEqual([0, 0, 1]);
		expect(await steps(true)).toEqual(free);
		// Held by off alone, the kept start holds no words.
		const { run, task, said } = forked(true, true);
		run.service.instruct(task.id, "やめて");
		await settle();
		expect(said()).toBe(1);
		expect(run.service.processingNow(task.id)).toBe(false);
	});

	it("sends the person's instruction to the main leader itself when no fork takes it, once", async () => {
		const run = world();
		const task = run.service.newTask({ title: "古い移行" });
		run.service.instruct(task.id, "やめて");
		await settle();
		const told = run.to.filter(
			(one) => one.agent === ORCH && one.text.includes("やめて"),
		);
		expect(told).toHaveLength(1);
		expect(told[0]!.text).toContain("へのマスターの指示");
	});

	it("forks a delivery while the router is in a turn of its own", async () => {
		const { run, started } = forkWorld();
		run.status(ORCH, "working");
		run.service.events.dispatch({ type: "custom.a", text: "a" });
		await settle();
		expect(started).toHaveLength(1);
	});

	it("starts the next waiting fork the moment one ends, the router in a turn", async () => {
		const { run, started, ends } = forkWorld();
		run.status(ORCH, "working");
		for (const name of ["a", "b", "c", "d"])
			run.service.events.dispatch({ type: `custom.${name}`, text: name });
		await settle();
		expect(started).toHaveLength(FORK_CAP);
		run.status(started[0]!, "working");
		run.status(started[0]!, "idle");
		ends.get(started[0]!)!("済み");
		await settle();
		expect(started).toHaveLength(FORK_CAP + 1);
	});

	it("forks a pinned task's delivery while the router is in a turn, past the cap, as an ordinary one does", async () => {
		const { run, started } = forkWorld();
		run.status(ORCH, "working");
		for (const name of ["a", "b", "c", "d"])
			run.service.events.dispatch({ type: `custom.${name}`, text: name });
		await settle();
		// The cap is full and "d" waits.
		expect(started).toHaveLength(FORK_CAP);
		const pinned = run.service.newTask({ title: "P" });
		run.service.setPinned(pinned.id, true);
		run.service.events.dispatch({
			type: "task.needs_handling",
			subject: { kind: "task", task: { id: pinned.id, title: "P" } },
			breach: {
				clause: "needs_handling",
				reasons: ["not_blocked"],
				marks: { not_blocked: 1 },
			},
		});
		await settle();
		expect(started).toHaveLength(FORK_CAP + 1);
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
					expect(states.has(id), `step ${String(step)} %${String(id)}`).toBe(
						true,
					);
			expect(bugs(run), `step ${String(step)}`).toEqual([]);
		}
	});
});

describe("the plan order: the one priority list", () => {
	it("hands unassigned tasks to the leader in plan order in full and saving", () => {
		for (const mode of ["full", "saving"] as const) {
			const run = world();
			run.service.setMode(mode);
			const a = run.service.newTask({ title: "A" });
			const b = run.service.newTask({ title: "B", priority: { before: a.id } });
			const book = run.service.runQueue();
			expect(book.neglected).toEqual([]);
			expect(book.queue).toEqual([b.id, a.id]);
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
		expect(run.sent.filter((text) => text.startsWith("!1 "))).toEqual([]);
		expect(direct[0]!.text).toMatch(/マスターより: !1「移行」は推奨どおりに/u);
		expect(direct[0]!.text).toContain("は推奨どおりに: 推奨どおりに進める");
		expect(run.of("human.answered")).toEqual([]);
		expect(run.service.escalation(one.id)).toBeUndefined();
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
		const answer = run.sent.find((text) => text.startsWith("!1 "))!;
		expect(answer).toContain(
			`ほかの開いているエスカレーション: !${String(other.id)} %${String(task2.id)}「別件の確認」`,
		);
		expect(answer).toMatch(
			/同じ理由が当てはまるものは、このセッションでマスターの代わりに同じように答える/u,
		);
	});

	/** `count` other questions open beside !1, and a `quick_text` pick in hand. */
	const many = (count: number, forks?: Parameters<typeof world>[0]) => {
		const asked: number[][] = [];
		let pick: (ids: readonly number[] | undefined) => void = () => undefined;
		const run = world({
			...forks,
			purposes: { quick_text: ["quick"] },
			related: (_answer, candidates) => {
				asked.push(candidates.map((one) => one.id));
				return new Promise((resolve) => {
					pick = resolve;
				});
			},
		});
		raiseOn(run, "移行");
		for (let at = 0; at < count; at++) {
			const task = run.service.newTask({ title: `別件${String(at)}` });
			run.service.raise({
				recommendation: REC,
				taskId: task.id,
				title: `別件${String(at)}の確認`,
				markdown: BODY,
			});
		}
		return {
			run,
			asked,
			pick: async (ids: readonly number[] | undefined) => {
				pick(ids);
				await tick();
			},
		};
	};
	const followUps = (run: ReturnType<typeof world>) =>
		run.sent.filter((text) => text.startsWith("!1 への回答の続き"));

	it("few others are listed with the answer, and no model is asked", async () => {
		const { run, asked } = many(LISTED_WITHOUT_NARROWING);
		await run.service.answer(1, "月曜にして");
		expect(asked).toEqual([]);
		expect(run.sent.find((text) => text.startsWith("!1 "))).toContain(
			"別件4の確認",
		);
	});

	it("many others: the answer goes without waiting, and the related ones follow", async () => {
		const { run, asked, pick } = many(LISTED_WITHOUT_NARROWING + 1);
		await run.service.answer(1, "月曜にして");
		// The pick has not answered: the answer is gone all the same.
		const answer = run.sent.find((text) => text.startsWith("!1 「"))!;
		expect(answer).toContain("このあと届く");
		expect(answer).not.toContain("別件");
		expect(asked).toEqual([[2, 3, 4, 5, 6, 7]]);
		expect(followUps(run)).toEqual([]);
		await pick([3]);
		expect(followUps(run)).toEqual([
			expect.stringContaining("!3 %3「別件1の確認」"),
		]);
		expect(followUps(run)[0]).not.toContain("別件0");
	});

	it("many others, none related: nothing more is sent", async () => {
		const { run, pick } = many(LISTED_WITHOUT_NARROWING + 1);
		await run.service.answer(1, "月曜にして");
		await pick([]);
		expect(followUps(run)).toEqual([]);
	});

	it("many others, the pick failing: all of them follow", async () => {
		const { run, pick } = many(LISTED_WITHOUT_NARROWING + 1);
		await run.service.answer(1, "月曜にして");
		await pick(undefined);
		expect(followUps(run)[0]).toContain("別件5の確認");
	});

	it("has the answer recorded and on its way the first time anything sees the question closed, even on disk", async () => {
		const dir = mkdtempSync(join(tmpdir(), "answer-"));
		const store = TaskStore.load(dir).store;
		const decisions = DecisionLog.at(dir);
		let sent: readonly string[] = [];
		// What a restart at each write would find, and what had gone by then.
		// Registered before the service's own listeners: it looks first.
		const seen: { decisions: number; told: boolean }[] = [];
		let watching = false;
		store.onChange(() => {
			if (!watching) return;
			// As DevHub quitting here would leave it.
			store.flush();
			if (TaskStore.load(dir).store.escalation(1) !== undefined) return;
			seen.push({
				decisions: DecisionLog.at(dir).search({ words: ["月曜にして"] }).length,
				told: sent.some((text) => text.startsWith("!1 ")),
			});
		});
		// A `quick_text` that never answers: nothing may wait for it.
		const run = world({
			store,
			decisions,
			purposes: { quick_text: ["quick"] },
			summarize: () => new Promise<string>(() => undefined),
		});
		sent = run.sent;
		raiseOn(run, "移行");
		const other = run.service.newTask({ title: "別件" });
		run.service.raise({
			recommendation: REC,
			taskId: other.id,
			title: "別件の確認",
			markdown: BODY,
		});
		watching = true;
		await run.service.answer(1, "月曜にして");
		expect(seen[0]).toEqual({ decisions: 1, told: true });
		// Restarted: closed, and the answer still there.
		store.flush();
		expect(TaskStore.load(dir).store.wasClosed(1)).toBe(true);
		expect(DecisionLog.at(dir).search({ words: ["月曜にして"] })).toEqual([
			expect.objectContaining({ kind: "answer", escalation: 1 }),
		]);
	});
});

describe("routing task conditions to members", () => {
	const settle = () => new Promise((resolve) => setImmediate(resolve));
	const pull: PullFacts = {
		number: 42,
		url: "https://github.com/acme/app/pull/42",
		state: "open",
		review: "none",
		checks: "passing",
		unresolved: 0,
	};

	it.each([
		{
			name: "review threads while CI is running",
			facts: { ...pull, checks: "pending", unresolved: 1 } as const,
			action: "の未解決スレッドを読み",
		},
		{
			name: "failing CI",
			facts: { ...pull, checks: "failing" } as const,
			action: "の失敗したチェックのログを確認し",
		},
	])(
		"sends $name directly to the assigned member",
		async ({ facts, action }) => {
			const run = world();
			const task = run.service.newTask({ title: "A" });
			run.service.bindTask(task.id, [WORKER]);
			run.status(WORKER, "working");
			run.invariant.pulls.set(WORKER, facts);
			run.status(WORKER, "idle");
			await settle();
			const notices = run.to.filter((one) =>
				one.text.includes("のPRに対応が必要です"),
			);
			expect(notices).toEqual([
				{
					agent: WORKER,
					text: expect.stringContaining(`${pull.url} ${action}`),
				},
			]);
			expect(notices[0]?.text).toContain(
				`escalation new --task ${String(task.id)} --title "DevHub への要望: …"`,
			);
			expect(run.sent.join("\n")).not.toContain("[task.needs_handling");
		},
	);

	it("drops a queued PR reminder when the review threads have been resolved", async () => {
		const run = world({ maxRunning: 1 });
		const task = run.service.newTask({ title: "A" });
		const other = run.service.newTask({ title: "B" });
		run.service.bindTask(task.id, [WORKER]);
		run.service.bindTask(other.id, [OTHER]);
		run.status(WORKER, "working");
		run.status(OTHER, "working");
		run.invariant.pulls.set(WORKER, { ...pull, unresolved: 1 });
		run.status(WORKER, "idle");
		expect(run.service.task(task.id)?.queuedStart?.command.text).toContain(
			"未解決スレッド",
		);

		run.invariant.pulls.set(WORKER, pull);
		run.service.completeTask(other.id, "済み");
		run.service.observe();
		await settle();
		expect(run.sent.join("\n")).not.toContain("未解決スレッド");
	});

	// The queue is transparent: an open escalation exempts a task from
	// DevHub's reminders (nagging) only, at the moment the reminder would go,
	// slots free or full alike; a start or an instruction given still goes.
	it("drops a queued reminder once an escalation opens, and queues none while it is open", async () => {
		const run = world({ maxRunning: 1 });
		const task = run.service.newTask({ title: "A" });
		const other = run.service.newTask({ title: "B" });
		run.service.bindTask(task.id, [WORKER]);
		run.service.bindTask(other.id, [OTHER]);
		run.status(WORKER, "working");
		run.status(OTHER, "working");
		run.status(WORKER, "idle");
		expect(run.service.task(task.id)?.queuedStart?.needsHandling).toBeDefined();
		run.service.raise({
			recommendation: REC,
			taskId: task.id,
			title: "問い",
			markdown: BODY,
		});
		run.service.release();
		run.service.completeTask(other.id, "済み");
		run.service.observe();
		await settle();
		run.later(60_000);
		await settle();
		expect(run.to.filter((one) => one.agent === WORKER)).toEqual([]);
		expect(run.service.task(task.id)?.queuedStart).toBeUndefined();
		// With a slot free, the loop gives none either: the same rule.
		const free = world();
		const t = free.service.newTask({ title: "A" });
		free.service.bindTask(t.id, [WORKER]);
		free.service.raise({
			recommendation: REC,
			taskId: t.id,
			title: "問い",
			markdown: BODY,
		});
		free.service.release();
		free.status(WORKER, "working");
		free.status(WORKER, "idle");
		await settle();
		expect(free.to.filter((one) => one.agent === WORKER)).toEqual([]);
		expect(free.service.task(t.id)?.queuedStart).toBeUndefined();
	});

	it("still carries out an instruction given past the slots to a task with an escalation open, when a slot frees", async () => {
		const started: [number, QueuedStart][] = [];
		const run = world({
			maxRunning: 1,
			startQueued: (id, start) => {
				started.push([id, start]);
				return Promise.resolve("Sent");
			},
		});
		const task = run.service.newTask({ title: "A" });
		const other = run.service.newTask({ title: "B" });
		run.service.bindTask(task.id, [WORKER]);
		run.service.bindTask(other.id, [OTHER]);
		run.service.raise({
			recommendation: REC,
			taskId: task.id,
			title: "問い",
			markdown: BODY,
		});
		run.service.release();
		run.status(OTHER, "working");
		const send: QueuedStart = {
			at: 1,
			verb: "agent-send",
			command: { verb: "agent-send", agent: WORKER, text: "続けて" },
			caller: { agentId: ORCH, machine: "local" },
			prompt: "続けて",
		};
		run.service.queueStart(task.id, send);
		run.service.observe();
		expect(started).toEqual([]);
		// 処理中, as an instruction sent at once makes it, escalation or not.
		expect(run.service.taskStates().get(task.id)).toEqual({
			kind: "processing",
		});
		run.service.completeTask(other.id, "済み");
		expect(started).toEqual([[task.id, send]]);
	});

	it("queues the reminder when the only execution slot is in use", async () => {
		const run = world({ maxRunning: 1 });
		const task = run.service.newTask({ title: "A" });
		const other = run.service.newTask({ title: "B" });
		run.service.bindTask(task.id, [WORKER]);
		run.service.bindTask(other.id, [OTHER]);
		run.status(WORKER, "working");
		run.status(OTHER, "working");
		run.status(WORKER, "idle");
		// 処理中 as a reminder sent at once would make it: no queue state.
		expect(run.service.taskStates().get(task.id)?.kind).toBe("processing");
		expect(run.to.filter((one) => one.agent === WORKER)).toEqual([]);
		run.service.completeTask(other.id, "済み");
		run.service.observe();
		await settle();
		expect(run.to).toContainEqual({
			agent: WORKER,
			text: expect.stringContaining("完了報告"),
		});
	});

	it("sends the PR reminder only to the member who last worked on the task", async () => {
		const run = world();
		const task = run.service.newTask({ title: "A" });
		run.service.bindTask(task.id, [WORKER, OTHER]);
		run.status(WORKER, "working");
		run.status(OTHER, "working");
		run.invariant.pulls.set(OTHER, { ...pull, unresolved: 1 });
		run.status(OTHER, "idle");
		run.status(WORKER, "idle");
		await settle();
		expect(run.to.filter((one) => one.text.includes("未解決スレッド"))).toEqual(
			[
				{
					agent: WORKER,
					text: expect.stringContaining("成果と残作業をエスカレーション"),
				},
			],
		);
	});

	it("routes a queued reminder to the member who worked last while it waited", async () => {
		const THIRD = "c9d0e1f2-0000-4000-8000-000000000000";
		const run = world({ maxRunning: 1 });
		run.agents.push({
			id: THIRD,
			name: "agent c9",
			workspaceId: "w",
			workspaceLabel: "w",
			status: "idle",
			stopping: false,
		});
		const task = run.service.newTask({ title: "A" });
		const other = run.service.newTask({ title: "B" });
		run.service.bindTask(task.id, [WORKER, OTHER]);
		run.service.bindTask(other.id, [THIRD]);
		run.status(THIRD, "working");
		run.status(WORKER, "working");
		run.status(WORKER, "idle");
		expect(run.service.task(task.id)?.queuedStart?.command.agent).toBe(WORKER);

		run.status(OTHER, "working");
		run.status(OTHER, "idle");
		run.service.completeTask(other.id, "済み");
		run.service.observe();
		await settle();
		expect(
			run.to.filter((one) => one.text.includes("が止まったままで")),
		).toEqual([
			{
				agent: OTHER,
				text: expect.stringContaining("成果と残作業をエスカレーション"),
			},
		]);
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
		expect(noted[0]!.line).toContain("実行枠 2/1");
		expect(noted[0]!.line).toContain(`%${String(a.id)}: agent new --task`);
		expect(noted[0]!.line).toContain(
			`%${String(b.id)}: DevHub の実行枠を通らずに動き出した`,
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

describe("closed escalations: removed from the store, nothing kept", () => {
	it("an answer or a withdrawal removes it; the log keeps only the master's answer", async () => {
		const decisions = DecisionLog.inMemory();
		const run = world({ decisions });
		const task = run.service.newTask({ title: "移行" });
		const asked = run.service.raise({
			recommendation: { ...REC, option: "進める" },
			taskId: task.id,
			title: "進めるか",
			markdown: BODY,
			options: ["進める", "止める"],
		});
		await run.service.answer(asked.id, "止める");
		await tick();
		expect(run.service.escalations()).toEqual([]);
		expect(run.service.escalation(asked.id)).toBeUndefined();
		const withdrawn = run.service.raise({
			recommendation: REC,
			taskId: task.id,
			title: "取り下げるもの",
			markdown: BODY,
		});
		run.service.withdraw(withdrawn.id, "要らなくなった");
		expect(run.service.escalations()).toEqual([]);
		expect(decisions.search({ limit: 100 }).map((one) => one.kind)).toEqual([
			"answer",
		]);
		// A late answer is refused as closed.
		await expect(run.service.answer(asked.id, "進める")).rejects.toThrow(
			/already closed/u,
		);
		await expect(run.service.answer(99, "はい")).rejects.toThrow(
			/there is no escalation #99/u,
		);
	});

	it("a leader's answer for the master is not a decision of theirs", async () => {
		const decisions = DecisionLog.inMemory();
		const run = world({ decisions });
		const task = run.service.newTask({ title: "移行" });
		const asked = run.service.raise({
			recommendation: REC,
			taskId: task.id,
			title: "期限を月曜にする",
			markdown: BODY,
			byDevhub: true,
		});
		await run.service.answerFor(asked.id, "はい", {
			agentId: "handler-1",
			reason: "前の答えから",
		});
		expect(run.service.escalations()).toEqual([]);
		expect(decisions.search()).toEqual([]);
		expect(
			run.service.taskWire(run.service.task(task.id)!).escalations,
		).toEqual([]);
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
		const second = run.service.raise(
			{
				recommendation: REC,
				taskId: other.id,
				about: [task.id],
				title: "二つ目",
				markdown: BODY,
				byDevhub: true,
			},
			{ autoAfter: true },
		);
		expect(run.service.escalation(second.id)).toMatchObject({
			after: [first.id],
		});
		await run.service.answer(first.id, "止める");
		const shown = run.service.escalation(second.id)!;
		expect(isOpen(shown)).toBe(true);
		expect(shown.after).toBeUndefined();
		expect(run.service.escalations().map((one) => one.id)).toEqual([second.id]);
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

	it("is a line in the one event queue: its task is 確認中 while the router is at work, and never read as stuck", () => {
		const run = world();
		run.status(ORCH, "working");
		const one = raised(run);
		expect(run.service.taskStates().get(one.taskId)).toEqual({
			kind: "checking",
		});
		run.status(ORCH, "idle");
		expect(run.sent.join("\n")).toContain("[custom.escalation_screening]");
		expect(run.sent.join("\n")).not.toContain("not_blocked");
	});

	it("is 確認中 still once the router has read it and not decided, and 回答待ち only when passed to the person", () => {
		const run = world();
		const one = raised(run);
		run.status(ORCH, "working");
		run.status(ORCH, "idle");
		const kind = () => run.service.taskStates().get(one.taskId)?.kind;
		expect(kind()).toBe("checking");
		run.service.screen(one.id, "release", ORCH, "取り消せない");
		expect(kind()).toBe("answer");
	});

	// The master: an escalation sat `screening` for almost a day, its task
	// 確認待ち 5 and 7 — past the 3 the queue held — and no leader ever got
	// it: its line was sent once, at raise, and once gone (read and left
	// undecided, dropped, a restart) nothing sent it again.
	it("is sent to the leader again when its line is gone, and passed to the person after SCREENING_TRIES with no verdict", () => {
		const run = world();
		const one = raised(run);
		const lines = () =>
			run.sent.filter((text) => text.includes("[custom.escalation_screening]"))
				.length;
		expect(lines()).toBe(1);
		for (let tries = 2; tries <= SCREENING_TRIES; tries += 1) {
			// A leader read it and ended its turn with no verdict.
			run.status(ORCH, "working");
			run.status(ORCH, "idle");
			run.service.observe();
			expect(lines()).toBe(tries);
			expect(run.service.escalation(one.id)?.screening).toBeDefined();
		}
		expect(
			run.logs.some((line) =>
				/no verdict came \(return, answer or release\): sent again/u.test(line),
			),
		).toBe(true);
		run.status(ORCH, "working");
		run.status(ORCH, "idle");
		run.service.observe();
		// Never left off the board: the person has it, with why.
		const passed = run.service.escalation(one.id)!;
		expect(escalationState(passed)).toBe("open");
		expect(passed.screened?.by).toBe("devhub");
		expect(passed.screened?.reason).toMatch(/3 回送ったが判断がなかった/u);
		expect(run.service.taskStates().get(one.taskId)?.kind).toBe("answer");
		expect(lines()).toBe(SCREENING_TRIES);
		expect(
			run.logs.some((line) => /DevHub bug \(screening_stalled\)/u.test(line)),
		).toBe(true);
	});

	it("is sent to the leader again after a restart: the queues are not kept, the escalation is", () => {
		const first = world();
		const one = raised(first);
		// The new DevHub's first look sends it again.
		const run = world({ store: first.store });
		const screening = () =>
			run.to.filter((sent) =>
				sent.text.includes("[custom.escalation_screening]"),
			);
		expect(screening()).toHaveLength(1);
		expect(screening()[0]!.text).toContain(`!${String(one.id)}`);
		expect(run.logs.some((line) => /its line is in no queue/u.test(line))).toBe(
			true,
		);
		// Once: its line is in the queue now.
		run.service.observe();
		expect(screening()).toHaveLength(1);
	});

	it("keeps a reversible escalation with the leader when screening retries run out", () => {
		const run = world();
		const task = run.service.newTask({ title: "実装と検証" });
		run.service.bindTask(task.id, [WORKER]);
		const report = run.service.raise({
			taskId: task.id,
			title: "検証の順番を決める",
			markdown: BODY,
			recommendation: REC,
			agentId: WORKER,
			screeningBy: WORKER,
		});
		for (let tries = 0; tries < SCREENING_TRIES; tries += 1) {
			run.status(ORCH, "working");
			run.status(ORCH, "idle");
		}
		run.service.observe();
		expect(escalationState(run.service.escalation(report.id)!)).toBe(
			"screening",
		);
		expect(
			run.service
				.eventLog(100)
				.filter((entry) => entry.event.kind === "screening_stalled"),
		).toHaveLength(1);
	});

	// Off + a pin drives that one task to its end: its worker's question too.
	it("goes to the leader while off when its task is pinned, and is held while off when it is not", () => {
		const run = world();
		run.service.setMode("off");
		const lines = () =>
			run.to.filter((one) => one.text.includes("[custom.escalation_screening]"))
				.length;
		const held = raised(run);
		run.status(ORCH, "idle");
		expect(lines()).toBe(0);
		run.service.setPinned(held.taskId, true);
		run.service.observe();
		expect(lines()).toBe(1);
		expect(
			run.to.find((one) => one.text.includes("[custom.escalation_screening]"))!
				.text,
		).toContain(`!${String(held.id)}`);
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

	it("keeps a returned brief for its original member to edit and resubmit", () => {
		const decisions = DecisionLog.inMemory();
		const run = world({ decisions });
		const one = raised(run);
		const done = run.service.screen(one.id, "return", ORCH, "根拠がない");
		expect(escalationState(done)).toBe("returned");
		expect(done.returned).toMatchObject({
			by: ORCH,
			reason: "根拠がない",
			member: WORKER,
		});
		expect(decisions.search()).toEqual([]);
		expect(run.sent.join("\n")).toMatch(/差し戻します[\s\S]*根拠がない/u);
		expect(run.service.escalation(one.id)?.question.markdown).toBe(BODY);
		expect(() =>
			run.service.reviseEscalation(one.id, OTHER, { markdown: BODY }),
		).toThrow(/only be revised/u);
		const appendix = BODY + "\n\n検証結果を追記。";
		const revised = run.service.reviseEscalation(one.id, WORKER, {
			markdown: appendix,
		});
		expect(revised.id).not.toBe(one.id);
		expect(run.service.escalation(one.id)).toBeUndefined();
		expect(revised).toMatchObject({
			recommendation: one.recommendation,
			question: { markdown: appendix },
			screening: { by: WORKER },
		});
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
		expect(decisions.search()).toEqual([]);
	});

	it("the person's answer to it goes to the worker as typed; the router is told, as of a fork; the decision log keeps it", async () => {
		const decisions = DecisionLog.inMemory();
		const run = world({ decisions });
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
			/\[リーダー\] !1: マスターが答えた \(.* に直接届いている。中継は要らない\)[^\n]*夜間にやってください/u,
		);
		await tick();
		expect(
			decisions
				.search()
				.map((one) => one.text)
				.join("\n"),
		).toContain("夜間にやってください");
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

	it("leaves a question alone while the person has an unsent answer to it", async () => {
		const run = world();
		const task = run.service.newTask({ title: "移行" });
		run.service.bindTask(task.id, [WORKER]);
		const one = run.service.raise({
			recommendation: { ...REC, reversible: true },
			taskId: task.id,
			title: "名前を決める",
			markdown: BODY,
			agentId: WORKER,
		});
		run.service.setTyping([one.id]);
		await expect(
			run.service.answerFor(one.id, "はい", {
				agentId: ORCH,
				reason: "決定 12 による",
			}),
		).rejects.toThrow(/unsent draft/);
		expect(() => run.service.withdraw(one.id, undefined)).toThrow(
			/unsent draft/,
		);
		expect(run.service.escalation(one.id)).toBeDefined();
		// The draft sent or cleared: the lock goes with it.
		run.service.setTyping([]);
		const done = await run.service.answerFor(one.id, "はい", {
			agentId: ORCH,
			reason: "決定 12 による",
		});
		expect(done.escalation.answer?.by?.kind).toBe("router");
	});
});

describe("task drop: the leader removes a task whose cards are someone else's", () => {
	const theirs = () => [issue({ assignedToMe: false, assignees: ["carol"] })];

	it("never drops one by itself, however long it sits", () => {
		const run = world({ items: theirs() });
		const task = run.service.newTask({ title: "誰かの", links: [ISSUE_URL] });
		run.clock.now += 24 * 60 * 60_000;
		run.service.observe();
		expect(run.service.task(task.id)).toBeDefined();
	});

	it("drops it: not done, logged, nothing said", () => {
		const run = world({ items: theirs() });
		const task = run.service.newTask({ title: "誰かの", links: [ISSUE_URL] });
		run.service.observe();
		run.service.dropTask(task.id);
		expect(run.service.task(task.id)).toBeUndefined();
		expect(run.logs).toContainEqual(
			expect.stringMatching(
				/%1「誰かの」dropped by the leader: every root card is assigned to someone else/u,
			),
		);
		expect(run.sent).toEqual([]);
	});

	it("refuses one with no card, one with a card of the person's, and one an agent runs on", () => {
		const run = world({ items: theirs() });
		const bare = run.service.newTask({ title: "カードなし" });
		expect(() => run.service.dropTask(bare.id)).toThrow(/カードがない/u);
		const mine = run.service.newTask({
			title: "自分の",
			links: ["https://github.com/acme/app/issues/124"],
		});
		run.invariant.items = [
			...theirs(),
			issue({
				item: {
					repo: "acme/app",
					number: 124,
					title: "自分の",
					url: "https://github.com/acme/app/issues/124",
				},
			}),
		];
		run.service.observe();
		expect(() => run.service.dropTask(mine.id)).toThrow(
			/すべてのルートカードが他の人の担当/u,
		);
		const worked = run.service.newTask({
			title: "着手済み",
			links: [ISSUE_URL],
		});
		run.service.bindTask(worked.id, [WORKER]);
		expect(() => run.service.dropTask(worked.id)).toThrow(
			/エージェントが動いている/u,
		);
		expect(run.service.task(worked.id)).toBeDefined();
		expect(run.service.task(mine.id)).toBeDefined();
	});
});

describe("the task's cards: one lane set for state, gates, nudges and the start", () => {
	const PR5 = "https://github.com/acme/app/pull/5";
	const FOREIGN = "https://github.com/other/lib/issues/3";
	const ISSUE_OTHER = "https://github.com/acme/app/issues/7";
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
			quietLanes: ["ほぼ完了"],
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
		run.invariant.items = [card(ISSUE_URL), card(ISSUE_OTHER)];
		const workable = run.service.newTask({
			title: "W",
			links: [ISSUE_OTHER],
		});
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
		).toThrow(/itself waits on %1, which the gate holds/u);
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
		// The one task of the item is the one DevHub adopted it into.
		const task = run.service
			.tasks()
			.find((one) => one.links.includes(ISSUE_URL))!;
		run.service.addEdges([{ from: taskRef(before.id), to: taskRef(task.id) }]);
		run.later(61_000);
		expect(lines(run, task.id)).not.toContain("blocked_no_gate");
	});

	it("takes the gates off a task no longer blocked, logged and not a decision", () => {
		const { run, decisions } = cards([card(ISSUE_URL, { lane: "Blocked" })]);
		const task = run.service.newTask({ title: "B", links: [ISSUE_URL] });
		run.service.observe();
		run.service.newGate(external(task.id));
		run.later(1_000);
		expect(run.service.gates()).toHaveLength(1);
		run.invariant.items = [card(ISSUE_URL, { lane: "In Progress" })];
		run.later(1_000);
		expect(run.service.gates()).toEqual([]);
		expect(decisions.search()).toEqual([]);
		expect(run.logs).toContainEqual(
			expect.stringMatching(
				/を %1 から外した: カードがもうブロックされていない \(作業できるカードがある\)/u,
			),
		);
	});

	const removals = (run: ReturnType<typeof world>) =>
		run.service.events
			.recent(100)
			.flatMap((one) =>
				one.event.type === "custom.gate_removed" ? [one.event.text] : [],
			);

	it("removes a stored checks- gate at startup, and tells the orchestrator", () => {
		// Stored before the rule: written with no rule to refuse it.
		const store = TaskStore.inMemory();
		const task = store.createTask({ title: "B" }, 1);
		store.createGate(
			{
				...external(task.id),
				conditions: [{ kind: "checks-passed", item: PR5 }],
			},
			1,
		);
		const { run } = cards([], { store, gateRule: true });
		run.service.observe();
		expect(run.service.gates()).toEqual([]);
		expect(removals(run)).toContainEqual(
			expect.stringMatching(/%1 から外した: checks-passed: は廃止/u),
		);
		expect(store.file.gateNotices).toBeUndefined();
	});

	it("removes a changed: gate once its item becomes the task's own card", () => {
		const { run } = cards([
			card(ISSUE_URL, { lane: "Blocked" }),
			card(PR5, { lane: "Blocked" }),
		]);
		const task = run.service.newTask({ title: "B", links: [ISSUE_URL] });
		run.service.observe();
		run.service.newGate({
			...external(task.id),
			conditions: [{ kind: "changed", item: PR5 }],
		});
		run.later(1_000);
		expect(run.service.gates()).toHaveLength(1);
		run.invariant.items = [
			card(ISSUE_URL, { lane: "Blocked", related: [PR5] }),
			card(PR5, { lane: "Blocked" }),
		];
		run.later(1_000);
		expect(run.service.gates()).toEqual([]);
		expect(removals(run)).toContainEqual(
			expect.stringMatching(/はタスク自身のカード/u),
		);
	});

	it("keeps a removed gate's notice until an orchestrator is assigned", () => {
		const { run } = cards([card(ISSUE_URL, { lane: "Blocked" })]);
		const task = run.service.newTask({ title: "B", links: [ISSUE_URL] });
		run.service.observe();
		run.service.newGate(external(task.id));
		run.service.release();
		run.invariant.items = [card(ISSUE_URL, { lane: "In Progress" })];
		run.later(1_000);
		expect(run.service.gates()).toEqual([]);
		expect(removals(run)).toEqual([]);
		expect(run.store.file.gateNotices).toHaveLength(1);
		run.service.assign(ORCH);
		expect(removals(run)).toContainEqual(
			expect.stringMatching(/カードがもうブロックされていない/u),
		);
		expect(run.store.file.gateNotices).toBeUndefined();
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
		expect(
			run.service.taskWire(run.service.task(task.id)!).needsAction,
		).toContain("blocked_no_gate");
	});

	it("observes work on a blocked task without sending reminders while it is blocked", () => {
		const { run } = cards([card(ISSUE_URL, { lane: "Blocked" })], {
			worker: { status: "working" },
		});
		const task = run.service.newTask({ title: "B", links: [ISSUE_URL] });
		run.service.bindTask(task.id, [WORKER]);
		run.later(61_000);
		expect(run.service.taskStates().get(task.id)).toEqual({
			kind: "processing",
		});
		run.status(WORKER, "idle");
		expect(run.service.taskStates().get(task.id)?.kind).toBe("waiting");
		expect(
			run.to.filter(
				(one) => one.agent === WORKER && one.text.includes("が止まったままで"),
			),
		).toEqual([]);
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
			card(ISSUE_OTHER, { assignedToMe: false, assignees: ["carol"] }),
		]);
		const parked = run.service.newTask({ title: "P", links: [ISSUE_URL] });
		const theirs = run.service.newTask({ title: "T", links: [ISSUE_OTHER] });
		run.later(61_000);
		expect(lines(run, parked.id)).not.toContain("not_blocked");
		expect(lines(run, theirs.id)).not.toContain("not_blocked");
		expect(run.service.taskWire(run.service.task(parked.id)!).cardsHold).toBe(
			"寝かせ中",
		);
		run.invariant.items = [
			card(ISSUE_URL),
			card(ISSUE_OTHER, { assignedToMe: false }),
		];
		run.later(61_000);
		expect(lines(run, parked.id)).toContain("not_blocked");
	});

	it("still says ci_failing and links_closed of a task whose cards are not the person's: only not_blocked is silenced", () => {
		const failing = card(PR5, {
			projects: [],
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
		const { run } = cards([
			card(ISSUE_URL, { assignedToMe: false, related: [PR5] }),
			failing,
		]);
		const task = run.service.newTask({ title: "T", links: [ISSUE_URL] });
		run.later(61_000);
		expect(lines(run, task.id)).toContain("ci_failing");
		expect(lines(run, task.id)).not.toContain("not_blocked");
		run.invariant.items = [
			card(ISSUE_URL, { assignedToMe: false, state: "closed" }),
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
		expect(told).not.toContain(`%${String(free.id)}`);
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
		expect(run.service.taskWire(pinnedFree).needsAction).toBe("not_blocked");
		expect(told).toContain("[gate.check]");
		// The check carries the pinned task's gates only; the review is whole.
		const checks = run.sent.filter((one) => one.startsWith("[gate.check]"));
		expect(checks.join("\n")).toContain("Bob");
		expect(checks.join("\n")).not.toContain("Carol");
		expect(told).not.toContain(
			`[task.needs_handling[not_blocked]] %${String(rest.id)}`,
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
		expect(bug?.question.markdown).toContain(`%${String(task.id)}`);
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
		const task = run.service.newTask({ title: "API整理", links: [ISSUE_URL] });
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
		// The workflow is read from the pass that landed: one reading later.
		run.service.observe();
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

describe("adopting items: one task per item", () => {
	it("makes one task for an item however many times it is read, and none beside a task that links it unread", () => {
		const run = world({ items: [issue(), issue()] });
		run.later(1_000);
		run.later(1_000);
		expect(run.service.tasks()).toHaveLength(1);
		// An item a task links whose card is not read yet is that task's.
		const other = "https://github.com/acme/app/issues/456";
		run.service.newTask({ title: "手で作った", links: [other] });
		run.invariant.items = [
			issue(),
			issue({
				item: { repo: "acme/app", number: 456, title: "x", url: other },
			}),
		];
		run.later(1_000);
		expect(run.service.tasks()).toHaveLength(2);
	});

	it("makes n tasks for n unowned items in one reading, however the commits re-read the invariant", () => {
		const url = (n: number) =>
			`https://github.com/acme/app/issues/${String(n)}`;
		const item = (n: number) =>
			issue({
				item: {
					repo: "acme/app",
					number: n,
					title: `t${String(n)}`,
					url: url(n),
				},
			});
		const run = world({ items: [] });
		run.invariant.items = [item(201), item(202), item(203), item(204)];
		run.later(1_000);
		const links = run.service.tasks().map((one) => one.links.join());
		expect(links.toSorted()).toEqual([201, 202, 203, 204].map(url));
	});

	it("refuses task new for an item an open task has, naming it", () => {
		const run = world({ items: [] });
		run.service.newTask({ title: "A", links: [ISSUE_URL] });
		expect(() =>
			run.service.newTask({ title: "B", links: [ISSUE_URL] }),
		).toThrow(/already linked by %/u);
	});
});

describe("the plan's dependencies and GitHub's blocked-by, one graph", () => {
	const A = "https://github.com/acme/app/issues/1";
	const B = "https://github.com/acme/app/issues/2";
	const C = "https://github.com/acme/lib/issues/3";
	const read = (
		url: string,
		number: number,
		blockedBy: ItemFacts["blockedBy"],
	): ItemFacts =>
		issue({
			item: { repo: "acme/app", number, title: `#${String(number)}`, url },
			nodeId: `N${String(number)}`,
			...(blockedBy === undefined ? {} : { blockedBy }),
		});
	const settle = () => new Promise((resolve) => setImmediate(resolve));

	function fakeGitHub() {
		const writes: BlockedByWrite[][] = [];
		const refuse = new Set<string>();
		return {
			writes,
			refuse,
			writeBlockedBy: (changes: readonly BlockedByWrite[]) => {
				writes.push([...changes]);
				return Promise.resolve(
					changes.flatMap((one, at) =>
						refuse.has(one.blockingIssueId)
							? [{ at, reason: "no permission" }]
							: [],
					),
				);
			},
		};
	}

	it("imports GitHub's blocker as an edge, and a blocker with no task as a task before it, in one change", async () => {
		const gh = fakeGitHub();
		const run = world({ items: [], writeBlockedBy: gh.writeBlockedBy });
		const a = run.service.newTask({ title: "A", links: [A] });
		const b = run.service.newTask({ title: "B", links: [B] });
		run.invariant.items = [
			read(A, 1, [
				{ id: "N2", url: B, open: true },
				{ id: "N3", url: C, title: "lib を直す", open: true },
			]),
			read(B, 2, []),
		];
		run.later(1_000);
		run.service.githubPolled();
		const tasks = run.service.taskWires();
		const made = tasks.find((one) => one.links.includes(C))!;
		expect(made.title).toBe("lib を直す");
		const after = tasks
			.find((one) => one.id === a.id)!
			.plan.after.map((one) => one.ref)
			.sort();
		expect(after).toEqual([`t${String(b.id)}`, `t${String(made.id)}`].sort());
		// Just above the task it blocks.
		expect(run.service.task(made.id)!.priority).toBeGreaterThan(
			run.service.task(a.id)!.priority!,
		);
		expect(gh.writes).toEqual([]);
		expect(
			run.to.some(
				(one) => one.agent === ORCH && one.text.includes("依存の GitHub 同期"),
			),
		).toBe(true);
		// Read again: nothing more to do.
		run.service.githubPolled();
		await settle();
		expect(run.service.taskWires()).toHaveLength(tasks.length);
		expect(gh.writes).toEqual([]);
	});

	it("writes DevHub's edge to GitHub; a removal crosses only once both had it; no ping-pong", async () => {
		const gh = fakeGitHub();
		const run = world({ items: [], writeBlockedBy: gh.writeBlockedBy });
		const a = run.service.newTask({ title: "A", links: [A] });
		const b = run.service.newTask({ title: "B", links: [B] });
		run.service.addEdges([{ from: taskRef(b.id), to: taskRef(a.id) }]);
		run.invariant.items = [read(A, 1, []), read(B, 2, [])];
		run.later(1_000);
		run.service.githubPolled();
		await settle();
		expect(gh.writes).toEqual([
			[{ kind: "add", issueId: "N1", blockingIssueId: "N2" }],
		]);
		// GitHub not read back yet: its old answer changes nothing, however
		// many readings give it (settling until the write shows).
		for (let poll = 0; poll < 6; poll++) run.service.githubPolled();
		await settle();
		const after = () =>
			run.service
				.taskWires()
				.find((one) => one.id === a.id)!
				.plan.after.map((one) => one.ref);
		expect(after()).toEqual([`t${String(b.id)}`]);
		expect(gh.writes).toHaveLength(1);
		// GitHub has it now: agreed.
		run.invariant.items = [
			read(A, 1, [{ id: "N2", url: B, open: true }]),
			read(B, 2, []),
		];
		run.service.githubPolled();
		await settle();
		expect(gh.writes).toHaveLength(1);
		// Taken off on GitHub: the edge goes, and nothing is written.
		run.invariant.items = [read(A, 1, []), read(B, 2, [])];
		run.service.githubPolled();
		await settle();
		expect(after()).toEqual([]);
		expect(gh.writes).toHaveLength(1);
	});

	it("takes a pair off GitHub when DevHub takes the edge off; says a refused write once, never as an escalation", async () => {
		const gh = fakeGitHub();
		const run = world({ items: [], writeBlockedBy: gh.writeBlockedBy });
		const a = run.service.newTask({ title: "A", links: [A] });
		const b = run.service.newTask({ title: "B", links: [B] });
		run.invariant.items = [
			read(A, 1, [{ id: "N2", url: B, open: true }]),
			read(B, 2, []),
		];
		run.later(1_000);
		run.service.githubPolled();
		await settle();
		run.service.editEdges({
			add: [],
			remove: [{ from: taskRef(b.id), to: taskRef(a.id) }],
		});
		gh.refuse.add("N2");
		run.service.githubPolled();
		await settle();
		expect(gh.writes).toEqual([
			[{ kind: "remove", issueId: "N1", blockingIssueId: "N2" }],
		]);
		const told = () =>
			run.to.filter((one) => one.text.includes("消せなかった")).length;
		expect(told()).toBe(1);
		// Not tried again within the hour, not said again, not imported back.
		run.service.githubPolled();
		run.service.githubPolled();
		await settle();
		expect(gh.writes).toHaveLength(1);
		expect(told()).toBe(1);
		expect(
			run.service.taskWires().find((one) => one.id === a.id)!.plan.after,
		).toEqual([]);
		expect(run.service.escalations()).toEqual([]);
	});

	it("does not make a blocker's task again once it was dropped, while GitHub keeps the pair", async () => {
		const gh = fakeGitHub();
		const run = world({ items: [], writeBlockedBy: gh.writeBlockedBy });
		run.service.newTask({ title: "A", links: [A] });
		run.invariant.items = [
			read(A, 1, [{ id: "N3", url: C, title: "lib", open: true }]),
		];
		run.later(1_000);
		run.service.githubPolled();
		const made = run.service.taskWires().find((one) => one.links.includes(C))!;
		run.service.dropTask(made.id, true);
		run.service.githubPolled();
		run.service.githubPolled();
		await settle();
		expect(run.service.taskWires().some((one) => one.links.includes(C))).toBe(
			false,
		);
		expect(gh.writes).toEqual([]);
	});

	it("says once when GitHub refused the blockers' field, and syncs nothing", () => {
		const run = world({
			items: [],
			blockedByProblem: () => "GitHub refused an Issue's blockedBy",
		});
		run.later(1_000);
		run.service.githubPolled();
		run.service.githubPolled();
		expect(
			run.to.filter((one) => one.text.includes("refused an Issue's blockedBy")),
		).toHaveLength(1);
	});
});

describe("adopting items: project-items#109", () => {
	it("makes one task each for many items found in one reading, not a staircase of duplicates", () => {
		const url = (n: number) =>
			`https://github.com/acme/app/issues/${String(n)}`;
		const numbers = [1, 2, 3, 4, 5, 6, 7];
		const run = world({ items: [] });
		run.invariant.items = numbers.map((n) =>
			issue({
				item: {
					repo: "acme/app",
					number: n,
					title: `t${String(n)}`,
					url: url(n),
				},
			}),
		);
		run.later(1_000);
		run.later(1_000);
		const links = run.service.tasks().map((one) => one.links.join());
		expect(links.toSorted()).toEqual(numbers.map(url));
	});
});

describe("the loop: one pass decides every task (docs/orchestrator.md, 「The loop」)", () => {
	const settle = () => new Promise((resolve) => setImmediate(resolve));
	/** A world whose fork handlers start at once and end when told. */
	const forkWorld = () => {
		const started: string[] = [];
		const firsts = new Map<string, string>();
		const ends = new Map<string, (summary: string) => void>();
		const run: ReturnType<typeof world> = world({
			forks: {
				problem: () => undefined,
				start: (request) => {
					const id = `f${String(started.length)}${"0".repeat(30)}`;
					started.push(id);
					firsts.set(id, request.text);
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
		/** Each running handler's pass: `act` in it, then its end. */
		const pass = async (act: () => void = () => undefined) => {
			const id = started.at(-1)!;
			run.status(id, "working");
			act();
			run.status(id, "idle");
			ends.get(id)!("済み");
			await settle();
			await settle();
			run.later(1_000);
			await settle();
		};
		return { run, started, firsts, pass };
	};
	const state = (run: ReturnType<typeof world>, id: number) =>
		run.service.taskStates().get(id)?.kind;
	const ruleOf = (run: ReturnType<typeof world>, id: number) =>
		run.service
			.escalations()
			.filter((one) => one.taskId === id && one.byDevhub === true);

	it("hands a task with no member to the leader to start one: never 放置", async () => {
		const { run, started, firsts } = forkWorld();
		const task = run.service.newTask({ title: "新しい仕事" });
		run.service.observe();
		await settle();
		run.later(1_000);
		await settle();
		expect(started).toHaveLength(1);
		expect(firsts.get(started[0]!)).toContain("[task.needs_handling");
		expect(firsts.get(started[0]!)).toContain("エージェントを付けて進める");
		expect(state(run, task.id)).toBe("checking");
	});

	it("hands the leader a task whose bound agent is live but not idle (error), or never worked on it", async () => {
		const run = world();
		const broken = run.service.newTask({ title: "壊れた担当" });
		run.service.bindTask(broken.id, [WORKER]);
		run.status(WORKER, "error");
		const fresh = run.service.newTask({ title: "まだ動いていない担当" });
		run.service.bindTask(fresh.id, [OTHER]);
		run.service.observe();
		await settle();
		for (const one of [broken, fresh]) {
			expect(state(run, one.id)).not.toBe("neglected");
			expect(run.sent.join("\n")).toContain(
				`%${String(one.id)}「${one.title}」`,
			);
		}
		expect(run.to.filter((one) => one.agent !== ORCH)).toEqual([]);
	});

	it("reminds a task's idle member with no escalation to continue or escalate", async () => {
		const run = world();
		const task = run.service.newTask({ title: "A" });
		run.service.bindTask(task.id, [WORKER]);
		run.status(WORKER, "working");
		run.status(WORKER, "idle");
		await settle();
		expect(run.to).toContainEqual({
			agent: WORKER,
			text: expect.stringContaining("成果と残作業をエスカレーション"),
		});
		expect(run.sent.join("\n")).not.toContain("[task.needs_handling");
	});

	it("skips a task that is running, or has an escalation open", async () => {
		const run = world();
		const running = run.service.newTask({ title: "動いている" });
		run.service.bindTask(running.id, [WORKER]);
		run.status(WORKER, "working");
		const asking = run.service.newTask({ title: "聞いている" });
		run.service.bindTask(asking.id, [OTHER]);
		run.service.raise({
			recommendation: REC,
			taskId: asking.id,
			title: "q",
			markdown: BODY,
			agentId: OTHER,
		});
		run.status(OTHER, "working");
		run.status(OTHER, "idle");
		run.later(61_000);
		await settle();
		expect(state(run, running.id)).toBe("processing");
		expect(state(run, asking.id)).toBe("answer");
		expect(run.to.filter((one) => one.agent !== ORCH)).toEqual([]);
		expect(run.sent.join("\n")).not.toContain("[task.needs_handling");
	});

	it("offers a task with no member to the leader again as each pass ends without a start, and raises nothing for inactivity", async () => {
		const { run, started, pass } = forkWorld();
		const task = run.service.newTask({ title: "誰も付けない" });
		run.service.observe();
		await settle();
		// The router takes devhub.init first; then the line goes to a handler.
		run.later(1_000);
		await settle();
		expect(started).toHaveLength(1);
		// A pass that moves nothing: the retry, to a fresh handler.
		await pass();
		expect(started).toHaveLength(2);
		// Each pass that ends with no member: the leader is asked again at
		// once, with no escalation, without limit.
		for (let count = 1; count <= 4; count += 1) {
			const before = started.length;
			await pass();
			expect(started.length).toBeGreaterThan(before);
			expect(ruleOf(run, task.id)).toEqual([]);
		}
	});

	it("offers an ownerless ephemeral task to the leader like any other, and raises nothing for inactivity", async () => {
		const { run, started, pass } = forkWorld();
		run.service.events.dispatch({
			type: "timer.elapsed",
			name: "slack",
			interval: "1h",
			source: "settings",
		});
		await settle();
		expect(started).toHaveLength(1);
		let made = 0;
		await pass(() => {
			made = run.service.newTask(
				{ title: "Slack を読む", ephemeral: true },
				"fork-1",
			).id;
		});
		for (let at = 0; at < 4 && started.length > 1; at += 1) await pass();
		const settled = started.length;
		for (let at = 0; at < 4; at += 1) {
			run.later(31_000);
			await settle();
		}
		expect(started).toHaveLength(settled);
		expect(
			run.service
				.escalations()
				.filter((one) => one.taskId === made && one.rule !== undefined),
		).toEqual([]);
	});

	it("raises task-needs-handling when a queued start keeps failing, instead of looping through the leader", async () => {
		const run = world({
			startQueued: () => Promise.reject(new Error("no such profile")),
		});
		const task = run.service.newTask({ title: "起動できない" });
		const start: QueuedStart = {
			at: 1,
			verb: "agent-new",
			command: {
				verb: "agent-new",
				workspace: "w",
				profile: "claude",
				presentation: "gui",
				managed: true,
				task: task.id,
				prompt: "やる",
			},
			caller: { agentId: ORCH, machine: "local" },
			profile: "claude",
			prompt: "やる",
		};
		// The leader asks for a start; it fails: the leader is told, and asks again.
		run.service.queueStart(task.id, start);
		await settle();
		run.later(1_000);
		expect(ruleOf(run, task.id)).toEqual([]);
		run.service.queueStart(task.id, start);
		await settle();
		run.later(1_000);
		expect(ruleOf(run, task.id)).toContainEqual(
			expect.objectContaining({
				rule: `task-needs-handling %${String(task.id)}`,
			}),
		);
		expect(state(run, task.id)).toBe("answer");
	});

	it("in off, holds the leader's line and DevHub's reminder: 確認中 / 処理中, never 放置", async () => {
		const run = world();
		run.service.setMode("off");
		const none = run.service.newTask({ title: "担当なし" });
		const idle = run.service.newTask({ title: "担当あり" });
		run.service.bindTask(idle.id, [WORKER]);
		run.status(WORKER, "working");
		run.status(WORKER, "idle");
		run.service.observe();
		await settle();
		expect(state(run, none.id)).toBe("checking");
		expect(state(run, idle.id)).toBe("processing");
		expect(run.to.filter((one) => one.agent === WORKER)).toEqual([]);
	});
});

describe("the watch on working members: waiting where it should not", () => {
	const settle = () => new Promise((resolve) => setImmediate(resolve));
	function watched(
		reply: string,
		options: { mode?: "off"; status?: string } = {},
	) {
		let activity = "[assistant] 待つ";
		const asked: string[] = [];
		const run = world({
			summarize: (prompt) => {
				asked.push(prompt);
				return Promise.resolve(reply);
			},
			activity: () => activity,
		});
		const task = run.service.newTask({ title: "A" });
		run.service.bindTask(task.id, [WORKER]);
		if (options.mode !== undefined) run.service.setMode(options.mode);
		run.status(WORKER, options.status ?? "working");
		const told = () =>
			run.to.filter(
				(one) => one.agent === WORKER && one.text.includes("DevHub より"),
			);
		const look = async () => {
			run.later(WAIT_CHECK_MS);
			run.service.observe();
			await settle();
		};
		return {
			run,
			task,
			asked,
			told,
			look,
			change: (text: string) => {
				activity = text;
			},
		};
	}

	it("tells a member whose turn ended only to wait on a background task not to, once", async () => {
		const w = watched("BACKGROUND", { status: "background" });
		w.run.service.observe();
		await w.look();
		expect(w.asked).toHaveLength(1);
		expect(w.told()).toHaveLength(1);
		expect(w.told()[0]!.text).toContain("番を終えてバックグラウンドを待たない");
		expect(w.told()[0]!.text).toContain(
			`escalation new --task ${String(w.task.id)}`,
		);
		expect(w.run.logs.some((line) => line.includes("wait check"))).toBe(true);
	});

	it("tells a member blocked in a foreground sleep or poll to check once and go on", async () => {
		const w = watched("FOREGROUND");
		w.run.service.observe();
		await w.look();
		expect(w.told()).toHaveLength(1);
		expect(w.told()[0]!.text).toContain("実際の状態を一度だけ確認");
	});

	it("says nothing to a member making progress, and asks nothing of an unchanged transcript", async () => {
		const w = watched("PROGRESS");
		w.run.service.observe();
		await w.look();
		expect(w.asked).toHaveLength(1);
		expect(w.told()).toEqual([]);
		await w.look();
		expect(w.asked).toHaveLength(1);
		w.change("[tool Bash] sleep 600 (foreground, running, 9min)");
		await w.look();
		expect(w.asked).toHaveLength(2);
		expect(w.asked[1]).toContain("sleep 600");
	});

	it("looks at nobody while the mode is off", async () => {
		const w = watched("BACKGROUND", { mode: "off" });
		w.run.service.observe();
		await w.look();
		expect(w.asked).toEqual([]);
		expect(w.told()).toEqual([]);
	});
});

describe("a managed agent's permission prompt (docs/orchestrator.md, 「A managed agent's permission prompt」)", () => {
	const settle = () => new Promise((resolve) => setImmediate(resolve));
	const ASK = {
		request: "r1",
		what: "コマンド (`/w` で):\n\n```sh\nrm -rf build\n```",
		choices: [
			{ id: "allow", label: "Allow once", tone: "allow", takesText: false },
			{ id: "always", label: "Always allow", tone: "allow", takesText: false },
			{ id: "deny", label: "Deny", tone: "deny", takesText: true },
		],
	} as const satisfies PermissionAsk;
	const setup = (
		deliver: (
			agentId: string,
			request: string,
			answer: RequestAnswer,
		) => Promise<void> = () => Promise.resolve(),
	) => {
		const answers: unknown[] = [];
		const run = world({
			answerRequest: async (agentId, request, answer) => {
				answers.push({ agentId, request, ...answer });
				await deliver(agentId, request, answer);
			},
		});
		const task = run.service.newTask({ title: "ビルドを掃除" });
		run.service.bindTask(task.id, [WORKER]);
		run.status(WORKER, "working");
		const ask = (value: PermissionAsk | undefined, status = "waiting") => {
			const agent = run.agents.find((one) => one.id === WORKER) as {
				permission?: unknown;
			};
			if (value === undefined) delete agent.permission;
			else agent.permission = value;
			run.status(WORKER, status);
		};
		const raised = () =>
			run.service
				.escalations()
				.filter((one) => one.rule?.startsWith("permission ") === true);
		return { run, task, ask, raised, answers };
	};

	it("raises one escalation per prompt, with the CLI's choices; the loop skips the task meanwhile", async () => {
		const { run, task, ask, raised } = setup();
		ask(ASK);
		run.later(61_000);
		await settle();
		run.service.observe();
		expect(raised()).toHaveLength(1);
		expect(raised()[0]).toMatchObject({
			taskId: task.id,
			agentId: WORKER,
			rule: `permission agent=${WORKER} request=r1`,
			question: { options: ["Allow once", "Always allow", "Deny"] },
		});
		expect(raised()[0]!.question.markdown).toContain("rm -rf build");
		expect(run.service.statusOf(run.service.task(task.id)!)).toBe("answer");
		expect(run.sent.join("\n")).not.toContain(
			`%${String(task.id)}「${task.title}」`,
		);
		expect(run.to.filter((one) => one.agent === WORKER)).toEqual([]);
		// Leaders never answer it, nor take it back.
		await expect(
			run.service.answerFor(raised()[0]!.id, "Allow once", {
				agentId: ORCH,
				reason: "r",
			}),
		).rejects.toThrow(/permission prompt/u);
		expect(() => run.service.withdraw(raised()[0]!.id, undefined)).toThrow(
			/permission prompt/u,
		);
	});

	it("(control) a member waiting on something else goes to the leader as before", async () => {
		const { run, task, ask, raised } = setup();
		ask(undefined);
		run.later(61_000);
		await settle();
		run.service.observe();
		expect(raised()).toEqual([]);
		expect(run.sent.join("\n")).toContain(
			`%${String(task.id)}「${task.title}」`,
		);
	});

	it("an answer delivered while the prompt closes is not reported as lost", async () => {
		const held: { run?: ReturnType<typeof world> } = {};
		const { run, ask, raised } = setup(() => {
			// A round sees the prompt answered before the answer settles.
			const agent = held.run!.agents.find((one) => one.id === WORKER) as {
				permission?: unknown;
			};
			delete agent.permission;
			held.run!.status(WORKER, "working");
			return Promise.resolve();
		});
		held.run = run;
		ask(ASK);
		const id = raised()[0]!.id;
		await expect(
			run.service.answer(id, "Allow once", "Allow once"),
		).resolves.toMatchObject({ id, answer: { option: "Allow once" } });
		expect(run.service.escalation(id)).toBeUndefined();
	});

	it("answering on the board allows or denies the CLI's pending request, and closes it", async () => {
		const { run, ask, raised, answers } = setup();
		ask(ASK);
		await run.service.answer(raised()[0]!.id, "Always allow", "Always allow");
		expect(answers).toEqual([
			{
				agentId: WORKER,
				request: "r1",
				kind: "choice",
				choiceId: "always",
				text: undefined,
			},
		]);
		expect(raised()).toEqual([]);
		expect(run.of("human.answered")).toEqual([]);
		// The next prompt, denied in words: the deny that takes a message.
		ask({ ...ASK, request: "r2" });
		expect(raised()).toHaveLength(1);
		await run.service.answer(raised()[0]!.id, "build は消さないで");
		expect(answers.at(-1)).toEqual({
			agentId: WORKER,
			request: "r2",
			kind: "choice",
			choiceId: "deny",
			text: "build は消さないで",
		});
		expect(raised()).toEqual([]);
	});

	it("says so when the answer cannot be delivered, and keeps it open", async () => {
		const { run, ask, raised } = setup(() =>
			Promise.reject(new Error("the conversation is gone")),
		);
		ask(ASK);
		const id = raised()[0]!.id;
		await expect(
			run.service.answer(id, "Allow once", "Allow once"),
		).rejects.toThrow(/届けられなかった: .*the conversation is gone/u);
		expect(run.service.escalation(id)).toBeDefined();
		// The agent gone: refused with why, and DevHub takes it back.
		run.agents.splice(
			run.agents.findIndex((one) => one.id === WORKER),
			1,
		);
		await expect(
			run.service.answer(id, "Allow once", "Allow once"),
		).rejects.toThrow(/もういない/u);
		run.service.observe();
		expect(raised()).toEqual([]);
	});

	it("closes when the prompt is answered elsewhere or withdrawn", async () => {
		const { run, ask, raised, answers } = setup();
		ask(ASK);
		const id = raised()[0]!.id;
		// Answered in the conversation: the prompt is gone, the agent works on.
		ask(undefined, "working");
		expect(run.service.escalation(id)).toBeUndefined();
		expect(answers).toEqual([]);
		// The turn interrupted while a later prompt waited: withdrawn too.
		ask({ ...ASK, request: "r3" });
		expect(raised()).toHaveLength(1);
		ask(undefined, "idle");
		expect(raised()).toEqual([]);
	});

	it("leaves an agent on no task alone", () => {
		const run = world();
		const agent = run.agents.find((one) => one.id === OTHER) as {
			permission?: unknown;
		};
		agent.permission = ASK;
		run.status(OTHER, "waiting");
		expect(
			run.service
				.escalations()
				.filter((one) => one.rule?.startsWith("permission ") === true),
		).toEqual([]);
	});
});

describe("re-checked every hour (docs/orchestrator.md, 「Re-checked every hour」)", () => {
	const HOUR = 60 * 60_000;
	const setup = (store?: TaskStore, start?: number) => {
		const run = world({
			...(store === undefined ? {} : { store }),
			...(start === undefined ? {} : { start }),
		});
		const task =
			run.service.tasks()[0] ?? run.service.newTask({ title: "移行" });
		if (task.agents.length === 0) run.service.bindTask(task.id, [WORKER]);
		// A worker's own question, passed to the person by the router.
		const asked =
			run.service.escalations()[0] ??
			run.service.screen(
				run.service.raise({
					recommendation: { ...REC, reversible: false },
					taskId: task.id,
					title: "方式を決める",
					markdown: BODY,
					agentId: WORKER,
					screeningBy: WORKER,
				}).id,
				"release",
				ORCH,
				"方式はマスターが決める",
			);
		const asks = () =>
			run.to.filter(
				(one) =>
					one.agent === WORKER && one.text.includes("[escalation.recheck]"),
			);
		return { run, task, asked, asks };
	};
	const by = { agentId: WORKER, leader: false };

	it("asks the member that raised it after an hour, then every further hour", () => {
		const { run, asked, asks } = setup();
		run.later(HOUR - 60_000);
		expect(asks()).toEqual([]);
		run.later(61_000);
		expect(asks()).toHaveLength(1);
		expect(asks()[0]!.text).toContain(
			`devhub --tell escalation recheck ${String(asked.id)} --still`,
		);
		expect(run.service.escalation(asked.id)?.recheck?.asked?.of).toBe(WORKER);
		run.later(30 * 60_000);
		expect(asks()).toHaveLength(1);
	});

	it("still the same: kept, its check time shown; the next hour counts from it", () => {
		const { run, asked, asks } = setup();
		run.later(HOUR + 1_000);
		const at = run.clock.now;
		run.service.recheckAnswer(asked.id, by, { kind: "still" });
		expect(run.service.escalation(asked.id)?.recheck).toEqual({
			checkedAt: at,
		});
		expect(
			run.service
				.wire()
				.answer.flatMap((one) => one.escalations)
				.find((one) => one.id === asked.id)?.recheck,
		).toEqual({ checkedAt: at });
		run.later(HOUR - 60_000);
		expect(asks()).toHaveLength(1);
		run.later(61_000);
		expect(asks()).toHaveLength(2);
	});

	it("changed: its words brought up to date; no longer needed: withdrawn with the reason", () => {
		const { run, asked } = setup();
		run.later(HOUR + 1_000);
		run.service.recheckAnswer(asked.id, by, {
			kind: "changed",
			markdown: "## 背景\nCI が直ったので、残るのは方式だけ。",
			title: "方式だけ決める",
		});
		expect(run.service.escalation(asked.id)).toMatchObject({
			title: "方式だけ決める",
			question: { markdown: "## 背景\nCI が直ったので、残るのは方式だけ。" },
		});
		expect(() =>
			run.service.recheckAnswer(
				asked.id,
				{ agentId: OTHER, leader: false },
				{
					kind: "still",
				},
			),
		).toThrow(/raised it, or by a leader/u);
		run.service.recheckAnswer(asked.id, by, {
			kind: "gone",
			reason: "マスターが会話で決めた",
		});
		expect(run.service.escalation(asked.id)).toBeUndefined();
		expect(run.logs.join("\n")).toContain("re-checked by agent=");
	});

	it("an ask left unanswered marks it not re-checked and asks again, never dropping it", () => {
		const { run, asked, asks } = setup();
		run.later(HOUR + 1_000);
		const first = run.clock.now;
		run.later(HOUR + 1_000);
		expect(run.service.escalation(asked.id)?.recheck).toMatchObject({
			missedAt: first,
			asked: { at: run.clock.now, of: WORKER },
		});
		expect(asks()).toHaveLength(2);
		expect(run.service.escalation(asked.id)).toBeDefined();
	});

	it("asks the leader of a question it raised itself, even one naming a member", () => {
		const run = world();
		const task = run.service.newTask({ title: "別件" });
		run.service.bindTask(task.id, [WORKER]);
		const own = run.service.raise({
			recommendation: REC,
			taskId: task.id,
			title: "順番を決める",
			markdown: BODY,
			agentId: WORKER,
		});
		run.later(HOUR + 1_000);
		expect(run.service.escalation(own.id)?.recheck?.asked?.of).toBe(ORCH);
		expect(
			run.to.filter(
				(one) =>
					one.agent === WORKER && one.text.includes("[escalation.recheck]"),
			),
		).toEqual([]);
	});

	it("asks the leader when the member is gone, and holds while the mode is off", () => {
		const { run, asked } = setup();
		run.agents.splice(
			run.agents.findIndex((one) => one.id === WORKER),
			1,
		);
		run.service.setMode("off");
		run.later(HOUR + 1_000);
		expect(run.service.escalation(asked.id)?.recheck).toBeUndefined();
		run.service.setMode("full");
		run.later(1_000);
		expect(run.service.escalation(asked.id)?.recheck?.asked?.of).toBe(ORCH);
		expect(run.sent.join("\n")).toContain(
			`escalation recheck ${String(asked.id)} --still`,
		);
	});

	it("survives a restart: the hour counts on from the file", () => {
		const dir = mkdtempSync(join(tmpdir(), "recheck-"));
		const first = setup(TaskStore.load(dir).store);
		first.run.later(40 * 60_000);
		first.run.store.flush();
		const second = setup(TaskStore.load(dir).store, first.run.clock.now);
		expect(second.asked.id).toBe(first.asked.id);
		second.run.later(21 * 60_000);
		expect(second.asks()).toHaveLength(1);
		second.run.store.flush();
		expect(
			TaskStore.load(dir).store.escalation(first.asked.id)?.recheck?.asked?.of,
		).toBe(WORKER);
	});
});

describe("completion: by rule, carried out by DevHub (docs/orchestrator.md, 「Completion: by rule」)", () => {
	const URL = "https://github.com/acme/app/issues/5";
	const card = (state: "open" | "closed") =>
		issue({
			item: { repo: "acme/app", number: 5, title: "移行", url: URL },
			state,
		});
	const setup = (
		state: "open" | "closed",
		finish?: (task: {
			readonly id: number;
			readonly agentIds: readonly string[];
		}) => Promise<readonly string[]>,
	) => {
		const finished: { id: number; agentIds: readonly string[] }[] = [];
		const run = world({
			items: [card(state)],
			finishTaskWork: async (task) => {
				finished.push({ id: task.id, agentIds: [...task.agentIds] });
				return finish === undefined
					? ["エージェントを止めた", "worktree を削除した"]
					: finish(task);
			},
		});
		const task = run.service.newTask({ title: "移行", links: [URL] });
		run.service.bindTask(task.id, [WORKER]);
		run.service.observe();
		const report = () =>
			run.service.raise({
				recommendation: { ...REC, text: "完了" },
				taskId: task.id,
				title: "移行の成果物で完了としてよいか",
				markdown: BODY,
				options: ["完了", "直してほしい"],
				review: true,
				agentId: WORKER,
			});
		return { run, task, report, finished };
	};

	it("refuses a completion report while the task's Issue is open, and takes it once closed", () => {
		const open = setup("open");
		expect(open.report).toThrow(
			/完了報告はまだ出せない: Issue acme\/app#5 が開いている/u,
		);
		const closed = setup("closed");
		expect(closed.report().review).toBe(true);
	});

	it("完了 stops the task's agents and removes its worktrees, then closes it", async () => {
		const { run, task, report, finished } = setup("closed");
		const asked = report();
		await run.service.answer(asked.id, "完了", "完了");
		expect(finished).toEqual([{ id: task.id, agentIds: [WORKER] }]);
		expect(run.service.task(task.id)).toBeUndefined();
		expect(run.logs.join("\n")).toContain("worktree を削除した");
	});

	it("a worktree with work left refuses 完了 with what is left: nothing closed", async () => {
		const { run, task, report } = setup("closed", () =>
			Promise.reject(
				new Error(
					"タスクの worktree に残っている作業がある: /w/x にコミットしていない変更がある (a.ts)",
				),
			),
		);
		const asked = report();
		await expect(run.service.answer(asked.id, "完了", "完了")).rejects.toThrow(
			/まだ完了にしていない: .*コミットしていない変更がある \(a\.ts\)/u,
		);
		expect(run.service.task(task.id)?.done).toBeUndefined();
		expect(run.service.escalation(asked.id)).toBeDefined();
	});

	it("直してほしい puts nothing away", async () => {
		const { run, task, report, finished } = setup("closed");
		await run.service.answer(report().id, "直してほしい", "直してほしい");
		expect(finished).toEqual([]);
		expect(run.service.task(task.id)).toBeDefined();
	});
});

describe("a member's question (docs/orchestrator.md, 「A member's question」)", () => {
	const ASK: QuestionAsk = {
		request: "q1",
		questions: [
			{
				id: "方式",
				header: "方式",
				text: "どちらで移行する?",
				options: [
					{ label: "一括", description: "一度に", preview: undefined },
					{ label: "段階", description: "少しずつ", preview: undefined },
				],
				multiSelect: false,
				allowsOther: true,
			},
		],
	};
	const setup = () => {
		const answers: unknown[] = [];
		const run = world({
			answerRequest: (agentId, request, answer) => {
				answers.push({ agentId, request, answer });
				return Promise.resolve();
			},
		});
		const task = run.service.newTask({ title: "移行" });
		run.service.bindTask(task.id, [WORKER]);
		run.status(WORKER, "working");
		const ask = (value: QuestionAsk | undefined, status = "waiting") => {
			const agent = run.agents.find((one) => one.id === WORKER) as {
				question?: unknown;
			};
			if (value === undefined) delete agent.question;
			else agent.question = value;
			run.status(WORKER, status);
		};
		const lines = () =>
			run.sent.filter((one) => one.includes("[member.question]"));
		const board = () =>
			run.service
				.escalations()
				.filter((one) => one.rule?.startsWith("question ") === true);
		return { run, task, ask, lines, board, answers };
	};

	it("goes to the leader with its options and how to answer; the loop leaves the task alone", () => {
		const { run, task, ask, lines, board } = setup();
		ask(ASK);
		run.later(61_000);
		expect(lines()).toHaveLength(1);
		expect(lines()[0]).toContain("1. 一括");
		expect(lines()[0]).toContain(`devhub --tell agent answer ${WORKER} q1`);
		expect(lines()[0]).toContain(`devhub --tell agent forward ${WORKER} q1`);
		expect(board()).toEqual([]);
		expect(run.sent.join("\n")).not.toContain("[task.needs_handling");
		expect(run.to.filter((one) => one.agent === WORKER)).toEqual([]);
		// Never a permission prompt.
		expect(
			run.service
				.escalations()
				.filter((one) => one.rule?.startsWith("permission ") === true),
		).toEqual([]);
		expect(task.id).toBeGreaterThan(0);
	});

	it("is sent again when the leader's turn ends without an answer, and onto the board after three sends", () => {
		const { run, ask, lines, board } = setup();
		ask(ASK);
		expect(lines()).toHaveLength(1);
		for (const sends of [2, 3]) {
			run.status(ORCH, "working");
			run.status(ORCH, "idle");
			expect(lines()).toHaveLength(sends);
		}
		run.status(ORCH, "working");
		run.status(ORCH, "idle");
		expect(lines()).toHaveLength(3);
		expect(board()).toHaveLength(1);
		expect(board()[0]!.question.markdown).toContain(
			"3 回送ったが答えがなかった",
		);
	});

	it("answered by the leader (gone from the member), it is never sent again", () => {
		const { run, ask, lines, board } = setup();
		ask(ASK);
		ask(undefined, "working");
		run.status(ORCH, "working");
		run.status(ORCH, "idle");
		expect(lines()).toHaveLength(1);
		expect(board()).toEqual([]);
	});

	it("forwarded by the leader, the master's answer on the board reaches the member's question", async () => {
		const { run, ask, board, answers } = setup();
		ask(ASK);
		const forwarded = run.service.forwardQuestion(
			WORKER,
			"q1",
			"方針はマスター",
		);
		expect(forwarded.question.options).toEqual(["一括", "段階"]);
		await expect(
			run.service.answerFor(forwarded.id, "段階", {
				agentId: ORCH,
				reason: "r",
			}),
		).rejects.toThrow(/only the person/u);
		await run.service.answer(forwarded.id, "段階", "段階");
		expect(answers).toEqual([
			{
				agentId: WORKER,
				request: "q1",
				answer: { kind: "answers", values: { 方式: "段階" } },
			},
		]);
		expect(board()).toEqual([]);
		// Words are the free answer.
		ask({ ...ASK, request: "q2" });
		const again = run.service.forwardQuestion(WORKER, "q2", undefined);
		await run.service.answer(again.id, "半分ずつ");
		expect(answers.at(-1)).toEqual({
			agentId: WORKER,
			request: "q2",
			answer: { kind: "answers", values: { 方式: "半分ずつ" } },
		});
	});

	it("on the board, withdrawn when the question goes elsewhere", () => {
		const { run, ask, board } = setup();
		ask(ASK);
		run.service.forwardQuestion(WORKER, "q1", undefined);
		expect(board()).toHaveLength(1);
		ask(undefined, "idle");
		expect(board()).toEqual([]);
	});
});
