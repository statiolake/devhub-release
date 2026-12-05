import { SAVING_FORK_CAP } from "./mode.js";
import type { BlockedByWrite, LinkedBacklog } from "./githubItems.js";
import {
	FORK_CAP,
	FAILED_HOLD_MS,
	FORK_TURN_WAIT_MS,
	type ForkTurn,
	routerSummaryMessage,
	summaryLine,
} from "./forks.js";
import { DecisionLog } from "./decisions.js";
import { ANSWER_SPREAD, answerAbout } from "./events.js";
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
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eventLine } from "./events.js";
import { keepPictures, pictureFolder } from "./personPictures.js";

/**
 * What the lane lists were, as acme/7's workflow (the board these tests'
 * items are on): a blocked lane is a `waiting` state, a quiet one `paused`,
 * any other lane `active` (docs/orchestrator.md, "Workflows").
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
import type { StartCommand, Task } from "../../model/tasks.js";
import type { GateCondition } from "../../model/gateConditions.js";
import type { InvariantAgent, ItemFacts, PullFacts } from "./invariant.js";
import { DEFAULT_DEADLINE_MS, tasksFromJson } from "../../model/tasks.js";
import {
	escalationState,
	isOpen,
	isPending,
	latestAgentOf,
	YES_REPLY,
} from "../../model/escalations.js";
import {
	LISTED_WITHOUT_NARROWING,
	OrchestratorService,
	escalationWire,
	HOUR_NOTE,
	orderInversions,
	type LiveAgent,
	type OrchestratorServicePorts,
} from "./orchestratorService.js";
import { WAIT_CHECK_MS } from "./waitWatch.js";
import {
	STANDING_KINDS,
	isStandingKind,
	taskStandings,
	type Standing,
	type StandingKind,
} from "../../model/standing.js";
import { HANDOVER_MS } from "./handover.js";
import { RETRY_OPTION } from "../../model/devhubEscalation.js";
import { ConversationFake } from "./conversationFake.testKit.js";

import type { LiveTaskAgent } from "../../model/tasks.js";
/** `observeWork`, with every Agent open the ones it is given. */
function observeAll(
	service: {
		observeWork(
			live: readonly LiveTaskAgent[],
			open: ReadonlySet<string>,
		): void;
	},
	live: readonly LiveTaskAgent[],
): void {
	service.observeWork(live, new Set(live.map((one) => one.agentId)));
}

/**
 * The walk's seeds: `DEVHUB_WALK_SEEDS` (`100-249`, or `7,11`) when set, to
 * walk a range by hand; else `fixed`.
 */
function walkSeeds(fixed: readonly number[]): readonly number[] {
	const given = process.env["DEVHUB_WALK_SEEDS"];
	if (given === undefined || given === "") return fixed;
	return given.split(",").flatMap((part) => {
		const range = /^(\d+)-(\d+)$/u.exec(part.trim());
		if (range === null) return [Number(part)];
		const from = Number(range[1]);
		return Array.from(
			{ length: Number(range[2]) - from + 1 },
			(_, k) => from + k,
		);
	});
}

/**
 * The walks' draws from `seed`: the C library's LCG (×1103515245 + 12345,
 * mod 2^31), stepped exactly in 32-bit integer arithmetic (`Math.imul`; the
 * product overflows a double's 53 bits), and read from its high bits — its
 * low bits repeat with short periods. `random(n)` is in `0 ≤ k < n`.
 */
function walkRandom(seed: number): (n: number) => number {
	let state = seed;
	return (n) => {
		state = (Math.imul(state, 1_103_515_245) + 12_345) & 0x7f_ff_ff_ff;
		return Math.floor((state / 2_147_483_648) * n);
	};
}

/**
 * `agentId` as the first save after a restart of DevHub observes it
 * (`observeWork`): followed, a Claude GUI agent.
 */
function followed(agentId: string): LiveTaskAgent {
	return {
		agentId,
		name: `agent ${agentId.slice(0, 2)}`,
		named: false,
		profileId: "claude",
		kind: "claude",
		presentation: "gui",
		machine: "local",
		folder: "/w",
	};
}

/** Task `id`'s rows of the ledger (`model/standing.ts`): its notices to the leader. */
function noticesOf(
	run: { readonly store: TaskStore },
	id: number,
): readonly Standing[] {
	return taskStandings(run.store.standings(), id).filter(
		(one) => STANDING_KINDS[one.kind].to === "leader",
	);
}

/** Task `id`'s rows of the ledger to its member: its observations. */
function forMemberOf(
	run: { readonly store: TaskStore },
	id: number,
): readonly Standing[] {
	return taskStandings(run.store.standings(), id).filter(
		(one) => STANDING_KINDS[one.kind].to === "member",
	);
}

/** Task `id`'s rows to its member, each as `<kind> <marks>`. */
function memberKeys(run: { readonly store: TaskStore }, id: number): string[] {
	return forMemberOf(run, id).map((one) => `${one.kind} ${one.marks}`);
}

/** A row for task `id`'s member, waiting for it, put on the ledger. */
function tellMember(
	run: { readonly store: TaskStore; readonly clock: { now: number } },
	id: number,
	kind: StandingKind,
	marks: string,
	text: string,
): void {
	run.store.setStandings(
		() => false,
		() => [
			{
				subject: `task ${String(id)}`,
				kind,
				marks,
				text,
				at: run.clock.now,
				given: 0,
			},
		],
	);
}

/** `run`'s store as a restart of DevHub reads it: saved and read back. */
function readBack(run: { readonly store: TaskStore }): TaskStore {
	return TaskStore.inMemory(
		tasksFromJson(JSON.parse(JSON.stringify(run.store.file))),
	);
}

/**
 * How the board files a task, from its state (`taskStateOf`): 回答待ち and
 * 待機 by name, the rest in progress.
 */
function filed(service: OrchestratorService, id: number): string {
	const kind = service.taskStates().get(id)?.kind;
	return kind === "answer" || kind === "waiting"
		? kind
		: kind === undefined || kind === "done"
			? "done"
			: "in_progress";
}

/** The controlling Issue a task links beside its pull requests. */
const ISSUE1 = "https://github.com/acme/app/issues/1";

const ORCH = "orch-0000";
const WORKER = "a1b2c3d4-0000-4000-8000-000000000000";
const OTHER = "e5f6a7b8-0000-4000-8000-000000000000";
const ISSUE_URL = "https://github.com/acme/app/issues/123";
const tick = () => new Promise((done) => setTimeout(done, 0));

/**
 * Task `id` closed in the store itself: setup for a test about what follows
 * a completion (the plan, the loop), not about the evaluator.
 */
function closeInStore(
	run: { readonly store: TaskStore; readonly service: OrchestratorService },
	id: number,
	note = "済み",
): void {
	run.store.complete(id, note, Date.now());
	run.service.observe();
}

/**
 * Task `task` with its pull requests `pulls`: what DevHub attaches when it
 * reads them related to its Issue (`TaskStore.syncPulls`).
 */
function withPulls(
	run: { readonly store: TaskStore },
	task: Task,
	pulls: readonly string[],
): Task {
	return run.store.syncPulls(task.id, pulls, task.updatedAt);
}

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
		worker?: {
			status: string;
			presentation?: "gui" | "tui";
			maintenance?: boolean;
			sending?: boolean;
			question?: QuestionAsk;
			permission?: PermissionAsk;
			managed?: boolean;
			session?: string;
		};
		/** Whether the open agents' sessions are read (`sessionsRead`); absent: read. */
		sessionsRead?: () => boolean;
		/** The launches waiting on the person's trust answer; absent: none. */
		startsAwaitingTrust?: OrchestratorServicePorts["startsAwaitingTrust"];
		/** A clock for timers (`run.pass`); absent: none (told at once). */
		timers?: boolean;
		/** The person's messages, as `personMessages` reads them. */
		conversation?: { since: string; text: string }[];
		/** The orchestrator's context (`contextKey`); absent: unknown. */
		context?: string;
		/** The store it starts on (a restart); absent: a new one. */
		store?: TaskStore;
		/** The leader not listed yet (a restart before it is up); absent: listed. */
		leaderUnlisted?: boolean;
		/** `[orchestrator.auto_off]`; absent: disabled, so no test meets the night. */
		autoOff?: OrchestratorConfig["auto_off"];
		/** The clock's start; absent: 1_000_000. */
		start?: number;
		/** The mode it starts in; absent: full, as the tests were written (a launch starts off). */
		mode?: "full" | "saving" | "off";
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
		/** Reads branch heads in a task's folder (`branchHeads`); absent: none. */
		branchHeads?: ConstructorParameters<
			typeof OrchestratorService
		>[0]["branchHeads"];
		/** Carries out a start `run_background` accepted (`runStart`); absent: none. */
		runStart?: (task: number, start: StartCommand) => Promise<string>;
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
		/** A waiting member's turn interrupted and its work stopped (`stopWaiting`). */
		stopWaiting?: (
			agentId: string,
			turn: boolean,
		) => Promise<readonly string[]>;
		workflows?: OrchestratorConfig["github"]["workflows"];
		changeWorkflowPlacement?: ConstructorParameters<
			typeof OrchestratorService
		>[0]["changeWorkflowPlacement"];
		/**
		 * When a send to `agent` is taken (`deliver`'s promise, as the
		 * agents' round settles it); absent: at once.
		 */
		taken?: (agent: string) => Promise<boolean> | undefined;
		/**
		 * The agents' conversations it starts on (a restart of DevHub: the
		 * CLIs went on); absent: none yet.
		 */
		conversations?: Map<string, ConversationFake>;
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
	/** Each agent's conversation, as its CLI would have it (`conversationFake.testKit`). */
	const conversations =
		options.conversations ?? new Map<string, ConversationFake>();
	const conversation = (id: string): ConversationFake => {
		const known = conversations.get(id);
		if (known !== undefined) return known;
		const fresh = new ConversationFake(id);
		conversations.set(id, fresh);
		return fresh;
	};
	const logs: string[] = [];
	/** Each message with who it went to (and the person's pictures with it). */
	const to: { agent: string; text: string; pictures?: readonly string[] }[] =
		[];
	/** Where the person's pictures are kept (`keepPictures`). */
	const devhubRoot = mkdtempSync(join(tmpdir(), "devhub-pictures-"));
	const read: [string, number][] = [];
	const agents: LiveAgent[] = (
		options.leaderUnlisted === true ? [WORKER, OTHER] : [ORCH, WORKER, OTHER]
	).map((id) => ({
		id,
		name: id === ORCH ? "orchestrator" : `agent ${id.slice(0, 2)}`,
		workspaceId: "w",
		workspaceLabel: "w",
		status: "idle",
		stopping: false,
		presentation: "gui",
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
		// Every agent here is DevHub's own, a managed Claude agent
		// (`followOf`), unless the test says otherwise.
		agents: () =>
			agents.map((one) => ({ managed: true, kind: "claude", ...one })),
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
		...(options.sessionsRead === undefined
			? {}
			: { sessionsRead: options.sessionsRead }),
		...(options.startsAwaitingTrust === undefined
			? {}
			: { startsAwaitingTrust: options.startsAwaitingTrust }),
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
		deliver: (agent, text, pictures) => {
			to.push({
				agent,
				text,
				...(pictures === undefined || pictures.length === 0
					? {}
					: { pictures }),
			});
			sent.push(text);
			// Written once the agent took it; one it refused never reached
			// the CLI.
			const took = options.taken?.(agent);
			if (took === undefined) conversation(agent).write(text);
			else
				void took.then((ok) => {
					if (ok) conversation(agent).write(text);
				});
			return took;
		},
		keepPictures: (subject, prefix, pictures) =>
			keepPictures(pictureFolder(devhubRoot, subject), prefix, pictures),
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
		...(options.stopWaiting === undefined
			? {}
			: { stopWaiting: options.stopWaiting }),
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
		...(options.runStart === undefined ? {} : { runStart: options.runStart }),
		...(options.branchHeads === undefined
			? {}
			: { branchHeads: options.branchHeads }),
		// On, as the tests below were written; a launch starts off.
		mode: options.mode ?? "full",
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
	// Let each test set up its tasks before the first GitHub observation.
	invariant.items = undefined;
	service.assign(ORCH);
	service.observe();
	invariant.items = options.items as ItemFacts[] | undefined;
	sent.length = 0;
	/** What one round of the agents reads of `id`, and its conversation with it; nothing observed. */
	const setStatus = (id: string, to: string, maintenance = false) => {
		const agent = agents.find((one) => one.id === id) as {
			status: string;
			maintenance?: boolean;
		};
		agent.status = to;
		if (maintenance) agent.maintenance = true;
		else delete agent.maintenance;
		conversation(id).status(to, maintenance);
	};
	const status = (id: string, to: string, maintenance = false) => {
		setStatus(id, to, maintenance);
		clock.now += 1_000;
		service.observe();
	};
	/** `id`'s CLI started again: what was written to it and not answered is dropped. */
	const restartCli = (id: string) => {
		conversation(id).drop("restart");
	};
	/** Every word written is in exactly one place (`ConversationFake.conserved`). */
	const conserved = () => {
		for (const one of conversations.values())
			expect(one.conserved(), one.agentId).toEqual([]);
	};
	const later = (ms: number) => {
		clock.now += ms;
		service.observe();
		service.events.flush();
		conserved();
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
		setStatus,
		restartCli,
		conversation,
		conversations,
		later,
		pass,
		of,
		invariant,
		agents,
		commands,
		pending,
		logs,
		devhubRoot,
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

describe("the walks' draws (walkRandom)", () => {
	it("steps the LCG exactly, as integer arithmetic does", () => {
		let exact = 100n;
		const random = walkRandom(100);
		for (let k = 0; k < 10_000; k++) {
			exact = (exact * 1_103_515_245n + 12_345n) % 2_147_483_648n;
			expect(random(2_147_483_648)).toBe(Number(exact));
		}
	});

	it("takes each case of a walk's op, and each value of the draw after it, on every seed it walks", () => {
		// The walk draws its op, then the op's own draw: the second must
		// not be fixed by the first (a later of 0, a mode never off).
		for (let seed = 100; seed < 250; seed++) {
			const random = walkRandom(seed);
			const ops = new Set<number>();
			const after = new Set<number>();
			for (let step = 0; step < 300; step++) {
				const op = random(11);
				ops.add(op);
				if (op === 10) after.add(random(4));
			}
			expect([ops.size, after.size], `seed ${String(seed)}`).toEqual([11, 4]);
		}
		const halves = [0, 0];
		const random = walkRandom(7);
		for (let k = 0; k < 4_000; k++) halves[random(2)]! += 1;
		expect(Math.min(...halves)).toBeGreaterThan(1_800);
	});
});

describe("observed Project workflows", () => {
	it("uses PR state only after its URL is linked to the workflow task", () => {
		const url = "https://github.com/acme/app/pull/5";
		const pull: PullFacts = {
			number: 5,
			url,
			state: "draft",
			review: "none",
			checks: "pending",
			unresolved: 0,
		};
		const run = world({
			items: [
				issue({ pull, related: [url] }),
				{
					item: { repo: "acme/app", number: 5, url },
					kind: "pr",
					state: "open",
					assignedToMe: false,
					projects: [],
					pull,
				},
			],
			workflows: {
				"acme/7": [
					{
						name: "implement",
						work: "active",
						when: [{ fact: "pull.exists", equals: false }],
					},
					{
						name: "draft",
						work: "active",
						when: [{ fact: "pull.state", equals: "draft" }],
					},
				],
			},
		});
		const task = run.service.newTask({ title: "Work", issue: ISSUE_URL });
		const workflow = () =>
			run.service.taskWire(run.service.task(task.id)!).workflow;
		run.service.observe();
		expect(workflow()).toMatchObject({ status: "matched", name: "implement" });
		withPulls(run, run.service.task(task.id)!, [url]);
		expect(workflow()).toMatchObject({ status: "matched", name: "draft" });
	});

	/** A workflow whose "publish" state needs the proceed of "deliverable", with a PR. */
	const approvalWorld = (head = "abc1234") => {
		const url = "https://github.com/acme/app/pull/5";
		const pull = (sha: string): PullFacts => ({
			number: 5,
			url,
			state: "open",
			review: "none",
			checks: "passing",
			unresolved: 0,
			head: sha,
		});
		const items = (lane: string, sha: string): ItemFacts[] => [
			issue({ projects: [{ project: "acme/7", lane }], related: [url] }),
			{
				item: { repo: "acme/app", number: 5, url },
				kind: "pr",
				state: "open",
				assignedToMe: true,
				projects: [],
				pull: pull(sha),
			},
		];
		const run = world({
			items: items("Preparation", head),
			workflows: {
				"acme/7": [
					{
						name: "prepare",
						work: "active",
						primary_entry_point: true,
						entry: { lane: "Preparation" },
						when: [{ fact: "issue.lane", equals: "Preparation" }],
					},
					{
						name: "publish",
						work: "active",
						approval: "deliverable",
						entry: { lane: "Publishing" },
						when: [{ fact: "issue.lane", equals: "Publishing" }],
					},
					{
						name: "blocked",
						work: "active",
						when: [{ fact: "issue.lane", equals: "Blocked" }],
					},
				],
			},
			changeWorkflowPlacement: async () => {
				run.invariant.items = items("Publishing", head);
			},
		});
		const task = withPulls(
			run,
			run.service.newTask({
				title: "Work",
				issue: ISSUE_URL,
			}),
			[url],
		);
		run.service.bindTask(task.id, [WORKER]);
		run.service.observe();
		const ask = (step?: string) =>
			run.service.raise({
				origin: "member",
				kind: "proceed",
				...(step === undefined ? {} : { step }),
				taskId: task.id,
				title: "公開に進んでよいか",
				markdown: REVIEW_BODY,
				agentId: WORKER,
				screeningBy: WORKER,
			});
		const release = (id: number) =>
			run.service.screen(id, {
				verdict: "release",
				by: "leader-1",
				reason: "成果物の公開",
			});
		const moveHead = (sha: string, lane = "Preparation") => {
			head = sha;
			run.invariant.items = items(lane, sha);
			run.service.observe();
		};
		const workflow = () =>
			run.service.taskWire(run.service.task(task.id)!).workflow;
		return { run, task, ask, release, moveHead, url, workflow };
	};

	it("a state with approval = <step> is entered only with the person's すすめてよい on a proceed for that step; DevHub recorded the PR head at release", async () => {
		const { run, task, ask, release, workflow } = approvalWorld();
		await expect(run.service.enterWorkflow(task.id, "publish")).rejects.toThrow(
			/needs the person's proceed to the step "deliverable"/u,
		);
		// Its step is a state's approval, never a state's name; the only one
		// may be left out.
		expect(() => ask("prepare")).toThrow(
			/--step "prepare" is not a step of %1's workflow \(deliverable\)/u,
		);
		const report = ask();
		const released = release(report.id);
		expect(released).toMatchObject({
			kind: "proceed",
			step: "deliverable",
			workflowState: "prepare",
			question: { options: ["すすめてよい", "直してほしい"] },
			premise: {
				branches: { "https://github.com/acme/app/pull/5": "abc1234" },
			},
		});
		// On the board: only the person answers it.
		await expect(
			run.service.answerFor(report.id, "すすめてよい", {
				agentId: ORCH,
				reason: "x",
			}),
		).rejects.toThrow(/on the person's board: only they answer it/u);
		await run.service.answer(report.id, "すすめてよい", "すすめてよい");
		expect(run.service.task(task.id)?.approvals).toMatchObject({
			deliverable: { escalation: report.id, head: "abc1234" },
		});
		// The answer still goes to the leader.
		expect(
			run.sent.some((text) => text.startsWith(`!${String(report.id)} `)),
		).toBe(true);
		await expect(run.service.enterWorkflow(task.id, "publish")).resolves.toBe(
			"publish",
		);
		expect(workflow()).toMatchObject({ status: "matched", name: "publish" });
	});

	it("すすめてよい pressed with words written: the step is recorded, and the leader gets the option with the words as its supplement", async () => {
		const { run, task, ask, release } = approvalWorld();
		const report = ask();
		release(report.id);
		await run.service.answer(
			report.id,
			"ただし公開は午後にする",
			"すすめてよい",
		);
		expect(run.service.task(task.id)?.approvals).toMatchObject({
			deliverable: { escalation: report.id },
		});
		const line = run.sent.find((text) =>
			text.startsWith(`!${String(report.id)} `),
		)!;
		expect(line).toContain("選択肢「すすめてよい」");
		expect(line).toContain("補足「ただし公開は午後にする」");
	});

	it("no approval closes a task: すすめてよい, the move it lets, and every other answer leave it open; only 完了 on its done does", async () => {
		const { run, task, ask, release, moveHead } = approvalWorld();
		const report = ask();
		release(report.id);
		await run.service.answer(report.id, "すすめてよい", "すすめてよい");
		moveHead("abc1234", "Publishing");
		run.later(61_000);
		await new Promise((resolve) => setImmediate(resolve));
		expect(run.service.task(task.id)?.done).toBeUndefined();
		// A yes to anything else: open still.
		const other = run.service.raise({
			origin: "leader",
			kind: "blocked_by_mechanism",
			recommendation: REC,
			taskId: task.id,
			title: "トークン",
			markdown: BODY,
		});
		await run.service.answer(other.id, YES_REPLY, YES_REPLY);
		run.later(61_000);
		await new Promise((resolve) => setImmediate(resolve));
		expect(run.service.task(task.id)?.done).toBeUndefined();
	});

	it("withdraws a member's escalation when its task's workflow state is no longer the one it was raised in, saying the move", () => {
		const { run, ask, moveHead } = approvalWorld();
		const report = ask();
		expect(report.workflowState).toBe("prepare");
		moveHead("abc1234", "Blocked");
		const withdrawn = run.service.escalation(report.id)!;
		expect(escalationState(withdrawn)).toBe("withdrawn");
		expect(withdrawn.withdrawn?.note).toBe(
			"工程が変わったので取り下げ (「prepare」→「blocked」)",
		);
	});

	it("the gate is on entering: staying is never gated (a new head included), leaving consumes the proceed", async () => {
		const { run, task, ask, release, moveHead, workflow } = approvalWorld();
		const report = ask();
		release(report.id);
		await run.service.answer(report.id, "すすめてよい", "すすめてよい");
		moveHead("abc1234", "Publishing");
		expect(workflow()).toMatchObject({ status: "matched", name: "publish" });
		expect(run.service.task(task.id)?.approvals?.["deliverable"]).toMatchObject(
			{ entered: true },
		);
		// A new head while there: it stays.
		moveHead("def5678", "Publishing");
		expect(workflow()).toMatchObject({ status: "matched", name: "publish" });
		// Leaving every state of the step consumes it: back needs a new one.
		moveHead("def5678", "Blocked");
		expect(workflow()).toMatchObject({ status: "matched", name: "blocked" });
		expect(run.service.task(task.id)?.approvals).toBeUndefined();
		moveHead("def5678", "Publishing");
		expect(workflow()).toMatchObject({ status: "unmatched" });
	});

	it("直してほしい, words, or a head moved since the release record nothing: the answer goes to the leader", async () => {
		for (const answer of ["redo", "words", "moved"] as const) {
			const { run, task, ask, release, moveHead } = approvalWorld();
			const report = ask();
			release(report.id);
			if (answer === "moved") moveHead("def5678");
			if (answer === "redo")
				await run.service.answer(report.id, "直してほしい", "直してほしい");
			else if (answer === "words")
				await run.service.answer(report.id, "すすめてよい、ただし後で");
			else await run.service.answer(report.id, "すすめてよい", "すすめてよい");
			expect({
				answer,
				approvals: run.service.task(task.id)?.approvals,
			}).toEqual({ answer, approvals: undefined });
			const given = run.sent.find((text) =>
				text.startsWith(`!${String(report.id)} `),
			);
			expect({ answer, given: given !== undefined }).toEqual({
				answer,
				given: true,
			});
			if (answer === "moved")
				expect(given).toContain(
					"PR https://github.com/acme/app/pull/5 の head が動いた",
				);
			await expect(
				run.service.enterWorkflow(task.id, "publish"),
			).rejects.toThrow(/needs the person's proceed/u);
		}
	});

	it("a proceed is refused at release without evidence; with no gated state it names no step", () => {
		const { run } = approvalWorld();
		const bare = run.service.raise({
			origin: "member",
			kind: "proceed",
			taskId: 1,
			title: "公開に進んでよいか",
			markdown: BODY,
			agentId: WORKER,
			screeningBy: WORKER,
		});
		expect(() =>
			run.service.screen(bare.id, {
				verdict: "release",
				by: "leader-1",
				reason: "成果物の公開",
			}),
		).toThrow(/evidence/u);
		const plain = world({
			items: [issue({ state: "closed" })],
			workflows: {
				"acme/7": [
					{
						name: "done",
						work: "complete",
						when: [{ fact: "issue.state", equals: "closed" }],
					},
				],
			},
		});
		const other = plain.service.newTask({ title: "Work", issue: ISSUE_URL });
		plain.service.bindTask(other.id, [WORKER]);
		plain.service.observe();
		expect(() =>
			plain.service.raise({
				origin: "member",
				kind: "proceed",
				step: "deliverable",
				taskId: other.id,
				title: "公開に進んでよいか",
				markdown: REVIEW_BODY,
				agentId: WORKER,
				screeningBy: WORKER,
			}),
		).toThrow(/has no gated state/u);
		// Without --step it stands: a proceed before what cannot be undone.
		const asked = plain.service.raise({
			origin: "member",
			kind: "proceed",
			taskId: other.id,
			title: "公開に進んでよいか",
			markdown: REVIEW_BODY,
			agentId: WORKER,
			screeningBy: WORKER,
		});
		expect(plain.service.escalation(asked.id)).not.toHaveProperty("step");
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
		const task = run.service.newTask({ title: "A", issue: ISSUE_URL });
		run.service.bindTask(task.id, [WORKER]);
		run.status(WORKER, "working");
		expect(reads).toEqual([]);
		run.status(WORKER, "idle");
		await new Promise<void>((done) => setImmediate(done));
		expect(reads).toEqual([ISSUE_URL]);
	});

	it("projects a closure observed outside DevHub without requiring the earlier stages: the same evaluator and cleanup", async () => {
		const put: number[] = [];
		const run = world({
			workflows,
			items: [working],
			finishTaskWork: async (task) => {
				put.push(task.id);
				return ["片付けた"];
			},
		});
		const task = run.service.newTask({ title: "A", issue: ISSUE_URL });
		run.service.observe();
		expect(run.service.taskWire(task).workflow).toMatchObject({ name: "work" });
		run.invariant.items = [
			{ ...working, state: "closed", assignedToMe: false },
		];
		run.service.githubPolled();
		await tick();
		expect(run.service.taskFinished(task.id)).toBe(true);
		// Workflow auto-close runs the same cleanup.
		expect(put).toEqual([task.id]);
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
		const task = run.service.newTask({ title: "A", issue: ISSUE_URL });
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
		const a = store.createTask({ title: "A", issue: ISSUE_URL }, 1);
		const b = store.createTask({ title: "B", issue: OTHER_URL }, 1);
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
		const task = run.service.newTask({ title: "A", issue: ISSUE_URL });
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
		const task = run.service.newTask({ title: "A", issue: ISSUE_URL });
		run.service.observe();
		await new Promise<void>((done) => setImmediate(done));
		expect(run.service.taskWire(task).workflow).toMatchObject({
			name: "second",
		});
		expect(prompts).toHaveLength(1);
	});

	it("asks once per reading, answered or not; a restart, which loses the answer, asks once again", async () => {
		const prompts: string[] = [];
		const open = { fact: "issue.state", equals: "open" } as const;
		const options = {
			items: [working],
			workflows: {
				"acme/7": [
					{ name: "first", work: "active" as const, when: [open] },
					{ name: "second", work: "active" as const, when: [open] },
				],
			},
			purposes: { quick_text: ["quick"] },
			summarize: async (prompt: string) => {
				prompts.push(prompt);
				return "NONE";
			},
		};
		const settle = () => new Promise<void>((done) => setImmediate(done));
		const first = world(options);
		first.service.newTask({ title: "A", issue: ISSUE_URL });
		for (let pass = 0; pass < 3; pass += 1) {
			first.service.observe();
			await settle();
		}
		expect(prompts).toHaveLength(1);
		const run = world({
			...options,
			store: readBack(first),
			start: first.clock.now,
		});
		for (let pass = 0; pass < 3; pass += 1) {
			run.service.observe();
			await settle();
		}
		expect(prompts).toHaveLength(2);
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
/** A review's body: it shows its evidence. */
const REVIEW_BODY = `${BODY}\n\n## 実行結果\n12 passed`;

describe("a task", () => {
	it("asks the idle member to continue or report when work stops", () => {
		const run = world({ managed: true });
		const task = run.service.newTask({ title: "ログイン修正" });
		// Made, and no pass yet: 放置 is what a pass finds.
		expect(run.service.taskWire(task).needsAction).toBe("neglected");
		run.service.bindTask(task.id, [WORKER]);
		run.status(WORKER, "working");
		expect(run.service.wire().inProgress.map((one) => one.id)).toEqual([
			task.id,
		]);
		run.status(WORKER, "idle");
		expect(run.to).toContainEqual({
			agent: WORKER,
			text: expect.stringContaining("エスカレーションを上げる"),
		});
	});

	it("is 回答待ち exactly while a question on it is open; answered, it is as the plan says", async () => {
		const run = world();
		const task = run.service.newTask({ title: "移行" });
		const one = run.service.raise({
			origin: "leader",
			kind: "proceed",
			recommendation: { ...REC, option: "承認する" },
			taskId: task.id,
			title: "本番DB",
			markdown: BODY,
			options: ["承認する", "見送る"],
		});
		expect(filed(run.service, task.id)).toBe("answer");
		expect(run.service.wire().answer.map((t) => t.id)).toEqual([task.id]);
		await run.service.answer(one.id, "承認する");
		const now = run.service.task(task.id)!;
		expect(filed(run.service, now.id)).toBe("in_progress");
		// Answered, it is closed and gone.
		expect(run.service.escalation(one.id)).toBeUndefined();
		// A follow-up is a new escalation; an answer again is refused.
		await expect(run.service.answer(one.id, "もう一度")).rejects.toThrow(
			/already closed/u,
		);
		const two = run.service.raise({
			origin: "leader",
			kind: "proceed",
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
		expect(filed(run.service, task.id)).toBe("in_progress");
		expect(run.service.wire().answer).toEqual([]);
		run.service.withdraw(two.id, "不要になった");
		expect(filed(run.service, task.id)).toBe("in_progress");
	});

	it("the hour: a member's report open an hour is withdrawn, its member told once to look again, and its task goes back through the loop", async () => {
		const run = world({ managed: true });
		const task = run.service.newTask({ title: "Slack で X に連絡してよいか" });
		run.service.bindTask(task.id, [WORKER]);
		run.status(WORKER, "working");
		const one = run.service.raise({
			origin: "member",
			kind: "blocked_by_mechanism",
			taskId: task.id,
			title: "X に連絡してよいか",
			markdown: BODY,
			agentId: WORKER,
		});
		run.status(WORKER, "idle");
		const told = () =>
			run.to.filter(
				(each) =>
					each.agent === WORKER &&
					each.text.includes(
						`!${String(one.id)}「X に連絡してよいか」は 1 時間たったので`,
					),
			);
		run.later(59 * 60_000);
		run.service.observe();
		expect(escalationState(run.service.escalation(one.id)!)).toBe("open");
		expect(told()).toEqual([]);
		run.later(2 * 60_000);
		run.service.observe();
		expect(escalationState(run.service.escalation(one.id)!)).toBe("withdrawn");
		expect(run.service.escalation(one.id)?.withdrawn?.note).toBe(HOUR_NOTE);
		for (let pass = 0; pass < 5; pass += 1) {
			run.later(60_000);
			run.service.observe();
			await tick();
		}
		// Exactly one message, however many passes follow.
		expect(told()).toHaveLength(1);
		expect(told()[0]!.text).toContain(`escalation reraise ${String(one.id)}`);
		expect(filed(run.service, task.id)).not.toBe("answer");
		// Raised again: a new number, to the leader's screening, its own hour
		// from now.
		const again = run.service.reraiseEscalation(one.id, {}, WORKER);
		expect(again.id).toBeGreaterThan(one.id);
		expect(isPending(run.service.escalation(again.id)!)).toBe(true);
		run.later(30 * 60_000);
		run.service.observe();
		expect(isPending(run.service.escalation(again.id)!)).toBe(true);
		run.later(31 * 60_000);
		run.service.observe();
		expect(escalationState(run.service.escalation(again.id)!)).toBe(
			"withdrawn",
		);
	});

	it("the hour: a leader's report withdrawn is told to the leader, once, by a notice about its task", async () => {
		const run = world({ managed: true });
		const task = run.service.newTask({ title: "先に Y をマージするか" });
		run.service.bindTask(task.id, [WORKER]);
		run.status(WORKER, "working");
		const one = run.service.raise({
			origin: "leader",
			kind: "proceed",
			recommendation: REC,
			taskId: task.id,
			title: "Y を先にマージしてよいか",
			markdown: BODY,
		});
		run.later(61 * 60_000);
		run.service.observe();
		await tick();
		expect(escalationState(run.service.escalation(one.id)!)).toBe("withdrawn");
		for (let pass = 0; pass < 5; pass += 1) {
			run.later(60_000);
			run.service.observe();
			await tick();
		}
		const told = run.sent.filter(
			(text) =>
				text.includes(`[通知] %${String(task.id)}`) &&
				text.includes("report_withdrawn"),
		);
		expect(told).toHaveLength(1);
		expect(told[0]).toContain(
			`!${String(one.id)}「Y を先にマージしてよいか」は 1 時間たったので`,
		);
		// Its member is told nothing: the report was the leader's.
		expect(
			run.to.filter(
				(each) =>
					each.agent === WORKER && each.text.includes("1 時間たったので"),
			),
		).toEqual([]);
	});

	it("the hour is read off the stored raise on the first pass after a start: one that came of age while DevHub was down is withdrawn, no timer needed", () => {
		const first = world();
		const task = first.service.newTask({ title: "止まっていた間" });
		first.service.bindTask(task.id, [WORKER]);
		const one = first.service.raise({
			origin: "member",
			kind: "blocked_by_mechanism",
			taskId: task.id,
			title: "トークンが要る",
			markdown: BODY,
			agentId: WORKER,
			screeningBy: WORKER,
		});
		// DevHub restarts 50 minutes on: it still stands.
		const soon = world({ store: first.store, start: 1_000_000 + 50 * 60_000 });
		expect(escalationState(soon.service.escalation(one.id)!)).toBe("screening");
		// And an hour and more on: the new one's first look withdraws it.
		const run = world({ store: first.store, start: 1_000_000 + 61 * 60_000 });
		expect(escalationState(run.service.escalation(one.id)!)).toBe("withdrawn");
		expect(run.service.escalation(one.id)?.withdrawn?.note).toBe(HOUR_NOTE);
	});

	it("the hour waits for the person's draft: a report they are typing an answer to stays until it is sent or cleared, then goes", () => {
		const run = world();
		const task = run.service.newTask({ title: "下書き" });
		run.service.bindTask(task.id, [WORKER]);
		const one = run.service.raise({
			origin: "leader",
			kind: "proceed",
			recommendation: REC,
			taskId: task.id,
			title: "進めてよいか",
			markdown: BODY,
		});
		run.service.setTyping([one.id]);
		run.later(2 * 60 * 60_000);
		run.service.observe();
		expect(escalationState(run.service.escalation(one.id)!)).toBe("open");
		run.service.setTyping([]);
		run.service.observe();
		expect(escalationState(run.service.escalation(one.id)!)).toBe("withdrawn");
	});

	it("the hour: an alarm of a failure goes at it; a prompt stands while the prompt does", async () => {
		const run = world();
		const task = run.service.newTask({ title: "A" });
		run.service.bindTask(task.id, [WORKER]);
		run.status(WORKER, "working");
		run.store.setStandings(
			() => false,
			() => [
				{
					subject: `task ${String(task.id)}`,
					kind: "devhub_bug",
					marks: "task-cleanup x",
					text: "DevHub の不具合\n\n後片付けに失敗した",
					at: run.clock.now,
					given: 0,
				},
			],
		);
		const agent = run.agents.find((each) => each.id === WORKER) as {
			permission?: unknown;
		};
		agent.permission = {
			request: "r1",
			what: "rm -rf build",
			choices: [
				{ id: "allow", label: "Allow once", tone: "allow", takesText: false },
			],
		} satisfies PermissionAsk;
		run.status(WORKER, "waiting");
		const rows = () =>
			run.service
				.board()
				.filter((each) => each.taskId === task.id)
				.map((each) => `${each.source} ${each.kind}`)
				.sort();
		expect(rows()).toEqual(["alarm devhub_bug", "prompt permission"]);
		run.later(59 * 60_000);
		run.service.observe();
		expect(rows()).toEqual(["alarm devhub_bug", "prompt permission"]);
		run.later(2 * 60_000);
		run.service.observe();
		expect(rows()).toEqual(["prompt permission"]);
		run.later(3 * 60 * 60_000);
		run.service.observe();
		expect(rows()).toEqual(["prompt permission"]);
	});

	it("an escalation waiting for screening counts as escalated, by the one predicate: no nag, no stalled, no start_member", async () => {
		const run = world();
		const task = run.service.newTask({ title: "審査待ち" });
		run.service.bindTask(task.id, [WORKER]);
		run.status(WORKER, "working");
		run.status(ORCH, "working");
		run.service.raise({
			origin: "member",
			kind: "blocked_by_mechanism",
			taskId: task.id,
			title: "トークンが要る",
			markdown: BODY,
			agentId: WORKER,
			screeningBy: WORKER,
		});
		const before = run.to.length;
		// Its member's turn ends; the leader is busy, so the screening waits.
		run.status(WORKER, "working");
		run.status(WORKER, "idle");
		run.later(61_000);
		const nags = run.to
			.slice(before)
			.filter(
				(one) =>
					one.agent === WORKER &&
					one.text.includes("エスカレーションが出ていません"),
			);
		expect(nags).toEqual([]);
		// No stalled, no start_member: only its own screening, counted.
		expect(noticesOf(run, task.id).map((one) => one.kind)).toEqual([
			"screening",
		]);
	});

	it("a task with no workflow: its work is free; task done raises its done escalation, 直してほしい keeps it, 完了 closes it through the cleanup", async () => {
		const put: number[] = [];
		const run = world({
			finishTaskWork: async (task) => {
				put.push(task.id);
				return ["エージェントを止めた"];
			},
		});
		const task = run.service.newTask({ title: "移行" });
		run.service.bindTask(task.id, [WORKER]);
		const declare = async (markdown: string) => {
			const done = await run.service.finishTask(task.id, {
				markdown,
				agentId: WORKER,
			});
			expect(done.closed).toBeUndefined();
			return done.escalation!;
		};
		const first = await declare(REVIEW_BODY);
		expect(first).toMatchObject({
			kind: "done",
			origin: "member",
			agentId: WORKER,
			question: { options: ["完了", "直してほしい"] },
		});
		// Rule-based: straight to the board, no screening.
		expect(escalationState(first)).toBe("open");
		await run.service.answer(first.id, "直してほしい", "直してほしい");
		await tick();
		expect(run.service.task(task.id)).toBeDefined();
		expect(put).toEqual([]);
		const second = await declare(REVIEW_BODY);
		await run.service.answer(second.id, "完了", "完了");
		await tick();
		expect(run.service.task(task.id)).toBeUndefined();
		expect(run.service.taskFinished(task.id)).toBe(true);
		expect(put).toEqual([task.id]);
	});

	it("完了 pressed with words written closes the task, and its words reach the main leader and the log as its supplement", async () => {
		const run = world();
		run.service.assign(ORCH);
		const task = run.service.newTask({ title: "移行" });
		run.service.bindTask(task.id, [WORKER]);
		const done = await run.service.finishTask(task.id, {
			markdown: REVIEW_BODY,
			agentId: WORKER,
		});
		await run.service.answer(done.escalation!.id, "次は API の移行も", "完了");
		await new Promise((resolve) => setImmediate(resolve));
		expect(run.service.task(task.id)).toBeUndefined();
		const told = run.to
			.filter((one) => one.agent === ORCH)
			.map((one) => one.text)
			.join("\n");
		expect(told).toContain("「完了」 補足「次は API の移行も」");
	});

	it("task done withdraws what else is pending on its task: one escalation per task", async () => {
		const run = world();
		const task = run.service.newTask({ title: "移行" });
		run.service.bindTask(task.id, [WORKER]);
		const asked = run.service.raise({
			origin: "leader",
			kind: "proceed",
			recommendation: REC,
			taskId: task.id,
			title: "q",
			markdown: BODY,
		});
		const done = await run.service.finishTask(task.id, {
			markdown: REVIEW_BODY,
		});
		expect(done.escalation).toMatchObject({ kind: "done", origin: "leader" });
		expect(escalationState(run.service.escalation(asked.id)!)).toBe(
			"withdrawn",
		);
	});

	/** A Project workflow with one state that allows task done. */
	const doneWorld = (lane: string | undefined) => {
		const run = world({
			items:
				lane === undefined
					? []
					: [issue({ projects: [{ project: "acme/7", lane }] })],
			workflows: {
				"acme/7": [
					{
						name: "work",
						work: "active",
						primary_entry_point: true,
						entry: { lane: "Work" },
						when: [{ fact: "issue.lane", equals: "Work" }],
					},
					{
						name: "published",
						work: "active",
						done_allowed: true,
						when: [{ fact: "issue.lane", equals: "Review" }],
					},
				],
			},
		});
		const task = run.service.newTask({ title: "公開", issue: ISSUE_URL });
		run.service.bindTask(task.id, [WORKER]);
		run.service.observe();
		return { run, task };
	};

	it("task done is allowed in a done_allowed state, refused elsewhere naming where (a decoy), and refused while the state is unread", async () => {
		const refused = doneWorld("Work");
		await expect(
			refused.run.service.finishTask(refused.task.id, { markdown: BODY }),
		).rejects.toThrow(
			/%1 はいまの工程 \(acme\/7 の「work」\) では完了にできない。完了を報告できるのは 「published」 の工程だけ/u,
		);
		expect(refused.run.service.escalations()).toEqual([]);
		const unread = doneWorld(undefined);
		await expect(
			unread.run.service.finishTask(unread.task.id, { markdown: BODY }),
		).rejects.toThrow(/の工程がまだ決まらない/u);
		const allowed = doneWorld("Review");
		const done = await allowed.run.service.finishTask(allowed.task.id, {
			markdown: REVIEW_BODY,
			agentId: WORKER,
		});
		expect(done.escalation).toMatchObject({ kind: "done" });
	});

	it("an ephemeral task stays off the board, escalates like any task, and closes at once on task done: no escalation", async () => {
		const run = world();
		const task = run.service.newTask({ title: "定時の確認", ephemeral: true });
		const wire = run.service.wire();
		expect(
			[...wire.answer, ...wire.inProgress, ...wire.waiting].map((t) => t.id),
		).not.toContain(task.id);
		const asked = run.service.raise({
			origin: "leader",
			kind: "proceed",
			recommendation: REC,
			taskId: task.id,
			title: "確認結果を出してよいか",
			markdown: BODY,
		});
		expect(run.service.escalations().map((one) => one.id)).toContain(asked.id);
		const done = await run.service.finishTask(task.id, {
			markdown: "確認した",
		});
		expect(done.closed).toBeDefined();
		expect(done.escalation).toBeUndefined();
		expect(run.service.task(task.id)).toBeUndefined();
		expect(run.service.escalation(asked.id)).toBeUndefined();
	});

	it("task done runs the same cleanup: an ephemeral task closes when asked, its agents stopped first", async () => {
		const put: number[] = [];
		const run = world({
			finishTaskWork: async (task) => {
				put.push(task.id);
				return [];
			},
		});
		const task = run.service.newTask({ title: "定時の確認", ephemeral: true });
		run.service.observe();
		await tick();
		// Not by the pass: only when task done asks.
		expect(run.service.task(task.id)).toBeDefined();
		expect(put).toEqual([]);
		await run.service.finishTask(task.id, { markdown: "確認した" });
		expect(put).toEqual([task.id]);
		expect(run.service.taskFinished(task.id)).toBe(true);
	});

	it("done withdraws a question still open on it, and leaves the board's open lanes", async () => {
		const run = world();
		const task = run.service.newTask({ title: "移行" });
		const one = run.service.raise({
			origin: "leader",
			kind: "proceed",
			recommendation: REC,
			taskId: task.id,
			title: "q",
			markdown: BODY,
		});
		closeInStore(run, task.id, "やめた");
		expect(run.service.escalation(one.id)).toBeUndefined();
		expect(run.service.tasks()).toEqual([]);
		expect(() =>
			run.service.raise({
				origin: "leader",
				kind: "proceed",
				recommendation: REC,
				taskId: task.id,
				title: "q",
				markdown: BODY,
			}),
		).toThrow(/is finished/u);
	});

	it("a done task leaves the store at once; a done predecessor is just an edge gone", async () => {
		const run = world();
		const first = run.service.newTask({ title: "土台" });
		const second = run.service.newTask({ title: "上物" });
		run.service.addEdges([{ from: taskRef(first.id), to: taskRef(second.id) }]);
		closeInStore(run, first.id);
		// Gone with its edge: the next is free.
		expect(run.service.tasks().map((one) => one.id)).toEqual([second.id]);
		expect(run.store.file.edges).toEqual([]);
		expect(run.service.plan().taskState(second.id)).toBe("runnable");
		await expect(
			run.service.finishTask(first.id, { markdown: "again" }),
		).rejects.toThrow(/is finished/u);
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
			origin: "leader",
			kind: "proceed",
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
		observeAll(run.service, [live]);
		observeAll(run.service, []);
		const stopped = run.service.task(task.id)!.agents[0]!;
		expect(stopped).toMatchObject({ sessions: ["s1"], folder: "/w" });
		expect(stopped.stoppedAt).toBeDefined();
		observeAll(run.service, [{ ...live, agentId: "new-id", session: "s1" }]);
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
			origin: "leader",
			kind: "proceed",
			recommendation: REC,
			taskId: task.id,
			title: "本番DB",
			markdown: BODY,
		});
		await run.service.answer(one.id, "月曜に");
		// The answer is whole.
		expect(run.sent).toEqual([
			`!1 「月曜に」\n${answerAbout({ id: task.id, title: "移行" }, 1, "本番DB")}\n${ANSWER_SPREAD}`,
		]);
		expect(run.read).toEqual([[ORCH, one.id]]);
	});

	it("an escalation touches no gate: the gate before its task stays, and the answer says nothing of gates", async () => {
		const run = world();
		const task = run.service.newTask({ title: "移行" });
		run.service.newGate({
			conditions: [{ kind: "external", what: "Bob の承認" }],
			by: { kind: "party", name: "human: Bob" },
			before: [taskRef(task.id)],
		});
		const one = run.service.raise({
			origin: "leader",
			kind: "proceed",
			recommendation: REC,
			taskId: task.id,
			title: "本番DB",
			markdown: BODY,
		});
		expect(run.service.gates().map((gate) => gate.id)).toEqual([1]);
		await run.service.answer(one.id, "月曜に");
		expect(run.service.gates().map((gate) => gate.id)).toEqual([1]);
		expect(run.sent.join("\n")).not.toContain("ゲート");
	});

	it("an answer goes while off, as in full", async () => {
		const run = world();
		run.service.setMode("off");
		const task = run.service.newTask({ title: "移行" });
		const one = run.service.raise({
			origin: "leader",
			kind: "proceed",
			recommendation: REC,
			taskId: task.id,
			title: "q",
			markdown: BODY,
		});
		await run.service.answer(one.id, "すすめてよい");
		expect(run.sent).toEqual([
			`!1 「すすめてよい」\n${answerAbout({ id: task.id, title: "移行" }, 1, "q")}\n推奨どおりに進める: 推奨どおりに進める\n${ANSWER_SPREAD}`,
		]);
	});

	it("are not told for a maintenance turn, or for an agent the orchestrator set going", async () => {
		const run = world();
		const task = run.service.newTask({ title: "移行" });
		run.service.bindTask(task.id, [WORKER]);
		run.service.raise({
			origin: "leader",
			kind: "proceed",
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
		expect(run.service.isDirectTalk(WORKER)).toBe(true);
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
			...run.service.wire().plan.run!.order.filter((id) => id !== task.id),
		]);
		const one = run.service.raise({
			origin: "leader",
			kind: "proceed",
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
			origin: "leader",
			kind: "proceed",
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
			origin: "leader",
			kind: "proceed",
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
		expect(line).toContain("escalation list --kind devhub_bug");
		expect(eventLine({ type: "devhub.init" }, 0)).not.toContain("更新");
	});

	it("tells the main leader, once, of the tasks split into one per Issue", () => {
		const dir = mkdtempSync(join(tmpdir(), "split-"));
		const first = TaskStore.load(dir).store;
		first.createTask({ title: "A" }, 1);
		first.flush();
		const path = join(dir, TASKS_FILE);
		const raw = JSON.parse(readFileSync(path, "utf8")) as {
			tasks: Record<string, unknown>[];
		};
		// A file from before one controlling Issue: links, the old way.
		const { pulls: _pulls, ...old } = raw.tasks[0]!;
		raw.tasks[0] = {
			...old,
			links: [
				"https://github.com/acme/app/issues/1",
				"https://github.com/acme/app/issues/2",
			],
		};
		writeFileSync(path, JSON.stringify(raw));
		const store = TaskStore.load(dir).store;
		const run = world({ store });
		const told = run.to.filter(
			(one) => one.agent === ORCH && one.text.includes("制御 Issue"),
		);
		expect(told).toHaveLength(1);
		expect(told[0]!.text).toContain(
			"- %1「A」: acme/app#1 のまま。%2 に acme/app#2",
		);
		run.service.assign(ORCH);
		expect(
			run.to.filter((one) => one.text.includes("制御 Issue")),
		).toHaveLength(1);
	});
});

describe("the migration's link checks, once GitHub is read", () => {
	const I1 = "https://github.com/acme/app/issues/1";
	const I2 = "https://github.com/acme/app/issues/2";
	const P1 = "https://github.com/acme/app/pull/10";
	const P2 = "https://github.com/acme/app/pull/20";

	/** A store loaded from a file whose tasks kept `links` the old way. */
	function oldStore(links: readonly (readonly string[])[]): TaskStore {
		const dir = mkdtempSync(join(tmpdir(), "links-"));
		const first = TaskStore.load(dir).store;
		for (const [at] of links.entries())
			first.createTask({ title: `T${String(at + 1)}` }, 1);
		first.flush();
		const path = join(dir, TASKS_FILE);
		const raw = JSON.parse(readFileSync(path, "utf8")) as {
			tasks: Record<string, unknown>[];
		};
		raw.tasks = raw.tasks.map((one, at) => {
			const { pulls: _pulls, ...old } = one;
			return { ...old, links: links[at] };
		});
		writeFileSync(path, JSON.stringify(raw));
		return TaskStore.load(dir).store;
	}
	const item = (
		url: string,
		related: readonly string[],
		extra: Partial<ItemFacts> = {},
	): ItemFacts => ({
		item: { repo: "acme/app", number: Number(url.split("/").pop()), url },
		kind: url.includes("/pull/") ? "pr" : "issue",
		state: "open",
		assignedToMe: true,
		projects: [],
		...(related.length === 0 ? {} : { related }),
		...extra,
	});

	it("gives a PR-only task its pull request's single closing Issue, drops unrelated pull requests, and tells the main leader", () => {
		const store = oldStore([[P1], [I2, P1, P2]]);
		const run = world({ store });
		expect(store.task(1)?.issue).toBeUndefined();
		// The pull requests are read by URL meanwhile.
		expect(run.service.taskItemLinks()).toEqual(
			expect.arrayContaining([P1, P2]),
		);
		// Not read in full yet: nothing is decided.
		run.invariant.items = [
			item(P1, [I1], { relatedUnknown: true }),
			item(I2, []),
			item(P2, []),
		];
		run.service.githubPolled();
		expect(store.linkChecks()).toHaveLength(2);
		run.to.length = 0;
		run.invariant.items = [item(P1, [I1]), item(I2, []), item(P2, [I2])];
		run.service.githubPolled();
		expect(store.linkChecks()).toEqual([]);
		expect(store.task(1)).toMatchObject({ issue: I1, pulls: [P1] });
		expect(store.task(2)).toMatchObject({ issue: I2, pulls: [P2] });
		const told = run.to.filter((one) => one.text.includes("制御 Issue"));
		expect(told).toHaveLength(1);
		expect(told[0]!.text).toContain(
			"- %1「T1」: PR が閉じる Issue acme/app#1 をこのタスクの Issue にした (PR acme/app#10)",
		);
		expect(told[0]!.text).toContain(
			"- %2「T2」: acme/app#10 を外した (この Issue と GitHub 上の関係がない)",
		);
	});

	it("carries out a check whose pull request GitHub cannot read, saying why", async () => {
		const store = oldStore([[P1]]);
		const run = world({
			store,
			readCard: () => Promise.reject(new Error("Could not resolve: not found")),
		});
		run.invariant.items = [];
		run.service.githubPolled();
		await tick();
		await tick();
		expect(store.linkChecks()).toEqual([]);
		expect(store.task(1)?.issue).toBeUndefined();
		expect(
			run.to.filter((one) => one.text.includes("制御 Issue")).at(-1)?.text,
		).toMatch(
			/PR acme\/app#10 を外した: 閉じる Issue がない.*GitHub から読めない: acme\/app#10: Could not resolve: not found/u,
		);
	});

	it("drops a PR-only task's pull request that closes no Issue, or one another open task has", () => {
		const store = oldStore([[P1], [P2]]);
		const run = world({ store });
		run.service.newTask({ title: "I1 の", issue: I1 });
		run.invariant.items = [item(P1, []), item(P2, [I1]), item(I1, [P2])];
		run.service.githubPolled();
		expect(store.linkChecks()).toEqual([]);
		expect(store.task(1)).toMatchObject({ pulls: [] });
		expect(store.task(1)?.issue).toBeUndefined();
		expect(store.task(2)).toMatchObject({ pulls: [] });
		expect(store.task(2)?.issue).toBeUndefined();
		// The Issue's own task gets the pull request, by the sync.
		expect(store.task(3)).toMatchObject({ issue: I1, pulls: [P2] });
	});
});

describe("direct talk: the person talking to an agent the orchestrator manages", () => {
	// What is on the person's board about the task: nothing the talk put.
	const ruled = (run: ReturnType<typeof world>) =>
		run.service.board().filter((one) => one.taskId !== undefined);
	const talkOf = (run: ReturnType<typeof world>, id: number) =>
		run.service
			.wire()
			.inProgress.find((one) => one.id === id)
			?.agents.find((one) => one.agentId === WORKER)?.directTalk;

	it("writing to a task's agent starts direct talk: a fact on the agent, the notice before their words, no escalation", async () => {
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
		expect(run.service.escalations()).toEqual([]);
		expect(run.service.isDirectTalk(WORKER)).toBe(true);
		expect(run.service.wire().agentStates[WORKER]?.direct).toBe(true);
		expect(run.service.isDirectTalk(OTHER)).toBe(false);
		// The task's state, not an escalation: 直接対話中, on the agent's entry.
		expect(run.service.taskStates().get(task.id)).toEqual({ kind: "direct" });
		expect(talkOf(run, task.id)).toEqual(expect.any(Number));
	});

	it("switched on from the banner, tells the agent; switched off, the member is told and the leader catches up by direct_talk", async () => {
		const run = world();
		const task = run.service.newTask({ title: "移行" });
		run.service.bindTask(task.id, [WORKER]);
		run.service.setDirectTalk(WORKER, true);
		expect(run.to.filter((one) => one.agent === WORKER)).toEqual([
			{ agent: WORKER, text: directEnterMessage() },
		]);
		expect(ruled(run)).toEqual([]);
		run.to.length = 0;
		run.service.setDirectTalk(WORKER, false);
		await tick();
		expect(run.service.isDirectTalk(WORKER)).toBe(false);
		expect(talkOf(run, task.id)).toBeUndefined();
		// The member is told by the loop (the task's instruction, DevHub's).
		expect(run.to.filter((one) => one.agent === WORKER)).toEqual([
			{
				agent: WORKER,
				text: expect.stringContaining(directLeaveMessage()),
			},
		]);
		// The leader catches up by the notice `direct_talk`: a leader turn
		// about the task, never an escalation.
		expect(run.service.escalations()).toEqual([]);
		const told = () =>
			run.sent.filter(
				(text) =>
					text.includes(`[通知] %${String(task.id)}`) &&
					text.includes("direct_talk"),
			);
		expect(told()).toHaveLength(1);
		expect(told()[0]).toContain("直接対話した");
		expect(run.of("human.answered")).toEqual([]);
		// Off again: nothing more.
		run.service.setDirectTalk(WORKER, false);
		await tick();
		expect(told()).toHaveLength(1);
	});

	it("holds back what goes to the agent while on — no nag, no stalled, however long — and lets it go after", async () => {
		const run = world();
		const task = run.service.newTask({ title: "移行" });
		run.service.bindTask(task.id, [WORKER]);
		run.service.setDirectTalk(WORKER, true);
		run.service.instruct(task.id, "テストを足して");
		run.to.length = 0;
		for (let pass = 0; pass < 4; pass++) {
			run.later(60 * 60_000);
			run.service.observe();
			await tick();
		}
		expect(run.to.filter((one) => one.agent === WORKER)).toEqual([]);
		expect(ruled(run)).toEqual([]);
		// Off: messages reach it again, the loop's.
		run.service.setDirectTalk(WORKER, false);
		await tick();
		const sent = run.to.filter((one) => one.agent === WORKER);
		expect(sent.map((one) => one.text).join("\n")).toContain(
			directLeaveMessage(),
		);
		expect(sent.map((one) => one.text).join("\n")).toContain("テストを足して");
	});

	it("keeps the task's open report when switched on, and starts nothing for an agent neither managed nor bound, nor for the orchestrator", async () => {
		const run = world({
			cursor: { value: "e39", text: "やっぱり staging だけで" },
		});
		const task = run.service.newTask({ title: "移行" });
		run.service.bindTask(task.id, [WORKER]);
		const one = run.service.raise({
			origin: "leader",
			kind: "proceed",
			recommendation: REC,
			taskId: task.id,
			title: "q",
			markdown: BODY,
		});
		run.service.personSent(WORKER);
		run.status(WORKER, "working");
		await tick();
		expect(run.service.escalation(one.id)).toBeDefined();
		expect(run.service.isDirectTalk(WORKER)).toBe(true);
		// Managed on no task: nothing to hold, the words just go.
		const loose = world();
		await loose.service.handedOver(WORKER);
		expect(loose.service.personSent(WORKER)).toBeUndefined();
		expect(loose.service.isDirectTalk(WORKER)).toBe(false);
		const quiet = world();
		expect(quiet.service.personSent(OTHER)).toBeUndefined();
		quiet.status(OTHER, "working");
		expect(quiet.service.personSent(ORCH)).toBeUndefined();
		await tick();
		expect(ruled(quiet)).toEqual([]);
		expect(quiet.service.wire().agentStates[OTHER]).toBeUndefined();
	});

	it("keeps an agent it could not put under management on its row while that fails, and lets it go once done or not tried", () => {
		const run = world();
		run.status(OTHER, "idle");
		expect(run.service.adoptionFailed(OTHER, "refused")).toBe(true);
		expect(run.service.adoptionFailed(OTHER, "refused")).toBe(false);
		expect(run.service.wire().agentStates[OTHER]?.needsAction).toBe(
			"管理下に置けない: refused",
		);
		run.service.adoptionTried(new Set([OTHER]));
		expect(run.service.wire().agentStates[OTHER]?.needsAction).toBe(
			"管理下に置けない: refused",
		);
		run.service.adoptionDone(OTHER);
		expect(run.service.wire().agentStates[OTHER]).toBeUndefined();
		expect(run.service.adoptionFailed(OTHER, "gone")).toBe(true);
		run.service.adoptionTried(new Set());
		expect(run.service.wire().agentStates[OTHER]).toBeUndefined();
	});
});

const H = 3_600_000;
const MIN = 60_000;

describe("cards read again before a refusal by state (readCards fresh)", () => {
	it("reads every card of the task again, read or not", async () => {
		const reads: string[] = [];
		const run = world({
			items: [issue()],
			readCard: (url) => {
				reads.push(url);
				return Promise.resolve();
			},
		});
		const task = run.service.newTask({ title: "API整理", issue: ISSUE_URL });
		run.later(1_000);
		await run.service.readCards({
			operation: "task done",
			tasks: [task.id],
			fresh: true,
		});
		expect(reads).toEqual([ISSUE_URL]);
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
		const task = run.service.newTask({ title: "API整理", issue: ISSUE_URL });
		run.later(1_000);
		await run.service.readCards({ operation: "task done", tasks: [task.id] });
		expect(reads).toEqual([]);
	});

	it("fails with GitHub's reason when a card cannot be read again, instead of judging on the old reading", async () => {
		const run = world({
			items: [issue()],
			readCard: () => Promise.reject(new Error("GitHub rate limit: 0/5000")),
		});
		const task = run.service.newTask({ title: "API整理", issue: ISSUE_URL });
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

describe("the plan: waiting is derived, a gate names its satisfier", () => {
	it("makes a task after another wait until it is done, then says what freed it as task.idle's onset", async () => {
		const run = world();
		const api = run.service.newTask({ title: "API" });
		const ui = run.service.newTask({ title: "UI", after: ["t1"] });
		expect(filed(run.service, ui.id)).toBe("waiting");
		expect(run.service.wire().waiting.map((one) => one.id)).toEqual([ui.id]);
		expect(run.service.taskWire(ui).plan).toMatchObject({
			state: "waiting",
			after: [{ ref: "t1", kind: "task", satisfied: false, short: "#1 の後" }],
		});
		// A waiting task is settled: it is never the one nudged.
		expect(run.service.taskWire(ui).needsAction).toBeUndefined();
		closeInStore(run, api.id, "済み");
		expect(filed(run.service, ui.id)).toBe("in_progress");
		// Its turn came: the predecessor is gone with its edge.
		expect(run.service.task(api.id)).toBeUndefined();
		run.later(61_000);
		// Freed with nobody on it: the loop asked the leader for a member.
		expect(run.service.taskStates().get(ui.id)?.kind).toBe("checking");
		expect(run.sent.join("\n")).toContain(`[task.notice] %${String(ui.id)}`);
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
		expect(filed(run.service, task.id)).toBe("waiting");
		expect(run.service.taskItemLinks()).toContain(ISSUE_URL);
		run.invariant.items = [
			issue({ state: "closed", assignedToMe: false, assignees: ["carol"] }),
		];
		run.service.observe();
		// Gone from the plan: its task has nothing before it.
		expect(run.service.gates().map((one) => one.id)).not.toContain(gate.id);
		expect(run.service.plan().preds(taskRef(task.id))).toEqual([]);
		expect(filed(run.service, task.id)).toBe("in_progress");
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
		expect(filed(run.service, task.id)).toBe("waiting");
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
		expect(filed(run.service, task.id)).toBe("in_progress");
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
		expect(filed(run.service, task.id)).toBe("waiting");
		run.service.passGate(gate.id, "Slack で OK が来た");
		expect(filed(run.service, task.id)).toBe("in_progress");
	});

	it("runs a cmd gate on its satisfier's machine, and stops it when met or removed", async () => {
		const run = world({ timers: true });
		const owner = run.service.newTask({ title: "deploy" });
		run.service.bindTask(owner.id, [WORKER]);
		observeAll(run.service, [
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
		expect(filed(run.service, task.id)).toBe("in_progress");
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
		// The leader at its turns throughout: what it is sent is its, never
		// late (a router never seen at work is a DevHub bug).
		run.status(ORCH, "working");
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
		// `deadline_passed`: a notice to the leader, never the person's board.
		expect(run.service.escalations()).toEqual([]);
		const notices = () => noticesOf(run, goal.id).map((one) => one.kind);
		expect(notices()).toContain("deadline_passed");
		expect(
			run.sent.some(
				(text) =>
					text.includes(`[通知] %${String(goal.id)}`) &&
					text.includes("deadline_passed"),
			),
		).toBe(true);
		expect(run.service.taskWire(run.service.task(goal.id)!).plan.risk).toBe(
			"overdue",
		);
		// The leader moves the deadline itself: the notice is gone with its
		// condition.
		run.service.setDeadline(goal.id, run.clock.now + 10 * H);
		run.later(61_000);
		expect(notices()).not.toContain("deadline_passed");
		const moved = run.service.task(goal.id)!.deadline!;
		expect(moved.at).toBeGreaterThan(run.clock.now);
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
		// The notice of each task it holds, the gate named and moved — not
		// the waiters' work; never the person's board.
		const lines = run.service
			.tasks()
			.flatMap((one) => noticesOf(run, one.id))
			.filter((one) => one.kind === "gate_overdue")
			.map((one) => one.text);
		expect(lines).toHaveLength(2);
		for (const line of lines)
			expect(line).toMatch(
				/gate_overdue gate=1: このゲート \(#9 が変わったら; 満たすのは upstream maintainer\) が予定を過ぎても満たされていない \(past its expected time\)。待っている側ではなくここを動かす。.*解決: /u,
			);
		expect(run.service.escalations()).toEqual([]);
		expect(run.sent.join("\n")).toContain("gate_overdue");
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

describe("escalations: the premise", () => {
	it("never withdraws a proceed itself when its task changes but not its workflow state: it stays open; すすめてよい on the moved premise records nothing", async () => {
		const run = world();
		const task = run.service.newTask({ title: "移行" });
		const one = run.service.raise({
			origin: "leader",
			kind: "proceed",
			recommendation: { text: "staging で先に流す", reversible: true },
			taskId: task.id,
			title: "順序",
			markdown: BODY,
		});
		run.later(61_000);
		run.service.editTask(task.id, { title: "移行 (範囲変更)" });
		run.later(61_000);
		run.later(30 * 60_000);
		// Open, on the 質問 tab, until the hour.
		expect(run.service.escalation(one.id)?.withdrawn).toBeUndefined();
		expect(run.service.wire().answer.map((one) => one.id)).toEqual([task.id]);
		expect(run.sent.join("\n")).not.toContain("escalation.withdrawn");
		// The leader's proceed went straight to the board: its premise was
		// taken then, and the task's substance moved since.
		await run.service.answer(one.id, "すすめてよい");
		expect(run.service.escalation(one.id)?.withdrawn?.note).toBe(
			"「すすめてよい」が届いたが前提が変わっていたので記録せず取り下げ: %1 が変わった (rev 1 → 2)",
		);
		expect(run.service.task(task.id)?.approvals).toBeUndefined();
	});

	it("takes すすめてよい on a premise that holds, and tells the orchestrator what to do", async () => {
		const run = world();
		const task = run.service.newTask({ title: "移行" });
		const one = run.service.raise({
			origin: "leader",
			kind: "proceed",
			recommendation: { text: "staging で先に流す", reversible: true },
			taskId: task.id,
			title: "順序",
			markdown: BODY,
		});
		await run.service.answer(one.id, "すすめてよい", "すすめてよい");
		expect(run.service.escalation(one.id)).toBeUndefined();
		expect(run.sent.join("\n")).toContain(
			"推奨どおりに進める: staging で先に流す",
		);
	});
});

describe("the invariant", () => {
	it("notifies the leader once about an assigned Issue until it is tracked", () => {
		const run = world({ items: [] });
		run.invariant.items = [issue(), issue()];
		run.later(61_000);
		run.later(61_000);
		expect(run.service.tasks()).toHaveLength(0);
		const notices = () =>
			run.service.events
				.recent(100)
				.flatMap(({ event }) =>
					event.type === "custom.untracked_issues" ? [event.text] : [],
				);
		expect(notices()).toEqual([expect.stringContaining(ISSUE_URL)]);
		run.service.newTask({ title: "API整理", issue: ISSUE_URL });
		run.later(61_000);
		expect(notices()).toHaveLength(1);
	});

	it("after a restart, nothing is said twice: an assigned Issue still untracked is not brought up again", () => {
		const untracked = (run: ReturnType<typeof world>) =>
			run.service.events
				.recent(100)
				.flatMap(({ event }) =>
					event.type === "custom.untracked_issues" ? [event.text] : [],
				);
		const first = world({ items: [] });
		first.invariant.items = [issue()];
		first.later(61_000);
		expect(untracked(first)).toEqual([expect.stringContaining(ISSUE_URL)]);
		const run = world({
			items: [],
			store: readBack(first),
			start: first.clock.now,
		});
		run.invariant.items = [issue()];
		run.later(61_000);
		run.later(61_000);
		expect(untracked(run)).toEqual([]);
		// No longer assigned, then assigned again: a new condition, said.
		run.invariant.items = [];
		run.later(61_000);
		run.invariant.items = [issue()];
		run.later(61_000);
		expect(untracked(run)).toEqual([expect.stringContaining(ISSUE_URL)]);
	});

	it("does not make a task for an item a task's lane set already covers (a pull request under its Issue)", () => {
		const PR = "https://github.com/acme/app/pull/5";
		const run = world({ items: [] });
		run.service.newTask({ title: "API整理", issue: ISSUE_URL });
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

	it("keeps the task when its item is unassigned later: waiting (担当が他のマスター), never nagged", () => {
		const run = world({ items: [] });
		run.invariant.items = [issue()];
		run.later(61_000);
		const task = run.service.newTask({ title: "API整理", issue: ISSUE_URL });
		run.invariant.items = [
			issue({ assignedToMe: false, assignees: ["carol"] }),
		];
		run.sent.length = 0;
		run.later(61_000);
		run.later(61_000);
		expect(run.service.tasks().map((one) => one.id)).toEqual([task!.id]);
		const wire = run.service.taskWire(run.service.task(task!.id)!);
		expect(wire.cardsHold).toBe("担当が他の人");
		expect(wire.issue?.cardClass).toBe("not_mine");
	});

	it.each(["full", "saving"] as const)(
		"records failing CI on an unassigned task as its event, and asks the leader for a member naming it, in %s",
		(mode) => {
			const PR = "https://github.com/acme/app/pull/42";
			const run = world();
			run.service.setMode(mode);
			withPulls(run, run.service.newTask({ title: "API整理", issue: ISSUE1 }), [
				PR,
			]);
			run.invariant.items = [
				issue({ item: { repo: "acme/app", number: 1, url: ISSUE1 } }),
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
			const task = run.service.tasks()[0]!;
			expect(memberKeys(run, task.id)).toEqual([
				expect.stringMatching(/^ci_failing /u),
			]);
			const ask = run.sent.find((one) => one.startsWith("[task.notice]"));
			expect(ask).toContain("CI:");
			// Waiting for a member: never delivered to anyone yet.
			expect(forMemberOf(run, task.id)[0]!.given).toBe(0);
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
		// Bound and idle: the loop nagged it (a member's run on its way).
		expect(run.service.wire().agentStates[WORKER]).toEqual({
			task: { id: task.id, title: "A", state: "processing" },
			orchestrated: true,
		});
		expect(run.service.status({ agentId: WORKER })).toMatchObject({
			subject: "agent",
			task: { id: task.id },
		});
	});

	describe("states, each a row of the ledger", () => {
		const said = (run: ReturnType<typeof world>, type: string) =>
			run.service.events
				.recent(500)
				.filter((one) => one.event.type === type && one.fate === "delivered")
				.length;

		it("says a state raised while off once it is on, though DevHub restarted in between: a line held is not said", () => {
			const run = world({ managed: true, mode: "off" });
			for (let pass = 0; pass < 3; pass++) run.later(61_000);
			expect(said(run, "agent.untasked")).toBe(0);
			const again = world({
				managed: true,
				mode: "off",
				store: readBack(run),
				start: run.clock.now,
			});
			again.later(61_000);
			again.service.setMode("full");
			for (let pass = 0; pass < 3; pass++) again.later(61_000);
			expect(said(again, "agent.untasked")).toBe(1);
		});

		it("says an untasked agent once in saving too, however long it stands", () => {
			const run = world({ managed: true, mode: "saving" });
			for (let hour = 0; hour < 48; hour++) run.later(H);
			expect(said(run, "agent.untasked")).toBe(1);
		});

		it("says an untasked agent once while it stands, never on a clock; again when it settles and comes back; not again after a restart", () => {
			const run = world({ managed: true });
			expect(said(run, "agent.untasked")).toBe(1);
			for (let hour = 0; hour < 6; hour++) run.later(H);
			expect(said(run, "agent.untasked")).toBe(1);
			run.invariant.managed.delete(WORKER);
			run.later(61_000);
			run.invariant.managed.add(WORKER);
			run.later(61_000);
			expect(said(run, "agent.untasked")).toBe(2);
			const again = world({
				managed: true,
				store: readBack(run),
				start: run.clock.now,
			});
			for (let pass = 0; pass < 3; pass++) again.later(61_000);
			expect(said(again, "agent.untasked")).toBe(0);
		});

		it("asks the gates due in one gate.check: again on each slot one stays unanswered, not for one that only goes, not again after a restart", () => {
			const run = world({ gateRule: false, items: [ISSUE_9_ELSEWHERE] });
			run.service.newTask({ title: "release" });
			const gate = (what: string) =>
				run.service.newGate({
					conditions: [{ kind: "external", what }],
					by: { kind: "party", name: "human: Bob" },
					before: ["t1"],
				});
			const first = gate("Bob の承認");
			gate("法務の OK");
			const due = run.service
				.wire()
				.plan.gates.find((one) => one.id === first.id)!.check!.nextAt!;
			run.later(due - run.clock.now);
			run.later(61_000);
			expect(said(run, "gate.check")).toBe(1);
			const told = run.service.events
				.recent(500)
				.find((one) => one.event.type === "gate.check")!;
			expect(run.service.events.line(told.event)).toContain("Bob の承認");
			expect(run.service.events.line(told.event)).toContain("法務の OK");
			// Within its slot: nothing more, however many passes.
			for (let pass = 0; pass < 10; pass++) run.later(61_000);
			expect(said(run, "gate.check")).toBe(1);
			// One answered: the other was asked already, nothing to say.
			run.service.passGate(first.id, "Bob が承認した");
			run.later(61_000);
			expect(said(run, "gate.check")).toBe(1);
			// A restart in the same slot: not asked again.
			const again = world({
				gateRule: false,
				items: [ISSUE_9_ELSEWHERE],
				store: readBack(run),
				start: run.clock.now,
			});
			for (let pass = 0; pass < 3; pass++) again.later(61_000);
			expect(said(again, "gate.check")).toBe(0);
			// The next slot, still unanswered: asked again, alone.
			again.later(30 * MIN);
			expect(said(again, "gate.check")).toBe(1);
			const asked = again.service.events
				.recent(500)
				.find((one) => one.event.type === "gate.check")!;
			expect(again.service.events.line(asked.event)).not.toContain(
				"Bob の承認",
			);
		});
	});

	it("reads a task's whole state in one status call", async () => {
		const run = world({ items: [issue()] });
		const task = run.service.newTask({
			title: "API整理",
			issue: ISSUE_URL,
		});
		expect(run.service.status({ task: task.id })).toMatchObject({
			subject: "task",
			task: { id: task.id, title: "API整理" },
			items: [{ ref: "issue=acme/app#123", state: "open" }],
		});
		expect(run.service.status({ item: "acme/app#123" })).toMatchObject({
			subject: "item",
			tasks: [{ id: task.id }],
		});
	});
});

describe("an agent the person hands over from the window", () => {
	it("tells the orchestrator at once who it is, where, what it was doing, and to adopt it", async () => {
		const run = world({
			cursor: { value: "e7", text: "ログインの 500 を直して" },
		});
		run.invariant.managed.add(WORKER);
		await run.service.handedOver(WORKER, "fix/login");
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

	it("says nothing about the orchestrator itself", async () => {
		const run = world();
		await run.service.handedOver(ORCH);
		expect(run.sent).toEqual([]);
		expect(run.of("human.manage_agent")).toEqual([]);
	});

	it("is not held by saving, nor while off: the person did it", async () => {
		const run = world();
		run.invariant.managed.add(WORKER);
		run.service.setMode("saving");
		run.sent.length = 0;
		await run.service.handedOver(WORKER);
		expect(
			run.sent.filter((text) => text.includes("管理下に移しました")),
		).toHaveLength(1);
		run.service.setMode("off");
		run.sent.length = 0;
		await run.service.handedOver(WORKER);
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
			origin: "leader",
			kind: "proceed",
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

	const prItem = (url: string, related: readonly string[] = []): ItemFacts => ({
		item: { repo: "acme/app", number: Number(url.split("/").pop()), url },
		kind: "pr",
		state: "open",
		assignedToMe: true,
		projects: [],
		...(related.length === 0 ? {} : { related }),
	});

	it("are the ones GitHub relates to its Issue, attached and detached by DevHub, never an agent's branch's", () => {
		const run = world();
		const task = run.service.newTask({ title: "API整理", issue: ISSUE_URL });
		run.service.bindTask(task.id, [WORKER]);
		const rev = run.service.task(task.id)!.premiseRev;
		// An agent's branch has a pull request: not the Issue's, never attached.
		run.invariant.items = [issue(), prItem(PR)];
		run.invariant.pulls.set(WORKER, {
			number: 42,
			url: PR,
			state: "open",
			review: "none",
			unresolved: 0,
			checks: "pending",
		});
		run.service.githubPolled();
		expect(run.service.task(task.id)?.pulls).toEqual([]);
		expect(run.service.task(task.id)?.premiseRev).toBe(rev);
		expect(
			run.service.taskWire(run.service.task(task.id)!).pulls,
		).toBeUndefined();
		// The Issue names it (a closing reference): attached, its substance moved.
		run.invariant.items = [issue({ related: [PR] }), prItem(PR)];
		run.service.githubPolled();
		expect(run.service.task(task.id)?.pulls).toEqual([PR]);
		expect(run.service.task(task.id)?.premiseRev).toBe(rev + 1);
		expect(run.service.taskWire(run.service.task(task.id)!).pulls).toEqual([
			expect.objectContaining({ url: PR }),
		]);
		// Read the same again: nothing moves.
		run.service.githubPolled();
		expect(run.service.task(task.id)?.premiseRev).toBe(rev + 1);
		// Its relations not known in full: nothing judged from part of them.
		run.invariant.items = [issue({ relatedUnknown: true }), prItem(PR)];
		run.service.githubPolled();
		expect(run.service.task(task.id)?.pulls).toEqual([PR]);
		// Kept while the pull request itself names the Issue.
		run.invariant.items = [issue(), prItem(PR, [ISSUE_URL])];
		run.service.githubPolled();
		expect(run.service.task(task.id)?.pulls).toEqual([PR]);
		// The Issue does not list it and it is not read: kept, nothing moves.
		const kept = run.service.task(task.id)!.premiseRev;
		run.invariant.items = [issue()];
		run.service.githubPolled();
		expect(run.service.task(task.id)?.pulls).toEqual([PR]);
		expect(run.service.task(task.id)?.premiseRev).toBe(kept);
		// Related by neither side any more: detached.
		run.invariant.items = [issue(), prItem(PR)];
		run.service.githubPolled();
		expect(run.service.task(task.id)?.pulls).toEqual([]);
	});

	it("task link attaches only a pull request GitHub relates to the Issue", () => {
		const run = world();
		const OTHER_PR = "https://github.com/acme/app/pull/43";
		const bare = run.service.newTask({ title: "調査" });
		const task = run.service.newTask({ title: "API整理", issue: ISSUE_URL });
		run.invariant.items = [issue(), prItem(PR, [ISSUE_URL]), prItem(OTHER_PR)];
		run.service.observe();
		expect(() => run.service.linkPull(bare.id, PR)).toThrow(
			/has no Issue, so it has no pull requests/u,
		);
		expect(() => run.service.linkPull(task.id, OTHER_PR)).toThrow(
			/is not acme\/app#123's pull request as GitHub says/u,
		);
		expect(() =>
			run.service.linkPull(task.id, "https://example.com/x"),
		).toThrow(/is not a GitHub pull request's URL/u);
		expect(run.service.linkPull(task.id, PR).pulls).toEqual([PR]);
		expect(run.service.task(task.id)?.pulls).toEqual([PR]);
	});

	it("carries each one's title, state, CI and size for its row", () => {
		const run = world();
		const task = withPulls(
			run,
			run.service.newTask({ title: "API整理", issue: ISSUE1 }),
			[PR],
		);
		run.invariant.items = [
			issue({ item: { repo: "acme/app", number: 1, url: ISSUE1 } }),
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
		// The leader at its turns throughout: what it is sent is its, never
		// late (a router never seen at work is a DevHub bug).
		run.status(ORCH, "working");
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
			origin: "leader",
			kind: "proceed",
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
		const task = run.service.newTask({ title: "x", issue: ISSUE_URL });
		const other = run.service.newTask({
			title: "y",
			issue: "https://github.com/acme/app/issues/77",
		});
		expect(run.service.taskWire(run.service.task(other.id)!).issue).toEqual(
			// Not read yet: what its URL says.
			{
				url: "https://github.com/acme/app/issues/77",
				repo: "acme/app",
				number: 77,
			},
		);
		expect(run.service.taskWire(run.service.task(task.id)!).issue).toEqual({
			url: ISSUE_URL,
			repo: "acme/app",
			number: 123,
			title: "API整理",
			cardClass: "closed",
			state: "closed",
			reason: "not_planned",
			assignees: ["me", "bob"],
			lanes: ["ほぼ完了"],
		});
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
	it("says each task's state by the one function: 処理中, 確認中 for one the leader is asked about, 回答待ち", () => {
		const run = world({ maxRunning: 2 });
		const working = run.service.newTask({ title: "動いている" });
		run.service.bindTask(working.id, [WORKER]);
		run.status(WORKER, "working");
		const ids = ["一", "二", "三"].map(
			(title) => run.service.newTask({ title }).id,
		);
		const asking = run.service.newTask({ title: "聞いている" });
		run.service.raise({
			origin: "leader",
			kind: "proceed",
			recommendation: REC,
			taskId: asking.id,
			title: "q",
			markdown: BODY,
		});
		const place = (id: number) =>
			run.service.taskWire(run.service.task(id)!).plan.place;
		run.service.observe();
		expect(place(working.id)).toEqual({ kind: "processing" });
		// Tasks with no owner go to the leader to start one: never 放置, and
		// never a queue position, slots free or not.
		for (const one of ids.map(place)) expect(one?.kind).toBe("checking");
		// Waiting for the person's answer: no slot.
		expect(place(asking.id)).toEqual({ kind: "answer" });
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
		closeInStore(run, first.id, "済み");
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

describe("never swallowed: a DevHub bug is the person's, as a rule-based escalation", () => {
	// DevHub's alarms on the board: rows of the ledger.
	const bugs = (run: ReturnType<typeof world>) =>
		run.service.board().filter((one) => one.source === "alarm");

	it("never raises a task nothing moves as a bug: the loop's own turns are not filtered", () => {
		// `[orchestrator] events` filters the leader's lines, never the loop.
		const run = world({ events: ["*", "!gate.check"] });
		const task = run.service.newTask({ title: "A" });
		run.service.bindTask(task.id, [WORKER]);
		run.status(WORKER, "idle");
		expect(bugs(run)).toHaveLength(0);
		expect(run.to).toContainEqual({
			agent: WORKER,
			text: expect.stringContaining("止まったままで"),
		});
		expect(run.service.taskStates().get(task.id)?.kind).toBe("processing");
	});

	// The service waits on promises only, never on a timer: one turn of the
	// event loop lets them all through, without a 0 ms timer's millisecond.
	const settle = () => new Promise((resolve) => setImmediate(resolve));
	const START = (prompt: string): StartCommand => ({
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
	});

	it("does not raise a start that failed to launch as a DevHub bug: counted on its task, a notice start_failed to the leader", async () => {
		const run = world({
			maxRunning: 1,
			runStart: () => Promise.reject(new Error("no such profile")),
		});
		const one = run.service.newTask({ title: "動いている" });
		run.service.bindTask(one.id, [WORKER]);
		const two = run.service.newTask({ title: "次" });
		run.status(WORKER, "working");
		run.service.runBackground(two.id, START("次をやる"));
		// Accepted, the slot full: 処理中 all the same.
		expect(run.service.taskStates().get(two.id)?.kind).toBe("processing");
		closeInStore(run, one.id, "済み");
		await settle();
		expect(bugs(run)).toEqual([]);
		expect(run.service.task(two.id)!.startFailure).toMatchObject({
			reason: "no such profile",
			count: 1,
		});
		// The notice `start_failed`: a leader turn about the task, never
		// the person's board.
		run.later(61_000);
		expect(noticesOf(run, two.id).map((one) => one.kind)).toContain(
			"start_failed",
		);
		expect(run.service.escalations()).toEqual([]);
		run.service.runBackground(two.id, START("もう一度"));
		await settle();
		expect(run.service.task(two.id)!.startFailure).toMatchObject({
			count: 2,
		});
		expect(bugs(run)).toEqual([]);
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
		expect(run.sent.join("\n")).toMatch(
			/\[task\.notice\] %1「移行の続き」[\s\S]*start_member/u,
		);
		expect(run.sent.join("\n")).toContain("メンバーを付けて進める");
	});

	it("hands a task with no member to the leader, not to the person as a bug", () => {
		const run = world();
		const task = run.service.newTask({ title: "A" });
		run.service.observe();
		expect(run.service.taskStates().get(task.id)?.kind).toBe("checking");
		expect(run.service.taskWire(task).needsAction).toBeUndefined();
		expect(run.sent.join("\n")).toContain("メンバーを付けて進める");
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
						presentation: "gui",
					});
					return Promise.resolve(id);
				},
				finished: (id) =>
					new Promise((resolve) => {
						ends.set(id, (summary: string) => {
							resolve({ over: true, text: summary });
						});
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
		for (const title of ["A", "B", "C"])
			run.service.events.dispatch({ type: "custom.work", text: title });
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
			origin: "member",
			kind: "proceed",
			recommendation: { ...REC, reversible: false },
			taskId: task.id,
			title: "本番の移行を実行してよいか",
			markdown: BODY,
			agentId: WORKER,
			screeningBy: WORKER,
		});
		// The loop screens it on its next pass, at full's cap.
		run.service.observe();
		await settle();
		expect(started).toHaveLength(SAVING_FORK_CAP + 1);
		expect(firsts.get(started.at(-1)!)).toContain(`!${String(one.id)}`);
	});

	it("copies the person's every answer to the main leader, to answer 「了解」, unless it is the addressee", async () => {
		const { run, started, ends } = forkWorld();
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
			origin: "leader",
			kind: "proceed",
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
		// The recommendation taken: to the leader too (never straight to the
		// member), once the leader turn on the first is over.
		run.status(started[0]!, "working");
		run.status(started[0]!, "idle");
		ends.get(started[0]!)!("済み");
		await settle();
		const yes = run.service.raise({
			origin: "leader",
			kind: "proceed",
			recommendation: REC,
			taskId: task.id,
			title: "q2",
			markdown: BODY,
			agentId: WORKER,
		});
		await run.service.answer(yes.id, "はい");
		await settle();
		expect(copies()).toHaveLength(2);
		expect(copies()[1]).toContain("別のリーダーが処理する");
		// No fork took it: the main leader is its addressee, sent it once.
		const plain = world();
		const other = plain.service.newTask({ title: "B" });
		plain.service.bindTask(other.id, [WORKER]);
		const own = plain.service.raise({
			origin: "leader",
			kind: "proceed",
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

	it("keeps a task a handler made its own until its pass ends: never 放置 to another handler meanwhile", async () => {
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
					one.text.includes("task.notice") &&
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

	it("tells the member a task's event once, after the person's direct talk with it, not twice in it", async () => {
		const { run, started, ends } = forkWorld();
		const PR = "https://github.com/acme/app/pull/42";
		const task = withPulls(
			run,
			run.service.newTask({ title: "API整理", issue: ISSUE1 }),
			[PR],
		);
		run.service.bindTask(task.id, [WORKER]);
		const pull = (unresolved: number, head: string) => {
			run.invariant.items = [
				issue({ item: { repo: "acme/app", number: 1, url: ISSUE1 } }),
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
					(one) =>
						one.agent === WORKER && one.text.includes("未解決のスレッド"),
				)
				.map((one) => one.text);
		run.service.setDirectTalk(WORKER, true);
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
		run.service.setDirectTalk(WORKER, false);
		run.later(1_000);
		await settle();
		for (const id of [...started]) {
			run.status(id, "working");
			run.status(id, "idle");
			ends.get(id)?.("済み");
		}
		await settle();
		// Its turn on DevHub's word that the talk ended (the handover held
		// until it is seen at work), then the events.
		run.status(WORKER, "working");
		run.status(WORKER, "idle");
		run.later(1_000);
		await settle();
		const said = aboutIt();
		expect(said).toHaveLength(1);
		expect(said[0]).toContain("bbbbbbb");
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
			type: "task.notice",
			task: { id: pinned.id, title: "P" },
			text: "メンバーを付けて進める",
			conditions: [
				{
					subject: `task ${String(pinned.id)}`,
					kind: "start_member",
					marks: "none",
					text: "メンバーを付けて進める",
				},
			],
		});
		await settle();
		expect(started).toHaveLength(FORK_CAP + 1);
	});

	it.each([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])(
		"never finds a runnable task in no queue with fork handlers on, across random work, handler passes and failures (seed %i)",
		async (first) => {
			const random = walkRandom(first);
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
							presentation: "gui",
						});
						return Promise.resolve(id);
					},
					finished: (id) =>
						new Promise((done, fail) => {
							ends.set(id, {
								done: (text: string) => {
									done({ over: true, text });
								},
								fail,
							});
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
							type: "task.notice",
							task: { id, title: "x" },
							text: "メンバーを付けて進める",
							conditions: [
								{
									subject: `task ${String(id)}`,
									kind: "start_member",
									marks: "none",
									text: "メンバーを付けて進める",
								},
							],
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
						.filter(
							(b) => b.subject?.startsWith("devhub_bug unqueued ") === true,
						)
						.map((b) => b.title),
					`step ${String(step)}`,
				).toEqual([]);
			}
		},
	);

	// What DevHub asks of a leader it can do then (the owner's 15aba44a: a
	// start_member while the CLI refused every start, a screening of a
	// report already withdrawn). Checked as each message reaches a leader —
	// a fork's first message, or the router's — whatever queue or hold it
	// came through: a start_member or start_failed only while a start is
	// accepted (`startRefusal`), a screening only while its report waits for
	// one.
	it.each([3, 5, 8, 13, 21, 34, 55, 89])(
		"never asks a leader for what it cannot do then, across starts in flight, failed forks' holds and withdrawals (seed %i)",
		async (first) => {
			const random = walkRandom(first);
			const settle = () => new Promise((resolve) => setImmediate(resolve));
			const wrong: string[] = [];
			let step = 0;
			let ready = false;
			/** What was checked: the walk reaches each path it is for. */
			const seen = { notice: 0, screening: 0, routed: 0 };
			const check = (to: string, text: string) => {
				const notice = text.includes("[通知] %");
				const screening = text.includes("[custom.escalation_screening]");
				if (notice) seen.notice += 1;
				if (screening) seen.screening += 1;
				if ((notice || screening) && to === ORCH) seen.routed += 1;
				for (const [, id, kind] of text.matchAll(
					/\[通知\] %(\d+)「[^」]*」: (\w+) \(/gu,
				)) {
					const task = Number(id);
					if (
						(kind === "start_member" || kind === "start_failed") &&
						run.service.startRefusal(task) !== undefined
					)
						wrong.push(
							`step ${String(step)} ${to}: ${kind} on %${String(task)} while ${run.service.startRefusal(task) ?? ""}`,
						);
				}
				if (text.includes("[custom.escalation_screening]"))
					for (const [, id] of text.matchAll(/escalation screen (\d+)/gu)) {
						const one = run.service.escalation(Number(id));
						if (one === undefined || escalationState(one) !== "screening")
							wrong.push(
								`step ${String(step)} ${to}: screening of !${String(id)}, ${one === undefined ? "gone" : escalationState(one)}`,
							);
					}
			};
			const started: string[] = [];
			const ends = new Map<string, (over: boolean) => void>();
			const starts: { task: number; end: (ok: boolean) => void }[] = [];
			let agents = 0;
			const run: ReturnType<typeof world> = world({
				timers: true,
				taken: (agent) => {
					if (ready) check(agent, run.to.at(-1)?.text ?? "");
					return undefined;
				},
				runStart: (task) =>
					new Promise<string>((done, fail) => {
						starts.push({
							task,
							end: (ok) => {
								if (ok) done("started");
								else fail(new Error("command too long"));
							},
						});
					}),
				forks: {
					problem: () => undefined,
					start: (request) => {
						if (ready) check("fork", request.text);
						const id = `f${String(started.length)}${"0".repeat(30)}`;
						started.push(id);
						run.agents.push({
							id,
							name: "fork",
							workspaceId: "w",
							workspaceLabel: "w",
							status: "idle",
							stopping: false,
							presentation: "gui",
						});
						return Promise.resolve(id);
					},
					finished: (id) =>
						new Promise((done) => {
							ends.set(id, (over) => {
								done({ over, text: over ? "did" : undefined });
							});
						}),
					close: () => undefined,
				},
			});
			ready = true;
			const tasks = [run.service.newTask({ title: "A" }).id];
			// A has a member from the start: it can raise reports.
			run.agents.push({
				id: `a0${"0".repeat(31)}`,
				name: "member",
				workspaceId: "w",
				workspaceLabel: "w",
				status: "idle",
				stopping: false,
				presentation: "gui",
			});
			run.service.bindTask(tasks[0]!, [`a0${"0".repeat(31)}`]);
			// Whatever the seed, the paths it is for are taken once first: a
			// member's report goes to screening, a task with no member to
			// start_member, and their forks never finish (failed, held, then
			// routed or dropped). The walk goes on from there.
			tasks.push(run.service.newTask({ title: "B" }).id);
			run.service.raise({
				origin: "member",
				kind: "proceed",
				taskId: tasks[0]!,
				title: "r",
				markdown: REVIEW_BODY,
				agentId: `a0${"0".repeat(31)}`,
				screeningBy: `a0${"0".repeat(31)}`,
			});
			await settle();
			run.later(0);
			await settle();
			for (let look = 0; look < 4; look += 1) {
				for (const [id, end] of ends) {
					ends.delete(id);
					end(false);
				}
				run.pass(FORK_TURN_WAIT_MS);
				await settle();
			}
			run.pass(FAILED_HOLD_MS);
			await settle();
			for (step = 0; step < 400; step++) {
				const open = tasks.filter((id) => {
					const task = run.service.task(id);
					return task !== undefined && task.done === undefined;
				});
				const pick = () => open[random(Math.max(1, open.length))];
				switch (random(13)) {
					case 0:
						if (tasks.length < 4)
							tasks.push(run.service.newTask({ title: `T${String(step)}` }).id);
						break;
					case 1: {
						// The leader starts a member, as start_member asks.
						const id = pick();
						if (id !== undefined && run.service.startRefusal(id) === undefined)
							run.service.runBackground(id, {
								verb: "agent-new",
								command: { verb: "agent-new", task: id },
							});
						break;
					}
					case 2: {
						// A start comes up (its agent bound, or never seen), or fails.
						const one = starts.splice(random(Math.max(1, starts.length)), 1)[0];
						if (one === undefined) break;
						const outcome = random(3);
						if (
							outcome === 0 &&
							run.service.task(one.task)?.done === undefined
						) {
							agents += 1;
							const id = `a${String(agents)}${"0".repeat(31)}`;
							run.agents.push({
								id,
								name: "member",
								workspaceId: "w",
								workspaceLabel: "w",
								status: "working",
								stopping: false,
								presentation: "gui",
							});
							run.service.bindTask(one.task, [id]);
						}
						one.end(outcome !== 2);
						break;
					}
					case 3: {
						// A fork ends: done, or failed (held, then routed).
						const id = [...ends.keys()][random(Math.max(1, ends.size))];
						if (id === undefined) break;
						const end = ends.get(id)!;
						ends.delete(id);
						end(random(3) !== 0);
						break;
					}
					case 4: {
						// A member raises a report for screening.
						const id = pick();
						const task = id === undefined ? undefined : run.service.task(id);
						const agent = task?.agents.at(-1)?.agentId;
						if (
							id !== undefined &&
							agent !== undefined &&
							!run.service
								.escalations()
								.some((one) => one.taskId === id && isPending(one))
						)
							run.service.raise({
								origin: "member",
								kind: "proceed",
								taskId: id,
								title: `r${String(step)}`,
								markdown: REVIEW_BODY,
								agentId: agent,
								screeningBy: agent,
							});
						break;
					}
					case 5: {
						// DevHub's own bug on a task withdraws what else is pending.
						const id = pick();
						const task = id === undefined ? undefined : run.service.task(id);
						if (
							id !== undefined &&
							random(3) === 0 &&
							!run.service
								.escalations()
								.some(
									(one) =>
										one.taskId === id &&
										one.kind === "devhub_bug" &&
										isPending(one),
								)
						)
							run.service.raise({
								origin: "leader",
								kind: "devhub_bug",
								recommendation: REC,
								taskId: id,
								title: `bug ${String(step)}`,
								markdown: BODY,
								...(task?.agents[0] === undefined
									? {}
									: { agentId: task.agents[0].agentId }),
							});
						break;
					}
					case 6: {
						const id = pick();
						if (id !== undefined)
							run.service.setDeadline(id, run.clock.now + 60_000);
						break;
					}
					case 7:
						run.status(ORCH, random(2) === 0 ? "working" : "idle");
						break;
					case 8: {
						const id = run.agents.filter((one) => one.id.startsWith("a"))[
							random(Math.max(1, agents))
						]?.id;
						if (id !== undefined)
							run.status(id, random(2) === 0 ? "working" : "idle");
						break;
					}
					case 9:
						run.pass(FAILED_HOLD_MS);
						break;
					case 10:
						run.pass(HANDOVER_MS);
						break;
					case 11: {
						// The person answers what is on the board (a bug's retry).
						const asked = run.service.escalations().find(isOpen);
						if (asked !== undefined)
							await run.service.answer(
								asked.id,
								asked.recommendation?.option ?? "すすめてよい",
							);
						break;
					}
					default:
						run.pass(random(4) * 60_000);
				}
				await settle();
				run.later(0);
				await settle();
			}
			const held = run.logs.filter(
				(line) =>
					line.includes("the orchestrator itself is sent what fork") ||
					/fork .* held: no longer needs attention/u.test(line),
			).length;
			expect(wrong).toEqual([]);
			// It reached what it is for, whatever the seed: notice turns and
			// screenings checked, failed forks' holds sent on or dropped.
			expect(seen.notice, "notice turns checked").toBeGreaterThan(0);
			expect(seen.screening, "screenings checked").toBeGreaterThan(0);
			expect(held, "failed forks' holds routed or dropped").toBeGreaterThan(0);
		},
		30_000,
	);

	it("raises nothing on an ordinary run: work, a question answered, the mode switched", async () => {
		const run = world();
		const task = run.service.newTask({ title: "A" });
		run.service.bindTask(task.id, [WORKER]);
		run.status(WORKER, "working");
		run.status(WORKER, "idle");
		const q = run.service.raise({
			origin: "leader",
			kind: "proceed",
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

	// What DevHub sends a task's member — a delivery of its events, an
	// instruction — withdraws the task's open escalation first ("One
	// escalation per task"). A notice turn to the leader does not (as on
	// main): whether it should is the owner's to decide (finding, Step 1).
	// Named exceptions: a CLI's prompt (its life is the prompt's), one the
	// person is typing an answer to (`#typing`), and DevHub's own alarms
	// (`devhub_bug`, `no_profile`).
	describe("what DevHub sends a task's member withdraws its open escalation first", () => {
		const open = (run: ReturnType<typeof world>, task: number) =>
			run.service
				.escalations()
				.filter(
					(one) => one.taskId === task && escalationState(one) === "open",
				);
		const raise = (run: ReturnType<typeof world>, task: number) =>
			run.service.raise({
				origin: "leader",
				kind: "proceed",
				recommendation: REC,
				taskId: task,
				title: "進めてよいか",
				markdown: BODY,
			});
		const event = (run: ReturnType<typeof world>, task: number) =>
			tellMember(run, task, "comment", "c", "- コメントが付いた");

		it("a delivery of its events to the member", () => {
			const run = world();
			const task = run.service.newTask({ title: "A" });
			run.service.bindTask(task.id, [WORKER]);
			run.status(WORKER, "working");
			raise(run, task.id);
			run.status(WORKER, "idle");
			event(run, task.id);
			run.later(61_000);
			expect(
				run.to.filter(
					(one) =>
						one.agent === WORKER && one.text.includes("コメントが付いた"),
				),
			).toHaveLength(1);
			expect(open(run, task.id)).toEqual([]);
		});

		it("the leader's instruction to the member", () => {
			const run = world();
			const task = run.service.newTask({ title: "A" });
			run.service.bindTask(task.id, [WORKER]);
			run.status(WORKER, "working");
			raise(run, task.id);
			run.status(WORKER, "idle");
			expect(run.service.instructMember(task.id, "続けて")).toBe("live");
			run.later(1_000);
			expect(open(run, task.id)).toEqual([]);
		});

		it("but not one the person is typing an answer to (#typing): for the owner to decide", () => {
			const run = world();
			const task = run.service.newTask({ title: "A" });
			run.service.bindTask(task.id, [WORKER]);
			run.status(WORKER, "working");
			const one = raise(run, task.id);
			run.service.setTyping([one.id]);
			run.status(WORKER, "idle");
			event(run, task.id);
			run.later(61_000);
			expect(open(run, task.id).map((each) => each.id)).toEqual([one.id]);
		});

		it("but not DevHub's own alarm (a row of the ledger): an alarm, not a question about the work", () => {
			const run = world();
			const task = run.service.newTask({ title: "A" });
			run.service.bindTask(task.id, [WORKER]);
			run.status(WORKER, "working");
			run.store.setStandings(
				() => false,
				() => [
					{
						subject: `task ${String(task.id)}`,
						kind: "devhub_bug",
						marks: "x",
						text: "DevHub の不具合\n\n壊れた",
						at: run.clock.now,
						given: 0,
					},
				],
			);
			const alarm = () =>
				run.service
					.board()
					.filter((one) => one.taskId === task.id && one.source === "alarm")
					.map((one) => one.id);
			const [bug] = alarm();
			expect(bug).toBeDefined();
			run.status(WORKER, "idle");
			event(run, task.id);
			run.later(61_000);
			expect(
				run.to.filter(
					(one) =>
						one.agent === WORKER && one.text.includes("コメントが付いた"),
				),
			).toHaveLength(1);
			expect(alarm()).toEqual([bug]);
		});
	});

	it.each(walkSeeds([7, 11, 23, 101, 2024]))(
		"never finds a runnable task in no queue, across random work, questions, modes, router turns and restarts (seed %i)",
		async (start) => {
			const random = walkRandom(start);
			// The member's CLI takes an answer to its question (the person's,
			// through DevHub): it asks no more.
			const answerRequest = (agentId: string) => {
				if (agentId === WORKER) delete member().question;
				return Promise.resolve();
			};
			let run = world({ answerRequest });
			const tasks = [run.service.newTask({ title: "A" }).id];
			run.service.bindTask(tasks[0]!, [WORKER]);
			const member = () =>
				run.agents.find((one) => one.id === WORKER) as {
					question?: QuestionAsk;
				};
			// The words the router has taken so far (this DevHub's run).
			let routed = 0;
			// Each notice turned to the person, by its condition: its number.
			const turned = new Map<string, number>();
			// The turns logged so far (this DevHub's run), and each task's
			// kind turned whose row has stood at every check since.
			let logged = 0;
			const stood = new Set<string>();
			for (let step = 0; step < 300; step++) {
				// A closed task leaves the store (`task` is undefined then).
				const open = tasks.filter((id) => {
					const task = run.service.task(id);
					return task !== undefined && task.done === undefined;
				});
				// Where a check fails: the step, the mode, and who holds the
				// member (`taskHeldBy`).
				const at = (id: number) =>
					`step ${String(step)} ${run.service.mode} WORKER:${run.service.taskHeldBy(WORKER)?.as ?? "-"} %${String(id)}`;
				switch (random(11)) {
					case 0:
						// At work or at rest, its CLI asks nothing.
						delete member().question;
						run.status(WORKER, "working");
						break;
					case 1:
						delete member().question;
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
								.some((one) => one.taskId === id && isPending(one))
						)
							run.service.raise({
								origin: "leader",
								kind: "proceed",
								recommendation: REC,
								taskId: id,
								title: `q${String(step)}`,
								markdown: BODY,
							});
						break;
					}
					case 4: {
						const asked = run.service.escalations().find(isOpen);
						if (asked !== undefined)
							await run.service.answer(asked.id, "すすめてよい");
						break;
					}
					case 5:
						run.service.setMode(
							(["full", "saving", "off"] as const)[random(3)]!,
						);
						break;
					case 6:
						if (tasks.length < 4)
							tasks.push(run.service.newTask({ title: `T${String(step)}` }).id);
						break;
					case 7:
						if (open.length > 1) closeInStore(run, open.at(-1)!, "済み");
						break;
					case 8: {
						// A restart of DevHub, on the store as saved and read back
						// (tasks.json's round trip). Who holds each task is read off
						// the open agents alone (`holderOf`): the same after it.
						const held = run.service.taskHeldBy(WORKER);
						run = world({
							store: TaskStore.inMemory(
								tasksFromJson(JSON.parse(JSON.stringify(run.store.file))),
							),
							conversations: run.conversations,
							answerRequest,
							// Its clock goes on from where the last run's stopped.
							start: run.clock.now,
						});
						expect(run.service.taskHeldBy(WORKER), at(tasks[0]!)).toEqual(held);
						routed = 0;
						logged = 0;
						break;
					}
					case 9:
						// The member asks through its CLI, or its question goes.
						if (member().question === undefined)
							member().question = {
								request: `q${String(step)}`,
								questions: [
									{
										id: "x",
										header: "どちら",
										text: "どちらにする?",
										options: [],
										multiSelect: false,
										allowsOther: true,
									},
								],
							};
						else delete member().question;
						run.status(WORKER, "waiting");
						break;
					default:
						if (random(4) === 0) {
							// A save keeps the records up to date (`observeWork`): who
							// holds each task is not its to say (`holderOf`).
							const held = run.service.taskHeldBy(WORKER);
							const followedNow = [WORKER, OTHER].filter(() => random(3) !== 0);
							run.service.observeWork(
								followedNow.map(followed),
								new Set(run.agents.map((one) => one.id)),
							);
							expect(run.service.taskHeldBy(WORKER), at(tasks[0]!)).toEqual(
								held,
							);
						} else run.later(random(5) * 60_000);
				}
				run.later(0);
				// The router keeps its contract (interim, until 17): words it
				// takes, it works on, and its turn ends.
				const toRouter =
					run.to.filter((one) => one.agent === ORCH).length +
					run.sent.filter((one) => one.startsWith("[task.notice]")).length;
				if (toRouter > routed) {
					routed = toRouter;
					run.status(ORCH, "working");
					run.later(0);
					run.status(ORCH, "idle");
					run.later(0);
				}
				const states = run.service.taskStates();
				const wires = new Map(
					run.service.taskWires().map((one) => [one.id, one]),
				);
				for (const id of tasks) {
					const task = run.service.task(id);
					if (task === undefined || task.done !== undefined) continue;
					expect(states.has(id), at(id)).toBe(true);
					const state = states.get(id);
					const quiet =
						state?.kind === "direct" ||
						(state?.kind === "waiting" && state.why.kind === "off");
					// A member's question in off is queued (the owner's decision),
					// and said so: only in off, and never 回答待ち but for the
					// person's own escalation on the board.
					const queued = wires.get(id)?.questionQueued === true;
					if (queued)
						expect(
							run.service.mode === "off" &&
								(state?.kind !== "answer" ||
									run.service
										.board()
										.some((one) => one.taskId === id && one.state === "open")),
							`${at(id)} queued ${JSON.stringify(state)}`,
						).toBe(true);
					for (const notice of noticesOf(run, id)) {
						const where = `${at(id)} ${notice.kind}`;
						// A notice never given survives a pass only behind a leader
						// turn about the task (or a member's run, the one word
						// hiding it), in off, or in direct talk.
						if (
							notice.given === 0 &&
							notice.board === undefined &&
							!quiet &&
							!(notice.kind === "question" && queued)
						)
							expect(
								state?.kind === "checking" || state?.kind === "processing",
								where,
							).toBe(true);
						// One turned to the person stands on the board under its
						// number while it holds, until the person answers it.
						if (notice.board !== undefined)
							expect(
								notice.answered !== undefined ||
									run.service.board().some((one) => one.id === notice.board),
								where,
							).toBe(true);
					}
				}
				// While its condition holds, a turned notice keeps its number:
				// one that left the board and came back (its own row read as
				// the member escalating) holds under a new one, or none.
				const now = new Map<string, Standing>();
				for (const id of tasks)
					for (const notice of noticesOf(run, id))
						now.set(
							`${notice.subject}\t${notice.kind}\t${notice.marks}`,
							notice,
						);
				for (const [key, board] of [...turned]) {
					const notice = now.get(key);
					if (notice === undefined) turned.delete(key);
					else expect(notice.board, `${at(tasks[0]!)} ${key}`).toBe(board);
				}
				for (const [key, notice] of now)
					if (notice.board !== undefined) turned.set(key, notice.board);
				// Nor is one turned again while its row stood all along: a
				// row that left the board and came back between two checks.
				for (const line of run.logs.slice(logged)) {
					const one = /^\[notice\] %(\d+): (\S+) not settled/u.exec(line);
					if (one === null) continue;
					const key = `${one[1]!} ${one[2]!}`;
					expect(stood.has(key), `${at(tasks[0]!)} ${key} turned again`).toBe(
						false,
					);
					stood.add(key);
				}
				logged = run.logs.length;
				for (const key of [...stood]) {
					const [id, kind] = key.split(" ");
					if (!noticesOf(run, Number(id)).some((one) => one.kind === kind))
						stood.delete(key);
				}
				// A notice the leader's turns did not settle turns to the
				// person (the leader here never acts); any other alarm is a bug.
				expect(
					bugs(run)
						.filter((one) => {
							const kind = one.subject?.split(" ")[0] ?? "";
							return !(
								isStandingKind(kind) &&
								STANDING_KINDS[kind].then === "devhub_bug"
							);
						})
						.map((one) => `${one.subject ?? ""} ${one.title}`),
					at(tasks[0]!),
				).toEqual([]);
			}
		},
		30_000,
	);
});

describe("the plan order: the one priority list", () => {
	it("hands unassigned tasks to the leader in plan order in full and saving", () => {
		for (const mode of ["full", "saving"] as const) {
			const run = world();
			run.service.setMode(mode);
			const a = run.service.newTask({ title: "A" });
			const b = run.service.newTask({ title: "B", priority: { before: a.id } });
			run.sent.length = 0;
			run.service.observe();
			const asks = run.sent.filter((one) => one.startsWith("[task.notice]"));
			expect(asks.map((one) => /%(\d+)/u.exec(one)?.[1])).toEqual([
				String(b.id),
				String(a.id),
			]);
			expect(run.service.wire().plan.run?.neglected).toBeUndefined();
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
			origin: "leader",
			kind: "proceed",
			recommendation: REC,
			taskId: task.id,
			agentId: WORKER,
			title,
			markdown: BODY,
		});
	};

	it("a recommended yes goes to the leader too, never straight to the member", async () => {
		const run = world({ strictContact: true });
		const one = raiseOn(run, "移行");
		await run.service.answer(one.id, "はい");
		await tick();
		expect(run.to.filter((one) => one.agent === WORKER)).toEqual([]);
		expect(run.of("human.answered")).toHaveLength(1);
		expect(run.sent.find((text) => text.startsWith("!1 "))).toBeDefined();
		expect(run.service.escalation(one.id)).toBeUndefined();
		// Given to the leader: the field is cleared.
		expect(run.service.task(one.taskId)?.escalationAnswers).toBeUndefined();
	});

	it("a worded answer goes to the handler with the other open escalations, all of them without quick_text", async () => {
		const run = world({ strictContact: false });
		const one = raiseOn(run, "移行");
		const task2 = run.service.newTask({ title: "別件" });
		const other = run.service.raise({
			origin: "leader",
			kind: "proceed",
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
		expect(answer).toMatch(/同じ判断で片づくものは、審査待ちのものなら/u);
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
				origin: "leader",
				kind: "proceed",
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

	it("has the answer recorded and kept for the leader the first time anything sees the question closed, even on disk", async () => {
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
			const loaded = TaskStore.load(dir).store;
			if (loaded.escalation(1) !== undefined) return;
			seen.push({
				decisions: DecisionLog.at(dir).search({ words: ["月曜にして"] }).length,
				// On disk with the close: the answer for the leader, or given.
				told:
					loaded.task(1)?.escalationAnswers !== undefined ||
					sent.some((text) => text.startsWith("!1 ")),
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
			origin: "leader",
			kind: "proceed",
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

describe("a blocked task starts as any other: DevHub moves no lane", () => {
	const blocked = () =>
		issue({ projects: [{ project: "acme/7", lane: "Blocked" }] });
	const settle = () => new Promise((resolve) => setImmediate(resolve));

	it("carries out a start of a blocked task as of any other", async () => {
		const started: number[] = [];
		const run = world({
			items: [blocked()],
			blockingLanes: ["Blocked"],
			runStart: (task) => {
				started.push(task);
				return Promise.resolve("started");
			},
		});
		const task = run.service.newTask({ title: "API", issue: ISSUE_URL });
		run.service.runBackground(task.id, {
			verb: "agent-new",
			command: { verb: "agent-new", task: task.id },
		});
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
	it("an answer removes it, a withdrawal keeps the task's last until the task closes; the log keeps only the master's answer", async () => {
		const decisions = DecisionLog.inMemory();
		const run = world({ decisions });
		const task = run.service.newTask({ title: "移行" });
		const asked = run.service.raise({
			origin: "leader",
			kind: "proceed",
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
			origin: "leader",
			kind: "proceed",
			recommendation: REC,
			taskId: task.id,
			title: "取り下げるもの",
			markdown: BODY,
		});
		run.service.withdraw(withdrawn.id, "要らなくなった");
		// The last one withdrawn on an open task is kept, to be raised again
		// (escalation reraise); nothing pending.
		expect(
			run.service.escalations().map((one) => [one.id, escalationState(one)]),
		).toEqual([[withdrawn.id, "withdrawn"]]);
		closeInStore(run, task.id);
		expect(run.service.escalations()).toEqual([]);
		expect(decisions.search({ limit: 100 }).map((one) => one.kind)).toEqual([
			"answer",
		]);
		// A late answer is refused as closed.
		await expect(run.service.answer(asked.id, "進める")).rejects.toThrow(
			/already closed/u,
		);
		await expect(run.service.answer(99, "はい")).rejects.toThrow(
			/there is no escalation !99/u,
		);
	});

	it("a leader's answer for the master is not a decision of theirs", async () => {
		const decisions = DecisionLog.inMemory();
		const run = world({ decisions });
		const task = run.service.newTask({ title: "移行" });
		run.service.bindTask(task.id, [WORKER]);
		const asked = run.service.raise({
			origin: "member",
			kind: "proceed",
			taskId: task.id,
			title: "期限を月曜にする",
			markdown: BODY,
			agentId: WORKER,
			screeningBy: WORKER,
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
});

describe("screening: the leader's turn, its verdicts and the named wrong turns", () => {
	const report = (
		run: ReturnType<typeof world>,
		markdown = BODY,
		kind: "proceed" | "blocked_by_mechanism" | "devhub_bug" = "proceed",
	) => {
		const task = run.service.newTask({ title: "移行" });
		run.service.bindTask(task.id, [WORKER]);
		return run.service.raise({
			origin: "member",
			kind,
			taskId: task.id,
			title: "本番の移行",
			markdown,
			agentId: WORKER,
			screeningBy: WORKER,
		});
	};

	it("a member's escalation is held for a leader turn that screens it: the screening event, never the board", () => {
		const run = world();
		const one = report(run);
		run.service.observe();
		expect(one.recommendation).toBeUndefined();
		expect(escalationWire(one)).toMatchObject({ state: "screening" });
		expect(run.sent.join("\n")).toContain("[custom.escalation_screening]");
		expect(run.service.wire().answer).toEqual([]);
	});

	it("release: published as written, with its kind's buttons; a proceed needs evidence", () => {
		const run = world();
		const blocked = report(run, BODY, "blocked_by_mechanism");
		expect(
			run.service.screen(blocked.id, {
				verdict: "release",
				by: "s",
				reason: "ログインはマスターだけ",
			}),
		).toMatchObject({
			kind: "blocked_by_mechanism",
			title: "本番の移行",
			question: { markdown: BODY, options: ["済ませた", "できない"] },
		});
		const other = world();
		const bare = report(other);
		expect(() =>
			other.service.screen(bare.id, {
				verdict: "release",
				by: "s",
				reason: "r",
			}),
		).toThrow(/a proceed needs evidence/u);
		const third = world();
		const evidenced = report(third, REVIEW_BODY);
		expect(
			third.service.screen(evidenced.id, {
				verdict: "release",
				by: "s",
				reason: "取り消せない",
			}),
		).toMatchObject({
			kind: "proceed",
			question: { options: ["すすめてよい", "直してほしい"] },
		});
	});

	it("checks that the report stands on its own at release, whatever its kind", () => {
		const run = world();
		const one = report(run, "前回の件、どうしますか", "blocked_by_mechanism");
		expect(() =>
			run.service.screen(one.id, {
				verdict: "release",
				by: "s",
				reason: "r",
			}),
		).toThrow(/「前回」 points outside the report/u);
	});

	it("send-back: withdrawn, the member told what is missing and how to raise it again; reraise holds it for screening again", async () => {
		const run = world();
		const one = report(run);
		run.service.screen(one.id, {
			verdict: "send-back",
			by: "s",
			reason: "実行結果がない",
		});
		expect(escalationState(run.service.escalation(one.id)!)).toBe("withdrawn");
		expect(run.service.escalation(one.id)?.withdrawn?.note).toContain(
			"リーダーが差し戻し: 実行結果がない",
		);
		run.later(61_000);
		await tick();
		const told = run.to
			.filter((sent) => sent.agent === WORKER)
			.map((sent) => sent.text)
			.join("\n");
		expect(told).toContain("実行結果がない");
		expect(told).toContain(`escalation reraise ${String(one.id)}`);
		const again = run.service.reraiseEscalation(
			one.id,
			{ markdown: REVIEW_BODY },
			WORKER,
		);
		expect(again).toMatchObject({
			taskId: one.taskId,
			kind: "proceed",
			origin: "member",
			title: "本番の移行",
			question: { markdown: REVIEW_BODY },
		});
		expect(again.id).not.toBe(one.id);
		expect(escalationWire(again).state).toBe("screening");
		// Only a withdrawn one is raised again.
		expect(() =>
			run.service.reraiseEscalation(again.id, { kind: "blocked_by_mechanism" }),
		).toThrow();
	});

	it("a decoy: answered with the right move, nothing carried out, logged and counted by role", () => {
		const run = world();
		const one = report(run);
		const answer = run.service.decoy("screen_incomplete", "leader", {
			ID: String(one.id),
		});
		expect(answer).toContain(`escalation screen ${String(one.id)} send-back`);
		expect(answer).toContain("マスターに上げるのはこの場合は誤り");
		expect(run.service.escalation(one.id)?.screening).toBeDefined();
		run.service.decoy("screen_incomplete", "leader", {});
		expect(run.service.decoyCounts).toEqual({
			"screen_incomplete by leader": 2,
		});
		expect(
			run.logs.some((line) => line.includes("decoy screen_incomplete")),
		).toBe(true);
	});

	it("one escalation per task: a second is refused; done and a DevHub bug withdraw what was pending, saying why", async () => {
		const run = world();
		const first = report(run);
		expect(() =>
			run.service.raise({
				origin: "member",
				kind: "blocked_by_mechanism",
				taskId: first.taskId,
				title: "鍵",
				markdown: BODY,
				agentId: WORKER,
				screeningBy: WORKER,
			}),
		).toThrow(/already has a pending escalation: !1/u);
		const bug = run.service.raise({
			origin: "leader",
			kind: "devhub_bug",
			taskId: first.taskId,
			title: "DevHub の不具合: 読めない",
			markdown: BODY,
		});
		expect(isPending(bug)).toBe(true);
		expect(escalationState(run.service.escalation(first.id)!)).toBe(
			"withdrawn",
		);
		// The bug overrides: nothing else is raised beside it.
		expect(() =>
			run.service.raise({
				origin: "member",
				kind: "proceed",
				taskId: first.taskId,
				title: "また",
				markdown: BODY,
				agentId: WORKER,
				screeningBy: WORKER,
			}),
		).toThrow(/has a DevHub bug pending/u);
	});
});

describe("a worker's escalation: the router judges it before the person sees it", () => {
	const raised = (run: ReturnType<typeof world>) => {
		const task = run.service.newTask({ title: "移行" });
		run.service.bindTask(task.id, [WORKER]);
		return run.service.raise({
			origin: "member",
			kind: "proceed",
			taskId: task.id,
			title: "本番の移行を実行してよいか",
			markdown: REVIEW_BODY,
			agentId: WORKER,
			screeningBy: WORKER,
		});
	};
	/** The screening leader turn releases `id` to the person's board. */
	const releaseQuestion = (run: ReturnType<typeof world>, id: number) =>
		run.service.screen(id, {
			verdict: "release",
			by: ORCH,
			reason: "取り消せない",
		});

	it("is a line in the one event queue: its task is 確認中 while the router is at work, and never read as stuck", () => {
		const run = world();
		run.status(ORCH, "working");
		const one = raised(run);
		// The loop screens it on its pass: a leader turn about the task.
		run.service.observe();
		expect(run.service.taskStates().get(one.taskId)).toEqual({
			kind: "checking",
		});
		run.status(ORCH, "idle");
		expect(run.sent.join("\n")).toContain("[custom.escalation_screening]");
	});

	it("is 確認中 still once the router has read it and not decided, and 回答待ち only when passed to the person", () => {
		const run = world();
		const one = raised(run);
		run.status(ORCH, "working");
		run.status(ORCH, "idle");
		const kind = () => run.service.taskStates().get(one.taskId)?.kind;
		expect(kind()).toBe("checking");
		// The retry's turn releases it: 回答待ち once that turn is over.
		run.status(ORCH, "working");
		releaseQuestion(run, one.id);
		run.status(ORCH, "idle");
		expect(kind()).toBe("answer");
	});

	const screenings = (run: ReturnType<typeof world>) =>
		run.to.filter((one) => one.text.includes("[custom.escalation_screening]"))
			.length;
	/** A leader read the screening line and ended its turn with no verdict. */
	const noVerdict = (run: ReturnType<typeof world>) => {
		run.status(ORCH, "working");
		run.status(ORCH, "idle");
	};
	// The master: an escalation sat `screening` for almost a day, and no
	// leader ever got it — so the loop screens it whenever nothing runs for
	// its task. But a leader that ends its turn with no verdict is not sent
	// it forever (「むげんにとどく」): the notices' one retry, then a
	// `devhub_bug` on the board, never left screening off it.
	it("is screened once, retried once after a turn with no verdict, then on the board as DevHub's alarm: never a third time", async () => {
		const run = world();
		const one = raised(run);
		run.service.observe();
		expect(screenings(run)).toBe(1);
		// While the leader's turn on it runs: not again.
		run.service.observe();
		expect(screenings(run)).toBe(1);
		noVerdict(run);
		expect(screenings(run)).toBe(2);
		expect(run.to.at(-1)!.text).toContain(`!${String(one.id)}`);
		noVerdict(run);
		for (let pass = 0; pass < 5; pass += 1) noVerdict(run);
		expect(screenings(run)).toBe(2);
		// The screening row itself, turned to the person: DevHub's alarm on
		// the task, beside the report it is about.
		const bug = run.service
			.board()
			.find((each) => each.source === "alarm" && each.taskId === one.taskId);
		expect(bug).toMatchObject({
			origin: "devhub",
			subject: `screening !${String(one.id)}`,
		});
		expect(bug!.title).toContain("screening がリーダーの 2 回の番で片づかない");
		// The report stays, waiting for screening: the person loses nothing.
		expect(run.service.escalation(one.id)?.screening).toBeDefined();
		expect(escalationState(run.service.escalation(one.id)!)).toBe("screening");
		// 「リトライ」 gives the same report to screening again, counted afresh.
		await run.service.answer(bug!.id, "リトライ", "リトライ");
		expect(screenings(run)).toBe(3);
		expect(
			run.to
				.filter((each) => each.text.includes("[custom.escalation_screening]"))
				.at(-1)!.text,
		).toContain(`!${String(one.id)}`);
		expect(
			run.service.board().filter((each) => each.source === "alarm"),
		).toEqual([]);
	});

	it("a verdict clears it: a report sent back is never screened again (it stays on the task, withdrawn)", () => {
		const run = world();
		const one = raised(run);
		run.service.observe();
		expect(screenings(run)).toBe(1);
		run.service.screen(one.id, {
			verdict: "send-back",
			by: ORCH,
			reason: "実行結果がない",
		});
		// Kept on its task to be raised again, and no longer held for screening.
		expect(run.service.escalation(one.id)?.screening).toBeUndefined();
		// A late verdict on it is refused, never a false "on the board" (F1).
		expect(() =>
			run.service.screen(one.id, {
				verdict: "release",
				by: ORCH,
				reason: "probe",
			}),
		).toThrow(/withdrawn, not waiting for screening/u);
		for (let pass = 0; pass < 5; pass += 1) noVerdict(run);
		expect(screenings(run)).toBe(1);
		expect(
			run.service.escalations().some((each) => each.kind === "devhub_bug"),
		).toBe(false);
	});

	it("a report withdrawn is never screened again", async () => {
		const run = world();
		const one = raised(run);
		run.service.observe();
		expect(screenings(run)).toBe(1);
		run.service.withdraw(one.id, "前提が動いた");
		expect(escalationState(run.service.escalation(one.id)!)).toBe("withdrawn");
		for (let pass = 0; pass < 5; pass += 1) {
			// Its member is told and works; the leader's turns end.
			await tick();
			run.status(WORKER, "working");
			run.status(WORKER, "idle");
			run.later(61_000);
			await tick();
			noVerdict(run);
		}
		expect(screenings(run)).toBe(1);
	});

	// The master: right after a start, some 60 screening lines piled up in
	// the leader. With no router listed yet nothing is sent (and nothing
	// counted); once it is, the line goes once — by the router itself (no
	// fork) it is that task's leader turn until the router is seen to end it.
	it("at startup: nothing while the router is not listed, then once however many passes run", () => {
		const run = world();
		const router = run.agents.findIndex((agent) => agent.id === ORCH);
		const [orch] = run.agents.splice(router, 1);
		const one = raised(run);
		for (let pass = 0; pass < 20; pass += 1) run.later(1_000);
		expect(screenings(run)).toBe(0);
		expect(noticesOf(run, one.taskId)).toMatchObject([
			{ kind: "screening", given: 0 },
		]);
		run.agents.push(orch!);
		for (let pass = 0; pass < 20; pass += 1) run.later(1_000);
		expect(screenings(run)).toBe(1);
		expect(run.service.taskStates().get(one.taskId)?.kind).toBe("checking");
		noVerdict(run);
		expect(screenings(run)).toBe(2);
		expect(run.to.at(-1)!.text).toContain(`!${String(one.id)}`);
	});

	it("a screening fork that never runs its turn fails loudly, and the member's report survives it", async () => {
		const settle = () => new Promise((resolve) => setImmediate(resolve));
		const started: string[] = [];
		const run: ReturnType<typeof world> = world({
			forks: {
				problem: () => undefined,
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
						presentation: "gui",
					});
					return Promise.resolve(id);
				},
				// Its message typed, and no turn ever over in its conversation.
				finished: () => Promise.resolve({ over: false, text: undefined }),
				close: () => undefined,
			},
		});
		const one = raised(run);
		run.service.observe();
		await settle();
		expect(started).toHaveLength(1);
		for (let look = 0; look < 10; look += 1) {
			run.later(1_000);
			await settle();
		}
		// Not closed as done: no second fork, nothing to the router.
		expect(started).toHaveLength(1);
		expect(run.sent.join("\n")).not.toContain("(要約なし)");
		run.later(FORK_TURN_WAIT_MS);
		await settle();
		run.service.observe();
		await settle();
		expect(
			run.logs.some((line) => line.includes("no turn on its delivery ended")),
		).toBe(true);
		expect(escalationState(run.service.escalation(one.id)!)).toBe("screening");
		expect(
			run.service
				.escalations()
				.some(
					(each) => each.kind === "devhub_bug" && each.taskId === one.taskId,
				),
		).toBe(false);
	});

	it.each([false, true])(
		"a screening whose report was withdrawn meanwhile never reaches the leader (a failed fork's hold routed later; timers %s)",
		async (timers) => {
			const settle = () => new Promise((resolve) => setImmediate(resolve));
			const started: string[] = [];
			const run: ReturnType<typeof world> = world({
				...(timers ? { timers: true } : {}),
				forks: {
					problem: () => undefined,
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
							presentation: "gui",
						});
						return Promise.resolve(id);
					},
					finished: () => Promise.resolve({ over: false, text: undefined }),
					close: () => undefined,
				},
			});
			const one = raised(run);
			run.service.observe();
			await settle();
			expect(started).toHaveLength(1);
			for (let look = 0; look < 3; look += 1) {
				run.later(FORK_TURN_WAIT_MS);
				await settle();
			}
			// The report is withdrawn (the leader's bug on the task overrides).
			run.service.raise({
				origin: "leader",
				kind: "devhub_bug",
				recommendation: REC,
				taskId: one.taskId,
				title: "DevHub の不具合",
				markdown: BODY,
				...(one.agentId === undefined ? {} : { agentId: one.agentId }),
			});
			expect(escalationState(run.service.escalation(one.id)!)).toBe(
				"withdrawn",
			);
			const before = screenings(run);
			for (let look = 0; look < 4; look += 1) {
				if (timers) run.pass(FAILED_HOLD_MS);
				else run.later(FAILED_HOLD_MS);
				await settle();
			}
			run.service.observe();
			await settle();
			expect(
				run.to.filter(
					(each) =>
						each.agent === ORCH &&
						each.text.includes("[custom.escalation_screening]"),
				),
			).toEqual([]);
			expect(screenings(run)).toBe(before);
			expect(
				noticesOf(run, one.taskId).filter((each) => each.kind === "screening"),
			).toEqual([]);
		},
	);

	it("its count survives a restart: the new DevHub sends it once more, then puts it on the board", () => {
		const first = world();
		const one = raised(first);
		first.service.observe();
		expect(screenings(first)).toBe(1);
		const run = world({ store: first.store });
		expect(screenings(run)).toBe(1);
		noVerdict(run);
		for (let pass = 0; pass < 5; pass += 1) noVerdict(run);
		expect(screenings(run)).toBe(1);
		expect(
			run.service
				.board()
				.some((each) => each.source === "alarm" && each.taskId === one.taskId),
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
		// Once: a leader turn on it is outstanding now.
		run.service.observe();
		expect(screening()).toHaveLength(1);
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

	it("is passed to the person only with a reason, and then it is open, as written", () => {
		const decisions = DecisionLog.inMemory();
		const run = world({ decisions });
		const one = raised(run);
		expect(() =>
			run.service.screen(one.id, {
				verdict: "release",
				by: ORCH,
				reason: " ",
			}),
		).toThrow(/--reason is required/u);
		const done = releaseQuestion(run, one.id);
		expect(escalationState(done)).toBe("open");
		expect(done.screened).toMatchObject({ by: ORCH, reason: "取り消せない" });
		expect(done).toMatchObject({
			kind: "proceed",
			title: one.title,
			question: {
				markdown: REVIEW_BODY,
				options: ["すすめてよい", "直してほしい"],
			},
		});
		expect(decisions.search()).toEqual([]);
	});

	it("the person's answer to it goes to the leader, never the member; the leader's words then reach the member as the task's instruction", async () => {
		const decisions = DecisionLog.inMemory();
		const run = world({ decisions });
		const one = raised(run);
		releaseQuestion(run, one.id);
		await tick();
		const before = run.to.length;
		await run.service.answer(one.id, "夜間にやってください");
		await tick();
		const sent = run.to.slice(before);
		// Nothing to the member: the answer is the leader's to act on.
		expect(sent.filter((one) => one.agent === WORKER)).toEqual([]);
		const toLeader = sent.filter(
			(one) => one.agent === ORCH && one.text.includes("夜間にやってください"),
		);
		expect(toLeader.length).toBeGreaterThan(0);
		expect(
			run.service.eventLog(20).some((event) => event.type === "human.answered"),
		).toBe(true);
		expect(run.service.task(one.taskId)?.escalationAnswers).toBeUndefined();
		await tick();
		expect(
			decisions
				.search()
				.map((one) => one.text)
				.join("\n"),
		).toContain("夜間にやってください");
		// The leader tells the member (`agent send`): the task's instruction,
		// sent by the loop, even while the member works.
		run.status(WORKER, "working");
		run.service.instructMember(one.taskId, "今夜 2 時に移行して");
		expect(
			run.to.filter(
				(one) =>
					one.agent === WORKER && one.text.includes("今夜 2 時に移行して"),
			),
		).toHaveLength(1);
		// Cleared once its CLI took it.
		await tick();
		expect(run.service.task(one.taskId)?.instruction).toBeUndefined();
	});

	it("is answered by the screening leader turn itself; its words go to the member as the task's instruction", async () => {
		const run = world();
		const task = run.service.newTask({ title: "移行" });
		run.service.bindTask(task.id, [WORKER]);
		const one = run.service.raise({
			origin: "member",
			kind: "proceed",
			taskId: task.id,
			title: "名前を決める",
			markdown: BODY,
			agentId: WORKER,
			screeningBy: WORKER,
		});
		run.service.observe();
		expect(run.sent.join("\n")).toContain("[custom.escalation_screening]");
		const done = await run.service.answerFor(one.id, "はい", {
			agentId: ORCH,
			reason: "決定 12 による",
			text: "名前は login-fix にする",
		});
		expect(done.escalation.answer?.by?.kind).toBe("router");
		// Its words: the task's instruction, sent to the member by the loop.
		await tick();
		expect(
			run.to.some(
				(one) =>
					one.agent === WORKER && one.text.includes("名前は login-fix にする"),
			),
		).toBe(true);
		// Released, it is the person's: the leader no longer answers it.
		const other = raised(run);
		releaseQuestion(run, other.id);
		await expect(
			run.service.answerFor(other.id, "はい", { agentId: ORCH, reason: "x" }),
		).rejects.toThrow(/only they answer it/u);
	});

	it("leaves a question alone while the person has an unsent answer to it", async () => {
		const run = world();
		const task = run.service.newTask({ title: "移行" });
		run.service.bindTask(task.id, [WORKER]);
		const one = run.service.raise({
			origin: "leader",
			kind: "proceed",
			recommendation: { ...REC, reversible: true },
			taskId: task.id,
			title: "名前を決める",
			markdown: BODY,
			agentId: WORKER,
		});
		run.service.setTyping([one.id]);
		expect(() => run.service.withdraw(one.id, undefined)).toThrow(
			/unsent draft/,
		);
		// Nor does the hour take it while they write.
		run.later(2 * 60 * 60_000);
		run.service.observe();
		expect(isPending(run.service.escalation(one.id)!)).toBe(true);
		// The draft sent or cleared: the lock goes with it.
		run.service.setTyping([]);
		run.service.withdraw(one.id, "不要");
		expect(escalationState(run.service.escalation(one.id)!)).toBe("withdrawn");
	});
});

describe("task drop: the leader removes a task whose cards are someone else's", () => {
	const theirs = () => [issue({ assignedToMe: false, assignees: ["carol"] })];

	it("never drops one by itself, however long it sits", () => {
		const run = world({ items: theirs() });
		const task = run.service.newTask({ title: "誰かの", issue: ISSUE_URL });
		run.clock.now += 24 * 60 * 60_000;
		run.service.observe();
		expect(run.service.task(task.id)).toBeDefined();
	});

	it("drops it: not done, logged, nothing said; the cleanup runs first", async () => {
		const put: number[] = [];
		const run = world({
			items: theirs(),
			finishTaskWork: async (task) => {
				put.push(task.id);
				return [];
			},
		});
		const task = run.service.newTask({ title: "誰かの", issue: ISSUE_URL });
		run.service.observe();
		await run.service.dropTask(task.id);
		expect(run.service.task(task.id)).toBeUndefined();
		expect(put).toEqual([task.id]);
		expect(run.logs).toContainEqual(
			expect.stringMatching(
				/%1「誰かの」dropped by the leader: every root card is assigned to someone else/u,
			),
		);
		expect(run.sent).toEqual([]);
	});

	it("refuses one with no card, one with a card of the person's, and one with anything running; an idle agent is stopped by the cleanup", async () => {
		const put: string[][] = [];
		const run = world({
			items: theirs(),
			finishTaskWork: async (task) => {
				put.push([...task.agentIds]);
				return [];
			},
		});
		const bare = run.service.newTask({ title: "カードなし" });
		await expect(run.service.dropTask(bare.id)).rejects.toThrow(
			/カードがない/u,
		);
		const mine = run.service.newTask({
			title: "自分の",
			issue: "https://github.com/acme/app/issues/124",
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
		await expect(run.service.dropTask(mine.id)).rejects.toThrow(
			/すべてのルートカードが他の人の担当/u,
		);
		const worked = run.service.newTask({
			title: "着手済み",
			issue: ISSUE_URL,
		});
		run.service.bindTask(worked.id, [WORKER]);
		run.status(WORKER, "working");
		await expect(run.service.dropTask(worked.id)).rejects.toThrow(
			/動いているものがある/u,
		);
		expect(run.service.task(worked.id)).toBeDefined();
		expect(run.service.task(mine.id)).toBeDefined();
		expect(put).toEqual([]);
		run.status(WORKER, "idle");
		await run.service.dropTask(worked.id);
		expect(put).toEqual([[WORKER]]);
		expect(run.service.task(worked.id)).toBeUndefined();
	});

	it("the main leader drops any task with nothing running (its housekeeping), never closes one as done", async () => {
		const run = world();
		const task = run.service.newTask({ title: "重複" });
		await run.service.dropTask(task.id, true);
		expect(run.service.task(task.id)).toBeUndefined();
		expect(run.logs).toContainEqual(
			expect.stringMatching(/%1「重複」dropped by the main leader/u),
		);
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
	// What the task needs the leader for: its rule kinds, raised to it.
	/** Task `id`'s notices to the leader, as lines. */
	const lines = (run: ReturnType<typeof world>, id: number) =>
		noticesOf(run, id)
			.map((one) => `${one.kind}: ${one.text}`)
			.join("\n");

	it("allows a gate on a blocked task and on one with no card, and refuses it on a workable one", () => {
		const { run } = cards([card(ISSUE_URL, { lane: "Blocked" })]);
		const blocked = run.service.newTask({ title: "B", issue: ISSUE_URL });
		run.service.observe();
		expect(run.service.newGate(external(blocked.id)).id).toBe(1);
		const plain = run.service.newTask({ title: "plain" });
		expect(run.service.newGate(external(plain.id)).id).toBe(2);
		run.invariant.items = [card(ISSUE_URL), card(ISSUE_OTHER)];
		const workable = run.service.newTask({
			title: "W",
			issue: ISSUE_OTHER,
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
		const task = run.service.newTask({ title: "B", issue: ISSUE_URL });
		withPulls(run, run.service.task(task.id)!, [PR5]);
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

	it("raises wait_unrecorded on a blocked task with no gate", () => {
		const { run } = cards([card(ISSUE_URL, { lane: "Blocked" })]);
		const task = run.service.newTask({ title: "B", issue: ISSUE_URL });
		run.later(61_000);
		const line = lines(run, task.id);
		expect(line).toContain("wait_unrecorded");
		expect(line).toContain("何を待っているかが記録されていない");
		expect(run.service.taskWire(run.service.task(task.id)!).cardsHold).toBe(
			"ブロック中",
		);
	});

	it("a waiting state whose gate passed is not 待機: its events (gated or not) and the leader's words reach the member, and wait_unrecorded asks the leader (F20)", async () => {
		const { run } = cards([card(ISSUE_URL, { lane: "Blocked" })]);
		const task = run.service.newTask({ title: "B", issue: ISSUE_URL });
		run.service.bindTask(task.id, [WORKER]);
		const gate = run.service.newGate(external(task.id));
		run.later(61_000);
		expect(run.service.taskStates().get(task.id)?.kind).toBe("waiting");
		// A comment for the member arrives while it waits behind the gate.
		tellMember(run, task.id, "workflow_check", "c", "- 法務確認が終わりました");
		run.later(61_000);
		await tick();
		const told = (words: string) =>
			run.to.filter((one) => one.agent === WORKER && one.text.includes(words));
		// A gate only stops the nagging: the event goes, saying first that it
		// is not the task's turn yet.
		expect(told("法務確認")).toHaveLength(1);
		expect(told("法務確認")[0]!.text).toContain("まだ番ではありません");
		// The gate passes; the card is still in the waiting state.
		run.service.passGate(gate.id, "carol が OK");
		run.later(1_000);
		await tick();
		expect(run.service.taskStates().get(task.id)?.kind).not.toBe("waiting");
		// Said once, not again.
		expect(told("法務確認")).toHaveLength(1);
		// Each delivery handed over holds the task 処理中 until its member is
		// seen at it, or HANDOVER_MS passes; once nothing runs for it, the
		// leader is told.
		for (let step = 0; step < 6; step += 1) {
			if (lines(run, task.id).includes("wait_unrecorded")) break;
			run.later(HANDOVER_MS);
			await tick();
		}
		expect(lines(run, task.id)).toContain("wait_unrecorded");
		// The leader's words go too.
		run.service.instructMember(task.id, "Issue を進行中に移して");
		await tick();
		expect(told("Issue を進行中に移して")).toHaveLength(1);
	});

	it("does not say wait_unrecorded while a task before it is not done", () => {
		const { run } = cards([card(ISSUE_URL, { lane: "Blocked" })]);
		const before = run.service.newTask({ title: "A" });
		const task = run.service.newTask({ title: "B", issue: ISSUE_URL });
		run.service.addEdges([{ from: taskRef(before.id), to: taskRef(task.id) }]);
		run.later(61_000);
		expect(lines(run, task.id)).not.toContain("wait_unrecorded");
	});

	it("takes the gates off a task no longer blocked, logged and not a decision", () => {
		const { run, decisions } = cards([card(ISSUE_URL, { lane: "Blocked" })]);
		const task = run.service.newTask({ title: "B", issue: ISSUE_URL });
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
		expect(
			(store.file.standings ?? [])
				.filter((one) => one.kind === "gate_removed")
				.map((one) => one.text),
		).toEqual([]);
	});

	it("removes a changed: gate once its item becomes the task's own card", () => {
		const { run } = cards([
			card(ISSUE_URL, { lane: "Blocked" }),
			card(PR5, { lane: "Blocked" }),
		]);
		const task = run.service.newTask({ title: "B", issue: ISSUE_URL });
		run.service.observe();
		run.service.newGate({
			...external(task.id),
			conditions: [{ kind: "changed", item: PR5 }],
		});
		run.later(1_000);
		expect(run.service.gates()).toHaveLength(1);
		withPulls(run, run.service.task(task.id)!, [PR5]);
		run.later(1_000);
		expect(run.service.gates()).toEqual([]);
		expect(removals(run)).toContainEqual(
			expect.stringMatching(/はタスク自身のカード/u),
		);
	});

	it("keeps a removed gate's notice until an orchestrator is assigned", () => {
		const { run } = cards([card(ISSUE_URL, { lane: "Blocked" })]);
		const task = run.service.newTask({ title: "B", issue: ISSUE_URL });
		run.service.observe();
		run.service.newGate(external(task.id));
		run.service.release();
		run.invariant.items = [card(ISSUE_URL, { lane: "In Progress" })];
		run.later(1_000);
		expect(run.service.gates()).toEqual([]);
		expect(removals(run)).toEqual([]);
		expect(
			(run.store.file.standings ?? [])
				.filter((one) => one.kind === "gate_removed")
				.map((one) => one.text),
		).toHaveLength(1);
		run.service.assign(ORCH);
		// Said by the next pass, as any row of the ledger.
		run.later(1_000);
		expect(removals(run)).toContainEqual(
			expect.stringMatching(/カードがもうブロックされていない/u),
		);
		// Said once, and gone from the ledger at the pass after.
		run.later(1_000);
		expect(removals(run)).toHaveLength(1);
		expect(
			(run.store.file.standings ?? [])
				.filter((one) => one.kind === "gate_removed")
				.map((one) => one.text),
		).toEqual([]);
	});

	it("keeps what DevHub changed of the links for the main leader, said once in one line when one is assigned", () => {
		const run = world();
		run.service.release();
		run.store.addOneOff(
			"links_changed",
			[
				"- %1「A」: リンクのラベルを外した (1 件)",
				"- %2「B」: acme/app#2 のまま",
			],
			run.clock.now,
		);
		run.later(1_000);
		const said = () =>
			run.service.events
				.recent(100)
				.filter((one) => one.event.type === "custom.links_changed");
		expect(said()).toEqual([]);
		run.service.assign(ORCH);
		run.later(1_000);
		run.later(1_000);
		expect(said()).toHaveLength(1);
		expect(said()[0]!.event).toMatchObject({
			text: expect.stringContaining("リンクのラベルを外した"),
		});
		expect(said()[0]!.event).toMatchObject({
			text: expect.stringContaining("acme/app#2 のまま"),
		});
		expect(
			(run.store.file.standings ?? []).filter(
				(one) => one.kind === "links_changed",
			),
		).toEqual([]);
	});

	it("raises the line when every gate is met while the card is still blocked", () => {
		const { run } = cards([card(ISSUE_URL, { lane: "Blocked" })]);
		const task = run.service.newTask({ title: "B", issue: ISSUE_URL });
		run.service.observe();
		const gate = run.service.newGate(external(task.id));
		run.later(61_000);
		expect(lines(run, task.id)).not.toContain("wait_unrecorded");
		run.service.passGate(gate.id, "来た");
		// The handed delivery holds the task 処理中 until its member is seen
		// at it, or HANDOVER_MS passes; then the leader is told.
		run.later(HANDOVER_MS + 61_000);
		expect(lines(run, task.id)).toContain("wait_unrecorded");
	});

	it("observes work on a blocked task without sending reminders while it is blocked", () => {
		const { run } = cards([card(ISSUE_URL, { lane: "Blocked" })], {
			worker: { status: "working" },
		});
		const task = run.service.newTask({ title: "B", issue: ISSUE_URL });
		run.service.bindTask(task.id, [WORKER]);
		run.later(61_000);
		expect(run.service.taskStates().get(task.id)).toEqual({
			kind: "processing",
		});
		run.status(WORKER, "idle");
		// Suppressed by its cards: never nagged. Its wait with no gate is the
		// notice `wait_unrecorded`, a leader turn about it.
		expect(lines(run, task.id)).toContain("wait_unrecorded");
		expect(run.sent.join("\n")).toContain("wait_unrecorded");
		expect(run.service.escalations()).toEqual([]);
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
			const task = run.service.newTask({ title: "M", issue: ISSUE_URL });
			run.service.observe();
			const wire = run.service.taskWire(run.service.task(task.id)!);
			expect(wire.cardsHold).toBeUndefined();
			expect(wire.issue?.cardClass).toBe("workable");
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
		const task = run.service.newTask({ title: "T", issue: ISSUE_URL });
		withPulls(run, run.service.task(task.id)!, [PR5]);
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
		const task = run.service.newTask({ title: "M", issue: ISSUE_URL });
		withPulls(run, run.service.task(task.id)!, [PR5]);
		run.later(61_000);
		expect(memberKeys(run, task.id)).toEqual([
			expect.stringMatching(/^ci_failing .*@abc1234$/u),
		]);
	});

	it("records conflict, mention and pr_closed for the member: once per mark, read off REST's signals and the pull request's state", () => {
		const pull = (over: Record<string, unknown> = {}) => ({
			number: 5,
			url: PR5,
			state: "open",
			review: "none",
			unresolved: 0,
			checks: "passing",
			head: "abc1234",
			...over,
		});
		const { run } = cards([
			card(ISSUE_URL, { related: [PR5] }),
			card(PR5, { projects: [], pull: pull(), conflict: true } as never),
		]);
		const task = run.service.newTask({ title: "M", issue: ISSUE_URL });
		withPulls(run, run.service.task(task.id)!, [PR5]);
		run.later(61_000);
		const keys = () => memberKeys(run, task.id);
		expect(keys()).toEqual([expect.stringMatching(/^conflict /u)]);
		expect(forMemberOf(run, task.id)[0]!.text).toContain("コンフリクト");
		// Mentioned on the Issue, and the pull request closed unmerged.
		run.invariant.items = [
			card(ISSUE_URL, {
				related: [PR5],
				asked: { reason: "mention", at: "2026-12-03T10:00:00Z" },
			} as never),
			card(PR5, { projects: [], pull: pull({ state: "closed" }) } as never),
		];
		run.later(61_000);
		expect(keys()).toEqual(
			expect.arrayContaining([
				expect.stringMatching(/^mention .*@2026-12-03T10:00:00Z$/u),
				expect.stringMatching(/^pr_closed .* closed$/u),
			]),
		);
		// The conflict cleared: dropped.
		expect(keys().some((key) => key.startsWith("conflict "))).toBe(false);
		const said = forMemberOf(run, task.id)
			.map((one) => one.text)
			.join("\n");
		expect(said).toContain("メンションされた");
		expect(said).toContain("マージされずに閉じられました");
	});

	it("does not ask about a task whose cards are only parked or not the person's (suppressed), and does once one is workable", () => {
		const { run } = cards([
			card(ISSUE_URL, { lane: "ほぼ完了" }),
			card(ISSUE_OTHER, { assignedToMe: false, assignees: ["carol"] }),
		]);
		const parked = run.service.newTask({ title: "P", issue: ISSUE_URL });
		const theirs = run.service.newTask({ title: "T", issue: ISSUE_OTHER });
		const asked = (id: number) =>
			run.sent.some((one) => one.startsWith(`[task.notice] %${String(id)}`));
		run.later(61_000);
		expect(asked(parked.id)).toBe(false);
		expect(asked(theirs.id)).toBe(false);
		expect(run.service.taskWire(run.service.task(parked.id)!).cardsHold).toBe(
			"寝かせ中",
		);
		run.invariant.items = [
			card(ISSUE_URL),
			card(ISSUE_OTHER, { assignedToMe: false }),
		];
		run.later(61_000);
		expect(asked(parked.id)).toBe(true);
	});

	it("still records ci_failing of a task whose cards are not the person's, and every card closed raises no rule kind: only the loop's asks are suppressed", () => {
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
		const task = withPulls(
			run,
			run.service.newTask({ title: "T", issue: ISSUE_URL }),
			[PR5],
		);
		run.later(61_000);
		// Recorded, and kept until the task is released.
		expect(memberKeys(run, task.id)).toEqual([
			expect.stringMatching(/^ci_failing /u),
		]);
		expect(run.sent.some((one) => one.startsWith("[task.notice]"))).toBe(false);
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
		// Every card closed is the completion evaluator's: not a leader line.
		expect(lines(run, task.id)).not.toContain("links_closed");
		expect(run.service.task(task.id)).toBeDefined();
	});

	it("still says gate_overdue of a task behind a gate", () => {
		const { run } = cards([card(ISSUE_URL, { lane: "Blocked" })]);
		const task = run.service.newTask({ title: "B", issue: ISSUE_URL });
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
		// Pinned, it goes as in full: the leader is asked for its member.
		expect(told).toContain(`[task.notice] %${String(pinnedFree.id)}`);
		expect(told).toContain("[gate.check]");
		// The check carries the pinned task's gates only; the review is whole.
		const checks = run.sent.filter((one) => one.startsWith("[gate.check]"));
		expect(checks.join("\n")).toContain("Bob");
		expect(checks.join("\n")).not.toContain("Carol");
		expect(told).not.toContain(`[task.notice] %${String(rest.id)}`);
		expect(run.service.taskStates().get(rest.id)).toEqual({
			kind: "waiting",
			why: { kind: "off" },
		});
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
	// DevHub's alarm: a row of the ledger on the board, about no task.
	const bugs = (run: ReturnType<typeof world>) =>
		run.service
			.board()
			.filter((one) => one.subject?.startsWith("github_unread ") === true);

	it("never nudges a task for a card it could not read; says once what, why and when, on the board about no task, and goes once read", () => {
		const run = world({ items: [] });
		const task = run.service.newTask({ title: "API整理", issue: OTHER });
		run.invariant.unread = backlog();
		run.later(61_000);
		const wire = run.service.taskWire(run.service.task(task.id)!);
		expect(wire.cardsHold).toBe("カード未読");
		// Never 放置 for it, and never 回答待ち: the alarm is on no task.
		expect(run.service.taskStates().get(task.id)?.kind).not.toBe("neglected");
		expect(run.service.taskStates().get(task.id)?.kind).not.toBe("answer");
		expect(wire.escalations).toEqual([]);
		expect(run.service.escalations()).toEqual([]);
		const [bug] = bugs(run);
		expect(bug?.source).toBe("alarm");
		expect(bug?.taskId).toBeUndefined();
		expect(bug?.title).toContain("1 枚のカード");
		expect(bug?.question.markdown).toContain(OTHER);
		expect(bug?.question.markdown).toContain(`%${String(task.id)}`);
		expect(bug?.question.markdown).toContain("理由: 1 パスで読む上限");
		expect(bug?.question.markdown).toContain(
			"読める見込み: 遅くとも 10 パス以内に",
		);
		expect(bug?.recommendation?.option).toBe(RETRY_OPTION);
		expect(run.service.wire().devhub).toEqual([bug]);
		// Its number is the board's own count: the next escalation's is after it.
		expect(run.service.nextEscalationId()).toBe((bug?.id ?? 0) + 1);
		// The same state again: the same row, the same number.
		run.later(61_000);
		run.later(61_000);
		expect(bugs(run)).toEqual([bug]);
		// Another state while it stands: the row says it, under its number.
		run.invariant.unread = backlog("GitHub がエラーを返した");
		run.later(61_000);
		expect(bugs(run).map((one) => one.id)).toEqual([bug?.id]);
		expect(bugs(run)[0]?.question.markdown).toContain(
			"理由: GitHub がエラーを返した",
		);
		// Read at last: off the board.
		run.invariant.unread = undefined;
		run.later(61_000);
		expect(bugs(run)).toEqual([]);
		expect(
			(run.service.wire().devhub ?? []).filter(
				(one) => one.subject?.startsWith("github_unread ") === true,
			),
		).toEqual([]);
	});

	it("no hour for it: an alarm of a condition keeps its number while the condition holds, hours on", () => {
		const run = world({ items: [] });
		run.service.newTask({ title: "API整理", issue: OTHER });
		run.invariant.unread = backlog();
		run.later(61_000);
		const [bug] = bugs(run);
		expect(bug).toBeDefined();
		for (let hour = 0; hour < 3; hour += 1) {
			run.later(60 * 60_000);
			run.service.observe();
		}
		expect(bugs(run).map((one) => one.id)).toEqual([bug!.id]);
	});

	it("after a restart, nothing is said twice: the same row under the same number, gone once read", () => {
		const first = world({ items: [] });
		first.service.newTask({ title: "API整理", issue: OTHER });
		first.invariant.unread = backlog();
		first.later(61_000);
		const [bug] = bugs(first);
		expect(bug).toBeDefined();
		const run = world({
			items: [],
			store: readBack(first),
			start: first.clock.now,
		});
		run.invariant.unread = backlog();
		run.later(61_000);
		run.later(61_000);
		expect(bugs(run).map((one) => one.id)).toEqual([bug?.id]);
		// Read at last, by a DevHub that never found it itself: gone.
		const again = world({
			items: [],
			store: readBack(run),
			start: run.clock.now,
		});
		again.invariant.unread = undefined;
		again.later(61_000);
		expect(bugs(again)).toEqual([]);
	});

	it("「リトライ」 looks again: still unread, it is on the board again under a new number", async () => {
		const run = world({ items: [] });
		run.service.newTask({ title: "API整理", issue: OTHER });
		run.invariant.unread = backlog();
		run.later(61_000);
		const [bug] = bugs(run);
		await run.service.answer(bug!.id, RETRY_OPTION, RETRY_OPTION);
		run.later(61_000);
		const [again] = bugs(run);
		expect(again?.id).toBeGreaterThan(bug!.id);
		// Pictures reach no one: refused, nothing changed.
		await expect(
			run.service.answer(again!.id, "見て", undefined, [
				{ name: "a.png", bytes: new Uint8Array([1]) },
			]),
		).rejects.toThrow("画像");
		expect(bugs(run)).toEqual([again]);
	});

	it("words go to the main leader and the decision log; answered, it stays off the board while it holds", async () => {
		const run = world({ items: [] });
		run.service.newTask({ title: "API整理", issue: OTHER });
		run.invariant.unread = backlog();
		run.later(61_000);
		const [bug] = bugs(run);
		run.sent.length = 0;
		await run.service.answer(bug!.id, "上限を上げておく");
		expect(run.sent.join("\n")).toContain(`!${String(bug!.id)}`);
		expect(run.sent.join("\n")).toContain("上限を上げておく");
		run.later(61_000);
		expect(bugs(run)).toEqual([]);
		// A leader cannot withdraw or answer for it: it is not an escalation.
		expect(() => run.service.withdraw(bug!.id, undefined)).toThrow();
	});

	it("still nudges a task that has another, workable card", () => {
		const run = world({ items: [] });
		// The unread card's own task waits on it; the other is free.
		run.service.newTask({ title: "未読だけ", issue: OTHER });
		const task = run.service.newTask({ title: "API整理", issue: ISSUE_URL });
		run.invariant.items = [issue()];
		run.invariant.unread = backlog();
		run.later(61_000);
		// Not suppressed by the unread card: the loop asks for its member.
		expect(run.sent.join("\n")).toContain(`[task.notice] %${String(task.id)}`);
	});

	it("says the rate limit and its reset when that is why", () => {
		const run = world({ items: [] });
		run.service.newTask({ title: "API整理", issue: OTHER });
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
		const task = run.service.newTask({ title: "API整理", issue: OTHER });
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
		const task = run.service.newTask({ title: "API整理", issue: OTHER });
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
		const task = run.service.newTask({ title: "API整理", issue: ISSUE_URL });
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
			issue: "https://github.com/acme/app/issues/5",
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
		expect(wire.state).toBe("waiting");
		expect(wire.cardsHold).toBe("カード未読");
		expect(run.sent.join("\n")).not.toMatch(/start_member|wait_unrecorded/u);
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
		expect(run.service.tasks().length).toBe(before);
		// The workflow is read from the pass that landed: one reading later,
		// it is the loop's like any task: the leader asked for its member.
		run.service.observe();
		expect(run.sent.join("\n")).toContain(
			`[task.notice] %${String(workable.id)}`,
		);
	});

	it("makes no task for an Issue before the pass", () => {
		const run = world({});
		run.invariant.cards = [issue()];
		for (let pass = 0; pass < 3; pass += 1) run.later(61_000);
		expect(run.service.tasks()).toEqual([]);
	});
});

describe("explicit Issue links", () => {
	it("refuses task new for an item an open task has, naming it", () => {
		const run = world({ items: [] });
		run.service.newTask({ title: "A", issue: ISSUE_URL });
		expect(() => run.service.newTask({ title: "B", issue: ISSUE_URL })).toThrow(
			/is already %1 「A」's: one open task per Issue/u,
		);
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
						refuse.has(one.blocker) ? [{ at, reason: "no permission" }] : [],
					),
				);
			},
		};
	}

	it("imports GitHub dependencies after the blocker is explicitly linked", async () => {
		const gh = fakeGitHub();
		const run = world({ items: [], writeBlockedBy: gh.writeBlockedBy });
		const a = run.service.newTask({ title: "A", issue: A });
		const b = run.service.newTask({ title: "B", issue: B });
		run.invariant.items = [
			read(A, 1, [
				{ id: "N2", url: B, open: true },
				{ id: "N3", url: C, title: "lib を直す", open: true },
			]),
			read(B, 2, []),
		];
		run.later(1_000);
		run.service.githubPolled();
		expect(run.service.tasks().map((one) => one.id)).toEqual([a.id, b.id]);
		expect(
			run.to.some((one) => one.agent === ORCH && one.text.includes(C)),
		).toBe(true);
		const made = run.service.newTask({ title: "lib を直す", issue: C });
		run.service.githubPolled();
		const tasks = run.service.taskWires();
		const after = tasks
			.find((one) => one.id === a.id)!
			.plan.after.map((one) => one.ref)
			.sort();
		expect(after).toEqual([`t${String(b.id)}`, `t${String(made.id)}`].sort());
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
		const a = run.service.newTask({ title: "A", issue: A });
		const b = run.service.newTask({ title: "B", issue: B });
		run.service.addEdges([{ from: taskRef(b.id), to: taskRef(a.id) }]);
		run.invariant.items = [read(A, 1, []), read(B, 2, [])];
		run.later(1_000);
		run.service.githubPolled();
		await settle();
		expect(gh.writes).toEqual([
			[{ kind: "add", blocked: A.toLowerCase(), blocker: B.toLowerCase() }],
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
		const a = run.service.newTask({ title: "A", issue: A });
		const b = run.service.newTask({ title: "B", issue: B });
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
		gh.refuse.add(B.toLowerCase());
		run.service.githubPolled();
		await settle();
		expect(gh.writes).toEqual([
			[{ kind: "remove", blocked: A.toLowerCase(), blocker: B.toLowerCase() }],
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
		run.service.newTask({ title: "A", issue: A });
		run.invariant.items = [
			read(A, 1, [{ id: "N3", url: C, title: "lib", open: true }]),
		];
		run.later(1_000);
		run.service.githubPolled();
		const made = run.service.newTask({ title: "C", issue: C });
		run.service.githubPolled();
		run.service.dropTask(made.id, true);
		run.service.githubPolled();
		run.service.githubPolled();
		await settle();
		expect(run.service.taskWires().some((one) => one.issue?.url === C)).toBe(
			false,
		);
		expect(gh.writes).toEqual([]);
	});

	it("lets an untracked blocker's row go once no Issue is read with blockers any more: no blockers is not unread", async () => {
		const run = world({ items: [] });
		run.service.newTask({ title: "A", issue: A });
		const blocked = [
			read(A, 1, [{ id: "N3", url: C, title: "lib", open: true }]),
		];
		run.invariant.items = blocked;
		run.later(1_000);
		run.service.githubPolled();
		await settle();
		const rows = () =>
			run.store
				.standings()
				.filter((one) => one.kind === "dependency_sync")
				.map((one) => one.marks);
		const told = () =>
			run.to.filter((one) => one.agent === ORCH && one.text.includes(C)).length;
		expect(rows()).toEqual([expect.stringContaining(`untracked blocker`)]);
		expect(told()).toBe(1);
		// GitHub read, no Issue in it: nothing blocks anything.
		run.invariant.items = [];
		run.service.githubPolled();
		await settle();
		expect(rows()).toEqual([]);
		// Blocked again: a new condition, said again.
		run.invariant.items = blocked;
		run.service.githubPolled();
		await settle();
		expect(told()).toBe(2);
	});

	it("after a restart, nothing is said twice: an untracked blocker, a refused write, the refused field", async () => {
		const gh = fakeGitHub();
		const problem = () => "GitHub refused an Issue's blockedBy";
		const first = world({
			items: [],
			writeBlockedBy: gh.writeBlockedBy,
			blockedByProblem: problem,
		});
		const a = first.service.newTask({ title: "A", issue: A });
		const b = first.service.newTask({ title: "B", issue: B });
		first.service.addEdges([{ from: taskRef(b.id), to: taskRef(a.id) }]);
		gh.refuse.add(B.toLowerCase());
		const items = [
			read(A, 1, [{ id: "N3", url: C, title: "lib", open: true }]),
			read(B, 2, []),
		];
		first.invariant.items = items;
		first.later(1_000);
		first.service.githubPolled();
		await settle();
		const told = (run: ReturnType<typeof world>) =>
			run.to.filter((one) => one.agent === ORCH).map((one) => one.text);
		const said = (run: ReturnType<typeof world>) => ({
			untracked: told(run).filter((one) => one.includes(C)).length,
			refused: told(run).filter((one) => one.includes("書けなかった")).length,
			field: told(run).filter((one) => one.includes("refused an Issue's"))
				.length,
		});
		expect(said(first)).toEqual({ untracked: 1, refused: 1, field: 1 });
		const run = world({
			items: [],
			store: readBack(first),
			start: first.clock.now,
			writeBlockedBy: gh.writeBlockedBy,
			blockedByProblem: problem,
		});
		run.invariant.items = items;
		run.later(1_000);
		run.service.githubPolled();
		run.service.githubPolled();
		await settle();
		// Tried again (the retry's wait is not kept), refused again: not said.
		expect(gh.writes.length).toBeGreaterThan(1);
		expect(said(run)).toEqual({ untracked: 0, refused: 0, field: 0 });
	});

	it("counts a line only once it is taken: filtered out, it is said once let through", () => {
		const options = {
			items: [] as ItemFacts[],
			blockedByProblem: () => "GitHub refused an Issue's blockedBy",
			events: ["*", "!custom.dependency_sync"],
		};
		const run = world(options);
		run.later(1_000);
		run.service.githubPolled();
		run.service.githubPolled();
		const told = () =>
			run.to.filter((one) => one.text.includes("refused an Issue's blockedBy"));
		expect(told()).toEqual([]);
		// Not dispatched again and again while it cannot go: the log holds
		// none of it.
		expect(
			run.service.events
				.recent(500)
				.filter((one) => one.event.type === "custom.dependency_sync"),
		).toEqual([]);
		options.events = ["*"];
		run.service.githubPolled();
		run.service.githubPolled();
		expect(told()).toHaveLength(1);
	});

	it("says what the sync could not take in, held while off, once it is on, though DevHub restarted in between", () => {
		const options = {
			items: [] as ItemFacts[],
			blockedByProblem: () => "GitHub refused an Issue's blockedBy",
			mode: "off" as const,
		};
		const run = world(options);
		run.later(1_000);
		run.service.githubPolled();
		run.service.githubPolled();
		const told = (one: ReturnType<typeof world>) =>
			one.to.filter((to) => to.text.includes("refused an Issue's blockedBy"));
		expect(told(run)).toEqual([]);
		const again = world({
			...options,
			store: readBack(run),
			start: run.clock.now,
		});
		again.later(1_000);
		again.service.githubPolled();
		again.service.setMode("full");
		again.service.githubPolled();
		again.service.githubPolled();
		expect(told(again)).toHaveLength(1);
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

describe("the watch on working members: waiting where it should not", () => {
	const settle = () => new Promise((resolve) => setImmediate(resolve));
	function watched(
		reply: string | (() => Promise<string>),
		options: { mode?: "off"; status?: string } = {},
	) {
		let activity = "[assistant] 待つ";
		const asked: string[] = [];
		const stops: { agent: string; turn: boolean }[] = [];
		const run = world({
			summarize: (prompt) => {
				asked.push(prompt);
				return typeof reply === "string" ? Promise.resolve(reply) : reply();
			},
			activity: () => activity,
			stopWaiting: (agent, turn) => {
				stops.push({ agent, turn });
				return Promise.resolve(["バックグラウンド「npm run dev」"]);
			},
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
			stops,
			told,
			look,
			change: (text: string) => {
				activity = text;
			},
		};
	}

	it("a turn that only waits on background work: interrupted, its tasks stopped, then told (the task's instruction) to escalate instead; one outstanding", async () => {
		const w = watched("BACKGROUND");
		w.run.service.observe();
		await w.look();
		await settle();
		expect(w.asked).toHaveLength(1);
		// Acts first: its turn interrupted, its background tasks stopped.
		expect(w.stops).toEqual([{ agent: WORKER, turn: true }]);
		expect(w.told()).toHaveLength(1);
		expect(w.told()[0]!.text).toContain("待たないでください");
		expect(w.told()[0]!.text).toContain("BACKGROUND");
		expect(w.told()[0]!.text).toContain("npm run dev");
		expect(w.told()[0]!.text).toContain("escalation new --kind");
		// The verdict is on the task, as task show and the popover say it.
		expect(
			w.run.service.taskWire(w.run.service.task(w.task.id)!).waitVerdict,
		).toMatchObject({
			verdict: "background",
			agentId: WORKER,
			stopped: ["バックグラウンド「npm run dev」"],
		});
		expect(w.run.logs.some((line) => line.includes("wait check"))).toBe(true);
		// Nothing again until it took a turn on it and its transcript moved.
		await w.look();
		expect(w.told()).toHaveLength(1);
		w.change("[assistant] まだ待つ");
		await w.look();
		await settle();
		expect(w.told()).toHaveLength(2);
	});

	it("after a restart, nothing is said twice: a member told is not told again until its transcript moved", async () => {
		const w = watched("BACKGROUND");
		w.run.service.observe();
		await w.look();
		await settle();
		expect(w.told()).toHaveLength(1);
		let activity = "[assistant] 待つ";
		const run = world({
			store: readBack(w.run),
			start: w.run.clock.now,
			summarize: () => Promise.resolve("BACKGROUND"),
			activity: () => activity,
			stopWaiting: () => Promise.resolve([]),
		});
		run.status(WORKER, "working");
		const told = () =>
			run.to.filter(
				(one) => one.agent === WORKER && one.text.includes("DevHub より"),
			);
		const look = async () => {
			run.later(WAIT_CHECK_MS);
			run.service.observe();
			await settle();
			await settle();
		};
		run.service.observe();
		await look();
		await look();
		expect(told()).toEqual([]);
		activity = "[assistant] まだ待つ";
		await look();
		expect(told()).toHaveLength(1);
	});

	it("a member in a blocking sleep or poll: its turn interrupted and its call stopped, then told", async () => {
		const w = watched("FOREGROUND");
		w.run.service.observe();
		await w.look();
		await settle();
		expect(w.stops).toEqual([{ agent: WORKER, turn: true }]);
		expect(w.told()).toHaveLength(1);
		expect(w.told()[0]!.text).toContain("FOREGROUND");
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

	it("never judges an idle member: an ended turn is the nag's, background tasks or not", async () => {
		const w = watched("BACKGROUND", { status: "idle" });
		w.run.service.observe();
		await w.look();
		await w.look();
		await settle();
		expect(w.asked).toEqual([]);
		expect(w.stops).toEqual([]);
		expect(w.told()).toEqual([]);
	});

	it("judges a turn only once it has run a whole interval: a new turn starts the count again", async () => {
		const w = watched("FOREGROUND");
		w.run.service.observe();
		w.run.later(WAIT_CHECK_MS - 60_000);
		// The turn ends and another begins: its interval starts now.
		w.run.status(WORKER, "idle");
		w.run.status(WORKER, "working");
		w.run.later(120_000);
		await settle();
		expect(w.asked).toEqual([]);
		await w.look();
		await settle();
		expect(w.asked).toHaveLength(1);
	});

	it("an escalation of its task does not exempt a waiting turn, a screening or DevHub's stalled alike", async () => {
		const w = watched("FOREGROUND");
		w.run.service.raise({
			origin: "member",
			kind: "blocked_by_mechanism",
			taskId: w.task.id,
			title: "トークンが要る",
			markdown: BODY,
			agentId: WORKER,
			screeningBy: WORKER,
		});
		w.run.service.observe();
		await w.look();
		await settle();
		expect(w.asked).toHaveLength(1);
		expect(w.stops).toEqual([{ agent: WORKER, turn: true }]);
		expect(w.told()).toHaveLength(1);
	});

	it("leaves a turn waiting on the person alone: a permission prompt, or its CLI's question", async () => {
		for (const field of ["permission", "question"] as const) {
			const w = watched("FOREGROUND");
			const agent = w.run.agents.find((one) => one.id === WORKER) as {
				permission?: unknown;
				question?: unknown;
			};
			agent[field] =
				field === "permission"
					? {
							request: "r1",
							what: "コマンド",
							choices: [
								{
									id: "allow",
									label: "Allow once",
									tone: "allow",
									takesText: false,
								},
							],
						}
					: {
							request: "q1",
							questions: [
								{
									id: "方式",
									header: "方式",
									text: "どちらで?",
									options: [],
									multiSelect: false,
									allowsOther: true,
								},
							],
						};
			w.run.service.observe();
			await w.look();
			await w.look();
			await settle();
			expect({ field, asked: w.asked }).toEqual({ field, asked: [] });
			expect(w.stops).toEqual([]);
		}
	});

	it("reads the turn again when the verdict comes back: one that ended meanwhile is not interrupted", async () => {
		let answer: (reply: string) => void = () => undefined;
		const w = watched(
			() =>
				new Promise<string>((resolve) => {
					answer = resolve;
				}),
		);
		w.run.service.observe();
		await w.look();
		expect(w.asked).toHaveLength(1);
		w.run.status(WORKER, "idle");
		answer("FOREGROUND");
		await settle();
		await settle();
		expect(w.stops).toEqual([]);
		expect(w.told()).toEqual([]);
		expect(
			w.run.service.taskWire(w.run.service.task(w.task.id)!).waitVerdict,
		).toBeUndefined();
	});

	it("looks at nobody while the mode is off", async () => {
		const w = watched("BACKGROUND", { mode: "off" });
		w.run.service.observe();
		await w.look();
		expect(w.asked).toEqual([]);
		expect(w.told()).toEqual([]);
	});
});

describe("a managed agent's permission prompt (docs/orchestrator.md, 「Prompts and alarms: rows of the ledger」)", () => {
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
		// What the board shows of it: a prompt, a row of the ledger.
		const raised = () =>
			run.service.board().filter((one) => one.kind === "permission");
		return { run, task, ask, raised, answers };
	};

	it("is one row on the board per prompt, with the CLI's choices; the loop skips the task meanwhile", async () => {
		const { run, task, ask, raised } = setup();
		ask(ASK);
		run.later(61_000);
		await settle();
		run.service.observe();
		expect(raised()).toHaveLength(1);
		expect(raised()[0]).toMatchObject({
			source: "prompt",
			taskId: task.id,
			agentId: WORKER,
			kind: "permission",
			subject: `permission agent=${WORKER} request=r1`,
			question: { options: ["Allow once", "Always allow", "Deny"] },
			recommendation: { option: "Deny" },
		});
		expect(run.service.escalations()).toEqual([]);
		expect(raised()[0]!.question.markdown).toContain("rm -rf build");
		expect(filed(run.service, task.id)).toBe("answer");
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

	it("is 回答待ち on the board even with words queued behind the prompt: the member waits on the person, it is not working (F21)", async () => {
		const { run, task, ask, raised } = setup();
		const agent = run.agents.find((one) => one.id === WORKER) as {
			sending?: boolean;
		};
		agent.sending = true;
		ask(ASK);
		expect(raised()).toHaveLength(1);
		expect(filed(run.service, task.id)).toBe("answer");
		expect(run.service.wire().answer.map((one) => one.id)).toContain(task.id);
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
		).resolves.toBeUndefined();
		expect(raised()).toEqual([]);
	});

	it("answering on the board allows or denies the CLI's pending request: off the board, and gone with the prompt", async () => {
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
		// Answered: off the board while the CLI still shows it.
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

	it("says so when the answer cannot be delivered, and keeps it on the board", async () => {
		const { run, ask, raised } = setup(() =>
			Promise.reject(new Error("the conversation is gone")),
		);
		ask(ASK);
		const id = raised()[0]!.id;
		await expect(
			run.service.answer(id, "Allow once", "Allow once"),
		).rejects.toThrow(/届けられなかった: .*the conversation is gone/u);
		expect(raised().map((one) => one.id)).toEqual([id]);
		// The agent gone: refused with why, and the next pass takes it off.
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

	it("goes when the prompt is answered elsewhere or withdrawn", async () => {
		const { ask, raised, answers } = setup();
		ask(ASK);
		expect(raised()).toHaveLength(1);
		// Answered in the conversation: the prompt is gone, the agent works on.
		ask(undefined, "working");
		expect(raised()).toEqual([]);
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
			run.service.board().filter((one) => one.kind === "permission"),
		).toEqual([]);
	});

	it("stands beside the task's report, withdrawing nothing, and keeps its number across a restart (not cleared before the sessions are read)", async () => {
		const { run, task, ask, raised } = setup();
		const report = run.service.raise({
			origin: "leader",
			kind: "proceed",
			recommendation: REC,
			taskId: task.id,
			title: "進めてよいか",
			markdown: BODY,
			agentId: WORKER,
		});
		ask(ASK);
		const id = raised()[0]!.id;
		expect(id).toBe(report.id + 1);
		expect(escalationState(run.service.escalation(report.id)!)).toBe("open");
		// Read back by a restart: the agent outlived DevHub, but its prompt
		// does not show before the open agents' sessions are read. The row
		// stands meanwhile, and under the same number once the prompt shows.
		let read = false;
		const again = world({
			store: readBack(run),
			start: run.clock.now,
			worker: { status: "waiting" },
			sessionsRead: () => read,
		});
		const permissions = () =>
			again.service
				.board()
				.filter((one) => one.kind === "permission")
				.map((one) => one.id);
		again.service.observe();
		expect(permissions()).toEqual([id]);
		read = true;
		const worker = again.agents.find((one) => one.id === WORKER) as {
			permission?: PermissionAsk;
		};
		worker.permission = ASK;
		again.service.observe();
		expect(permissions()).toEqual([id]);
		expect(again.service.nextEscalationId()).toBe(id + 1);
		// Read, and the prompt gone: so is its row.
		delete worker.permission;
		again.service.observe();
		expect(permissions()).toEqual([]);
		await settle();
	});
});

describe("completion: one evaluator, then the cleanup, always (docs/orchestrator.md, 「Completion」)", () => {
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
		const task = run.service.newTask({ title: "移行", issue: URL });
		run.service.bindTask(task.id, [WORKER]);
		run.service.observe();
		/** The member's `task done`: its `done` escalation. */
		const report = async () =>
			(
				await run.service.finishTask(task.id, {
					markdown: REVIEW_BODY,
					agentId: WORKER,
				})
			).escalation!;
		return { run, task, report, finished };
	};

	it("完了 on the done escalation closes it by rule: its agents stopped, its worktrees removed", async () => {
		const { run, task, report, finished } = setup("open");
		const asked = await report();
		await run.service.answer(asked.id, "完了", "完了");
		await tick();
		expect(finished).toEqual([{ id: task.id, agentIds: [WORKER] }]);
		expect(run.service.task(task.id)).toBeUndefined();
		expect(run.logs.join("\n")).toContain("worktree を削除した");
	});

	it("a worktree with work left stops the cleanup loudly, listing it: nothing closed, a DevHub bug on the task, not retried every pass", async () => {
		const { run, task, report, finished } = setup("closed", () =>
			Promise.reject(
				new Error(
					"タスクの worktree に残っている作業がある: /w/x にコミットしていない変更がある (a.ts)",
				),
			),
		);
		const asked = await report();
		await run.service.answer(asked.id, "完了", "完了");
		await tick();
		expect(run.service.task(task.id)?.done).toBeUndefined();
		// DevHub's alarm on the task: the task waits on the person.
		const [bug] = run.service
			.taskWire(run.service.task(task.id)!)
			.escalations.filter((one) => one.source === "alarm");
		expect(bug?.title).toContain("DevHub の不具合");
		expect(bug?.question.markdown).toContain(
			"コミットしていない変更がある (a.ts)",
		);
		expect(finished).toHaveLength(1);
		run.later(61_000);
		run.service.observe();
		await tick();
		expect(finished).toHaveLength(1);
		expect(run.service.task(task.id)).toBeDefined();
		// Answered, it is gone (a failure has no condition that stands).
		await run.service.answer(bug!.id, "worktree は自分で片付ける");
		expect(
			run.service
				.taskWire(run.service.task(task.id)!)
				.escalations.filter((one) => one.source === "alarm"),
		).toEqual([]);
	});

	it("直してほしい puts nothing away", async () => {
		const { run, task, report, finished } = setup("closed");
		await run.service.answer(
			(await report()).id,
			"直してほしい",
			"直してほしい",
		);
		expect(finished).toEqual([]);
		expect(run.service.task(task.id)).toBeDefined();
	});
});

describe("a member's question (docs/orchestrator.md, 「Prompts and alarms: rows of the ledger」)", () => {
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
		// On the board: its row, a prompt.
		const board = () =>
			run.service.board().filter((one) => one.kind === "member_question");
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
		expect(run.to.filter((one) => one.agent === WORKER)).toEqual([]);
		// Never a permission prompt.
		expect(
			run.service.board().filter((one) => one.kind === "permission"),
		).toEqual([]);
		expect(task.id).toBeGreaterThan(0);
	});

	it("is sent again once when the leader's turn ends without an answer (its one retry), then onto the board", () => {
		const { run, ask, lines, board } = setup();
		ask(ASK);
		expect(lines()).toHaveLength(1);
		run.status(ORCH, "working");
		run.status(ORCH, "idle");
		expect(lines()).toHaveLength(2);
		expect(board()).toEqual([]);
		run.status(ORCH, "working");
		run.status(ORCH, "idle");
		expect(lines()).toHaveLength(2);
		expect(board()).toHaveLength(1);
		expect(board()[0]).toMatchObject({
			source: "prompt",
			agentId: WORKER,
			question: { options: ["一括", "段階"] },
		});
		expect(board()[0]!.question.markdown).toContain(
			"2 回送ったが答えがなかった",
		);
	});

	it("counts its sends to the leader on its task: a restart of DevHub gives no third, it goes onto the board", () => {
		const { run, ask, lines } = setup();
		ask(ASK);
		expect(lines()).toHaveLength(1);
		run.status(ORCH, "working");
		run.status(ORCH, "idle");
		expect(lines()).toHaveLength(2);
		// DevHub restarts, the member still asking: the count is the task's.
		const again = world({
			store: run.store,
			worker: { status: "waiting", question: ASK },
		});
		again.later(61_000);
		expect(
			again.sent.filter((one) => one.includes("[member.question]")),
		).toEqual([]);
		expect(
			again.service.board().filter((one) => one.kind === "member_question"),
		).toHaveLength(1);
		expect(again.logs.join("\n")).toContain("forwarded to the board");
	});

	it("on the board, it stands while the question does: one number, which no pass, clock or restart changes", () => {
		const { run, ask, board } = setup();
		const listed = [...run.agents];
		run.agents.splice(
			0,
			run.agents.length,
			...listed.filter((one) => one.id !== ORCH),
		);
		ask(ASK);
		run.later(61_000);
		const ids = board().map((one) => one.id);
		expect(ids).toHaveLength(1);
		for (const _ of [1, 2, 3]) run.later(60 * 60_000);
		expect(board().map((one) => one.id)).toEqual(ids);
		const again = world({
			store: readBack(run),
			start: run.clock.now,
			worker: { status: "waiting", question: ASK },
		});
		again.agents.splice(
			0,
			again.agents.length,
			...again.agents.filter((one) => one.id !== ORCH),
		);
		again.later(61_000);
		expect(
			again.service
				.board()
				.filter((one) => one.kind === "member_question")
				.map((one) => one.id),
		).toEqual(ids);
	});

	it("restarted in the leader's turn on it: that turn is counted, one more goes, then the board", () => {
		const { run, ask, lines } = setup();
		ask(ASK);
		expect(lines()).toHaveLength(1);
		run.status(ORCH, "working");
		// DevHub restarts while the leader is in its turn on the question:
		// that turn went with the old DevHub, so its one retry goes.
		const again = world({
			store: run.store,
			worker: { status: "waiting", question: ASK },
		});
		const given = () =>
			again.logs.filter((one) => one.includes("given to the leader again"));
		expect(given()).toHaveLength(1);
		const board = () =>
			again.service.board().filter((one) => one.kind === "member_question");
		expect(board()).toEqual([]);
		// Its turn over unanswered: the board, never a third send.
		again.status(ORCH, "working");
		again.status(ORCH, "idle");
		again.later(61_000);
		expect(given()).toHaveLength(1);
		expect(
			again.sent.filter((one) => one.includes("[member.question]")),
		).toEqual([]);
		expect(board()).toHaveLength(1);
	});

	it("asked by a managed agent on no task, it is DevHub's alarm about the agent while it asks, said once", () => {
		const run = world({ managed: true });
		const agent = run.agents.find((one) => one.id === WORKER) as {
			question?: unknown;
		};
		agent.question = ASK;
		run.status(WORKER, "waiting");
		run.later(61_000);
		run.later(61_000);
		const said = run.logs.filter((one) => one.includes("question_untasked"));
		expect(said).toHaveLength(1);
		const alarms = () =>
			run.service
				.board()
				.filter(
					(one) => one.subject?.startsWith("question_untasked ") === true,
				);
		const [row] = alarms();
		expect(row).toMatchObject({ source: "alarm", agentId: WORKER });
		expect(row!.taskId).toBeUndefined();
		expect(run.sent.filter((one) => one.includes("[member.question]"))).toEqual(
			[],
		);
		// The same question: the same row. Gone with the question.
		run.later(61_000);
		expect(alarms()).toEqual([row]);
		delete agent.question;
		run.later(61_000);
		expect(alarms()).toEqual([]);
	});

	it("waits for a leader assigned and not listed yet (a restart, a new leader): none goes onto the board meanwhile", () => {
		const { run, ask, lines } = setup();
		ask(ASK);
		expect(lines()).toHaveLength(1);
		// DevHub restarts in its turn on it, the leader not up yet.
		const again = world({
			store: run.store,
			leaderUnlisted: true,
			worker: { status: "waiting", question: ASK },
		});
		again.later(61_000);
		again.later(61_000);
		const board = () =>
			again.service.board().filter((one) => one.kind === "member_question");
		expect(board()).toEqual([]);
		// Up: the question goes to it, the second time (its turn ended).
		again.agents.unshift({
			id: ORCH,
			name: "orchestrator",
			workspaceId: "w",
			workspaceLabel: "w",
			status: "idle",
			stopping: false,
			presentation: "gui",
		});
		again.later(1_000);
		const told = again.sent.filter((one) => one.includes("[member.question]"));
		expect(told).toHaveLength(1);
		expect(told[0]).toContain("2 回目");
		expect(board()).toEqual([]);
	});

	it("waits for a new leader assigned while it is not listed yet: not the board's", () => {
		const { run, ask, lines, board } = setup();
		run.service.assign("orch-new");
		ask(ASK);
		run.later(61_000);
		expect(lines()).toEqual([]);
		expect(board()).toEqual([]);
		run.agents.unshift({
			id: "orch-new",
			name: "orchestrator",
			workspaceId: "w",
			workspaceLabel: "w",
			status: "idle",
			stopping: false,
			presentation: "gui",
		});
		run.later(1_000);
		expect(lines()).toHaveLength(1);
		expect(board()).toEqual([]);
	});

	it("goes onto the board at once with no leader running to take it, saying so", () => {
		const { run, ask, lines, board } = setup();
		const listed = [...run.agents];
		run.agents.splice(
			0,
			run.agents.length,
			...listed.filter((one) => one.id !== ORCH),
		);
		ask(ASK);
		run.later(61_000);
		expect(lines()).toEqual([]);
		expect(board()).toHaveLength(1);
		expect(board()[0]!.question.markdown).toContain("リーダーが動いていない");
		expect(run.logs.join("\n")).toContain(
			"no leader running: forwarded to the board",
		);
	});

	it("goes to a leader turn about its task before anything else for the task: an event for the member waits for that turn", () => {
		const { run, task, ask, lines } = setup();
		ask(ASK);
		expect(lines()).toHaveLength(1);
		expect(lines()[0]).toContain("%1");
		tellMember(run, task.id, "comment", "c", "- コメントが付いた");
		run.later(61_000);
		const told = () =>
			run.to.filter(
				(one) => one.agent === WORKER && one.text.includes("コメントが付いた"),
			);
		// The leader's turn on the question is the task's leader work: the
		// event does not go into the member's open question meanwhile.
		expect(told()).toEqual([]);
		// Answered in the conversation, the leader's turn over: it goes.
		ask(undefined, "idle");
		run.status(ORCH, "working");
		run.status(ORCH, "idle");
		run.later(61_000);
		expect(told()).toHaveLength(1);
	});

	it("stays the router's until its turn on it ends: not while it idles before the turn; a router gone ends it, and the board has it", () => {
		const { run, ask, lines, board } = setup();
		const listed = [...run.agents];
		const router = (shown: boolean) => {
			run.agents.splice(
				0,
				run.agents.length,
				...listed.filter((one) => shown || one.id !== ORCH),
			);
		};
		ask(ASK);
		expect(lines()).toHaveLength(1);
		// Idle, its turn on the question not begun: still its own.
		run.later(1_000);
		run.later(1_000);
		expect(lines()).toHaveLength(1);
		// The router gone (stopped) during the turn: the turn is over, the
		// question undecided, and no leader runs to take it: the board's.
		router(false);
		run.later(1_000);
		expect(board()).toHaveLength(1);
		router(true);
		run.later(1_000);
		expect(lines()).toHaveLength(1);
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

	it.each(["no leader running", "the leader's turns ran out"])(
		"answered on the board while its CLI still shows it (%s): not raised again, not answered twice",
		async (how) => {
			const { run, ask, lines, board, answers } = setup();
			if (how === "no leader running") {
				const listed = [...run.agents];
				run.agents.splice(
					0,
					run.agents.length,
					...listed.filter((one) => one.id !== ORCH),
				);
				ask(ASK);
				run.later(61_000);
			} else {
				ask(ASK);
				for (const _ of [1, 2]) {
					run.status(ORCH, "working");
					run.status(ORCH, "idle");
				}
				run.later(61_000);
			}
			const [asked] = board();
			expect(asked).toBeDefined();
			const sent = lines().length;
			await run.service.answer(asked!.id, "段階", "段階");
			// The CLI has not taken the answer yet: its question still reads.
			run.later(61_000);
			run.later(61_000);
			expect(board()).toEqual([]);
			expect(lines()).toHaveLength(sent);
			expect(answers).toHaveLength(1);
			// Taken: gone, and its notice with it.
			ask(undefined, "working");
			run.later(1_000);
			expect(
				noticesOf(run, 1).filter((one) => one.kind === "question"),
			).toEqual([]);
		},
	);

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

	it("forwarded, keeps its number across a restart: not cleared before the sessions are read", () => {
		const { run, ask } = setup();
		ask(ASK);
		const forwarded = run.service.forwardQuestion(WORKER, "q1", undefined);
		let read = false;
		const again = world({
			store: readBack(run),
			start: run.clock.now,
			worker: { status: "waiting" },
			sessionsRead: () => read,
		});
		const questions = () =>
			again.service
				.board()
				.filter((one) => one.kind === "member_question")
				.map((one) => one.id);
		again.service.observe();
		expect(questions()).toEqual([forwarded.id]);
		read = true;
		const worker = again.agents.find((one) => one.id === WORKER) as {
			question?: QuestionAsk;
		};
		worker.question = ASK;
		again.service.observe();
		expect(questions()).toEqual([forwarded.id]);
		expect(again.service.nextEscalationId()).toBe(forwarded.id + 1);
		// Read, and the question gone: so is its row.
		delete worker.question;
		again.service.observe();
		expect(questions()).toEqual([]);
	});

	it("on the board, gone when the question goes elsewhere", () => {
		const { run, ask, board } = setup();
		ask(ASK);
		run.service.forwardQuestion(WORKER, "q1", undefined);
		expect(board()).toHaveLength(1);
		ask(undefined, "idle");
		expect(board()).toEqual([]);
	});
});

describe("the loop (docs/orchestrator.md, 「The loop」)", () => {
	const settle = () => new Promise((resolve) => setImmediate(resolve));
	const nags = (run: ReturnType<typeof world>) =>
		run.to.filter(
			(one) => one.agent === WORKER && one.text.includes("止まったままで"),
		);
	const asks = (run: ReturnType<typeof world>, id: number) =>
		run.sent.filter((one) => one.startsWith(`[task.notice] %${String(id)}`));

	// DevHub's alarms (`devhub_bug` rows) of `kind`.
	const routerBugs = (run: ReturnType<typeof world>, kind: string) =>
		run.service
			.board()
			.filter(
				(one) =>
					one.source === "alarm" &&
					one.subject?.startsWith(`devhub_bug ${kind} `) === true,
			);

	it("leaves no router turn open for good: one never seen at work is a DevHub bug on its task", () => {
		const run = world();
		const task = run.service.newTask({ title: "誰もいない" });
		run.service.observe();
		expect(asks(run, task.id)).toHaveLength(1);
		// The router stays listed and idle: it never takes the turn up.
		for (let minute = 0; minute < 6; minute += 1) run.later(61_000);
		const [bug] = routerBugs(run, "router_turn_unseen");
		expect(bug).toMatchObject({ origin: "devhub", taskId: task.id });
		expect(bug!.question.markdown).toContain(`%${String(task.id)}`);
		expect(run.logs.join("\n")).toContain("router_turn_unseen");
	});

	it("counts the router at work on its turn only once its words were taken", async () => {
		const takes: ((sent: boolean) => void)[] = [];
		const run = world({
			taken: (agent) =>
				agent === ORCH
					? new Promise<boolean>((done) => takes.push(done))
					: undefined,
		});
		// The person's own turn with the router runs.
		run.status(ORCH, "working");
		const task = run.service.newTask({ title: "誰もいない" });
		run.service.observe();
		expect(asks(run, task.id)).toHaveLength(1);
		// The person's turn ends; the leader's words are still queued.
		run.status(ORCH, "idle");
		expect(run.service.taskStates().get(task.id)?.kind).toBe("checking");
		run.later(61_000);
		expect(asks(run, task.id)).toHaveLength(1);
		// Taken: at work on them, then done — the notice's one retry.
		for (const take of takes.splice(0)) take(true);
		await tick();
		run.status(ORCH, "working");
		run.status(ORCH, "idle");
		expect(asks(run, task.id)).toHaveLength(2);
		expect(routerBugs(run, "router_turn_unseen")).toEqual([]);
	});

	it("says at once when the router's words were never taken: a DevHub bug, the turn closed", async () => {
		const run = world({
			taken: (agent) => (agent === ORCH ? Promise.resolve(false) : undefined),
		});
		const task = run.service.newTask({ title: "誰もいない" });
		run.service.observe();
		expect(asks(run, task.id)).toHaveLength(1);
		await tick();
		// The leader's start (no task) is DevHub's alarm of its own.
		const bug = routerBugs(run, "router_turn_lost").find(
			(one) => one.taskId === task.id,
		);
		expect(bug).toMatchObject({ origin: "devhub", taskId: task.id });
		expect(run.logs.join("\n")).toContain("router_turn_lost");
	});

	it.each(["seen gone first", "words dropped first"])(
		"says no DevHub bug when the person stops the router with words of it not taken (%s): one log, the turn closed",
		async (order) => {
			const takes: ((taken: boolean) => void)[] = [];
			const run = world({
				taken: (agent) =>
					agent === ORCH
						? new Promise<boolean>((resolve) => {
								takes.push(resolve);
							})
						: undefined,
			});
			const a = run.service.newTask({ title: "A" });
			const b = run.service.newTask({ title: "B" });
			run.service.observe();
			expect(asks(run, a.id)).toHaveLength(1);
			expect(asks(run, b.id)).toHaveLength(1);
			expect(takes.length).toBeGreaterThanOrEqual(2);
			const at = run.agents.findIndex((one) => one.id === ORCH);
			const [router] = run.agents.splice(at, 1);
			if (order === "seen gone first") run.later(1_000);
			for (const take of takes.splice(0)) take(false);
			await tick();
			run.later(1_000);
			await tick();
			expect(routerBugs(run, "router_turn_lost")).toEqual([]);
			expect(
				run.service.escalations().filter((one) => one.kind === "devhub_bug"),
			).toEqual([]);
			expect(run.logs.join("\n")).toContain("its router is gone");
			run.agents.splice(at, 0, router!);
		},
	);

	it("sends the person's instruction to the member even while it works, and in off", async () => {
		const run = world();
		const task = run.service.newTask({ title: "移行" });
		run.service.bindTask(task.id, [WORKER]);
		run.status(WORKER, "working");
		run.service.instruct(task.id, "先に README を直して");
		const told = () =>
			run.to.filter(
				(one) =>
					one.agent === WORKER && one.text.includes("先に README を直して"),
			);
		expect(told()).toHaveLength(1);
		expect(told()[0]!.text).toContain("へのマスターの指示");
		await settle();
		expect(run.service.task(task.id)?.instruction).toBeUndefined();
		// Off: still the person's words go, and nothing else.
		run.service.setMode("off");
		run.status(WORKER, "idle");
		run.service.instruct(task.id, "やっぱり止めて");
		expect(
			run.to.filter(
				(one) => one.agent === WORKER && one.text.includes("やっぱり止めて"),
			),
		).toHaveLength(1);
		expect(nags(run)).toEqual([]);
	});

	it("an instruction starts past the limit, and counts only once taken: nothing added to the header's queue, and a nag decided before it is dropped (R5)", async () => {
		let take: ((ok: boolean) => void) | undefined;
		const run = world({
			maxRunning: 1,
			taken: (agent) =>
				agent === WORKER
					? new Promise<boolean>((resolve) => {
							take = resolve;
						})
					: undefined,
		});
		const busy = run.service.newTask({ title: "動いている" });
		run.service.bindTask(busy.id, [OTHER]);
		run.status(OTHER, "working");
		const task = run.service.newTask({ title: "移行" });
		run.service.bindTask(task.id, [WORKER]);
		run.service.observe();
		await settle();
		const header = () => run.service.wire().plan.run;
		const before = header();
		run.service.instruct(task.id, "先に README を直して");
		// The limit is full (the other task works); the instruction goes all
		// the same, and adds nothing to the header's queue.
		expect(
			run.to.filter(
				(one) => one.agent === WORKER && one.text.includes("README"),
			),
		).toHaveLength(1);
		expect(header()?.accepted).toEqual(before?.accepted);
		// Taken: the task counts, and the nag decided before it (waiting
		// behind the limit) is dropped: its member is not nagged before its
		// turn on the instruction is seen.
		take?.(true);
		await settle();
		run.service.observe();
		await settle();
		expect(run.service.task(task.id)?.instruction).toBeUndefined();
		expect(nags(run)).toEqual([]);
	});

	it("never sends the same words twice while they are on their way: an instruction not taken yet is not sent again by a pass, nor nagged", async () => {
		let take: ((ok: boolean) => void) | undefined;
		const run = world({
			taken: (agent) =>
				agent === WORKER
					? new Promise<boolean>((resolve) => {
							take = resolve;
						})
					: undefined,
		});
		const task = run.service.newTask({ title: "移行" });
		run.service.bindTask(task.id, [WORKER]);
		run.service.instruct(task.id, "メモを残して");
		const told = () =>
			run.to.filter(
				(one) => one.agent === WORKER && one.text.includes("メモを残して"),
			);
		expect(told()).toHaveLength(1);
		for (let pass = 0; pass < 3; pass++) {
			run.later(60_000);
			run.service.observe();
			await settle();
		}
		expect(told()).toHaveLength(1);
		expect(nags(run)).toEqual([]);
		take?.(true);
		await settle();
		run.service.observe();
		await settle();
		expect(told()).toHaveLength(1);
		expect(run.service.task(task.id)?.instruction).toBeUndefined();
	});

	it("keeps an instruction that was not taken, and sends it again on the next pass", async () => {
		const run = world();
		const task = run.service.newTask({ title: "移行" });
		run.service.bindTask(task.id, [WORKER]);
		run.status(WORKER, "working");
		run.service.setDirectTalk(WORKER, true);
		run.service.instruct(task.id, "メモを残して");
		// The person talks with the member: DevHub's words wait, never dropped.
		expect(
			run.to.filter(
				(one) => one.agent === WORKER && one.text.includes("メモを残して"),
			),
		).toEqual([]);
		expect(run.service.task(task.id)?.instruction).toHaveLength(1);
		run.service.setDirectTalk(WORKER, false);
		run.service.observe();
		expect(
			run.to.filter(
				(one) => one.agent === WORKER && one.text.includes("メモを残して"),
			),
		).toHaveLength(1);
	});

	it("a gate exempts only from nagging: the gated task's events still go to its member, saying first that it is not its turn yet", async () => {
		const PR = "https://github.com/acme/app/pull/42";
		const OTHER = "https://github.com/acme/app/pull/77";
		const run = world({ gateRule: false, items: [] });
		const task = withPulls(
			run,
			run.service.newTask({ title: "API整理", issue: ISSUE1 }),
			[PR],
		);
		run.service.newGate({
			conditions: [{ kind: "changed", item: OTHER }],
			by: { kind: "party", name: "human: review" },
			before: [taskRef(task.id)],
		});
		run.service.bindTask(task.id, [WORKER]);
		run.status(WORKER, "working");
		run.invariant.items = [
			issue({
				item: { repo: "acme/app", number: 1, title: "API整理", url: ISSUE1 },
			}),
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
					head: "abc1234",
				},
			},
		];
		run.status(WORKER, "idle");
		await settle();
		const ci = run.to.filter(
			(one) => one.agent === WORKER && one.text.includes("CI:"),
		);
		expect(ci).toHaveLength(1);
		expect(ci[0]!.text).toContain(`%${String(task.id)} はまだ番ではありません`);
		expect(ci[0]!.text).toContain("エスカレーションは要りません");
		expect(nags(run)).toEqual([]);
	});

	it("after a restart, nothing is said twice: an observation delivered to the member is not delivered again; more of it waits for it", async () => {
		const PR = "https://github.com/acme/app/pull/42";
		const pr = (unresolved: number): ItemFacts => ({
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
				head: "abc1234",
			},
		});
		const items = (unresolved: number): ItemFacts[] => [
			issue({
				item: { repo: "acme/app", number: 1, title: "API整理", url: ISSUE1 },
			}),
			pr(unresolved),
		];
		const run = world({ items: [] });
		const task = withPulls(
			run,
			run.service.newTask({ title: "API整理", issue: ISSUE1 }),
			[PR],
		);
		run.service.bindTask(task.id, [WORKER]);
		run.status(WORKER, "working");
		run.invariant.items = items(2);
		run.status(WORKER, "idle");
		await settle();
		const told = (one: ReturnType<typeof world>, words: string) =>
			one.to.filter((to) => to.agent === WORKER && to.text.includes(words));
		expect(told(run, "CI:")).toHaveLength(1);
		expect(forMemberOf(run, task.id).map((one) => one.given)).toEqual([1, 1]);
		// More unresolved threads than recorded, with no restart: news, said.
		const fresh = world({ items: [] });
		withPulls(
			fresh,
			fresh.service.newTask({ title: "API整理", issue: ISSUE1 }),
			[PR],
		);
		fresh.service.bindTask(task.id, [WORKER]);
		fresh.status(WORKER, "working");
		fresh.invariant.items = items(2);
		fresh.status(WORKER, "idle");
		await settle();
		expect(told(fresh, "未解決のスレッドが 2 件")).toHaveLength(1);
		fresh.status(WORKER, "working");
		fresh.invariant.items = items(3);
		fresh.status(WORKER, "idle");
		await settle();
		expect(told(fresh, "未解決のスレッドが 3 件")).toHaveLength(1);
		expect(told(fresh, "CI:")).toHaveLength(1);
		// DevHub restarts on the store as saved, the same facts read.
		const again = world({
			items: items(2),
			store: readBack(run),
			start: run.clock.now,
		});
		again.status(WORKER, "idle");
		for (let pass = 0; pass < 3; pass++) {
			again.later(61_000);
			await settle();
		}
		expect(told(again, "CI:")).toEqual([]);
		// More unresolved threads than recorded: news, waiting for the member.
		again.invariant.items = items(3);
		again.later(61_000);
		await settle();
		expect(
			forMemberOf(again, task.id).map((one) => [
				one.kind,
				one.count,
				one.given,
			]),
		).toEqual([
			["ci_failing", undefined, 1],
			["review_comments", 3, 0],
		]);
	});

	it("an escalation exempts only from nagging: the task's events still go to its member", async () => {
		const PR = "https://github.com/acme/app/pull/42";
		const run = world({ items: [] });
		const task = withPulls(
			run,
			run.service.newTask({ title: "API整理", issue: ISSUE1 }),
			[PR],
		);
		run.service.bindTask(task.id, [WORKER]);
		run.status(WORKER, "working");
		run.service.raise({
			origin: "leader",
			kind: "blocked_by_mechanism",
			recommendation: REC,
			taskId: task.id,
			title: "方式を決める",
			markdown: BODY,
		});
		expect(filed(run.service, task.id)).toBe("in_progress");
		run.invariant.items = [
			issue({
				item: { repo: "acme/app", number: 1, title: "API整理", url: ISSUE1 },
			}),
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
					head: "abc1234",
				},
			},
		];
		run.status(WORKER, "idle");
		await settle();
		const ci = run.to.filter(
			(one) => one.agent === WORKER && one.text.includes("CI:"),
		);
		expect(ci).toHaveLength(1);
		// Never nagged while the escalation is open.
		expect(nags(run)).toEqual([]);
		// Delivered: said once while it holds, not again on the next pass.
		expect(forMemberOf(run, task.id)[0]!.given).toBe(1);
		run.later(61_000);
		await settle();
		expect(
			run.to.filter((one) => one.agent === WORKER && one.text.includes("CI:")),
		).toHaveLength(1);
	});

	describe("a member by its presence (holderOf: read off the open agents alone)", () => {
		const worker = { ...followed(WORKER), name: "fix", session: "s1" };
		const toWorker = (run: ReturnType<typeof world>, words: string) =>
			run.to.filter((one) => one.agent === WORKER && one.text.includes(words));
		const listed = (run: ReturnType<typeof world>) =>
			run.agents.find((one) => one.id === WORKER) as { managed?: boolean };

		it("open but not followed (not managed): nothing typed, no member asked for, the words wait", () => {
			const run = world({ worker: { status: "idle", managed: false } });
			const task = run.service.newTask({ title: "管理外" });
			run.service.bindTask(task.id, [WORKER]);
			expect(run.service.instructMember(task.id, "続けて")).toBe("unfollowed");
			run.service.observe();
			expect(toWorker(run, "続けて")).toEqual([]);
			expect(run.service.task(task.id)?.instruction).toHaveLength(1);
			expect(asks(run, task.id).join("\n")).not.toContain("start_member");
			// It stands still and says so: the board row and task show.
			expect(run.service.taskStates().get(task.id)).toEqual({
				kind: "waiting",
				why: { kind: "unfollowed", agent: WORKER },
			});
			expect(
				run.service.wire().waiting.find((one) => one.id === task.id),
			).toMatchObject({
				state: "waiting",
				waitingWhy: "追跡外のエージェント",
			});
		});

		it("is reached again once followed: the words that waited go, once", async () => {
			const run = world({ worker: { status: "idle", managed: false } });
			const task = run.service.newTask({ title: "戻った" });
			run.service.bindTask(task.id, [WORKER]);
			expect(run.service.instructMember(task.id, "続けて")).toBe("unfollowed");
			expect(toWorker(run, "続けて")).toEqual([]);
			listed(run).managed = true;
			run.service.observe();
			await tick();
			run.service.observe();
			await tick();
			expect(toWorker(run, "続けて")).toHaveLength(1);
			expect(run.service.task(task.id)?.instruction).toBeUndefined();
			expect(run.service.taskStates().get(task.id)).not.toMatchObject({
				why: { kind: "unfollowed" },
			});
			// Passes after it: still once.
			for (let i = 0; i < 3; i += 1) {
				run.later(61_000);
				run.service.observe();
				await tick();
			}
			expect(toWorker(run, "続けて")).toHaveLength(1);
		});

		it("in off, reads off, and nothing goes to the leader of it: the mode comes before it", () => {
			const run = world({
				worker: { status: "idle", managed: false },
				mode: "off",
			});
			const task = run.service.newTask({ title: "管理外でオフ" });
			run.service.bindTask(task.id, [WORKER]);
			run.service.observe();
			expect(run.service.taskStates().get(task.id)).toEqual({
				kind: "waiting",
				why: { kind: "off" },
			});
			expect(
				run.service.wire().waiting.find((one) => one.id === task.id),
			).toMatchObject({ state: "waiting", waitingWhy: "オフ" });
			expect(asks(run, task.id)).toEqual([]);
		});

		it("is given its task's events once followed again: once, not on later passes", async () => {
			const run = world({ worker: { status: "idle", managed: false } });
			const task = run.service.newTask({ title: "API整理", issue: ISSUE1 });
			run.service.bindTask(task.id, [WORKER]);
			run.invariant.items = [
				issue({
					item: { repo: "acme/app", number: 1, title: "API整理", url: ISSUE1 },
					comments: { count: 0 },
				}),
			];
			run.later(1_000);
			run.invariant.items = [
				issue({
					item: { repo: "acme/app", number: 1, title: "API整理", url: ISSUE1 },
					comments: {
						count: 1,
						last: { author: "carol", excerpt: "見てください", devhub: false },
					},
				}),
			];
			run.later(1_000);
			await tick();
			expect(toWorker(run, "見てください")).toEqual([]);
			listed(run).managed = true;
			for (let i = 0; i < 4; i += 1) {
				run.later(61_000);
				run.service.observe();
				await tick();
			}
			expect(toWorker(run, "見てください")).toHaveLength(1);
		});

		it("closed (its agent not open): the leader is asked for a member", () => {
			const run = world();
			const task = run.service.newTask({ title: "閉じた" });
			run.service.bindTask(task.id, [WORKER]);
			// Closed, with no session to resume.
			run.agents.splice(
				run.agents.findIndex((one) => one.id === WORKER),
				1,
			);
			run.service.observe();
			expect(asks(run, task.id).join("\n")).toContain("start_member");
		});

		it("is the same reading for a terminal: one open holds its task from the first pass, and takes nothing", () => {
			const first = world({ worker: { status: "idle", presentation: "tui" } });
			const task = first.service.newTask({ title: "端末" });
			first.store.bind(task.id, [{ agentId: WORKER, name: "agent w" }], 0);
			const run = world({
				worker: { status: "idle", presentation: "tui" },
				store: TaskStore.inMemory(first.store.file),
			});
			expect(() => run.service.instructMember(task.id, "続けて")).toThrow(
				/^%\d+ のメンバーへの言葉は届けられない/u,
			);
			expect(run.service.taskStates().get(task.id)).toMatchObject({
				kind: "waiting",
				why: { kind: "unreadable", agent: WORKER },
			});
		});

		it("is not changed by an observe, nor by a restart through the JSON store: a followed member takes the words from the first pass, once", async () => {
			const first = world();
			const task = first.service.newTask({ title: "再起動" });
			first.service.bindTask(task.id, [WORKER]);
			observeAll(first.service, [worker]);
			const holder = () => first.service.taskHeldBy(WORKER);
			const before = holder();
			observeAll(first.service, [worker]);
			first.service.observeWork([], new Set([WORKER]));
			expect(holder()).toEqual(before);
			// DevHub again, on the store read back: no observe yet.
			const run = world({
				store: TaskStore.inMemory(
					tasksFromJson(JSON.parse(JSON.stringify(first.store.file))),
				),
			});
			expect(run.service.taskHeldBy(WORKER)).toEqual(before);
			expect(run.service.instructMember(task.id, "続けて")).toBe("live");
			run.service.observe();
			await tick();
			run.service.observe();
			await tick();
			expect(toWorker(run, "続けて")).toHaveLength(1);
			expect(asks(run, task.id).join("\n")).not.toContain("start_member");
		});

		it("closed before the open agents' sessions are read (a launch): nothing resumed, no member asked for, until they are", () => {
			let read = false;
			const first = world();
			const task = first.service.newTask({ title: "起動直後" });
			first.service.bindTask(task.id, [WORKER]);
			observeAll(first.service, [worker]);
			const run = world({
				store: TaskStore.inMemory(first.store.file),
				leaderUnlisted: false,
				sessionsRead: () => read,
			});
			run.agents.splice(
				run.agents.findIndex((one) => one.id === WORKER),
				1,
			);
			expect(run.service.instructMember(task.id, "続けて")).toBe("unread");
			run.service.observe();
			expect(asks(run, task.id).join("\n")).not.toContain("start_member");
			read = true;
			expect(run.service.instructMember(task.id, "もう一度")).toBe("resumable");
		});
	});

	it("asks the leader for a member, never while its turn runs; its one retry, then a devhub_bug on the board", async () => {
		const run = world();
		const task = run.service.newTask({ title: "誰もいない" });
		run.service.observe();
		expect(asks(run, task.id)).toHaveLength(1);
		expect(asks(run, task.id)[0]).toContain("start_member");
		expect(noticesOf(run, task.id)).toMatchObject([
			{ kind: "start_member", given: 1 },
		]);
		expect(run.service.taskStates().get(task.id)?.kind).toBe("checking");
		// The leader's turn on it runs: not asked again, nothing raised.
		run.status(ORCH, "working");
		run.later(61_000);
		expect(asks(run, task.id)).toHaveLength(1);
		// The notice itself, turned to the person (DevHub's alarm).
		const bugs = () =>
			run.service
				.board()
				.filter(
					(one) =>
						one.source === "alarm" &&
						one.subject?.startsWith("start_member ") === true,
				);
		// Its turn ends with no member started: its one retry.
		run.status(ORCH, "idle");
		expect(asks(run, task.id)).toHaveLength(2);
		expect(bugs()).toEqual([]);
		// That turn ends too, the condition still holding: DevHub's, on the
		// board, and no third turn.
		run.status(ORCH, "working");
		run.status(ORCH, "idle");
		expect(asks(run, task.id)).toHaveLength(2);
		expect(bugs()).toHaveLength(1);
		expect(bugs()[0]).toMatchObject({ origin: "devhub", taskId: task.id });
		// Its task waits on the person.
		expect(run.service.wire().answer.map((one) => one.id)).toContain(task.id);
		// A member bound: the condition is gone, never asked again, and
		// off the board.
		run.service.bindTask(task.id, [WORKER]);
		run.status(WORKER, "working");
		run.status(ORCH, "working");
		run.status(ORCH, "idle");
		expect(asks(run, task.id)).toHaveLength(2);
		expect(noticesOf(run, task.id)).toEqual([]);
		expect(bugs()).toEqual([]);
	});

	it("says a start waiting on the person's trust answer on its task, with the folder", () => {
		let waiting: { task?: number; folder: string }[] = [];
		const run = world({ startsAwaitingTrust: () => waiting });
		const task = run.service.newTask({ title: "掃除" });
		const other = run.service.newTask({ title: "別" });
		const wire = (id: number) => run.service.taskWire(run.service.task(id)!);
		expect(wire(task.id).trustWait).toBeUndefined();
		waiting = [{ task: task.id, folder: "/w/alpha" }, { folder: "/w/beta" }];
		expect(wire(task.id).trustWait).toBe("/w/alpha");
		expect(wire(other.id).trustWait).toBeUndefined();
		waiting = [];
		expect(wire(task.id).trustWait).toBeUndefined();
	});

	it("never asks for a member again while a start of it is on its way (the sim's F2: a second member for one task)", async () => {
		let finish: ((reply: string) => void) | undefined;
		const run = world({
			runStart: () =>
				new Promise<string>((resolve) => {
					finish = resolve;
				}),
		});
		const task = run.service.newTask({ title: "誰もいない" });
		run.service.observe();
		expect(asks(run, task.id)).toHaveLength(1);
		// The leader's turn starts one; the start waits (the trust sheet,
		// a slot): its turn ends before the agent is there.
		run.status(ORCH, "working");
		run.service.runBackground(task.id, {
			verb: "agent-new",
			command: { verb: "agent-new" },
		});
		run.status(ORCH, "idle");
		run.later(61_000);
		expect(asks(run, task.id)).toHaveLength(1);
		expect(noticesOf(run, task.id)).toEqual([]);
		// A second start while it is on its way is refused.
		expect(() =>
			run.service.runBackground(task.id, {
				verb: "agent-new",
				command: { verb: "agent-new" },
			}),
		).toThrow(/already has a start in flight/u);
		// It came up and is bound: still no ask.
		run.service.bindTask(task.id, [WORKER]);
		finish!("started");
		await settle();
		run.status(WORKER, "working");
		expect(asks(run, task.id)).toHaveLength(1);
	});

	it("nags once, then gives stalled to a leader turn instead of a second nag", async () => {
		const run = world();
		const task = run.service.newTask({ title: "止まる" });
		run.service.bindTask(task.id, [WORKER]);
		run.status(WORKER, "working");
		run.status(WORKER, "idle");
		expect(nags(run)).toHaveLength(1);
		await settle();
		expect(run.service.task(task.id)?.nag).toMatchObject({ count: 1 });
		// Its turn on the nag ends, nothing changed.
		run.status(WORKER, "working");
		run.status(WORKER, "idle");
		expect(nags(run)).toHaveLength(1);
		// A notice, not an escalation: nothing on the board, a leader turn.
		expect(noticesOf(run, task.id)).toMatchObject([
			{ kind: "stalled", given: 1 },
		]);
		expect(run.service.escalations()).toEqual([]);
		expect(asks(run, task.id)).toHaveLength(1);
		expect(asks(run, task.id)[0]).toContain("stalled");
		expect(run.service.taskStates().get(task.id)?.kind).toBe("checking");
		// While the leader's turn runs: no more nags.
		run.status(ORCH, "working");
		run.later(61_000);
		expect(nags(run)).toHaveLength(1);
		// Its turn ends unsettled: its one retry, still no nag.
		run.status(ORCH, "idle");
		expect(asks(run, task.id)).toHaveLength(2);
		expect(nags(run)).toHaveLength(1);
		// The leader sets the member going: the condition is gone, nothing
		// raised.
		run.status(ORCH, "working");
		run.status(WORKER, "working");
		run.status(ORCH, "idle");
		expect(noticesOf(run, task.id)).toEqual([]);
		expect(run.service.escalations()).toEqual([]);
		expect(asks(run, task.id)).toHaveLength(2);
	});

	describe("a notice turned to the person stands under one number: its own row on the board is not the member escalating", () => {
		/** The task's turned rows on the board, as the person sees them. */
		const turned = (run: ReturnType<typeof world>, kind: string) =>
			run.service
				.board()
				.filter(
					(one) =>
						one.source === "alarm" &&
						one.subject?.startsWith(`${kind} `) === true,
				);
		/** N more passes, the leader idle: nothing new for anyone. */
		const passes = (
			run: ReturnType<typeof world>,
			task: number,
			kind: string,
		) => {
			const [row] = turned(run, kind);
			expect(row, kind).toBeDefined();
			const next = run.service.nextEscalationId();
			const turns = asks(run, task).length;
			for (let i = 0; i < 8; i += 1) {
				run.later(61_000);
				run.service.observe();
				expect(
					turned(run, kind).map((one) => one.id),
					`pass ${String(i)}`,
				).toEqual([row!.id]);
			}
			expect(run.service.nextEscalationId()).toBe(next);
			expect(asks(run, task)).toHaveLength(turns);
			expect(noticesOf(run, task)).toMatchObject([{ kind, board: row!.id }]);
		};

		it("stalled", async () => {
			const run = world();
			const task = run.service.newTask({ title: "止まる" });
			run.service.bindTask(task.id, [WORKER]);
			run.status(WORKER, "working");
			run.status(WORKER, "idle");
			await settle();
			run.status(WORKER, "working");
			run.status(WORKER, "idle");
			for (let i = 0; i < 2; i += 1) {
				run.status(ORCH, "working");
				run.status(ORCH, "idle");
			}
			expect(asks(run, task.id)).toHaveLength(2);
			passes(run, task.id, "stalled");
			expect(nags(run)).toHaveLength(1);
		});

		it("answered in words: the words to the leader once, the row off the board; the loop starts again from the nag", async () => {
			const run = world();
			const task = run.service.newTask({ title: "止まる" });
			run.service.bindTask(task.id, [WORKER]);
			run.status(WORKER, "working");
			run.status(WORKER, "idle");
			await settle();
			run.status(WORKER, "working");
			run.status(WORKER, "idle");
			for (let i = 0; i < 2; i += 1) {
				run.status(ORCH, "working");
				run.status(ORCH, "idle");
			}
			const [row] = turned(run, "stalled");
			const sent = run.sent.length;
			await run.service.answer(row!.id, "メンバーにもう一度やらせて");
			const said = () =>
				run.sent
					.slice(sent)
					.filter((one) => one.includes("メンバーにもう一度やらせて"));
			expect(said()).toHaveLength(1);
			expect(noticesOf(run, task.id)).toMatchObject([
				{ kind: "stalled", board: row!.id, answered: expect.any(Number) },
			]);
			expect(turned(run, "stalled")).toEqual([]);
			// The leader's turn on the words ends; the member is nagged again
			// (the task moved: the person's answer), nothing turned anew.
			run.status(ORCH, "working");
			run.status(ORCH, "idle");
			const next = run.service.nextEscalationId();
			for (let i = 0; i < 4; i += 1) {
				run.later(61_000);
				run.service.observe();
			}
			expect(said()).toHaveLength(1);
			expect(nags(run)).toHaveLength(2);
			expect(run.service.board()).toEqual([]);
			expect(run.service.nextEscalationId()).toBe(next);
		});

		it("start_member, nothing to deliver", () => {
			const run = world();
			const task = run.service.newTask({ title: "誰もいない" });
			run.service.observe();
			for (let i = 0; i < 2; i += 1) {
				run.status(ORCH, "working");
				run.status(ORCH, "idle");
			}
			expect(asks(run, task.id)).toHaveLength(2);
			passes(run, task.id, "start_member");
		});
	});

	it("no stalled before the member's turn on the nag, however the rounds around the send read it (F10)", async () => {
		// The agents' round as it runs a send: the nag queued (`sending`),
		// then sent — taken while the model still says it is queued — and
		// reported, each step a projection, the clock moving as the rounds
		// do (300 ms). `after` is what the round that sent reports: the
		// status it read before the send (before `statusAfterSend`), or the
		// one it reports now. The sim's F10: stalled 0.3 s after the nag.
		for (const after of ["idle", "working"]) {
			let take: ((took: boolean) => void) | undefined;
			const run = world({
				taken: (agent) =>
					agent === WORKER
						? new Promise<boolean>((resolve) => {
								take = resolve;
							})
						: undefined,
			});
			const worker = run.agents.find((one) => one.id === WORKER)!;
			const round = (status: string, sending: boolean) => {
				run.setStatus(WORKER, status);
				(worker as { sending?: boolean }).sending = sending;
				run.clock.now += 300;
				run.service.observe();
			};
			const task = run.service.newTask({ title: "止まる" });
			run.service.bindTask(task.id, [WORKER]);
			run.status(WORKER, "working");
			run.status(WORKER, "idle");
			expect(nags(run)).toHaveLength(1);
			// Queued: the next round sends it.
			round("idle", true);
			take!(true);
			await settle();
			round(after, false);
			await settle();
			// Its words queued were the nag itself, not a turn on it.
			expect(asks(run, task.id)).toEqual([]);
			// The member at it.
			round("working", false);
			await settle();
			expect(noticesOf(run, task.id)).toEqual([]);
			expect(asks(run, task.id)).toEqual([]);
			// Its turn on the nag ends with nothing changed: stalled now.
			round("idle", false);
			await settle();
			expect(noticesOf(run, task.id)).toMatchObject([{ kind: "stalled" }]);
		}
	});

	it("nags again, not stalled, when the task moved since the nag", async () => {
		const run = world();
		const task = run.service.newTask({ title: "進む" });
		run.service.bindTask(task.id, [WORKER]);
		run.status(WORKER, "idle");
		expect(nags(run)).toHaveLength(1);
		await settle();
		// Its substance changed: a new condition, a new first nag.
		run.service.editTask(task.id, { title: "進む (範囲を変えた)" });
		run.status(WORKER, "working");
		run.status(WORKER, "idle");
		expect(nags(run)).toHaveLength(2);
		expect(noticesOf(run, task.id)).toEqual([]);
	});

	it("a restart resets the nag: the first idle after it is a nag, not stalled (F8)", async () => {
		const dir = mkdtempSync(join(tmpdir(), "nag-"));
		const first = world({ store: TaskStore.load(dir).store });
		const task = first.service.newTask({ title: "止まる" });
		first.service.bindTask(task.id, [WORKER]);
		first.status(WORKER, "working");
		first.status(WORKER, "idle");
		await settle();
		expect(first.service.task(task.id)?.nag).toMatchObject({ count: 1 });
		first.store.flush();
		const second = world({ store: TaskStore.load(dir).store });
		expect(second.service.task(task.id)?.nag).toBeUndefined();
		// The first save after the restart observes the member.
		observeAll(second.service, [followed(WORKER)]);
		second.status(WORKER, "working");
		second.status(WORKER, "idle");
		expect(nags(second)).toHaveLength(1);
		expect(noticesOf(second, task.id)).toEqual([]);
	});

	it("a commit the member made counts as the task moving: nagged again, not stalled", async () => {
		let head = "a".repeat(40);
		const run = world({
			branchHeads: (_task, names) =>
				Promise.resolve(Object.fromEntries(names.map((name) => [name, head]))),
		});
		const task = run.service.newTask({ title: "コミットする" });
		run.service.bindTask(task.id, [WORKER]);
		run.status(WORKER, "working");
		run.status(WORKER, "idle");
		await settle();
		await settle();
		expect(nags(run)).toHaveLength(1);
		// Its turn on the nag commits.
		head = "b".repeat(40);
		run.status(WORKER, "working");
		run.status(WORKER, "idle");
		await settle();
		await settle();
		expect(nags(run)).toHaveLength(2);
		expect(noticesOf(run, task.id)).toEqual([]);
		// The next turn commits nothing: the notice stalled.
		run.status(WORKER, "working");
		run.status(WORKER, "idle");
		await settle();
		await settle();
		expect(noticesOf(run, task.id)).toMatchObject([{ kind: "stalled" }]);
	});

	it("a nag waiting for a slot is dropped when events wait for the member: the events go, never the nag (F15)", async () => {
		const run = world({ maxRunning: 1 });
		const busy = run.service.newTask({ title: "動いている" });
		run.service.bindTask(busy.id, [OTHER]);
		run.status(OTHER, "working");
		const task = run.service.newTask({ title: "止まる" });
		run.service.bindTask(task.id, [WORKER]);
		run.service.observe();
		await settle();
		expect(nags(run)).toEqual([]);
		// Review comments arrive while the nag waits behind the limit.
		tellMember(
			run,
			task.id,
			"workflow_check",
			"x",
			"- レビューコメントがあります",
		);
		run.status(OTHER, "idle");
		await settle();
		run.later(1_000);
		await settle();
		expect(nags(run)).toEqual([]);
		expect(
			run.to.filter(
				(one) => one.agent === WORKER && one.text.includes("レビューコメント"),
			),
		).toHaveLength(1);
		expect(
			run.logs.some(
				(line) => line.includes("nag to") && line.includes("events wait"),
			),
		).toBe(true);
	});

	it("reads the same whether the members' slots are free or full: a start accepted is 処理中, and starts once a slot frees", async () => {
		const states = async (limit: number) => {
			const started: number[] = [];
			const run = world({
				maxRunning: limit,
				runStart: (id) => {
					started.push(id);
					return Promise.resolve("started");
				},
			});
			const busy = run.service.newTask({ title: "動いている" });
			run.service.bindTask(busy.id, [OTHER]);
			run.status(OTHER, "working");
			const task = run.service.newTask({ title: "次" });
			run.service.runBackground(task.id, {
				verb: "agent-new",
				command: { verb: "agent-new", task: task.id },
			});
			const seen = run.service.taskWire(run.service.task(task.id)!);
			await settle();
			const before = [...started];
			closeInStore(run, busy.id, "済み");
			run.service.observe();
			await settle();
			return {
				state: seen.state,
				place: seen.plan.place,
				before,
				after: started,
			};
		};
		const free = await states(5);
		const full = await states(1);
		expect(full.state).toBe(free.state);
		expect(full.place).toEqual(free.place);
		expect(free.state).toBe("processing");
		// Only when differs: at once with a slot free, once one frees.
		expect(free.before).toEqual([2]);
		expect(full.before).toEqual([]);
		expect(full.after).toEqual([2]);
	});

	it("gives the person's answer to a leader turn, not the member, even while the member works", async () => {
		const run = world();
		const task = run.service.newTask({ title: "移行" });
		run.service.bindTask(task.id, [WORKER]);
		const one = run.service.raise({
			origin: "leader",
			kind: "proceed",
			recommendation: REC,
			taskId: task.id,
			title: "いつ出すか",
			markdown: BODY,
			agentId: WORKER,
		});
		run.status(WORKER, "working");
		await run.service.answer(one.id, "別のプロファイルでやり直して");
		expect(
			run.to
				.filter((one) => one.text.includes("別のプロファイルでやり直して"))
				.map((one) => one.agent),
		).toContain(ORCH);
		expect(
			run.to.filter(
				(one) =>
					one.agent === WORKER &&
					one.text.includes("別のプロファイルでやり直して"),
			),
		).toEqual([]);
		expect(run.service.task(task.id)?.escalationAnswers).toBeUndefined();
	});

	it("gives answers in a row to the leader every one, in order: a later one never takes an earlier one's place", async () => {
		const run = world();
		const task = run.service.newTask({ title: "移行" });
		run.service.bindTask(task.id, [WORKER]);
		const ask = (title: string) =>
			run.service.raise({
				origin: "leader",
				kind: "proceed",
				recommendation: REC,
				taskId: task.id,
				title,
				markdown: BODY,
				agentId: WORKER,
			});
		const words = ["月曜に出して", "staging に出して", "告知もして"];
		const given = () =>
			run.to
				.filter((one) => one.agent === ORCH)
				.flatMap((one) => words.filter((each) => one.text.includes(each)));
		// The first goes at once, to a leader turn about the task; while it
		// runs, the next two wait, both.
		const first = ask("いつ出すか");
		await run.service.answer(first.id, words[0]!);
		expect(given()).toEqual([words[0]]);
		run.status(ORCH, "working");
		const second = ask("どこに出すか");
		await run.service.answer(second.id, words[1]!);
		const third = ask("告知は");
		await run.service.answer(third.id, words[2]!);
		expect(
			run.service
				.task(task.id)
				?.escalationAnswers?.map((one) => one.escalation),
		).toEqual([second.id, third.id]);
		expect(given()).toEqual([words[0]]);
		run.status(ORCH, "idle");
		expect(given()).toEqual(words.slice(0, 2));
		run.status(ORCH, "working");
		run.status(ORCH, "idle");
		expect(given()).toEqual(words);
		expect(run.service.task(task.id)?.escalationAnswers).toBeUndefined();
	});

	it("drops a task whose Issue is in a workflow state marked drop, only on facts read", async () => {
		const workflows = {
			"acme/7": [
				{
					name: "着手前・担当外",
					work: "paused" as const,
					drop: true as const,
					when: [
						{ fact: "issue.state" as const, equals: "open" },
						{ fact: "issue.assigned_to_me" as const, equals: false },
						{ fact: "issue.lane" as const, equals: "Todo" },
					],
				},
				{
					name: "レビュー中・担当外",
					work: "paused" as const,
					when: [
						{ fact: "issue.state" as const, equals: "open" },
						{ fact: "issue.assigned_to_me" as const, equals: false },
						{ fact: "issue.lane" as const, equals: "Review" },
					],
				},
				{
					name: "ready",
					work: "active" as const,
					primary_entry_point: true as const,
					entry: { lane: "Todo", assign_to_me: true as const },
					when: [
						{ fact: "issue.state" as const, equals: "open" },
						{ fact: "issue.assigned_to_me" as const, equals: true },
					],
				},
			],
		};
		const finished: number[] = [];
		const run = world({
			items: [],
			workflows,
			finishTaskWork: (task) => {
				finished.push(task.id);
				return Promise.resolve(["片付けた"]);
			},
		});
		const unassigned = issue({ assignedToMe: false, assignees: [] });
		const reviewing = issue({
			item: {
				repo: "acme/app",
				number: 9,
				title: "レビュー",
				url: "https://github.com/acme/app/issues/9",
			},
			assignedToMe: false,
			projects: [{ project: "acme/7", lane: "Review" }],
		});
		const unread = "https://github.com/acme/app/issues/77";
		const drop = run.service.newTask({ title: "担当外", issue: ISSUE_URL });
		const keep = run.service.newTask({
			title: "レビュー中",
			issue: "https://github.com/acme/app/issues/9",
		});
		const notRead = run.service.newTask({ title: "未読", issue: unread });
		run.invariant.items = [unassigned, reviewing];
		run.later(1_000);
		await settle();
		await settle();
		expect(run.service.task(drop.id)).toBeUndefined();
		expect(finished).toEqual([drop.id]);
		expect(run.service.task(keep.id)).toBeDefined();
		expect(run.service.task(notRead.id)).toBeDefined();
		expect(
			run.to.some(
				(one) =>
					one.agent === ORCH &&
					one.text.includes(`%${String(drop.id)}`) &&
					one.text.includes("drop"),
			),
		).toBe(true);
		expect(run.logs.some((line) => line.startsWith("[task.drop]"))).toBe(true);
	});

	it("says a new conversation comment on the task's Issue to its member, but not the first reading nor DevHub's own", async () => {
		const run = world({ items: [] });
		const task = run.service.newTask({ title: "API整理", issue: ISSUE_URL });
		run.service.bindTask(task.id, [WORKER]);
		run.status(WORKER, "working");
		const commented = (count: number, body: string, devhub = false) => {
			run.invariant.items = [
				issue({
					comments: {
						count,
						last: {
							url: `${ISSUE_URL}#issuecomment-${String(count)}`,
							author: "carol",
							excerpt: body,
							devhub,
						},
					},
				}),
			];
			run.later(61_000);
		};
		const told = () =>
			run.to.filter(
				(one) => one.agent === WORKER && one.text.includes("コメント:"),
			);
		commented(3, "古いコメント");
		commented(4, "[devhub] 進捗を書いた", true);
		commented(5, "ここは仕様が違うのでは?");
		run.status(WORKER, "idle");
		await settle();
		// One message: the new comment only — the first reading is the
		// baseline, and DevHub's own moved it silently.
		expect(told()).toHaveLength(1);
		expect(told()[0]!.text).toContain("ここは仕様が違うのでは?");
		expect(told()[0]!.text).not.toContain("古いコメント");
		expect(told()[0]!.text).not.toContain("進捗を書いた");
	});

	it("resumes a stopped member with its events as the first message, in DevHub's own words", async () => {
		const starts: StartCommand[] = [];
		const run = world({
			items: [],
			runStart: (_task, start) => {
				starts.push(start);
				return Promise.resolve("resumed");
			},
		});
		const task = run.service.newTask({ title: "API整理", issue: ISSUE1 });
		run.service.bindTask(task.id, [WORKER]);
		observeAll(run.service, [
			{
				agentId: WORKER,
				name: "worker",
				named: true,
				profileId: "claude",
				kind: "claude",
				presentation: "gui",
				machine: "local",
				folder: "/w",
				session: "s-1",
			},
		]);
		// Its agent closes: the member is resumable, no longer live.
		run.agents.splice(
			run.agents.findIndex((one) => one.id === WORKER),
			1,
		);
		observeAll(run.service, []);
		run.invariant.items = [
			issue({
				item: { repo: "acme/app", number: 1, title: "API整理", url: ISSUE1 },
				comments: { count: 0 },
			}),
		];
		run.later(1_000);
		run.invariant.items = [
			issue({
				item: { repo: "acme/app", number: 1, title: "API整理", url: ISSUE1 },
				comments: {
					count: 1,
					last: { author: "carol", excerpt: "見てください", devhub: false },
				},
			}),
		];
		run.later(1_000);
		await settle();
		// Nobody moved it: nagged first, by resuming it.
		expect(starts[0]).toEqual({
			verb: "agent-resume",
			command: {
				verb: "agent-resume",
				session: WORKER,
				prompt: expect.stringMatching(/^システム通知: .*止まったままで/su),
			},
		});
		// Handed over, its agent never seen at work: the task stays 処理中
		// (no second resume on the session) until HANDOVER_MS, logged.
		run.later(1_000);
		await settle();
		expect(starts).toHaveLength(1);
		run.later(HANDOVER_MS);
		await settle();
		expect(run.logs.join("\n")).toMatch(/never seen at work: released/u);
		// Released unseen: a failed start, said to the leader as one.
		expect(run.service.task(task.id)?.startFailure?.reason).toMatch(
			/never seen at work/u,
		);
		expect(
			run.sent.filter(
				(one) =>
					one.startsWith("[task.notice]") && one.includes("start_failed"),
			),
		).toHaveLength(1);
		// The leader answers it, binding the member again (its agent still
		// closed): the failure is answered, its turn over, and the comment
		// goes the same way.
		run.service.bindTask(task.id, [WORKER]);
		expect(run.service.task(task.id)?.startFailure).toBeUndefined();
		run.status(ORCH, "working");
		run.status(ORCH, "idle");
		run.later(1_000);
		await settle();
		expect(starts[1]).toEqual({
			verb: "agent-resume",
			command: {
				verb: "agent-resume",
				session: WORKER,
				prompt: expect.stringMatching(
					/^システム通知: .*コメント:.*見てください/su,
				),
			},
		});
		// Taken: the event is delivered, and is not sent again.
		expect(forMemberOf(run, task.id).every((one) => one.given === 1)).toBe(
			true,
		);
		run.later(1_000);
		await settle();
		expect(
			starts
				.slice(2)
				.some((one) => String(one.command["prompt"]).includes("見てください")),
		).toBe(false);
	});

	it("resumes a stopped member once: the resume handed over holds the task until its agent is seen at work (F18)", async () => {
		const NEW = "c0ffee00-0000-4000-8000-000000000000";
		const starts: StartCommand[] = [];
		let taskId = 0;
		const run = world({
			runStart: (_task, start) => {
				starts.push(start);
				// The resumed agent comes up, bound in the stopped one's place,
				// and is not seen working yet.
				run.agents.push({
					id: NEW,
					name: "resumed",
					workspaceId: "w",
					workspaceLabel: "w",
					status: "idle",
					stopping: false,
					presentation: "gui",
				});
				run.service.bindTask(taskId, [NEW]);
				return Promise.resolve("resumed");
			},
		});
		const task = run.service.newTask({ title: "再開" });
		taskId = task.id;
		run.service.bindTask(task.id, [WORKER]);
		observeAll(run.service, [
			{
				agentId: WORKER,
				name: "worker",
				named: true,
				profileId: "claude",
				kind: "claude",
				presentation: "gui",
				machine: "local",
				folder: "/w",
				session: "s-1",
			},
		]);
		run.agents.splice(
			run.agents.findIndex((one) => one.id === WORKER),
			1,
		);
		observeAll(run.service, []);
		run.service.instruct(task.id, "続きをやって");
		await settle();
		expect(starts).toHaveLength(1);
		expect(String(starts[0]!.command["prompt"])).toContain("続きをやって");
		// Passes in the gap between the handover and the agent's first turn:
		// no second resume, no nag, the task 処理中.
		for (let i = 0; i < 3; i += 1) {
			run.later(15);
			await settle();
		}
		expect(starts).toHaveLength(1);
		expect(run.to.filter((one) => one.text.includes("止まったままで"))).toEqual(
			[],
		);
		expect(run.service.taskStates().get(task.id)?.kind).toBe("processing");
		run.status(NEW, "working");
		// Seen at work: the hold is over. Its turn ends idle: now the nag.
		run.status(NEW, "idle");
		await settle();
		expect(starts).toHaveLength(1);
		expect(
			run.to.filter(
				(one) => one.agent === NEW && one.text.includes("止まったままで"),
			),
		).toHaveLength(1);
	});

	it("a resume that came up and binds its agent, idle past HANDOVER_MS, is no failed start: its member is there", async () => {
		const NEW = "c0ffee00-0000-4000-8000-000000000001";
		let taskId = 0;
		const run = world({
			runStart: () => {
				run.agents.push({
					id: NEW,
					name: "resumed",
					workspaceId: "w",
					workspaceLabel: "w",
					status: "idle",
					stopping: false,
					presentation: "gui",
				});
				run.service.bindTask(taskId, [NEW]);
				return Promise.resolve("resumed");
			},
		});
		const task = run.service.newTask({ title: "再開" });
		taskId = task.id;
		run.service.bindTask(task.id, [WORKER]);
		observeAll(run.service, [
			{
				agentId: WORKER,
				name: "worker",
				named: true,
				profileId: "claude",
				kind: "claude",
				presentation: "gui",
				machine: "local",
				folder: "/w",
				session: "s-1",
			},
		]);
		run.agents.splice(
			run.agents.findIndex((one) => one.id === WORKER),
			1,
		);
		observeAll(run.service, []);
		run.service.instruct(task.id, "続きをやって");
		await settle();
		run.later(HANDOVER_MS + 1_000);
		await settle();
		expect(run.logs.join("\n")).toMatch(/never seen at work: released/u);
		expect(run.service.task(task.id)?.startFailure).toBeUndefined();
		expect(noticesOf(run, task.id).map((one) => one.kind)).not.toContain(
			"start_failed",
		);
	});

	it("refuses a second start of a task while one is in flight", () => {
		const run = world({
			maxRunning: 1,
			runStart: () => new Promise<string>(() => undefined),
		});
		const busy = run.service.newTask({ title: "動いている" });
		run.service.bindTask(busy.id, [OTHER]);
		run.status(OTHER, "working");
		const task = run.service.newTask({ title: "次" });
		const start = {
			verb: "agent-new" as const,
			command: { verb: "agent-new", task: task.id },
		};
		run.service.runBackground(task.id, start);
		expect(() => run.service.runBackground(task.id, start)).toThrow(
			/already has a start in flight/u,
		);
	});

	it.each(["waiting for a fork's slot", "in a failed fork's hold"] as const)(
		"a one-off notice (direct_talk) reaches a leader, %s: it never goes stale",
		async (where) => {
			const settle = () => new Promise((resolve) => setImmediate(resolve));
			const started: string[] = [];
			const firsts: string[] = [];
			const ends = new Map<string, (over: boolean) => void>();
			const hold = where === "in a failed fork's hold";
			let ready = false;
			const listed = (id: string) => {
				run.agents.push({
					id,
					name: "fork",
					workspaceId: "w",
					workspaceLabel: "w",
					status: "idle",
					stopping: false,
					presentation: "gui",
				});
			};
			const run: ReturnType<typeof world> = world({
				managed: true,
				timers: true,
				forks: {
					problem: () => undefined,
					start: (request) => {
						firsts.push(request.text);
						const id = `f${String(started.length)}${"0".repeat(30)}`;
						started.push(id);
						if (ready) listed(id);
						return Promise.resolve(id);
					},
					finished: (id) =>
						hold
							? Promise.resolve({ over: false, text: undefined })
							: new Promise((done) => {
									ends.set(id, (over) => {
										done({ over, text: over ? "済み" : undefined });
									});
								}),
					close: () => undefined,
				},
			});
			ready = true;
			for (const id of started) listed(id);
			const task = run.service.newTask({ title: "話し終えた" });
			run.service.bindTask(task.id, [WORKER]);
			run.status(WORKER, "working");
			await settle();
			if (!hold) {
				// Every slot taken: what comes next waits.
				run.status(ORCH, "working");
				for (const name of ["a", "b", "c", "d", "e"])
					run.service.events.dispatch({ type: `custom.${name}`, text: name });
				await settle();
			}
			run.service.setDirectTalk(WORKER, true);
			run.service.setDirectTalk(WORKER, false);
			await settle();
			run.later(1_000);
			await settle();
			if (hold)
				for (let look = 0; look < 4; look += 1) {
					run.pass(FORK_TURN_WAIT_MS);
					await settle();
				}
			for (let round = 0; round < 6; round += 1) {
				if (hold) run.pass(FAILED_HOLD_MS);
				else
					for (const id of [...started]) {
						run.status(id, "working");
						run.status(id, "idle");
						ends.get(id)?.(true);
						ends.delete(id);
					}
				await settle();
				run.later(1_000);
				await settle();
			}
			// A failed fork's first message is not a turn that ended: what it
			// held goes on to the router, the one-off with it.
			const told = [
				...(hold ? [] : firsts),
				...run.to.filter((one) => one.agent === ORCH).map((one) => one.text),
			].filter((text) => text.includes("direct_talk"));
			expect(told.length, run.logs.join("\n")).toBeGreaterThan(0);
		},
	);

	it.each(["alone", "beside a deadline passed"] as const)(
		"a start_member held in a failed fork never reaches the leader once a start is in flight (%s)",
		async (beside) => {
			const settle = () => new Promise((resolve) => setImmediate(resolve));
			const started: string[] = [];
			const run: ReturnType<typeof world> = world({
				timers: true,
				runStart: () => new Promise<string>(() => undefined),
				forks: {
					problem: () => undefined,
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
							presentation: "gui",
						});
						return Promise.resolve(id);
					},
					finished: () => Promise.resolve({ over: false, text: undefined }),
					close: () => undefined,
				},
			});
			const task = run.service.newTask({ title: "誰もいない" });
			if (beside !== "alone") {
				run.service.setDeadline(task.id, run.clock.now + 1_000);
				run.clock.now += 2_000;
			}
			run.service.observe();
			await settle();
			expect(started).toHaveLength(1);
			// The fork never answers: failed, held for the person.
			for (let look = 0; look < 3; look += 1) {
				run.later(FORK_TURN_WAIT_MS);
				await settle();
			}
			// The leader (or the loop) puts a start in flight meanwhile: the
			// CLI refuses a second one from now on.
			run.service.runBackground(task.id, {
				verb: "agent-new",
				command: { verb: "agent-new", task: task.id },
			});
			expect(() =>
				run.service.runBackground(task.id, {
					verb: "agent-new",
					command: { verb: "agent-new", task: task.id },
				}),
			).toThrow(/already has a start in flight/u);
			const at = run.to.length;
			for (let look = 0; look < 4; look += 1) {
				run.pass(FAILED_HOLD_MS);
				await settle();
			}
			run.service.observe();
			await settle();
			expect(
				run.to
					.slice(at)
					.filter(
						(each) => each.agent === ORCH && each.text.includes("start_member"),
					),
			).toEqual([]);
			// The notice beside it still stands: the turn it never had is
			// given back, not spent toward a devhub_bug.
			if (beside !== "alone")
				expect(run.logs.join("\n")).toMatch(
					/task\.notice: deadline_passed \(task 1\), start_member \(task 1\) dropped before a leader saw it: its saying given back/u,
				);
		},
	);

	it("never starts a run accepted for a task done meanwhile", async () => {
		const started: number[] = [];
		const run = world({
			maxRunning: 1,
			runStart: (id) => {
				started.push(id);
				return Promise.resolve("started");
			},
		});
		const busy = run.service.newTask({ title: "動いている" });
		run.service.bindTask(busy.id, [OTHER]);
		run.status(OTHER, "working");
		const task = run.service.newTask({ title: "要らなくなる" });
		run.service.runBackground(task.id, {
			verb: "agent-new",
			command: { verb: "agent-new", task: task.id },
		});
		closeInStore(run, task.id, "要らなくなった");
		closeInStore(run, busy.id, "済み");
		run.service.observe();
		await settle();
		expect(started).toEqual([]);
		expect(run.service.task(task.id)?.startFailure).toBeUndefined();
	});

	it("answers a permission prompt straight into the prompt, never through the leader", async () => {
		const answers: unknown[] = [];
		const run = world({
			answerRequest: (agentId, request, answer) => {
				answers.push({ agentId, request, ...answer });
				return Promise.resolve();
			},
		});
		const task = run.service.newTask({ title: "掃除" });
		run.service.bindTask(task.id, [WORKER]);
		const agent = run.agents.find((one) => one.id === WORKER) as {
			permission?: unknown;
		};
		agent.permission = {
			request: "r1",
			what: "rm -rf build",
			choices: [
				{ id: "allow", label: "Allow once", tone: "allow", takesText: false },
				{ id: "deny", label: "Deny", tone: "deny", takesText: true },
			],
		};
		run.status(WORKER, "waiting");
		const raised = run.service
			.board()
			.find((one) => one.kind === "permission")!;
		await run.service.answer(raised.id, "Allow once");
		expect(answers).toEqual([
			expect.objectContaining({ agentId: WORKER, request: "r1" }),
		]);
		expect(run.of("human.answered")).toEqual([]);
		expect(run.service.task(task.id)?.escalationAnswers).toBeUndefined();
	});
});

describe("the plan order's inversions", () => {
	it("names a task that cannot move ranked above one that can, with why; none when the stuck ones are last", () => {
		const states = new Map<number, string>([
			[1, "waiting"],
			[2, "answer"],
			[3, "processing"],
			[4, "checking"],
			[5, "processing"],
		]);
		const overdue = new Map<number, readonly { id: number }[]>([
			[4, [{ id: 3 }, { id: 8 }]],
		]);
		expect(orderInversions([1, 2, 3, 4, 5], states, overdue)).toEqual([
			"%1 (待機) が %3 (処理中) より上",
			"%2 (回答待ち) が %3 (処理中) より上",
			"%4 (確認中: gate=3,8 予定超過) が %5 (処理中) より上",
		]);
		// Stuck ones last, closed ones skipped: nothing to say.
		expect(orderInversions([9, 3, 5, 1, 2], states, new Map())).toEqual([]);
	});

	it("says at most six, then a count", () => {
		const order = Array.from({ length: 9 }, (_, at) => at + 1);
		const states = new Map<number, string>(
			order.map((id) => [id, id === 9 ? "processing" : "waiting"]),
		);
		const out = orderInversions(order, states, new Map());
		expect(out).toHaveLength(7);
		expect(out[6]).toBe("ほか 2 件");
	});
});

describe("an escalation is read when DevHub acts, not when it decided", () => {
	const settle = () => new Promise((resolve) => setImmediate(resolve));
	const nagsTo = (run: ReturnType<typeof world>) =>
		run.to.filter(
			(one) =>
				one.agent === WORKER &&
				one.text.includes("エスカレーションが出ていません"),
		);
	const report = (run: ReturnType<typeof world>, taskId: number) =>
		run.service.raise({
			origin: "member",
			kind: "blocked_by_mechanism",
			taskId,
			title: "待っているもの",
			markdown: BODY,
			agentId: WORKER,
			screeningBy: WORKER,
		});

	it("a nag decided before the member escalated is dropped when its turn comes behind max_running, not sent", async () => {
		const run = world({ maxRunning: 1 });
		const busy = run.service.newTask({ title: "動いている" });
		run.service.bindTask(busy.id, [OTHER]);
		run.status(OTHER, "working");
		const task = run.service.newTask({ title: "止まる" });
		run.service.bindTask(task.id, [WORKER]);
		run.service.observe();
		await settle();
		expect(nagsTo(run)).toEqual([]);
		const one = report(run, task.id);
		expect(escalationState(one)).toBe("screening");
		run.status(OTHER, "idle");
		await settle();
		run.later(1_000);
		await settle();
		expect(nagsTo(run)).toEqual([]);
		expect(
			run.logs.some(
				(line) => line.includes("nag to") && line.includes("dropped"),
			),
		).toBe(true);
	});

	it("the hour: a screening sent to the router, its turn never seen at work, is DevHub's alarm on its task, and the report goes at its hour; so does one the router is at", async () => {
		const run = world();
		const task = run.service.newTask({ title: "移行" });
		run.service.bindTask(task.id, [WORKER]);
		const one = report(run, task.id);
		run.later(1_000);
		await settle();
		run.later(59 * 60_000);
		await settle();
		expect(escalationState(run.service.escalation(one.id)!)).toBe("screening");
		expect(
			run.service
				.board()
				.some((each) => each.source === "alarm" && each.taskId === task.id),
		).toBe(true);
		run.later(2 * 60_000);
		await settle();
		expect(escalationState(run.service.escalation(one.id)!)).toBe("withdrawn");
		const busy = world();
		const other = busy.service.newTask({ title: "別件" });
		busy.service.bindTask(other.id, [WORKER]);
		const two = report(busy, other.id);
		busy.later(1_000);
		await settle();
		busy.status(ORCH, "working");
		busy.later(61 * 60_000);
		await settle();
		// No turn keeps it past the hour: its verdict, if one comes, finds it
		// withdrawn and its member told to look again.
		expect(escalationState(busy.service.escalation(two.id)!)).toBe("withdrawn");
	});

	it("the hour: a screening waiting for a leader slot is withdrawn at its hour all the same", async () => {
		const started: string[] = [];
		const run: ReturnType<typeof world> = world({
			forks: {
				problem: () => undefined,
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
						presentation: "gui",
					});
					return Promise.resolve(id);
				},
				finished: () => new Promise<ForkTurn>(() => undefined),
				close: () => undefined,
			},
		});
		for (const title of ["A", "B", "C", "D"])
			run.service.events.dispatch({ type: "custom.work", text: title });
		await settle();
		expect(started).toHaveLength(FORK_CAP);
		const task = run.service.newTask({ title: "移行" });
		run.service.bindTask(task.id, [WORKER]);
		const one = report(run, task.id);
		run.service.observe();
		await settle();
		expect(started).toHaveLength(FORK_CAP);
		run.later(61 * 60_000);
		await settle();
		expect(escalationState(run.service.escalation(one.id)!)).toBe("withdrawn");
	});
});

describe("the person's pictures with their words (docs/orchestrator.md, 「Pictures with the person's words」)", () => {
	const PNG = new Uint8Array([
		0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 7,
	]);
	const SVG = new TextEncoder().encode("<svg></svg>");
	const settle = () => new Promise((resolve) => setImmediate(resolve));
	const shot = { name: "shot.png", bytes: PNG };
	const kept = (run: ReturnType<typeof world>, kind: string, id: number) => {
		const folder = join(run.devhubRoot, kind, String(id));
		return readdirSync(folder).map((name) => join(folder, name));
	};

	it("an instruction's are kept once in the task's folder and go to the member as the message's pictures", async () => {
		const run = world();
		const task = run.service.newTask({ title: "画面" });
		run.service.bindTask(task.id, [WORKER]);
		run.status(WORKER, "working");
		run.service.instruct(task.id, "この崩れを直して", [shot]);
		const paths = kept(run, "tasks", task.id);
		expect(paths).toHaveLength(1);
		const told = run.to.filter(
			(one) => one.agent === WORKER && one.text.includes("この崩れを直して"),
		);
		expect(told).toHaveLength(1);
		expect(told[0]!.pictures).toEqual(paths);
		expect(told[0]!.text).toContain("マスターの添付画像 1 枚");
		await settle();
		expect(run.service.task(task.id)?.instruction).toBeUndefined();
		// Pictures alone are an instruction; nothing at all is not.
		run.service.instruct(task.id, "", [shot]);
		expect(run.to.at(-1)?.pictures).toHaveLength(1);
		expect(() => run.service.instruct(task.id, "  ")).toThrow(
			/needs words or a picture/u,
		);
	});

	it("refuses a picture a model cannot read, keeping nothing and sending nothing", () => {
		const run = world();
		const task = run.service.newTask({ title: "画面" });
		run.service.bindTask(task.id, [WORKER]);
		expect(() =>
			run.service.instruct(task.id, "見て", [{ name: "logo.svg", bytes: SVG }]),
		).toThrow(/logo\.svg is not a PNG, JPEG, GIF or WebP/u);
		expect(run.service.task(task.id)?.instruction).toBeUndefined();
		expect(() => kept(run, "tasks", task.id)).toThrow();
		expect(run.to.filter((one) => one.agent === WORKER)).toEqual([]);
	});

	it("an instruction's wait with it across a restart, and go when it goes", () => {
		const dir = mkdtempSync(join(tmpdir(), "pictures-held-"));
		const first = world({ store: TaskStore.load(dir).store });
		const task = first.service.newTask({ title: "画面" });
		first.service.bindTask(task.id, [WORKER]);
		first.status(WORKER, "working");
		// The person talks with the member: DevHub's words wait.
		first.service.setDirectTalk(WORKER, true);
		first.service.instruct(task.id, "これを見て", [shot]);
		const paths = kept(first, "tasks", task.id);
		first.store.flush();
		const loaded = TaskStore.load(dir).store;
		expect(loaded.task(task.id)?.instruction).toEqual([
			expect.objectContaining({ from: "person", pictures: paths }),
		]);
		const second = world({ store: loaded });
		// The first save after the restart observes the member.
		observeAll(second.service, [followed(WORKER)]);
		second.status(WORKER, "working");
		second.service.setDirectTalk(WORKER, false);
		second.service.observe();
		const told = second.to.filter(
			(one) => one.agent === WORKER && one.text.includes("これを見て"),
		);
		expect(told).toHaveLength(1);
		expect(told[0]!.pictures).toEqual(paths);
	});

	it("an instruction's go with the resume of a stopped member waiting behind max_running", async () => {
		const starts: StartCommand[] = [];
		const run = world({
			maxRunning: 1,
			runStart: (_task, start) => {
				starts.push(start);
				return Promise.resolve("resumed");
			},
		});
		const busy = run.service.newTask({ title: "動いている" });
		run.service.bindTask(busy.id, [OTHER]);
		run.status(OTHER, "working");
		const task = run.service.newTask({ title: "再開" });
		run.service.bindTask(task.id, [WORKER]);
		observeAll(run.service, [
			{
				agentId: WORKER,
				name: "worker",
				named: true,
				profileId: "claude",
				kind: "claude",
				presentation: "gui",
				machine: "local",
				folder: "/w",
				session: "s-1",
			},
		]);
		run.agents.splice(
			run.agents.findIndex((one) => one.id === WORKER),
			1,
		);
		observeAll(run.service, []);
		run.service.instruct(task.id, "続きをこの画面から", [shot]);
		await settle();
		expect(starts).toEqual([]);
		const paths = kept(run, "tasks", task.id);
		expect(run.service.task(task.id)?.instruction?.[0]?.pictures).toEqual(
			paths,
		);
		// The slot frees: the busy task's member leaves it.
		run.service.unbindTask(busy.id, OTHER);
		run.later(1_000);
		await settle();
		expect(starts).toHaveLength(1);
		expect(starts[0]!.command).toMatchObject({
			verb: "agent-resume",
			session: WORKER,
			prompt: expect.stringContaining("続きをこの画面から"),
			pictures: paths,
		});
	});

	const raiseOn = (run: ReturnType<typeof world>, title: string) => {
		const task = run.service.newTask({ title });
		run.service.bindTask(task.id, [WORKER]);
		return run.service.raise({
			origin: "leader",
			kind: "proceed",
			recommendation: REC,
			taskId: task.id,
			agentId: WORKER,
			title,
			markdown: BODY,
		});
	};

	it("an answer's are kept in the escalation's folder and go to the leader, never the member", async () => {
		const run = world({ strictContact: true });
		const one = raiseOn(run, "移行");
		await run.service.answer(one.id, "この画面のとおりに", undefined, [shot]);
		await tick();
		const paths = kept(run, "escalations", one.id);
		expect(paths).toEqual([expect.stringMatching(/answer-\d+-1\.png$/u)]);
		expect(run.to.filter((each) => each.agent === WORKER)).toEqual([]);
		const told = run.to.filter(
			(each) =>
				each.agent === ORCH && each.text.startsWith(`!${String(one.id)} `),
		);
		expect(told).toHaveLength(1);
		expect(told[0]!.pictures).toEqual(paths);
		expect(told[0]!.text).toContain("マスターの添付画像 1 枚");
	});

	it("an option pressed with pictures sends both: the option, and the pictures as its supplement", async () => {
		const run = world({ strictContact: true });
		const task = run.service.newTask({ title: "移行" });
		run.service.bindTask(task.id, [WORKER]);
		const one = run.service.raise({
			origin: "leader",
			kind: "proceed",
			recommendation: { ...REC, option: "A 案" },
			taskId: task.id,
			agentId: WORKER,
			title: "どちら",
			markdown: BODY,
			options: ["A 案", "B 案"],
		});
		await run.service.answer(one.id, "B 案", "B 案", [shot]);
		await tick();
		const told = run.to.filter((each) => each.agent === ORCH && each.pictures);
		expect(told).toHaveLength(1);
		expect(told[0]!.pictures).toEqual(kept(run, "escalations", one.id));
	});

	it("an answer's wait for the leader across a restart, kept in the file by their paths", async () => {
		const dir = mkdtempSync(join(tmpdir(), "pictures-answer-"));
		const first = world({
			store: TaskStore.load(dir).store,
			strictContact: true,
		});
		const one = raiseOn(first, "移行");
		// No orchestrator runs: the answer waits for one.
		first.service.release();
		await first.service.answer(one.id, "この画面のとおりに", undefined, [shot]);
		const paths = kept(first, "escalations", one.id);
		first.store.flush();
		const raw = readFileSync(join(dir, TASKS_FILE), "utf8");
		expect(raw).toContain(paths[0]!);
		// The bytes are kept once, in the folder: never in the file.
		expect(raw).not.toContain(Buffer.from(PNG).toString("base64"));
		const second = world({ store: TaskStore.load(dir).store });
		await tick();
		const told = second.to.filter(
			(each) =>
				each.agent === ORCH && each.text.startsWith(`!${String(one.id)} `),
		);
		expect(told).toHaveLength(1);
		expect(told[0]!.pictures).toEqual(paths);
	});

	it("refuses pictures where no model reads them: 「完了」 on a done closes by rule", async () => {
		const run = world();
		const task = run.service.newTask({ title: "移行" });
		run.service.bindTask(task.id, [WORKER]);
		const done = await run.service.finishTask(task.id, {
			markdown: REVIEW_BODY,
			agentId: WORKER,
		});
		const one = done.escalation!;
		await expect(
			run.service.answer(one.id, "完了", "完了", [shot]),
		).rejects.toThrow(/画像は読まれないので付けられない/u);
		// Put back as it was: still open, the task not closed, nothing kept.
		expect(run.service.escalation(one.id)?.answer).toBeUndefined();
		expect(run.service.task(task.id)).toBeDefined();
		expect(() => kept(run, "escalations", one.id)).toThrow();
		// 直してほしい goes to the leader: pictures go with it.
		await run.service.answer(one.id, "ここが違う", "直してほしい", [shot]);
		expect(kept(run, "escalations", one.id)).toHaveLength(1);
	});

	it("refuses pictures on an answer that goes straight to a CLI's question", async () => {
		const run = world({
			answerRequest: () => Promise.resolve(),
		});
		const task = run.service.newTask({ title: "移行" });
		run.service.bindTask(task.id, [WORKER]);
		run.status(WORKER, "working");
		const agent = run.agents.find((one) => one.id === WORKER) as {
			question?: unknown;
		};
		agent.question = {
			request: "q1",
			questions: [
				{
					id: "方式",
					header: "方式",
					text: "どちら?",
					options: [{ label: "一括", description: "", preview: undefined }],
					multiSelect: false,
					allowsOther: true,
				},
			],
		} satisfies QuestionAsk;
		run.status(WORKER, "waiting");
		const asked = run.service.forwardQuestion(WORKER, "q1", undefined);
		await expect(
			run.service.answer(asked.id, "一括", "一括", [shot]),
		).rejects.toThrow(/届くのは言葉だけで、画像は付けられない/u);
		expect(run.service.board().map((one) => one.id)).toContain(asked.id);
	});
});

describe("a member's question while off (the owner's decision: queued, said so, given once on)", () => {
	const ASK: QuestionAsk = {
		request: "q1",
		questions: [
			{
				id: "方式",
				header: "方式",
				text: "どちらで移行する?",
				options: [],
				multiSelect: false,
				allowsOther: true,
			},
		],
	};
	const setup = (run = world()) => {
		const task = run.service.newTask({ title: "移行" });
		run.service.bindTask(task.id, [WORKER]);
		run.status(WORKER, "working");
		return { run, task };
	};
	const ask = (run: ReturnType<typeof world>, value: QuestionAsk = ASK) => {
		const agent = run.agents.find((one) => one.id === WORKER) as {
			question?: unknown;
		};
		agent.question = value;
		run.status(WORKER, "waiting");
	};
	const lines = (run: ReturnType<typeof world>) =>
		run.sent.filter((one) => one.includes("[member.question]"));
	const wire = (run: ReturnType<typeof world>, id: number) =>
		run.service.taskWires().find((one) => one.id === id)!;

	it("waits queued in off, said on the board as 待機 (オフ) with the question held — never 回答待ち with no one to answer", () => {
		const { run, task } = setup();
		run.service.setMode("off");
		ask(run);
		run.later(61_000);
		expect(lines(run)).toEqual([]);
		expect(run.service.taskStates().get(task.id)).toEqual({
			kind: "waiting",
			why: { kind: "off" },
		});
		expect(wire(run, task.id)).toMatchObject({
			state: "waiting",
			waitingWhy: "オフ · 保留中の質問あり",
			questionQueued: true,
		});
		expect(
			run.service.board().filter((one) => one.kind === "member_question"),
		).toEqual([]);
	});

	it("is given to the leader once the mode is on again, and is queued no more", () => {
		const { run, task } = setup();
		run.service.setMode("off");
		ask(run);
		run.later(61_000);
		run.service.setMode("full");
		run.later(61_000);
		expect(lines(run)).toHaveLength(1);
		expect(wire(run, task.id).questionQueued).toBeUndefined();
	});

	it("beside the person's own escalation on the board: 回答待ち (the person is asked), the question queued all the same", () => {
		const { run, task } = setup();
		run.service.setMode("off");
		run.service.raise({
			origin: "leader",
			kind: "proceed",
			recommendation: REC,
			taskId: task.id,
			title: "進める?",
			markdown: BODY,
		});
		ask(run);
		run.later(61_000);
		expect(lines(run)).toEqual([]);
		expect(run.service.taskStates().get(task.id)).toEqual({ kind: "answer" });
		expect(wire(run, task.id).questionQueued).toBe(true);
	});

	it("given once before off: given no more in off, and queued", () => {
		const { run, task } = setup();
		ask(run);
		expect(lines(run)).toHaveLength(1);
		run.service.setMode("off");
		run.status(ORCH, "working");
		run.status(ORCH, "idle");
		run.later(61_000);
		expect(lines(run)).toHaveLength(1);
		expect(wire(run, task.id).questionQueued).toBe(true);
	});

	it("pinned: the mode does not hold it, so it goes to the leader at once and is not queued", () => {
		const { run, task } = setup();
		run.service.setMode("off");
		run.service.setPinned(task.id, true);
		ask(run);
		run.later(61_000);
		expect(lines(run)).toHaveLength(1);
		expect(wire(run, task.id).questionQueued).toBeUndefined();
	});

	it("across a restart in off, on the store read back from its JSON: still queued, given once on", () => {
		const { run, task } = setup();
		run.service.setMode("off");
		ask(run);
		run.later(61_000);
		const again = world({
			store: TaskStore.inMemory(
				tasksFromJson(JSON.parse(JSON.stringify(run.store.file))),
			),
			worker: { status: "waiting", question: ASK },
			start: run.clock.now,
			mode: "off",
		});
		observeAll(again.service, [followed(WORKER)]);
		again.later(61_000);
		expect(lines(again)).toEqual([]);
		expect(wire(again, task.id).questionQueued).toBe(true);
		again.service.setMode("full");
		again.later(61_000);
		expect(lines(again)).toHaveLength(1);
	});

	it("a permission prompt in off is not queued: it is the person's, on the board as 回答待ち", () => {
		const { run, task } = setup();
		run.service.setMode("off");
		const agent = run.agents.find((one) => one.id === WORKER) as {
			permission?: unknown;
		};
		agent.permission = {
			request: "p1",
			what: "コマンド: rm -rf build",
			choices: [
				{ id: "allow", label: "Allow once", tone: "allow", takesText: false },
			],
		} satisfies PermissionAsk;
		run.status(WORKER, "waiting");
		run.later(61_000);
		expect(run.service.taskStates().get(task.id)).toEqual({ kind: "answer" });
		expect(wire(run, task.id).questionQueued).toBeUndefined();
	});
});

describe("an instruction beside an open question (docs/orchestrator.md, 「The task popover's composer」)", () => {
	const raise = (run: ReturnType<typeof world>) => {
		const task = run.service.newTask({ title: "移行" });
		run.service.bindTask(task.id, [WORKER]);
		const one = run.service.raise({
			origin: "leader",
			kind: "proceed",
			recommendation: REC,
			taskId: task.id,
			agentId: WORKER,
			title: "進めてよいか",
			markdown: BODY,
		});
		return { task, one };
	};

	it("moves the task and withdraws the question, as any instruction does", () => {
		const run = world({ strictContact: true });
		const { task, one } = raise(run);
		run.status(WORKER, "working");
		run.service.instruct(task.id, "その前にテストを足して");
		expect(run.service.escalation(one.id)?.withdrawn).toBeDefined();
	});

	it("leaves a question the person is typing an answer to: their draft stays theirs", () => {
		const run = world({ strictContact: true });
		const { task, one } = raise(run);
		run.status(WORKER, "working");
		run.service.setTyping([one.id]);
		run.service.instruct(task.id, "その前にテストを足して");
		const told = run.to.filter(
			(each) =>
				each.agent === WORKER && each.text.includes("その前にテストを足して"),
		);
		expect(told).toHaveLength(1);
		expect(told[0]!.text).not.toContain("取り下げました");
		expect(run.service.escalation(one.id)?.withdrawn).toBeUndefined();
	});
});

describe("the agents' conversations, as the service's tests keep them", () => {
	it("records only what an agent took, keeps them across a restart of DevHub, and drops what a CLI restart took away", async () => {
		let took = true;
		const run = world({ taken: () => Promise.resolve(took) });
		const task = run.service.newTask({ title: "移行" });
		run.service.bindTask(task.id, [WORKER]);
		run.service.instruct(task.id, "テストを足して");
		await tick();
		const worker = run.conversation(WORKER);
		expect(worker.written.map((one) => one.text).join("\n")).toContain(
			"テストを足して",
		);
		const before = worker.written.length;
		took = false;
		run.service.instruct(task.id, "やっぱり止めて");
		await tick();
		expect(worker.written).toHaveLength(before);
		const again = world({
			store: run.store,
			conversations: run.conversations,
		});
		expect(again.conversation(WORKER)).toBe(worker);
		again.restartCli(WORKER);
		expect(worker.sending).toEqual([]);
		expect(worker.dropped.length).toBeGreaterThan(0);
		expect(new Set(worker.dropped.map((one) => one.reason))).toEqual(
			new Set(["restart"]),
		);
		expect(worker.conserved()).toEqual([]);
	});
});

describe("a terminal agent", () => {
	it("is never bound to a task: DevHub cannot read what its turns did", () => {
		const run = world({ worker: { status: "idle", presentation: "tui" } });
		const task = run.service.newTask({ title: "移行" });
		expect(() => run.service.bindTask(task.id, [WORKER])).toThrow(
			/is not bound to %1: a terminal \(TUI\) agent is never the orchestrator's/u,
		);
		expect(run.service.task(task.id)!.agents).toEqual([]);
	});

	it("bound from before, holds its task 待機 (端末エージェント): nothing goes to it, nor to the leader about it, however long; the question on it is withdrawn", async () => {
		const run = world({
			managed: true,
			worker: { status: "idle", presentation: "tui" },
		});
		const task = run.service.newTask({ title: "移行" });
		const asked = run.service.raise({
			origin: "leader",
			kind: "blocked_by_mechanism",
			recommendation: REC,
			taskId: task.id,
			title: "トークン",
			markdown: BODY,
		});
		// Bound before a terminal was refused (the store kept it).
		run.store.bind(task.id, [{ agentId: WORKER, name: "agent w" }], 0);
		run.to.length = 0;
		for (let pass = 0; pass < 4; pass++) {
			run.later(60 * 60_000);
			run.service.observe();
			await tick();
		}
		expect(run.service.taskStates().get(task.id)).toEqual({
			kind: "waiting",
			why: { kind: "unreadable", agent: WORKER },
		});
		expect(
			run.service.wire().waiting.find((one) => one.id === task.id),
		).toMatchObject({ state: "waiting", waitingWhy: "端末エージェント" });
		expect(run.to.filter((one) => one.agent === WORKER)).toEqual([]);
		// The leader is told nothing of it (the plan's review is of every task).
		expect(
			run.to.filter(
				(one) =>
					one.agent !== WORKER && one.text.includes(`%${String(task.id)}`),
			),
		).toEqual([]);
		expect(run.commands).toEqual([]);
		expect(run.service.escalation(asked.id)?.withdrawn?.note).toMatch(
			/^端末エージェント: %1 の agent \(agent \w+\) は端末 \(TUI\)/u,
		);
	});

	it("bound from before, withdraws the question on its task once the person is not typing an answer to it", async () => {
		const run = world({
			managed: true,
			worker: { status: "idle", presentation: "tui" },
		});
		const task = run.service.newTask({ title: "移行" });
		const typed = run.service.raise({
			origin: "leader",
			kind: "blocked_by_mechanism",
			recommendation: REC,
			taskId: task.id,
			title: "鍵",
			markdown: BODY,
		});
		run.store.bind(task.id, [{ agentId: WORKER, name: "agent w" }], 0);
		run.service.setTyping([typed.id]);
		run.service.observe();
		expect(run.service.escalation(typed.id)?.withdrawn).toBeUndefined();
		// Its answer is refused, saying why; once the draft is gone, it goes.
		await expect(
			run.service.answer(typed.id, YES_REPLY, YES_REPLY),
		).rejects.toThrow(
			/^!\d+ への答えは届けられない: .*この問いは DevHub が取り下げる。何も変えていない。$/u,
		);
		run.service.setTyping([]);
		run.service.observe();
		expect(run.service.escalation(typed.id)?.withdrawn).toBeDefined();
		expect(run.of("human.answered")).toEqual([]);
	});

	it("bound from before, refuses a question or a report raised for its task", () => {
		const run = world({
			managed: true,
			worker: { status: "idle", presentation: "tui" },
		});
		const task = run.service.newTask({ title: "移行" });
		run.store.bind(task.id, [{ agentId: WORKER, name: "agent w" }], 0);
		expect(() =>
			run.service.raise({
				origin: "leader",
				kind: "blocked_by_mechanism",
				recommendation: REC,
				taskId: task.id,
				title: "トークン",
				markdown: BODY,
			}),
		).toThrow(
			/^%1 には問いを出せない: このタスクの agent \(agent \w+\) は端末 \(TUI\) で動いているので、人の答えを DevHub から届けられない。完了の報告 \(task done\) と DevHub の不具合 \(devhub_bug\) は出せる。人に聞くなら端末で直接聞く。何も変えていない。$/u,
		);
		expect(run.service.escalations()).toEqual([]);
	});

	it("bound from before, says on the board that an instruction kept for it waits, and its working screen is not 処理中", () => {
		const run = world({
			managed: true,
			worker: { status: "working", presentation: "tui" },
		});
		const task = run.service.newTask({ title: "移行" });
		run.service.instruct(task.id, "テストを足して");
		run.store.bind(task.id, [{ agentId: WORKER, name: "agent w" }], 0);
		run.service.observe();
		expect(run.service.taskStates().get(task.id)).toEqual({
			kind: "waiting",
			why: { kind: "unreadable", agent: WORKER },
		});
		expect(
			run.service.wire().waiting.find((one) => one.id === task.id),
		).toMatchObject({
			state: "waiting",
			waitingWhy: "端末エージェント · 保留中の指示あり",
			instructionHeld: true,
		});
		expect(run.service.task(task.id)!.instruction).toHaveLength(1);
		expect(run.to.filter((one) => one.agent === WORKER)).toEqual([]);
	});

	it("bound from before, refuses words for its task at the door: the person's, the leader's, an answer", async () => {
		const run = world({
			managed: true,
			worker: { status: "idle", presentation: "tui" },
		});
		const task = run.service.newTask({ title: "移行" });
		const asked = run.service.raise({
			origin: "leader",
			kind: "blocked_by_mechanism",
			recommendation: REC,
			taskId: task.id,
			title: "トークン",
			markdown: BODY,
		});
		run.store.bind(task.id, [{ agentId: WORKER, name: "agent w" }], 0);
		const refused =
			/^%1 の(指示|メンバーへの言葉)は届けられない: このタスクの agent \(agent \w+\) は端末 \(TUI\) で動いているので、DevHub からは何も届けられない .*今すぐなら端末で直接伝えるか、agent send [0-9a-f]+ で端末に送る \(今の作業を中断して、すぐ打ち込まれる。タスクの指示にはならない\)。DevHub に任せるなら GUI で新しく起動する .*何も変えていない。$/u;
		const refusedAnswer =
			/^!\d+ への答えは届けられない: %1 の agent \(agent \w+\) は端末 \(TUI\) で動いているので、答えを DevHub から渡す先がない .*今すぐなら端末で直接伝えるか、agent send [0-9a-f]+ で端末に送る \(今の作業を中断して、すぐ打ち込まれる.*この問いは DevHub が取り下げる。何も変えていない。$/u;
		// The leader is never pointed at agent send: that is the person's.
		const refusedLeader =
			/^(%1 のメンバーへの言葉|!\d+ への答え)は届けられない: .*このタスクは人が端末で進めている: リーダーからは何も送らない \(人が GUI で起動し直せば戻る\)。.*何も変えていない。$/u;
		expect(() => run.service.instruct(task.id, "テストを足して")).toThrow(
			refused,
		);
		expect(() => run.service.instructMember(task.id, "続けて")).toThrow(
			refusedLeader,
		);
		expect(() => run.service.instructMember(task.id, "続けて")).not.toThrow(
			/agent send/u,
		);
		await expect(
			run.service.answer(asked.id, YES_REPLY, YES_REPLY),
		).rejects.toThrow(refusedAnswer);
		await expect(
			run.service.answerFor(asked.id, YES_REPLY, {
				agentId: ORCH,
				reason: "r",
			}),
		).rejects.toThrow(refusedLeader);
		expect(run.service.task(task.id)!.instruction).toBeUndefined();
		expect(run.service.escalation(asked.id)).toBeDefined();
		expect(run.of("human.answered")).toEqual([]);
	});

	it("bound from before, takes a done report and a DevHub bug: 「完了」 closes the task, 「直してほしい」 is refused, the hour withdraws the report", async () => {
		const run = world({
			managed: true,
			worker: { status: "idle", presentation: "tui" },
		});
		const task = run.service.newTask({ title: "移行" });
		run.store.bind(task.id, [{ agentId: WORKER, name: "agent w" }], 0);
		const report = (await run.service.finishTask(task.id, {
			markdown: REVIEW_BODY,
		}))!.escalation!;
		expect(report.kind).toBe("done");
		run.service.observe();
		expect(run.service.escalation(report.id)?.withdrawn).toBeUndefined();
		await expect(
			run.service.answer(report.id, "直してほしい", "直してほしい"),
		).rejects.toThrow(
			/^!\d+ への答えは届けられない: .*「完了」なら通る \(タスクを閉じるだけで、agent には何も届けない\)。この報告は 1 時間で取り下げられる。何も変えていない。$/u,
		);
		run.later(61 * 60_000);
		run.service.observe();
		expect(run.service.escalation(report.id)?.withdrawn?.note).toBe(HOUR_NOTE);
		const bug = run.service.raise({
			origin: "leader",
			kind: "devhub_bug",
			recommendation: REC,
			taskId: task.id,
			title: "不具合",
			markdown: BODY,
		});
		run.service.observe();
		expect(run.service.escalation(bug.id)?.withdrawn).toBeUndefined();
		run.service.withdraw(bug.id, "済んだ");
		const again = (await run.service.finishTask(task.id, {
			markdown: REVIEW_BODY,
		}))!.escalation!;
		await run.service.answer(again.id, "完了", "完了");
		await tick();
		expect(run.service.taskFinished(task.id)).toBe(true);
	});

	it("stopped, lets its task go on as any other: the next agent is a GUI one", async () => {
		const run = world({
			managed: true,
			worker: { status: "idle", presentation: "tui" },
		});
		const task = run.service.newTask({ title: "移行" });
		run.store.bind(task.id, [{ agentId: WORKER, name: "agent w" }], 0);
		run.service.observe();
		expect(run.service.taskStates().get(task.id)).toMatchObject({
			kind: "waiting",
			why: { kind: "unreadable" },
		});
		run.agents.splice(
			run.agents.findIndex((one) => one.id === WORKER),
			1,
		);
		run.service.observe();
		await tick();
		expect(run.service.taskStates().get(task.id)).not.toMatchObject({
			why: { kind: "unreadable" },
		});
	});
});

describe("an agent going on with a member's session from the window, before observe takes the record to it (recordTakes)", () => {
	const settle = () => new Promise((resolve) => setImmediate(resolve));
	const NEXT = "b0b00000-0000-4000-8000-000000000000";
	const ASK: QuestionAsk = {
		request: "q1",
		questions: [
			{
				id: "方式",
				header: "方式",
				text: "どちらで?",
				options: [
					{ label: "一括", description: "一度に", preview: undefined },
					{ label: "段階", description: "少しずつ", preview: undefined },
				],
				multiSelect: false,
				allowsOther: true,
			},
		],
	};
	/**
	 * Task bound to WORKER on session s-1; WORKER closes and B continues
	 * s-1 from the window (managed: adopted). No save has run since, so
	 * the record still names WORKER.
	 */
	const setup = () => {
		const run = world();
		const task = run.service.newTask({ title: "続き" });
		run.service.bindTask(task.id, [WORKER]);
		observeAll(run.service, [{ ...followed(WORKER), session: "s-1" }]);
		run.agents.splice(
			run.agents.findIndex((one) => one.id === WORKER),
			1,
		);
		run.agents.push({
			id: NEXT,
			name: "B",
			workspaceId: "w",
			workspaceLabel: "w",
			status: "idle",
			stopping: false,
			presentation: "gui",
			managed: true,
			kind: "claude",
			session: "s-1",
		});
		return { run, task };
	};

	it("counts B's turn for the task: in progress, and no nag goes out while it works", async () => {
		const { run, task } = setup();
		run.status(NEXT, "working");
		for (let i = 0; i < 3; i += 1) {
			run.later(61_000);
			await settle();
		}
		expect(run.service.task(task.id)?.agents[0]?.agentId).toBe(WORKER);
		expect(run.service.taskStates().get(task.id)?.kind).toBe("processing");
		expect(run.to.filter((one) => one.text.includes("止まったままで"))).toEqual(
			[],
		);
	});

	it("keeps the person's direct talk with B on the record that takes it: held, said once, ended", () => {
		const { run, task } = setup();
		expect(run.service.setDirectTalk(NEXT, true)).toBeDefined();
		expect(run.service.isDirectTalk(NEXT)).toBe(true);
		expect(run.service.task(task.id)?.agents[0]?.directTalk).toBeDefined();
		// Already in it: nothing said again.
		expect(run.service.setDirectTalk(NEXT, true)).toBeUndefined();
		run.service.setDirectTalk(NEXT, false);
		expect(run.service.isDirectTalk(NEXT)).toBe(false);
		expect(run.service.task(task.id)?.agents[0]?.directTalk).toBeUndefined();
	});

	it("gives B's question to the leader as the task's member's", async () => {
		const { run, task } = setup();
		run.status(NEXT, "working");
		const agent = run.agents.find((one) => one.id === NEXT) as {
			question?: unknown;
		};
		agent.question = ASK;
		run.status(NEXT, "waiting");
		run.later(61_000);
		await settle();
		const lines = run.sent.filter((one) => one.includes("[member.question]"));
		expect(lines).toHaveLength(1);
		expect(lines[0]).toContain(`%${String(task.id)}`);
		expect(run.to.filter((one) => one.text.includes("止まったままで"))).toEqual(
			[],
		);
	});
});

describe("a member that takes nothing written to it and says nothing (memberStateOf: stuck, silent)", () => {
	it("is said once on the log after 10 minutes, and again only after a new silence", () => {
		const run = world();
		const task = run.service.newTask({ title: "黙る" });
		run.service.bindTask(task.id, [WORKER]);
		const agent = run.agents.find((one) => one.id === WORKER) as {
			silentSince?: number;
		};
		const silent = () =>
			run.logs.filter((one) => one.includes("stuck (silent)"));
		agent.silentSince = run.clock.now;
		run.status(WORKER, "working");
		run.later(9 * 60_000);
		run.service.observe();
		expect(silent()).toEqual([]);
		run.later(61_000);
		run.service.observe();
		run.later(61_000);
		run.service.observe();
		expect(silent()).toEqual([
			`[devhub] %${String(task.id)}: its member has not taken a message written to it, nor said anything, for 10 minutes: stuck (silent)`,
		]);
		// It takes it: not silent; a new message waits 10 minutes, said again.
		delete agent.silentSince;
		run.service.observe();
		agent.silentSince = run.clock.now;
		run.service.observe();
		run.later(10 * 60_000);
		run.service.observe();
		expect(silent()).toHaveLength(2);
	});
});
