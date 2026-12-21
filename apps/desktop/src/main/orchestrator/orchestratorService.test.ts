import { SAVING_FORK_CAP } from "./mode.js";
import type { BlockedByWrite, LinkedDue } from "./githubItems.js";
import {
	FORK_CAP,
	FAILED_HOLD_MS,
	FORK_TURN_WAIT_MS,
	NoRouterSession,
	type ForkTurn,
	summaryLine,
} from "./forks.js";
import { answerAbout, answeredNext } from "./events.js";
import { boardEscalations } from "../../ipc/contract.js";
import { charterFor } from "./orchestratorCharter.js";
import { directEnterMessage, directLeaveMessage } from "./memberMessages.js";
import { describe, expect, it } from "vitest";
import { INJECTED_TEXTS, injected } from "../../model/injectedTexts.js";
import type { PermissionAsk, QuestionAsk } from "../../model/conversation.js";
import {
	DEFAULT_AUTO_OFF,
	DEFAULT_ORCHESTRATOR,
	type OrchestratorConfig,
} from "../../model/orchestratorSettings.js";
import { CardGoneError } from "./cardGone.js";
import { TASKS_FILE, TaskStore } from "./taskStore.js";
import {
	existsSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { mkdtemp, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { localRuntime } from "../runtime/registry.js";
import { runGit, type GitCommand } from "../shell/git.js";
import { disposeWorktreeFolder } from "../shell/worktreeFolder.js";
import { checkTaskWorktrees } from "../shell/taskWorktrees.js";
import { worktreeRemoval } from "../cli/tell/windowActs.js";
import { join } from "node:path";
import {
	keepPictures,
	pictureFolder,
	releaseFolders,
} from "./personPictures.js";
import { makeTempDir } from "../../model/testTemp.js";
import { MEMORY_LINES } from "../../model/leaderMemory.js";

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
/**
 * What an assignment means, said by a workflow (statiolake/devhub#248): an
 * open Issue not assigned to the viewer waits, nobody nudged, in a paused
 * state named for it. Nothing built in reads an assignee.
 */
const THEIRS = {
	name: "担当が他の人",
	work: "paused" as const,
	when: [
		{ fact: "issue.state" as const, equals: "open" },
		{ fact: "issue.assigned_to_me" as const, equals: false },
	],
};
/** acme/7's workflow with `THEIRS`: any other Issue is worked on. */
const assignmentWorkflows = {
	"acme/7": [THEIRS, { name: "work", work: "active" as const, when: [] }],
};
import { taskRef } from "../../model/plan.js";
import type { StartCommand, Task } from "../../model/tasks.js";
import type { CommandRun, GateCondition } from "../../model/gateConditions.js";
import type { InvariantAgent, ItemFacts, PullFacts } from "./invariant.js";
import { tasksFromJson } from "../../model/tasks.js";
import { migrateTasksV5 } from "../../model/taskMigration.js";
import { UNREAD_CARDS } from "../../model/taskState.js";
import { CONDITION_GONE_NOTE, RUNNING_NOTE } from "../../model/forMaster.js";
import {
	escalationState,
	isDraft,
	isHeld,
	DONE_YES,
	isOpen,
	isPending,
	latestAgentOf,
	TASK_CLOSED_NOTE,
	YES_REPLY,
	LIMIT_WAIT,
	LIMIT_REOPEN,
	BROWSER_DECLINE,
	SUPPRESS_NO,
	SUPPRESS_YES,
	escalationAnswers,
} from "../../model/escalations.js";
import {
	LISTED_WITHOUT_NARROWING,
	OrchestratorService,
	escalationWire,
	RECHECK_NOTE,
	INTERRUPT_GRACE_MS,
	TROUBLE_READING_MS,
	LeftoverWork,
	orderInversions,
	type LiveAgent,
	type OwnFailure,
	type OrchestratorServicePorts,
	questionRule,
} from "./orchestratorService.js";
import { WAIT_CHECK_MS } from "./waitWatch.js";
import type { TurnWords } from "../../model/turns.js";
import {
	OBSERVED_KINDS,
	STANDING_KINDS,
	taskStandings,
	type Standing,
	type StandingKind,
	QUOTED_WORDS_CHARS,
} from "../../model/standing.js";
import {
	TROUBLE_ACTIONS,
	troubleOpen,
	TROUBLE_REVIEW_MS,
	troubleRef,
	stopKey,
} from "../../model/troubles.js";
import { HANDOVER_MS } from "./handover.js";
import { ConversationFake } from "./conversationFake.testKit.js";
import { GitHubItemSource } from "./githubItems.js";
import { answerFrom, url as githubUrl } from "./githubFake.testKit.js";

import type { LiveTaskAgent } from "../../model/tasks.js";

/** A message to the main leader without the leader's memory DevHub puts after it (#329). */
const withoutMemory = (text: string): string =>
	text.split("\n\n---\n\n■ リーダーの記憶")[0]!;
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
		(one) => STANDING_KINDS[one.kind].first === "leader",
	);
}

/** The open trouble DevHub raised for `notice` (its master's rung), if any. */
function troubleFor(
	run: { readonly service: OrchestratorService },
	notice: Standing,
): number | undefined {
	// The ladder's history, or DevHub's report for the row's condition (a
	// cleanup's hold, #206).
	return run.service.troubles().find((one) => {
		const raised = one.ladder ?? one.condition;
		return (
			troubleOpen(one) &&
			raised?.subject === notice.subject &&
			raised.kind === notice.kind &&
			raised.marks === notice.marks
		);
	})?.id;
}

/** Task `id`'s rows of the ledger to its member: its observations. */
function forMemberOf(
	run: { readonly store: TaskStore },
	id: number,
): readonly Standing[] {
	return taskStandings(run.store.standings(), id).filter(
		(one) => STANDING_KINDS[one.kind].first === "member",
	);
}

/**
 * Task `id`'s rows to its member observed on its cards (`OBSERVED_KINDS`),
 * each as `<kind> <marks>`: the no_progress row DevHub keeps beside them
 * while the task does not move is not what these tests look at.
 */
function memberKeys(run: { readonly store: TaskStore }, id: number): string[] {
	return forMemberOf(run, id)
		.filter((one) => OBSERVED_KINDS.has(one.kind))
		.map((one) => `${one.kind} ${one.marks}`);
}

/**
 * A new conversation comment by someone else on card `url` (a real
 * `comment` event for its task's member): its comments read first as they
 * are (a baseline, never news) when they were not read yet, then one more.
 */
function commentOn(
	run: {
		readonly invariant: { items: ItemFacts[] | undefined };
		later: (ms: number) => void;
	},
	url: string,
): void {
	const set = (comments: ItemFacts["comments"]) => {
		run.invariant.items = (run.invariant.items ?? []).map((one) =>
			one.item.url === url ? { ...one, comments } : one,
		);
	};
	const before = run.invariant.items?.find((one) => one.item.url === url)
		?.comments?.count;
	if (before === undefined) {
		set({ count: 0 });
		run.later(61_000);
	}
	const count = (before ?? 0) + 1;
	set({
		count,
		last: {
			url: `${url}#issuecomment-${String(count)}`,
			author: "carol",
			devhub: false,
			mine: false,
		},
	});
}

/**
 * Whether escalation `one` is on a tracking task of its own
 * (docs/orchestrator.md, "Tracking tasks"): what names no task, or cannot
 * be shown on its own.
 */
function onTracking(
	run: { readonly store: TaskStore },
	one: { readonly taskId: number },
): boolean {
	return run.store.task(one.taskId)?.tracking === true;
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
 * Whether `each` is the main leader's copy of the master's answer to
 * escalation `id` (docs/orchestrator.md, "What reaches the main leader"):
 * one message, the summary with the words under it
 * (`!12 (%3) にマスターが答えました。…`) — not the answer's delivery.
 */
function isLeaderCopy(each: { readonly text: string }, id: number): boolean {
	return each.text.startsWith(`!${String(id)} (%`);
}

/** The heading over the master's words in the main leader's copy of an answer. */
const LEADER_WORDS_HEAD = INJECTED_TEXTS.answered_words.text;

/** The deliveries of the answer to escalation `id` the main leader got: its copy aside. */
function answerDeliveries(
	run: {
		readonly to: readonly {
			readonly agent: string;
			readonly text: string;
			readonly origin?: string;
			readonly pictures?: readonly string[];
		}[];
	},
	id: number,
) {
	return run.to.filter(
		(each) =>
			each.agent === ORCH &&
			each.text.startsWith(`!${String(id)} `) &&
			!isLeaderCopy(each, id),
	);
}

/**
 * A service, its live agents (idle),
 * and what the invariant reads: the board's Issues and each agent's flag.
 */
/** A board the service publishes (`ports.publish`). */
type OrchestratorBoard = Parameters<
	ConstructorParameters<typeof OrchestratorService>[0]["publish"]
>[0];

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
		/**
		 * A raise stays the task's draft until a pass shows it, as in the
		 * app. Absent: each `raise` is followed by one pass (`observe`), and
		 * one still a draft after it throws (the tests below were written
		 * when a raise was shown at once: their raiser and member stopped).
		 */
		drafts?: boolean;
		/** Whether the gate rule applies; absent: only when items or lanes are given. */
		gateRule?: boolean;
		/** The on-demand read of one card (`readCards`); absent: none. */
		readCard?: (url: string) => Promise<unknown>;
		/** Each board the service publishes; absent: dropped. */
		publish?: ConstructorParameters<typeof OrchestratorService>[0]["publish"];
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
		/** Puts a finished task's work away (`finishTaskWork`); absent: none. */
		finishTaskWork?: ConstructorParameters<
			typeof OrchestratorService
		>[0]["finishTaskWork"];
		/** Reads what is left in a task's worktrees (`readLeftovers`); absent: never read. */
		readLeftovers?: ConstructorParameters<
			typeof OrchestratorService
		>[0]["readLeftovers"];
		/** `[orchestrator.purposes]`; absent: none. */
		purposes?: OrchestratorConfig["purposes"];
		/** DevHub's version now (`devhubVersion`); absent: not known. */
		version?: () => string | undefined;
		/** The `quick_text` step (`summarize`); absent: none. */
		summarize?: (prompt: string) => Promise<string>;
		/** The screener's one-shot step (`screener`); absent: none. */
		screener?: (prompt: string) => Promise<string | undefined>;
		/** What a member is doing (`activity`); absent: not read. */
		activity?: (agentId: string) => string | undefined;
		workflows?: OrchestratorConfig["github"]["workflows"];
		changeWorkflowPlacement?: ConstructorParameters<
			typeof OrchestratorService
		>[0]["changeWorkflowPlacement"];
		/**
		 * When a send to `agent` is taken (`deliver`'s promise, as the
		 * agents' round settles it); absent: at once (in a microtask).
		 */
		taken?: (agent: string) => Promise<boolean> | undefined;
		/**
		 * The agents' conversations it starts on (a restart of DevHub: the
		 * CLIs went on); absent: none yet.
		 */
		conversations?: Map<string, ConversationFake>;
		/** Ports besides, as the app gives them (`closeAgent`, …). */
		ports?: Partial<OrchestratorServicePorts>;
	} = {},
) {
	/** The wait commands run, each until the test settles it. */
	const commands: {
		command: string;
		machine?: string;
		folder?: string;
		cancelled: boolean;
		/** Its exit code, or how it ended otherwise (`CommandRun`). */
		settle: (code: number | CommandRun) => void;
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
	/** When each send was written (its id's), for the router's silent clock. */
	const writtenAt = new Map<string, number>();
	const logs: string[] = [];
	/** DevHub's own failures on the アプリ内通知 now, by key (`report` / `resolve`). */
	const notices = new Map<string, OwnFailure>();
	/** Each message with who it went to (and the person's pictures with it). */
	const to: {
		agent: string;
		text: string;
		pictures?: readonly string[];
		origin?: string;
	}[] = [];
	/** Where the person's pictures are kept (`keepPictures`). */
	const devhubRoot = makeTempDir("devhub-pictures-");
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
		/** Linked items the GitHub source has not read, due a read on demand (`due`). */
		due: undefined as LinkedDue | undefined,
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
		deliver: (agent, text, pictures, origin) => {
			to.push({
				agent,
				text,
				...(pictures === undefined || pictures.length === 0
					? {}
					: { pictures }),
				...(origin === undefined ? {} : { origin }),
			});
			sent.push(text);
			// Written once the agent took it, at the receipt its facts reach
			// on a later reading (`facts`); one it refused never reached the
			// CLI.
			const write = () => {
				writtenAt.set(conversation(agent).write(text), clock.now);
				return { written: conversation(agent).written.length };
			};
			const took = options.taken?.(agent);
			if (took === undefined) {
				const receipt = write();
				// The router's words taken at once, at their receipt (its turn
				// is read off its facts, `ForkPool`); a member's a moment later.
				return agent === ORCH ? receipt : Promise.resolve(receipt);
			}
			return took.then((ok) => (ok ? write() : false));
		},
		keepPictures: (subject, prefix, pictures) =>
			keepPictures(pictureFolder(devhubRoot, subject), prefix, pictures),
		releaseFolders: (held) => {
			releaseFolders(devhubRoot, held);
		},
		report: (key: string, failure: OwnFailure) => {
			notices.set(key, failure);
		},
		resolve: (key: string) => {
			notices.delete(key);
		},
		log: (line: string) => {
			logs.push(line);
		},
		...(options.version === undefined
			? {}
			: { devhubVersion: options.version }),
		...(options.summarize === undefined
			? {}
			: { summarize: options.summarize }),
		...(options.screener === undefined ? {} : { screener: options.screener }),
		...(options.activity === undefined ? {} : { activity: options.activity }),
		// An agent's words back, from its conversation as the app reads it
		// (`wordsAfterTold`), at once: an agent no longer listed has none.
		lastWords: (agentId, told) =>
			agents.some((one) => one.id === agentId)
				? (conversation(agentId).wordsAfter(told) ?? "not_found")
				: "gone",
		...(options.changeWorkflowPlacement === undefined
			? {}
			: { changeWorkflowPlacement: options.changeWorkflowPlacement }),
		acknowledged: (agentId, id) => read.push([agentId, id]),
		publish: options.publish ?? (() => undefined),
		personMessage: () =>
			Promise.resolve(
				last() ?? {
					...(cursor.value === undefined ? {} : { since: cursor.value }),
					...(cursor.text === undefined ? {} : { text: cursor.text }),
				},
			),
		invariant: () => ({
			...(invariant.due === undefined ? {} : { due: invariant.due }),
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
			let settle: (ran: CommandRun) => void = () => undefined;
			const exit = new Promise<CommandRun>((done) => {
				settle = done;
			});
			const run = {
				command,
				...(machine === undefined ? {} : { machine }),
				...(folder === undefined ? {} : { folder }),
				cancelled: false,
				settle: (code: number | CommandRun) =>
					settle(
						typeof code === "number"
							? { kind: "exited", code, stderr: "" }
							: code,
					),
			};
			commands.push(run);
			return {
				exit,
				cancel: () => {
					run.cancelled = true;
					settle({ kind: "not_run", reason: "cancelled" });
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
		...(options.finishTaskWork === undefined
			? {}
			: { finishTaskWork: options.finishTaskWork }),
		...(options.readLeftovers === undefined
			? {}
			: { readLeftovers: options.readLeftovers }),
		...(options.runStart === undefined ? {} : { runStart: options.runStart }),
		...(options.branchHeads === undefined
			? {}
			: { branchHeads: options.branchHeads }),
		// On, as the tests below were written; a launch starts off.
		mode: options.mode ?? "full",
		...options.ports,
	});
	if (options.strictContact !== true) {
		const raise = service.raise.bind(service);
		service.raise = (request) => {
			const latest = latestAgentOf(store.task(request.taskId!)?.agents ?? []);
			return raise({
				...request,
				...(request.agentId === undefined && latest !== undefined
					? { agentId: latest }
					: {}),
			});
		};
	}
	/** A raise left the task's draft, whatever `drafts` says. */
	const raiseDraft = service.raise.bind(service);
	/** A member's turn runs (`inTurn`): what it raises is a draft until it stops. */
	let turn = false;
	if (options.drafts !== true) {
		const raise = raiseDraft;
		service.raise = (request) => {
			const made = raise(request);
			if (turn) return made;
			service.observe();
			const shown = service.escalation(made.id) ?? made;
			if (isDraft(shown))
				throw new Error(
					`!${String(made.id)} is still a draft after a pass: its raiser or its task's member is not stopped, or the task shows another`,
				);
			return shown;
		};
	}
	// Let each test set up its tasks before the first GitHub observation.
	invariant.items = undefined;
	service.assign(ORCH);
	service.observe();
	invariant.items = options.items as ItemFacts[] | undefined;
	sent.length = 0;
	/**
	 * A round of the agents reads each one's conversation: its `written`,
	 * with the status the same reading has (`AgentInjection.written`). The
	 * facts reach a write only on a reading after it, never in the call
	 * that wrote it.
	 */
	const facts = () => {
		for (const agent of agents as {
			id: string;
			written?: number;
			sending?: boolean;
			silentSince?: number;
		}[]) {
			const known = conversations.get(agent.id);
			if (known === undefined) continue;
			agent.written = known.written.length;
			// The router's words untaken read as sending, silent since the
			// oldest was written (`AgentInjection.inFlight`, `silentSince`):
			// its turns are read off them. A member's are the tests' to set.
			if (agent.id !== ORCH) continue;
			if (known.sending.length > 0) {
				agent.sending = true;
				agent.silentSince = Math.min(
					...known.sending.map((id) => writtenAt.get(id) ?? clock.now),
				);
			} else {
				delete agent.sending;
				delete agent.silentSince;
			}
		}
	};
	/** What one round of the agents reads of `id`, and its conversation with it; nothing observed. */
	const setStatus = (id: string, to: string, maintenance = false) => {
		const agent = agents.find((one) => one.id === id) as {
			status: string;
			maintenance?: boolean;
			lastTurn?: string;
		};
		// A turn that ends is the conversation's last turn: completed, or
		// failed into an error (`LiveAgent.lastTurn`).
		if (agent.status === "working" && to !== "working")
			agent.lastTurn = to === "error" ? "failed" : "completed";
		agent.status = to;
		if (maintenance) agent.maintenance = true;
		else delete agent.maintenance;
		conversation(id).status(to, maintenance);
		facts();
	};
	const status = (id: string, to: string, maintenance = false) => {
		setStatus(id, to, maintenance);
		clock.now += 1_000;
		service.observe();
	};
	/**
	 * The router's CLI takes what it was written and ends its turn on it:
	 * the turns it carries are over, and the rows they say counted.
	 */
	const routerDone = () => {
		status(ORCH, "working");
		status(ORCH, "idle");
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
	/** Time passes, the agents' rounds with it (their facts read), and a pass. */
	const later = (ms: number) => {
		clock.now += ms;
		if (ms > 0) facts();
		service.observe();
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
	/**
	 * A member acts as a real one does, inside a turn: what DevHub sent it
	 * (the nag at its bind) taken and read back, `act` done while its turn
	 * runs (what it raises a draft, `turn`), and the turn over. A member is
	 * never idle and raising while DevHub's words to it are on their way
	 * (`#memberBusy`).
	 */
	const inTurn = async <T>(act: () => T | Promise<T>, member = WORKER) => {
		await new Promise((resolve) => setImmediate(resolve));
		status(member, "working");
		turn = true;
		try {
			return await act();
		} finally {
			turn = false;
			status(member, "idle");
		}
	};
	/** `inTurn`, raising: shown once the member stopped. */
	const raiseInTurn = async (
		request: Parameters<OrchestratorService["raise"]>[0],
	) => {
		const agent =
			request.agentId ??
			latestAgentOf(store.task(request.taskId!)?.agents ?? []);
		if (agent === undefined) throw new Error("raiseInTurn: no member to raise");
		const made = await inTurn(
			() => raiseDraft({ ...request, agentId: agent }),
			agent,
		);
		const shown = service.escalation(made.id) ?? made;
		if (isDraft(shown))
			throw new Error(
				`!${String(made.id)} is still a draft once its raiser stopped`,
			);
		return shown;
	};
	/**
	 * Raised, and shown once what DevHub sent the task's member before it
	 * (the nag at its bind) is taken and its turn on it over: a draft waits
	 * while a member's run is on its way (`#memberBusy`). Shown at once
	 * when nothing is on its way.
	 */
	const raiseShown = async (
		request: Parameters<OrchestratorService["raise"]>[0],
	) => {
		const made = raiseDraft(request);
		if (!isDraft(service.escalation(made.id) ?? made)) {
			service.observe();
			return service.escalation(made.id) ?? made;
		}
		service.observe();
		if (isDraft(service.escalation(made.id) ?? made)) {
			await new Promise((resolve) => setImmediate(resolve));
			const member = latestAgentOf(store.task(request.taskId!)?.agents ?? []);
			if (member === undefined) throw new Error("raiseShown: no member");
			status(member, "working");
			status(member, "idle");
		}
		const shown = service.escalation(made.id) ?? made;
		if (isDraft(shown))
			throw new Error(
				`!${String(made.id)} is still a draft once its member's turn on DevHub's words is over`,
			);
		return shown;
	};
	return {
		service,
		store,
		notices,
		sent,
		to,
		read,
		clock,
		raiseDraft,
		raiseInTurn,
		raiseShown,
		inTurn,
		status,
		setStatus,
		routerDone,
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
			awaiting: 0,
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

	it("reads a step through: no pull request is each pull fact's absence, and details not read leave the task 未読 with why, never an undecided step (#171)", () => {
		const url = "https://github.com/acme/app/pull/5";
		const known: PullFacts = { number: 5, url, state: "open" };
		// Paused steps: no member is asked for, so no leader turn about
		// the task (確認中, which outranks 未読) stands in the way.
		const workflows = {
			"acme/7": [
				{
					name: "approved",
					work: "paused" as const,
					when: [{ fact: "pull.review" as const, equals: "approved" }],
				},
				{
					name: "unreviewed",
					work: "paused" as const,
					when: [
						{ fact: "pull.review" as const, equals: "approved", not: true },
					],
				},
			],
		};
		const run = world({
			items: [
				issue({ related: [url] }),
				{
					item: { repo: "acme/app", number: 5, url },
					kind: "pr",
					state: "open",
					assignedToMe: false,
					projects: [],
					pull: known,
				},
			],
			workflows,
		});
		const task = run.service.newTask({ title: "Work", issue: ISSUE_URL });
		const wire = () => run.service.taskWire(run.service.task(task.id)!);
		run.service.observe();
		// No pull request linked: pull.review is none, so a step is read.
		expect(wire().workflow).toMatchObject({
			status: "matched",
			name: "unreviewed",
		});
		// Linked, its details not read: a card not read — 未読, being read.
		withPulls(run, run.service.task(task.id)!, [url]);
		expect(wire().workflow).toMatchObject({
			status: "unread",
			unread: { kind: "reading" },
		});
		expect(wire().state).toBe("unread");
	});

	/** A workflow whose "publish" state needs the proceed of "deliverable", with a PR. */
	const approvalWorld = (
		head = "abc1234",
		ports: Pick<
			NonNullable<Parameters<typeof world>[0]>,
			"readCard" | "publish"
		> = {},
	) => {
		const url = "https://github.com/acme/app/pull/5";
		const pull = (sha: string): PullFacts => ({
			number: 5,
			url,
			state: "open",
			review: "none",
			checks: "passing",
			unresolved: 0,
			awaiting: 0,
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
			...ports,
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
		run.service.bindTask(task.id, [WORKER], "primary");
		run.service.observe();
		const ask = (step = "deliverable") => run.raiseInTurn(asking(step));
		const asking = (
			step?: string,
		): Parameters<OrchestratorService["raise"]>[0] => ({
			origin: "member",
			// Naming a step makes it the step's approval; none, a question.
			kind: step === undefined ? ("question" as const) : ("approval" as const),
			...(step === undefined ? {} : { step }),
			taskId: task.id,
			title: "公開に進んでよいか",
			markdown: REVIEW_BODY,
			agentId: WORKER,
		});
		// The leader's screening turn ends on its verdict.
		const release = (id: number) => {
			const released = run.service.screen(id, {
				verdict: "release",
				by: "leader-1",
				reason: "成果物の公開",
			});
			run.routerDone();
			return released;
		};
		const moveHead = (sha: string, lane = "Preparation") => {
			head = sha;
			run.invariant.items = items(lane, sha);
			run.service.observe();
		};
		const workflow = () =>
			run.service.taskWire(run.service.task(task.id)!).workflow;
		return { run, task, ask, asking, release, moveHead, url, workflow };
	};

	it("a state with approval = <step> is entered only with the person's すすめてよい on a proceed for that step; DevHub recorded the PR head as it was raised", async () => {
		const { run, task, ask, asking, workflow } = approvalWorld();
		await expect(run.service.enterWorkflow(task.id, "publish")).rejects.toThrow(
			/工程 "deliverable" のマスターの許しが要ります/u,
		);
		// Its step is a state's approval, never a state's name: one that is
		// not is refused, naming the steps it has (statiolake/project-items#375:
		// asked as a plain question, the screener sent it back for --step
		// again, round in a circle).
		expect(() => run.raiseDraft(asking("prepare"))).toThrow(
			/--step prepare は %1 のワークフローの工程 \(deliverable\) ではありません/u,
		);
		// Straight to the board, unscreened (`screenedKind`), its premise
		// taken as it is raised.
		const report = await ask();
		const released = run.service.escalation(report.id)!;
		expect(released).not.toHaveProperty("screening");
		expect(released).toMatchObject({
			kind: "approval",
			step: "deliverable",
			question: { options: ["すすめてよい", "直してほしい"] },
			premise: {
				branches: { "https://github.com/acme/app/pull/5": "abc1234" },
			},
		});
		// Its buttons are its kind's (the CLI takes no --option with --step),
		// and the approving one is the answer that goes on
		// (statiolake/project-items#244).
		expect(escalationAnswers(released)).toEqual({
			default: "すすめてよい",
			alternatives: ["直してほしい"],
		});
		// On the board: only the person answers it.
		await expect(
			run.service.answerFor(report.id, "すすめてよい", {
				agentId: ORCH,
				reason: "x",
			}),
		).rejects.toThrow(/はマスターのボードにあり、答えるのはマスターだけです/u);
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

	it("an escalation with no --step is a plain question, even with one step in the workflow: no button of its own, and 「すすめてよい」 in words records nothing (#194)", async () => {
		const { run, task, asking, release } = approvalWorld();
		const report = await run.raiseInTurn(asking());
		const shown = release(report.id);
		expect(shown.step).toBeUndefined();
		expect(shown.kind).toBe("question");
		expect(shown.question.options ?? []).toEqual([]);
		await run.service.answer(report.id, "すすめてよい");
		expect(
			run.service.task(task.id)?.approvals?.["deliverable"],
		).toBeUndefined();
		await expect(run.service.enterWorkflow(task.id, "publish")).rejects.toThrow(
			/工程 "deliverable" のマスターの許しが要ります/u,
		);
	});

	it("すすめてよい pressed with words written: the step is recorded, and the leader gets the option with the words as its supplement", async () => {
		const { run, task, ask } = approvalWorld();
		const report = await ask();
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

	it("the person's answer shows at once, while its premise is read from GitHub: answered, and its task 確認中 (Issue #155)", async () => {
		let reading: (() => void) | undefined;
		const boards: OrchestratorBoard[] = [];
		const { run, task, ask } = approvalWorld("abc1234", {
			// GitHub answers the pull request's head only when told to.
			readCard: () =>
				new Promise<unknown>((resolve) => {
					reading = () => {
						resolve(undefined);
					};
				}),
			publish: (board) => {
				boards.push(board);
			},
		});
		const onBoard = (board: OrchestratorBoard) => {
			const one = [...board.answer, ...board.inProgress, ...board.waiting]
				.filter((each) => each.id === task.id)
				.at(0);
			return {
				state: one?.plan.place?.kind,
				escalation: one?.escalations.find((each) => each.id === report.id)
					?.state,
			};
		};
		const report = await ask();
		const shown = () => {
			const one = run.service.taskWire(run.service.task(task.id)!);
			return {
				state: one.plan.place?.kind,
				escalation: one.escalations.find((each) => each.id === report.id)
					?.state,
			};
		};
		expect(shown()).toEqual({ state: "answer", escalation: "open" });
		boards.length = 0;
		const answering = run.service.answer(
			report.id,
			"すすめてよい",
			"すすめてよい",
		);
		// Before GitHub answers: published answered, its task 確認中 — the
		// person's click took effect.
		expect(reading).toBeDefined();
		expect(onBoard(boards.at(-1)!)).toEqual({
			state: "checking",
			escalation: "answered",
		});
		expect(shown()).toEqual({ state: "checking", escalation: "answered" });
		expect(run.service.escalation(report.id)!.answer).toBeUndefined();
		// A second answer meanwhile is refused, loudly.
		await expect(
			run.service.answer(report.id, "直してほしい", "直してほしい"),
		).rejects.toThrow(/二度目の答えは受け付けない/u);
		reading!();
		await answering;
		expect(run.service.task(task.id)?.approvals).toMatchObject({
			deliverable: { escalation: report.id, head: "abc1234" },
		});
		expect(shown()).toEqual({ state: "checking", escalation: "answered" });
		expect(
			run.sent.some((text) => text.startsWith(`!${String(report.id)} `)),
		).toBe(true);
	});

	it("no approval closes a task: すすめてよい, the move it lets, and every other answer leave it open; only 完了 on its done does", async () => {
		const { run, task, ask, moveHead } = approvalWorld();
		const report = await ask();
		await run.service.answer(report.id, "すすめてよい", "すすめてよい");
		moveHead("abc1234", "Publishing");
		run.later(61_000);
		await new Promise((resolve) => setImmediate(resolve));
		expect(run.service.task(task.id)?.done).toBeUndefined();
		// A yes to anything else: open still. (Raised once the leader's turn
		// on the answer is over: no draft is shown before; shown once the
		// member's turn on the nag that went meanwhile is over.)
		run.routerDone();
		const other = run.raiseDraft({
			origin: "leader",
			kind: "question",
			recommendation: REC,
			taskId: task.id,
			title: "トークン",
			markdown: BODY,
		});
		await new Promise((resolve) => setImmediate(resolve));
		run.status(WORKER, "working");
		run.status(WORKER, "idle");
		expect(escalationState(run.service.escalation(other.id)!)).toBe("open");
		await run.service.answer(other.id, YES_REPLY, YES_REPLY);
		run.later(61_000);
		await new Promise((resolve) => setImmediate(resolve));
		expect(run.service.task(task.id)?.done).toBeUndefined();
	});

	it("never withdraws a member's escalation when its task's workflow state moves: only the re-check and its member running take one off", async () => {
		const { run, ask, moveHead } = approvalWorld();
		const report = await ask();
		expect(report).not.toHaveProperty("workflowState");
		moveHead("abc1234", "Blocked");
		const still = run.service.escalation(report.id)!;
		// A step's approval is on the board as it is raised (`screenedKind`):
		// still there.
		expect(escalationState(still)).toBe("open");
		expect(still.withdrawn).toBeUndefined();
	});

	it("a proceed for a step its approval keeps the Issue out of (unmatched) is not withdrawn by that very state: no correction to its member, no workflow_unmatched to the leader while it is open, the notice once it is closed (#175)", async () => {
		const { run, task, asking, moveHead, workflow } = approvalWorld("abc1234", {
			readCard: async () => undefined,
		});
		const corrections = () =>
			run.to.filter(
				(one) =>
					one.agent === WORKER &&
					one.text.includes("Issue がどの工程にも当てはまりません"),
			).length;
		const notices = () =>
			run.sent.filter((one) => one.includes("workflow_unmatched")).length;
		const before = notices();
		// The member's turn: it moves the Issue to the step that needs the
		// approval, finds it cannot enter it, and asks for the approval.
		const report = await run.inTurn(() => {
			moveHead("abc1234", "Publishing");
			return run.raiseDraft({ ...asking("deliverable"), agentId: WORKER });
		});
		expect(workflow()).toMatchObject({ status: "unmatched" });
		await new Promise<void>((done) => setImmediate(done));
		run.later(1_000);
		await new Promise<void>((done) => setImmediate(done));
		// Passes, the agents' rounds, the member stopped: the loop must not
		// turn the state the proceed is about against the proceed.
		// A member takes what DevHub writes it and runs a turn on it, as a
		// real one does: that run is what would withdraw the proceed.
		let taken = run.to.filter((one) => one.agent === WORKER).length;
		const memberTakes = () => {
			const now = run.to.filter((one) => one.agent === WORKER).length;
			if (now === taken) return;
			taken = now;
			run.status(WORKER, "working");
			run.status(WORKER, "idle");
		};
		for (let round = 0; round < 5; round += 1) {
			run.later(61_000);
			await new Promise<void>((done) => setImmediate(done));
			run.routerDone();
			memberTakes();
			await new Promise<void>((done) => setImmediate(done));
		}
		const still = run.service.escalation(report.id)!;
		expect(still.withdrawn).toBeUndefined();
		expect(escalationState(still)).toBe("open");
		expect(corrections()).toBe(0);
		expect(notices()).toBe(before);
		expect(
			run.service
				.troubles()
				.filter((one) => one.taskId === task.id && troubleOpen(one)),
		).toEqual([]);
		// Answered with something that records no approval: the state still
		// holds, and the leader is told of it once (level), not again and again.
		await run.service.answer(report.id, "直してほしい", "直してほしい");
		run.routerDone();
		run.later(61_000);
		await new Promise<void>((done) => setImmediate(done));
		expect(notices()).toBe(before + 1);
		run.routerDone();
		run.later(61_000);
		run.routerDone();
		run.later(61_000);
		expect(notices()).toBeLessThanOrEqual(before + 2);
	});

	it("the gate is on entering: staying is never gated (a new head included), leaving consumes the proceed", async () => {
		const { run, task, ask, moveHead, workflow } = approvalWorld();
		const report = await ask();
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
		expect(
			run.service.task(task.id)?.approvals?.["deliverable"],
		).toBeUndefined();
		moveHead("def5678", "Publishing");
		expect(workflow()).toMatchObject({ status: "unmatched" });
	});

	it("直してほしい, words, or a head moved since it was raised record nothing: the answer goes to the leader", async () => {
		for (const answer of ["redo", "words", "moved"] as const) {
			const { run, task, ask, moveHead } = approvalWorld();
			const report = await ask();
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
			).rejects.toThrow(/のマスターの許しが要ります/u);
		}
	});

	it("an approval goes straight to the board, unscreened, whatever its body; with no gated state it names no step", async () => {
		const { run } = approvalWorld();
		const bare = await run.raiseInTurn({
			origin: "member",
			kind: "approval",
			step: "deliverable",
			taskId: 1,
			title: "公開に進んでよいか",
			markdown: BODY,
			agentId: WORKER,
		});
		// A step's approval is the master's alone (statiolake/project-items#349):
		// no screener, no leader's screening; a body with no evidence
		// refuses nothing.
		expect(run.service.escalation(bare.id)).not.toHaveProperty("screening");
		expect(run.service.escalation(bare.id)).toMatchObject({
			kind: "approval",
			step: "deliverable",
		});
		const plain = world({
			items: [issue({ state: "closed" })],
			workflows: {
				"acme/7": [
					{
						name: "done",
						done: "auto",
						when: [{ fact: "issue.state", equals: "closed" }],
					},
				],
			},
		});
		const other = plain.service.newTask({ title: "Work", issue: ISSUE_URL });
		plain.service.bindTask(other.id, [WORKER], "primary");
		plain.service.observe();
		// A task with no steps refuses --step (statiolake/project-items#375).
		expect(() =>
			plain.service.raise({
				origin: "member",
				kind: "approval",
				step: "deliverable",
				taskId: other.id,
				title: "公開に進んでよいか",
				markdown: REVIEW_BODY,
				agentId: WORKER,
			}),
		).toThrow(
			/工程 \(承認の段\) のないタスクなので、--step deliverable は付けられません/u,
		);
		// Without --step it stands: a proceed before what cannot be undone.
		const asked = plain.raiseDraft({
			origin: "member",
			kind: "question",
			taskId: other.id,
			title: "公開に進んでよいか",
			markdown: REVIEW_BODY,
			agentId: WORKER,
		});
		expect(plain.service.escalation(asked.id)).not.toHaveProperty("step");
	});

	const workflows: OrchestratorConfig["github"]["workflows"] = {
		"acme/7": [
			{
				name: "done",
				done: "auto",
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
		run.service.bindTask(task.id, [WORKER], "primary");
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
			/は当てはまる状態でも、入れる入口でもありません/u,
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
				// The write itself leaves another person's Issue alone
				// (`GitHubItemSource.changeWorkflowPlacement`): the entry is
				// offered by the workflow's conditions, and its failure said.
				if (url === OTHER_URL)
					throw new Error("The Issue is assigned to someone else.");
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
			`%${String(a.id)}「A」: 入口の工程「work」に入れました`,
		);
		expect(said.join("\n")).toMatch(
			new RegExp(
				`%${String(b.id)}「B」: 入口の工程「work」に入れられませんでした。工程を直すか task workflow enter で入れてください \\(.*assigned to someone else`,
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

	it("an unmatched state at its turn's end is the leader's workflow_unmatched, once: the member is told nothing, nothing written back (one judgment per fact)", async () => {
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
		run.service.bindTask(task.id, [WORKER], "primary");
		run.status(WORKER, "working");
		remote = {
			...working,
			projects: [{ project: "acme/7", lane: "Other" }],
		};
		// The member moved it in its turn; a poll read it.
		run.invariant.items = [remote];
		run.service.githubPolled();
		run.status(WORKER, "idle");
		await new Promise<void>((done) => setImmediate(done));
		// Its turn's end reads the Issue, once, as any bound member's does.
		expect(reads).toEqual([ISSUE_URL]);
		for (let round = 0; round < 3; round += 1) {
			run.later(61_000);
			await new Promise<void>((done) => setImmediate(done));
			run.routerDone();
		}
		expect(changes).toEqual([]);
		expect(
			run.to.filter(
				(one) =>
					one.agent === WORKER && /工程|workflow_unmatched/u.test(one.text),
			),
		).toEqual([]);
		expect(
			run.sent.filter((one) => one.includes("workflow_unmatched")),
		).toHaveLength(1);
		expect(run.store.standings()).toContainEqual(
			expect.objectContaining({
				kind: "workflow_unmatched",
				rungs: [expect.objectContaining({ to: "leader" })],
			}),
		);
		expect(run.to.map((one) => one.text).join("\n")).not.toMatch(/戻しました/u);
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
	it("tells the idle member the fact when work stops (no_progress), never what to do", () => {
		const run = world({ managed: true });
		const task = run.service.newTask({ title: "ログイン修正" });
		// Made, and no pass yet: 放置 is what a pass finds.
		expect(run.service.taskWire(task).needsAction).toBe("neglected");
		run.service.bindTask(task.id, [WORKER], "primary");
		run.status(WORKER, "working");
		expect(run.service.wire().inProgress.map((one) => one.id)).toEqual([
			task.id,
		]);
		run.status(WORKER, "idle");
		const told = run.to.filter((one) => one.agent === WORKER);
		expect(told).toEqual([
			{
				agent: WORKER,
				text: expect.stringContaining(
					"%1: 作業が止まっています。任された範囲で次の一手を自分で決めて進めてください。",
				),
			},
		]);
		expect(told[0]!.text).not.toMatch(
			/エスカレーション|task done|してください/u,
		);
	});

	it("is 回答待ち exactly while a question on it is open; answered, it is as the plan says", async () => {
		const run = world();
		const task = run.service.newTask({ title: "移行" });
		const one = run.service.raise({
			origin: "leader",
			kind: "question",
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
		// Answered, it is closed (kept, answered).
		expect(escalationState(run.service.escalation(one.id)!)).toBe("answered");
		// A follow-up is a new escalation; an answer again changes nothing.
		await run.service.answer(one.id, "もう一度");
		expect(run.service.escalation(one.id)?.answer?.markdown).toBe("承認する");
		// The task's draft: not shown while the answer is on its way to the
		// leader (`#answerInFlight`).
		const two = run.raiseDraft({
			origin: "leader",
			kind: "question",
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
		run.service.observe();
		expect(isDraft(run.service.escalation(two.id)!)).toBe(true);
		run.service.withdraw(two.id, "不要になった");
		expect(filed(run.service, task.id)).toBe("in_progress");
	});

	it("the re-check: a member's escalation shown is withdrawn, its member told once to look again, and raised again it stands (no hour)", async () => {
		const run = world({ managed: true });
		const task = run.service.newTask({ title: "Slack で X に連絡してよいか" });
		run.service.bindTask(task.id, [WORKER], "primary");
		run.status(WORKER, "working");
		// Raised while it works: the task's draft, shown once it stops.
		const one = run.raiseDraft({
			origin: "member",
			kind: "question",
			taskId: task.id,
			title: "X に連絡してよいか",
			markdown: BODY,
			agentId: WORKER,
		});
		run.service.observe();
		expect(isDraft(run.service.escalation(one.id)!)).toBe(true);
		run.status(WORKER, "idle");
		// Screened on its way up, then released to the board.
		expect(escalationState(run.service.escalation(one.id)!)).toBe("screening");
		run.service.screen(one.id, {
			verdict: "release",
			by: "leader-1",
			reason: "他人への連絡",
		});
		expect(escalationState(run.service.escalation(one.id)!)).toBe("open");
		// The router takes its turns (the screening): no devhub_bug of its own.
		run.status(ORCH, "working");
		run.status(ORCH, "idle");
		const told = () =>
			run.to.filter(
				(each) =>
					each.agent === WORKER &&
					each.text.includes(
						`マスターが一括で確認し直したので !${String(one.id)}「X に連絡してよいか」を取り下げました`,
					),
			);
		// Its age withdraws nothing.
		run.later(3 * 60 * 60_000);
		run.service.observe();
		expect(escalationState(run.service.escalation(one.id)!)).toBe("open");
		expect(run.service.recheck().withdrawn).toEqual([one.id]);
		expect(escalationState(run.service.escalation(one.id)!)).toBe("withdrawn");
		expect(run.service.escalation(one.id)?.withdrawn?.note).toBe(RECHECK_NOTE);
		for (let pass = 0; pass < 5; pass += 1) {
			run.later(60_000);
			run.service.observe();
			await tick();
		}
		// Exactly one message, however many passes follow.
		expect(told()).toHaveLength(1);
		expect(told()[0]!.text).toContain(`escalation reraise ${String(one.id)}`);
		expect(filed(run.service, task.id)).not.toBe("answer");
		// Raised again: a new number, a draft shown at the next pass (its
		// member stopped), to the leader's screening; it stands however long.
		const again = run.service.reraiseEscalation(one.id, WORKER);
		expect(again.id).toBeGreaterThan(one.id);
		expect(isDraft(run.service.escalation(again.id)!)).toBe(true);
		// Shown once the leader's turn on the task (its notices) is over.
		run.routerDone();
		expect(isPending(run.service.escalation(again.id)!)).toBe(true);
		run.later(3 * 60 * 60_000);
		run.service.observe();
		expect(isPending(run.service.escalation(again.id)!)).toBe(true);
	});

	it("the re-check: a leader's escalation withdrawn is told to the leader, once, by a notice about its task; the plan review goes with it", async () => {
		const run = world({ managed: true });
		const task = run.service.newTask({ title: "先に Y をマージするか" });
		run.service.bindTask(task.id, [WORKER], "primary");
		// Its member stopped (none is shown while it runs).
		run.status(WORKER, "idle");
		const one = await run.raiseShown({
			origin: "leader",
			kind: "question",
			recommendation: REC,
			taskId: task.id,
			title: "Y を先にマージしてよいか",
			markdown: BODY,
		});
		expect(run.service.recheck()).toEqual({
			withdrawn: [one.id],
			reviewed: true,
		});
		await tick();
		expect(escalationState(run.service.escalation(one.id)!)).toBe("withdrawn");
		for (let pass = 0; pass < 5; pass += 1) {
			run.later(60_000);
			run.service.observe();
			await tick();
		}
		const told = run.sent.filter(
			(text) =>
				text.includes(`[task.notice] %${String(task.id)}`) &&
				text.includes("report_withdrawn"),
		);
		expect(told).toHaveLength(1);
		expect(told[0]).toContain(
			`マスターが一括で確認し直したので !${String(one.id)}「Y を先にマージしてよいか」を取り下げました`,
		);
		// What raising it anew takes, from the rules `raise` refuses by
		// (statiolake/project-items#387): the leader's contact on a task
		// with agents.
		expect(told[0]).toContain(
			`!${String(one.id)} を escalation new で新しく上げるなら、`,
		);
		expect(told[0]).toContain(
			`%${String(task.id)} にはエージェントがいるので、リーダーが上げるときも --agent が要ります`,
		);
		// Its member is told nothing: the escalation was the leader's.
		expect(
			run.to.filter(
				(each) =>
					each.agent === WORKER && each.text.includes("一括で再確認したため"),
			),
		).toEqual([]);
		// The plan review went now, whatever its half hour.
		expect(run.sent.some((text) => text.includes("timer.review_plan"))).toBe(
			true,
		);
	});

	it("nothing withdraws an escalation by its age: hours open, off or on, across a restart, it stands until the re-check", async () => {
		const first = world({ managed: true });
		const task = first.service.newTask({ title: "止まっていた間" });
		first.service.bindTask(task.id, [WORKER], "primary");
		const one = first.service.raise({
			origin: "member",
			kind: "question",
			taskId: task.id,
			title: "トークンが要る",
			markdown: BODY,
			agentId: WORKER,
		});
		first.later(3 * 60 * 60_000);
		first.service.observe();
		expect(isPending(first.service.escalation(one.id)!)).toBe(true);
		// DevHub restarts 8 hours on, off as every start is.
		const run = world({
			managed: true,
			mode: "off",
			store: readBack(first),
			start: first.clock.now + 8 * 60 * 60_000,
		});
		run.later(60_000);
		run.service.observe();
		await tick();
		expect(isPending(run.service.escalation(one.id)!)).toBe(true);
		run.service.setMode("full");
		run.later(2 * 60 * 60_000);
		run.service.observe();
		await tick();
		expect(isPending(run.service.escalation(one.id)!)).toBe(true);
		run.service.recheck();
		expect(escalationState(run.service.escalation(one.id)!)).toBe("withdrawn");
	});

	it("the re-check leaves the person's draft: one they are typing an answer to stays", () => {
		const run = world();
		const task = run.service.newTask({ title: "下書き" });
		run.service.bindTask(task.id, [WORKER], "primary");
		const one = run.service.raise({
			origin: "leader",
			kind: "question",
			recommendation: REC,
			taskId: task.id,
			title: "進めてよいか",
			markdown: BODY,
		});
		run.service.setTyping([one.id]);
		expect(run.service.recheck().withdrawn).toEqual([]);
		expect(escalationState(run.service.escalation(one.id)!)).toBe("open");
		run.service.setTyping([]);
		expect(run.service.recheck().withdrawn).toEqual([one.id]);
		expect(escalationState(run.service.escalation(one.id)!)).toBe("withdrawn");
	});

	it("a blocking trouble stands, and a CLI's prompt is not raised beside it on the same task nor on a tracking task (a trouble is stronger: never both); a prompt's own stands while the prompt holds, the re-check notwithstanding", async () => {
		const run = world();
		const task = run.service.newTask({ title: "A" });
		run.service.bindTask(task.id, [WORKER], "primary");
		const prompt = (id: string, request: string) => {
			const agent = run.agents.find((each) => each.id === id) as {
				permission?: unknown;
			};
			agent.permission = {
				request,
				what: "rm -rf build",
				choices: [
					{ id: "allow", label: "Allow once", tone: "allow", takesText: false },
				],
			} satisfies PermissionAsk;
			run.status(id, "waiting");
		};
		// A failure reported on the task, blocking it.
		const trouble = run.service.fileTrouble({
			taskId: task.id,
			blocking: true,
			title: "後片付けに失敗した",
			markdown: "後片付けに失敗した",
		});
		// Its member on a prompt: not raised while the report stands — not
		// beside it, nor anywhere else.
		prompt(WORKER, "r1");
		const mine = () =>
			run.service.board().filter((each) => each.taskId === task.id);
		expect(mine()).toEqual([]);
		expect(run.service.board().filter((each) => onTracking(run, each))).toEqual(
			[],
		);
		run.later(3 * 60 * 60_000);
		run.service.observe();
		expect(run.service.trouble(trouble.id)).toMatchObject({
			taskId: task.id,
			blocking: true,
		});
		expect(run.service.trouble(trouble.id)?.handled).toBeUndefined();
		// A prompt's own (observed), on a task showing nothing else: it
		// stands for the prompt, read every pass, so neither its age nor the
		// re-check takes it.
		const other = run.service.newTask({ title: "B" });
		run.service.bindTask(other.id, [OTHER], "primary");
		prompt(OTHER, "r2");
		const theirs = () =>
			run.service.board().filter((each) => each.taskId === other.id);
		const [first] = theirs();
		expect(first).toMatchObject({
			state: "open",
			kind: "question",
			origin: "devhub",
			subject: `permission agent=${OTHER} request=r2`,
		});
		run.later(3 * 60 * 60_000);
		run.service.observe();
		expect(run.service.recheck().withdrawn).toEqual([]);
		expect(theirs()).toMatchObject([{ id: first!.id, state: "open" }]);
	});

	it.each(["dropped", "done"] as const)(
		"a task %s: its escalation was held at once under its blocking trouble (back to its draft, never both); closed, the held one goes with the task; the report is kept, moved to a task of its own, which closes once the report is handled",
		async (close) => {
			const run = world({ managed: true });
			run.service.assign(ORCH);
			const task = run.service.newTask({ title: "移行" });
			run.service.bindTask(task.id, [WORKER], "primary");
			run.status(WORKER, "idle");
			const one = await run.raiseShown({
				origin: "member",
				kind: "question",
				taskId: task.id,
				title: "X に連絡してよいか",
				markdown: BODY,
				agentId: WORKER,
			});
			const trouble = run.service.fileTrouble({
				taskId: task.id,
				blocking: true,
				title: "後片付けに失敗した",
				markdown: "後片付けに失敗した",
				agentId: WORKER,
			});
			// The report is stronger: the escalation is held at once, back to
			// the task's draft.
			expect(run.service.escalation(one.id)?.draft?.held?.trouble).toBe(
				trouble.id,
			);
			expect(run.service.escalation(one.id)?.withdrawn).toBeUndefined();
			run.later(61_000);
			// The task closed: its ledger rows go, and the held one with the
			// task as any draft does; the report does not.
			if (close === "dropped") run.store.drop([task.id], run.clock.now);
			else run.store.complete(task.id, "済み", run.clock.now);
			expect(run.service.escalation(one.id)?.withdrawn?.note).toBe(
				TASK_CLOSED_NOTE,
			);
			expect(
				run.store
					.standings()
					.filter((row) => row.subject === `task ${String(task.id)}`),
			).toEqual([]);
			const moved = run.service.trouble(trouble.id)!;
			expect(moved).toMatchObject({
				blocking: false,
				about: task.id,
				moved: { by: "devhub" },
			});
			expect(moved.handled).toBeUndefined();
			const own = run.store.requireTask(moved.taskId);
			expect(own.tracking).toBe(true);
			// Its age does not take it; its task stays until it is handled.
			run.later(3 * 60 * 60_000);
			run.service.observe();
			await tick();
			expect(run.service.task(own.id)).toBeDefined();
			expect(
				run.service
					.taskWire(run.service.task(own.id)!)
					.troubles?.map((each) => each.id),
			).toEqual([trouble.id]);
			run.service.handleTrouble(trouble.id, "close");
			run.service.observe();
			await tick();
			expect(run.service.task(own.id)).toBeUndefined();
			expect(run.service.taskFinished(own.id)).toBe(true);
		},
	);

	it("puts DevHub's escalation that names no task on a tracking task the graph shows; its withdrawal closes the tracking task with it", async () => {
		const run = world();
		const raised = run.store.raiseByDevhub(
			{
				condition: { subject: "devhub", kind: "github_unread", marks: "cards" },
				title: "カードを読めていない: 夜のあいだに",
				markdown: "詳細",
			},
			run.clock.now,
		);
		const on = raised.escalation.taskId;
		const shown = () => {
			const wire = run.service.wire();
			return [...wire.answer, ...wire.inProgress, ...wire.waiting].find(
				(one) => one.id === on,
			);
		};
		expect(shown()?.escalations.map((each) => each.state)).toEqual(["open"]);
		// Its condition read false (the cards are read): withdrawn.
		run.later(61 * 60_000);
		await tick();
		expect(escalationState(run.service.escalation(raised.escalation.id)!)).toBe(
			"withdrawn",
		);
		expect(shown()).toBeUndefined();
		expect(run.service.taskFinished(on)).toBe(true);
	});

	it("an escalation waiting for screening counts as escalated, by the one predicate: no_progress stands untold, no start_member", async () => {
		const run = world();
		const task = run.service.newTask({ title: "審査待ち" });
		run.service.bindTask(task.id, [WORKER], "primary");
		run.status(WORKER, "working");
		run.status(ORCH, "working");
		// Raised in its turn: the task's draft.
		const one = run.raiseDraft({
			origin: "member",
			kind: "question",
			taskId: task.id,
			title: "トークンが要る",
			markdown: BODY,
			agentId: WORKER,
		});
		const before = run.to.length;
		// Its member's turn ends: shown, to the screening; the leader is
		// busy, so the screening waits.
		run.status(WORKER, "working");
		run.status(WORKER, "idle");
		expect(escalationState(run.service.escalation(one.id)!)).toBe("screening");
		run.later(61_000);
		expect(run.to.slice(before).filter((one) => one.agent === WORKER)).toEqual(
			[],
		);
		// No start_member: of the leader's, only its own screening.
		expect(noticesOf(run, task.id).map((one) => one.kind)).toEqual([
			"screening",
		]);
		// The fact stands (the escalation stops only its telling), never told.
		expect(
			forMemberOf(run, task.id).map((one) => [one.kind, one.rungs]),
		).toEqual([["no_progress", undefined]]);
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
		run.service.bindTask(task.id, [WORKER], "primary");
		const declare = async (markdown: string) => {
			const done = await run.inTurn(() =>
				run.service.finishTask(task.id, {
					markdown,
					agentId: WORKER,
				}),
			);
			expect(done.closed).toBeUndefined();
			return run.service.escalation(done.escalation!.id)!;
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
		// The leader's turn on 直してほしい over, the member declares again.
		run.routerDone();
		const second = await declare(REVIEW_BODY);
		await run.service.answer(second.id, "完了", "完了");
		await tick();
		expect(run.service.task(task.id)).toBeUndefined();
		expect(run.service.taskFinished(task.id)).toBe(true);
		expect(put).toEqual([task.id]);
	});

	// statiolake/project-items#376: a close carries nothing for a leader.
	it("完了 pressed alone closes the task and reaches no leader: DevHub's rule is all of it, said in the log", async () => {
		const run = world();
		run.service.assign(ORCH);
		const task = run.service.newTask({ title: "移行" });
		run.service.bindTask(task.id, [WORKER], "primary");
		const done = await run.service.finishTask(task.id, {
			markdown: REVIEW_BODY,
			agentId: WORKER,
		});
		const before = run.to.length;
		await run.service.answer(done.escalation!.id, "完了", "完了");
		await new Promise((resolve) => setImmediate(resolve));
		expect(run.service.task(task.id)).toBeUndefined();
		expect(
			run.to
				.slice(before)
				.filter(
					(one) =>
						one.agent === ORCH &&
						one.text.includes(`!${String(done.escalation!.id)}`),
				),
		).toEqual([]);
		expect(run.logs.join("\n")).toContain("no leader is told");
	});

	it("完了 pressed with words written closes the task, and its words reach the main leader and the log as its supplement", async () => {
		const run = world();
		run.service.assign(ORCH);
		const task = run.service.newTask({ title: "移行" });
		run.service.bindTask(task.id, [WORKER], "primary");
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

	it("task done beside the task's shown one is its draft, withdrawing nothing, shown once that one is answered and the leader's turn on it is over: one escalation per task", async () => {
		const run = world({ drafts: true });
		const task = run.service.newTask({ title: "移行" });
		run.service.bindTask(task.id, [WORKER], "primary");
		const asked = run.service.raise({
			origin: "leader",
			kind: "question",
			recommendation: REC,
			taskId: task.id,
			title: "q",
			markdown: BODY,
		});
		run.service.observe();
		expect(escalationState(run.service.escalation(asked.id)!)).toBe("open");
		const done = await run.service.finishTask(task.id, {
			markdown: REVIEW_BODY,
		});
		expect(done.escalation).toMatchObject({ kind: "done", origin: "leader" });
		run.service.observe();
		const state = (id: number) => escalationState(run.service.escalation(id)!);
		expect([state(asked.id), state(done.escalation!.id)]).toEqual([
			"open",
			"draft",
		]);
		await run.service.answer(asked.id, YES_REPLY, YES_REPLY);
		run.service.observe();
		expect(state(done.escalation!.id)).toBe("draft");
		run.routerDone();
		expect(state(done.escalation!.id)).toBe("open");
	});

	/** A Project workflow with one state that allows task done. */
	const doneWorld = (
		lane: string | undefined,
		extra: {
			readonly done?: "confirm" | "self";
			readonly finishTaskWork?: Parameters<typeof world>[0] extends
				| infer O
				| undefined
				? O extends { finishTaskWork?: infer F }
					? F
					: never
				: never;
		} = {},
	) => {
		const run = world({
			...(extra.finishTaskWork === undefined
				? {}
				: { finishTaskWork: extra.finishTaskWork }),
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
						done: extra.done ?? "confirm",
						when: [{ fact: "issue.lane", equals: "Review" }],
					},
				],
			},
		});
		const task = run.service.newTask({ title: "公開", issue: ISSUE_URL });
		run.service.bindTask(task.id, [WORKER], "primary");
		run.service.observe();
		return { run, task };
	};

	it("task done is never refused for the workflow state: elsewhere than a state with done, or unread, the state is said at the report's head", async () => {
		const elsewhere = doneWorld("Work");
		const noted = await elsewhere.run.inTurn(() =>
			elsewhere.run.service.finishTask(elsewhere.task.id, {
				markdown: BODY,
			}),
		);
		expect(noted).toMatchObject({
			escalation: { kind: "done" },
			note: expect.stringMatching(
				/工程は acme\/7 の「work」のままです \(完了を報告する工程: 「published」/u,
			),
		});
		expect(noted.escalation?.question.markdown).toMatch(/^> 工程は /u);
		const unread = doneWorld(undefined);
		const early = await unread.run.inTurn(() =>
			unread.run.service.finishTask(unread.task.id, { markdown: BODY }),
		);
		expect(early).toMatchObject({
			escalation: { kind: "done" },
			note: expect.stringMatching(/工程はまだ決まっていません/u),
		});
		const allowed = doneWorld("Review");
		const done = await allowed.run.inTurn(() =>
			allowed.run.service.finishTask(allowed.task.id, {
				markdown: REVIEW_BODY,
				agentId: WORKER,
			}),
		);
		expect(done.escalation).toMatchObject({ kind: "done" });
	});

	it('task done in a done = "self" state closes the task at once, as 「完了」 would: no escalation, the cleanup run, the log has it, the main leader is told nothing', async () => {
		const put: number[] = [];
		const { run, task } = doneWorld("Review", {
			done: "self",
			finishTaskWork: async (one) => {
				put.push(one.id);
				return ["エージェントを止めた"];
			},
		});
		run.service.assign(ORCH);
		const done = await run.inTurn(() =>
			run.service.finishTask(task.id, {
				markdown: REVIEW_BODY,
				agentId: WORKER,
				raisedBy: WORKER,
			}),
		);
		expect(done.escalation).toBeUndefined();
		expect(done.closed).toMatchObject({ id: task.id });
		expect(run.service.escalations()).toEqual([]);
		expect(run.service.task(task.id)).toBeUndefined();
		expect(run.service.taskFinished(task.id)).toBe(true);
		expect(put).toEqual([task.id]);
		// Not copied to the main leader (docs/orchestrator.md, "What reaches
		// the main leader"): the log says it.
		expect(
			run.to.filter(
				(one) =>
					one.agent === ORCH &&
					(one.text.includes(`%${String(task.id)}`) ||
						one.text.includes('done = "self"')),
			),
		).toEqual([]);
		const said = run.logs.find(
			(line) =>
				line.startsWith(`[task.done] %${String(task.id)}「`) &&
				line.includes("done declared"),
		);
		expect(said).toContain("published");
		expect(said).toContain(WORKER.slice(0, 8));
	});

	it('task done in a done = "self" state whose cleanup fails (work not pushed) leaves the task open, says nothing closed and tells the main leader nothing', async () => {
		const { run, task } = doneWorld("Review", {
			done: "self",
			finishTaskWork: async () => {
				throw new Error("push していないコミットが 1 件ある");
			},
		});
		run.service.assign(ORCH);
		await expect(
			run.inTurn(() =>
				run.service.finishTask(task.id, {
					markdown: REVIEW_BODY,
					agentId: WORKER,
					raisedBy: WORKER,
				}),
			),
		).rejects.toThrow(/push していない/u);
		expect(run.service.task(task.id)).toBeDefined();
		expect(
			run.logs.some(
				(line) =>
					line.startsWith(`[task.done] %${String(task.id)}「`) &&
					line.includes("done declared"),
			),
		).toBe(false);
		expect(
			run.to.filter(
				(one) => one.agent === ORCH && one.text.includes('done = "self"'),
			),
		).toEqual([]);
	});

	it('task done in a done = "confirm" state raises the done escalation', async () => {
		const { run, task } = doneWorld("Review", { done: "confirm" });
		const done = await run.inTurn(() =>
			run.service.finishTask(task.id, {
				markdown: REVIEW_BODY,
				agentId: WORKER,
			}),
		);
		expect(done.closed).toBeUndefined();
		expect(done.escalation).toMatchObject({ kind: "done" });
		expect(run.service.task(task.id)).toBeDefined();
	});

	it("the leader's task done on a task with stopped agents needs no --agent: its contact is the task's primary member; --agent names another of the task's", async () => {
		const leaderDone = (agentId?: string) => {
			const run = world({ strictContact: true });
			const task = run.service.newTask({ title: "移行" });
			run.service.bindTask(task.id, [WORKER], "primary");
			run.service.bindTask(task.id, [OTHER], "secondary");
			return run.service.finishTask(task.id, {
				markdown: REVIEW_BODY,
				raisedBy: ORCH,
				...(agentId === undefined ? {} : { contact: agentId }),
			});
		};
		const named = await leaderDone();
		expect(named.escalation).toMatchObject({
			kind: "done",
			origin: "leader",
			agentId: WORKER,
		});
		const chosen = await leaderDone(OTHER);
		expect(chosen.escalation).toMatchObject({
			origin: "leader",
			agentId: OTHER,
		});
		await expect(leaderDone(ORCH)).rejects.toThrow(
			/のエージェントではありません/u,
		);
	});

	it("an ephemeral task stays off the board, escalates like any task, and closes at once on task done: no done escalation; what was open on it is withdrawn with it", async () => {
		const run = world();
		const task = run.service.newTask({ title: "定時の確認", ephemeral: true });
		const wire = run.service.wire();
		expect(
			[...wire.answer, ...wire.inProgress, ...wire.waiting].map((t) => t.id),
		).not.toContain(task.id);
		const asked = run.service.raise({
			origin: "leader",
			kind: "question",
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
		// What was open on it goes with it.
		expect(run.service.escalation(asked.id)?.withdrawn?.note).toBe(
			TASK_CLOSED_NOTE,
		);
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

	it("an ephemeral task closes by itself once its member stops with nothing open on it: its agents stopped, its member never nagged", async () => {
		const put: number[] = [];
		const run = world({
			finishTaskWork: async (task) => {
				put.push(task.id);
				return [];
			},
		});
		const task = run.service.newTask({ title: "定時の確認", ephemeral: true });
		run.service.bindTask(task.id, [WORKER], "primary");
		run.status(WORKER, "working");
		run.later(61_000);
		await tick();
		// At work: open.
		expect(run.service.task(task.id)).toBeDefined();
		run.status(WORKER, "idle");
		run.later(61_000);
		await tick();
		await tick();
		expect(put).toEqual([task.id]);
		expect(run.service.taskFinished(task.id)).toBe(true);
		expect(
			run.to.filter(
				(one) => one.agent === WORKER && one.text.includes("止まっています"),
			),
		).toEqual([]);
	});

	it("an ephemeral task with an escalation open stays open when its member stops: the master's answer comes first", async () => {
		const put: number[] = [];
		const run = world({
			finishTaskWork: async (task) => {
				put.push(task.id);
				return [];
			},
		});
		const task = run.service.newTask({ title: "定時の確認", ephemeral: true });
		run.service.bindTask(task.id, [WORKER], "primary");
		run.status(WORKER, "working");
		// Raised in its turn: the task's draft, shown once it stops.
		const asked = run.raiseDraft({
			origin: "member",
			kind: "question",
			taskId: task.id,
			title: "確認結果を出してよいか",
			markdown: BODY,
			agentId: WORKER,
		});
		run.status(WORKER, "idle");
		run.later(10 * 60_000);
		await tick();
		expect(put).toEqual([]);
		expect(run.service.task(task.id)).toBeDefined();
		expect(run.service.escalation(asked.id)?.withdrawn).toBeUndefined();
	});

	it("done withdraws a question still open on it, and leaves the board's open lanes", async () => {
		const run = world();
		const task = run.service.newTask({ title: "移行" });
		const one = run.service.raise({
			origin: "leader",
			kind: "question",
			recommendation: REC,
			taskId: task.id,
			title: "q",
			markdown: BODY,
		});
		closeInStore(run, task.id, "やめた");
		expect(run.service.escalation(one.id)?.withdrawn?.note).toBe(
			TASK_CLOSED_NOTE,
		);
		expect(run.service.tasks()).toEqual([]);
		expect(() =>
			run.service.raise({
				origin: "leader",
				kind: "question",
				recommendation: REC,
				taskId: task.id,
				title: "q",
				markdown: BODY,
			}),
		).toThrow(/は終わっています/u);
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
		// Closed is not gone (#207): what it was, and nothing changed.
		await expect(
			run.service.finishTask(first.id, { markdown: "again" }),
		).rejects.toThrow(
			/^%1 「土台」: \S+ に 完了 で閉じました.*。閉じたものは読むだけで、何も変えていません/u,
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
		run.service.bindTask(a.id, [WORKER], "primary");
		run.service.bindTask(b.id, [WORKER], "primary");
		expect(run.service.task(a.id)!.agents).toEqual([]);
		expect(run.service.taskOfAgent(WORKER)?.id).toBe(b.id);
		expect(run.service.resumeTarget(`%${String(b.id)}`)).toMatchObject({
			task: { id: b.id },
			agent: { agentId: WORKER },
			live: WORKER,
		});
		expect(() => run.service.resumeTarget(`%${String(a.id)}`)).toThrow(
			/にはエージェントがいません。主担当を始めてください/u,
		);
		// A session id names no task's agent: the caller resumes it as a session.
		expect(run.service.resumeTarget("ses-1234")).toBeUndefined();
	});

	it("names the task's primary member, whatever the others did or the latest escalation's contact", async () => {
		const run = world();
		const task = run.service.newTask({ title: "A" });
		run.service.bindTask(task.id, [WORKER], "primary");
		run.service.bindTask(task.id, [OTHER], "secondary");
		expect(run.service.resumeTarget(`%${String(task.id)}`)).toMatchObject({
			agent: { agentId: WORKER },
			pick: { agent: { agentId: WORKER }, others: [{ agentId: OTHER }] },
		});
		// The other one's work does not make it the one.
		run.status(OTHER, "working");
		run.status(OTHER, "idle");
		expect(run.service.pickAgent(task.id)?.agent.agentId).toBe(WORKER);
		// Nor does the latest question's contact.
		await run.raiseShown({
			origin: "leader",
			kind: "question",
			recommendation: REC,
			taskId: task.id,
			title: "q",
			markdown: BODY,
			agentId: OTHER,
		});
		expect(run.service.resumeTarget(`%${String(task.id)}`)).toMatchObject({
			agent: { agentId: WORKER },
		});
		expect(
			run.service.taskWire(run.service.task(task.id)!).primaryAgentId,
		).toBe(WORKER);
		// The leader chooses another.
		run.service.choosePrimary(task.id, OTHER);
		expect(run.service.resumeTarget(`%${String(task.id)}`)).toMatchObject({
			agent: { agentId: OTHER },
		});
	});

	it("keeps a stopped agent's sessions, and takes a resumed one in its place", async () => {
		const run = world();
		const task = run.service.newTask({ title: "A" });
		run.service.bindTask(task.id, [WORKER], "primary");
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
		// The observation that stops it answers it, for main to ask once
		// what its CLI keeps; later ones do not again.
		const justStopped = run.service.observeWork([], new Set());
		expect(justStopped.map((one) => one.agentId)).toEqual([WORKER]);
		expect(run.service.observeWork([], new Set())).toEqual([]);
		const stopped = run.service.task(task.id)!.agents[0]!;
		expect(stopped).toMatchObject({ sessions: ["s1"], folder: "/w" });
		expect(stopped.stoppedAt).toBeDefined();
		// Its CLI no longer keeps the session: the record says so, for that
		// session only.
		run.service.sessionGone(WORKER, "other");
		expect(run.service.task(task.id)!.agents[0]!.sessionGone).toBeUndefined();
		run.service.sessionGone(WORKER, "s1");
		expect(run.service.task(task.id)!.agents[0]!.sessionGone).toBe("s1");
		// Its folder found a file: the record says so, for that folder only.
		const file = { kind: "folder_file", folder: "/w" } as const;
		run.service.folderGone(WORKER, "/other", file);
		expect(run.service.task(task.id)!.agents[0]!.folderGone).toBeUndefined();
		run.service.folderGone(WORKER, "/w", file);
		expect(run.service.task(task.id)!.agents[0]!.folderGone).toEqual(file);
		// Running it again drops both.
		observeAll(run.service, [{ ...live, agentId: "new-id", session: "s1" }]);
		expect(run.service.task(task.id)!.agents.map((one) => one.agentId)).toEqual(
			["new-id"],
		);
		expect(run.service.task(task.id)!.agents[0]!.sessionGone).toBeUndefined();
		expect(run.service.task(task.id)!.agents[0]!.folderGone).toBeUndefined();
	});

	it("carries the obstacle of a record without where it ran to the board, as not resumable", () => {
		const run = world();
		const task = run.service.newTask({ title: "A" });
		run.service.bindTask(task.id, [WORKER], "primary");
		observeAll(run.service, [
			{
				agentId: WORKER,
				name: "fix",
				named: true,
				profileId: "claude",
				kind: "claude",
				presentation: "gui" as const,
				machine: "local",
				folder: "/w",
				session: "s1",
			},
		]);
		// Its Agent closes: only a closed one is resumable.
		run.agents.splice(
			run.agents.findIndex((one) => one.id === WORKER),
			1,
		);
		observeAll(run.service, []);
		const obstacle = { kind: "place_unknown", agent: "fix" } as const;
		run.service.setResumeObstacles(new Map([[WORKER, obstacle]]));
		expect(
			run.service.taskWires().find((one) => one.id === task.id)!.agents[0],
		).toMatchObject({ resumable: false, obstacle });
	});

	it("carries what a task's agent runs on to the board: its session's words, kept once stopped; of one that never said, the model it was started on", async () => {
		const run = world();
		const task = run.service.newTask({ title: "A" });
		run.service.bindTask(task.id, [WORKER], "primary");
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
		const runsOf = () =>
			run.service.taskWire(run.service.task(task.id)!).agents[0]!.runs;
		observeAll(run.service, [live]);
		expect(runsOf()).toBeUndefined();
		observeAll(run.service, [{ ...live, model: "opus" }]);
		expect(runsOf()).toEqual({ model: "opus" });
		const runs = { model: "Opus 4.5", effort: "high" };
		observeAll(run.service, [{ ...live, model: "opus", runs }]);
		expect(runsOf()).toEqual(runs);
		observeAll(run.service, []);
		expect(runsOf()).toEqual(runs);
	});
});

describe("the person's words", () => {
	it("an answer goes at once as their own words, not in the template, and counts as read", async () => {
		const run = world({ prompt: "TEMPLATE {EVENT}" });
		const task = run.service.newTask({ title: "移行" });
		const one = run.service.raise({
			origin: "leader",
			kind: "question",
			recommendation: REC,
			taskId: task.id,
			title: "本番DB",
			markdown: BODY,
		});
		await run.service.answer(one.id, "月曜に");
		// The answer is whole; the main leader carries it, so it gets the
		// answer there, once: no copy besides (statiolake/project-items#314);
		// after the words, as DevHub's, what it does with them (#321).
		expect(run.sent.map(withoutMemory)).toEqual([
			`!1 「月曜に」\n${answerAbout({ id: task.id, title: "移行" }, 1, "本番DB")}`,
			answeredNext(one.id),
		]);
		expect(run.store.escalation(one.id)?.leaderTold).toBeDefined();
		expect(run.store.escalation(one.id)?.leaderCopy).toBeUndefined();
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
			kind: "question",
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
		const task = run.service.newTask({ title: "移行" });
		// Shown before off (off pauses its screening, as every one's).
		const one = run.service.raise({
			origin: "leader",
			kind: "question",
			recommendation: REC,
			taskId: task.id,
			title: "q",
			markdown: BODY,
		});
		run.service.observe();
		run.service.setMode("off");
		await run.service.answer(one.id, YES_REPLY, YES_REPLY);
		expect(run.sent.map(withoutMemory)).toEqual([
			`!1 「${YES_REPLY}」\n${answerAbout({ id: task.id, title: "移行" }, 1, "q")}\n推奨どおり: 推奨どおりに進める`,
			answeredNext(one.id),
		]);
	});

	it("are not told for a maintenance turn, or for an agent the orchestrator set going", async () => {
		const run = world();
		const task = run.service.newTask({ title: "移行" });
		run.service.bindTask(task.id, [WORKER], "primary");
		run.service.raise({
			origin: "leader",
			kind: "question",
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

describe("priority moves from the graph", () => {
	it("saves each move and debounces only the net changes for the leader", () => {
		const run = world({ timers: true });
		const first = run.service.newTask({ title: "First" }).id;
		const second = run.service.newTask({ title: "Second" }).id;
		const third = run.service.newTask({ title: "Third" }).id;
		const initial = run.store.planOrder;
		expect(initial.slice(-3)).toEqual([first, second, third]);

		run.service.moveTaskFromGraph(third, first, true);
		expect(run.store.planOrder.slice(-3)).toEqual([third, first, second]);
		run.pass(400);
		run.service.moveTaskFromGraph(third, first, false);
		expect(run.store.planOrder.slice(-3)).toEqual([first, third, second]);
		run.pass(400);
		expect(run.of("person.changed_priority")).toEqual([]);
		run.pass(200);
		expect(run.of("person.changed_priority").map(({ event }) => event)).toEqual(
			[{ type: "person.changed_priority", pairs: [[third, second]] }],
		);
	});

	it("ignores canceled and stale moves and keeps CLI priority edits quiet", () => {
		const run = world({ timers: true });
		const first = run.service.newTask({ title: "First" }).id;
		const second = run.service.newTask({ title: "Second" }).id;
		const initial = run.store.planOrder;
		run.service.moveTaskFromGraph(second, first, true);
		run.service.moveTaskFromGraph(second, first, false);
		run.service.moveTaskFromGraph(second, first, false);
		expect(() => run.service.moveTaskFromGraph(second, 9999, true)).toThrow(
			"もう開いていません",
		);
		expect(run.store.planOrder).toEqual(initial);
		run.service.setPriorityOrder([...initial].reverse());
		run.pass(1000);
		expect(run.of("person.changed_priority")).toEqual([]);
	});
});

describe("the master's words naming an escalation", () => {
	// Naming !N is neither an answer nor a withdrawal: what the leader's
	// session reads as the master's words closes nothing (project-items#114).
	// A fork's summary is read so once the session is resumed from a file
	// that does not say who wrote a message (one written before DevHub's
	// uuids said it).
	it.each([
		[
			"the master's question",
			(id: number) =>
				`!${id}はこれさっきなんか返事しなかったっけ。また来てる？`,
		],
		[
			"a fork's summary",
			(id: number) =>
				// The reports' shape before they were removed.
				[
					"[リーダー] ほかのリーダーの処理結果です (処理済み)。問題がなければ「了解」とだけ返してください。",
					summaryLine(
						"%1",
						`!${id} は答えずに回した (devhub:escalation/${id})`,
					),
				].join("\n"),
		],
	])("leaves the escalation %s names open", async (_what, words) => {
		const conversation: { since: string; text: string }[] = [];
		const run = world({ conversation });
		const task = run.service.newTask({ title: "移行" });
		run.service.bindTask(task.id, [WORKER], "primary");
		const one = run.service.raise({
			origin: "leader",
			kind: "question",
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
	});
});

describe("DevHub's version", () => {
	it("tells the main leader no version is recorded, the fact alone", () => {
		const store = TaskStore.inMemory();
		const run = world({ store, version: () => "1.1" });
		expect(store.devhubVersion).toBe("1.1");
		expect(run.to[0]?.agent).toBe(ORCH);
		expect(run.to[0]?.text).toContain(
			"前回の DevHub のバージョンが記録されていません (現在 1.1)。",
		);
		expect(run.to[0]?.text).not.toContain("見直して");
	});

	it("tells the leader the version changed, the fact alone, when it changes: what to review is the charter's", () => {
		const store = TaskStore.inMemory();
		store.setDevhubVersion("1.0");
		const run = world({ store, version: () => "1.1" });
		expect(store.devhubVersion).toBe("1.1");
		expect(run.to[0]?.agent).toBe(ORCH);
		expect(run.to[0]?.text).toContain("DevHub が 1.0 → 1.1 に更新されました。");
		// The fact alone: what to do is the charter's, told once at every start.
		expect(run.to[0]?.text).not.toContain("見直して");
		expect(charterFor("fork", "devhub")).toContain(
			"開いているタスクの困りごと (trouble N) を読み",
		);
		expect(charterFor("fork", "devhub")).toContain(
			"スキル・起動プロンプト・関連設定を見直して",
		);

		const restart = world({ store, version: () => "1.1" });
		expect(restart.to[0]?.text).toContain("[devhub.init]");
		expect(restart.to[0]?.text).not.toContain("見直して");
	});

	it("tells the main leader, once, of the tasks split into one per Issue", () => {
		const dir = makeTempDir("split-");
		const first = TaskStore.load(dir).store;
		first.createTask({ title: "A" }, 1);
		first.flush();
		const path = join(dir, TASKS_FILE);
		const raw = JSON.parse(readFileSync(path, "utf8")) as {
			version: number;
			tasks: Record<string, unknown>[];
		};
		// A file from before one controlling Issue: links, the old way, in
		// version 5 at the latest.
		raw.version = 5;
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
			(one) =>
				one.agent === ORCH && one.text.includes("タスクのリンクを直しました"),
		);
		expect(told).toHaveLength(1);
		expect(told[0]!.text).toContain(
			"- %1「A」: acme/app#1 のまま。%2 に acme/app#2",
		);
		run.service.assign(ORCH);
		expect(
			run.to.filter((one) => one.text.includes("タスクのリンクを直しました")),
		).toHaveLength(1);
	});
});

describe("a migrated task's pull requests, once GitHub is read", () => {
	const I1 = "https://github.com/acme/app/issues/1";
	const I2 = "https://github.com/acme/app/issues/2";
	const P1 = "https://github.com/acme/app/pull/10";
	const P2 = "https://github.com/acme/app/pull/20";

	/** A store loaded from a file whose tasks kept `links` the old way. */
	function oldStore(links: readonly (readonly string[])[]): TaskStore {
		const dir = makeTempDir("links-");
		const first = TaskStore.load(dir).store;
		for (const [at] of links.entries())
			first.createTask({ title: `T${String(at + 1)}` }, 1);
		first.flush();
		const path = join(dir, TASKS_FILE);
		const raw = JSON.parse(readFileSync(path, "utf8")) as {
			version: number;
			tasks: Record<string, unknown>[];
		};
		raw.version = 5;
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

	it("starts a PR-only task with no pull request, and keeps a task's pull requests on its record whatever GitHub relates them to", () => {
		const store = oldStore([[P1], [I2, P1, P2]]);
		const run = world({ store });
		// Which Issue a PR-only task's pull request closes needs GitHub: the
		// load drops it, and the task starts with none.
		expect(store.task(1)).toMatchObject({ pulls: [] });
		expect(store.task(1)?.issue).toBeUndefined();
		// A task with an Issue keeps its pull requests meanwhile, read by URL.
		expect(store.task(2)).toMatchObject({ issue: I2, pulls: [P1, P2] });
		expect(run.service.taskItemLinks()).toEqual(
			expect.arrayContaining([I2, P1, P2]),
		);
		// Not read in full yet (P1), or not read (P2): nothing is dropped.
		run.invariant.items = [
			item(P1, [I1], { relatedUnknown: true }),
			item(I2, []),
		];
		run.service.githubPolled();
		expect(store.task(2)).toMatchObject({ pulls: [P1, P2] });
		// Read in full, P1 related to the Issue on neither side: it stays —
		// the record is the fact (statiolake/project-items#252).
		run.invariant.items = [item(P1, [I1]), item(I2, []), item(P2, [I2])];
		run.service.githubPolled();
		expect(store.task(2)).toMatchObject({ issue: I2, pulls: [P1, P2] });
		expect(store.task(1)).toMatchObject({ pulls: [] });
		expect(store.task(1)?.issue).toBeUndefined();
		expect(run.logs.join("\n")).not.toContain("was detached");
		// The conversion's drop is said.
		const told = run.to
			.filter((one) => one.text.includes("タスクのリンクを直しました"))
			.map((one) => one.text)
			.join("\n");
		expect(told).not.toContain("関係がない");
		expect(told).toMatch(/%1「T1」.*acme\/app#10/u);
	});

	it("detaches a pull request GitHub answers is not there or not this token's, saying why", async () => {
		const store = oldStore([[I2, P1, P2]]);
		const run = world({
			store,
			readCard: (url) =>
				Promise.reject(
					url === P2
						? new CardGoneError(
								url,
								`Could not resolve to a PullRequest: ${url}`,
							)
						: new Error("timed out"),
				),
		});
		run.invariant.items = [item(I2, [], { relatedUnknown: true })];
		run.service.githubPolled();
		await tick();
		await tick();
		expect(store.task(1)).toMatchObject({ issue: I2, pulls: [P1] });
		expect(run.logs.join("\n")).toContain(
			`[devhub] orchestrator: %1's pull request ${P2} was detached: it is not on GitHub or not this token's to read (`,
		);
		expect(
			run.to
				.filter((one) => one.text.includes("タスクのリンクを直しました"))
				.at(-1)?.text,
		).toMatch(
			/- %1「T1」: PR acme\/app#20 を外した: GitHub で見つからないか、読めない \(.*Could not resolve to a PullRequest/u,
		);
		// One that may pass (P1: a timeout) stays, and is not asked again
		// this launch.
		run.service.githubPolled();
		await tick();
		expect(store.task(1)).toMatchObject({ pulls: [P1] });
		expect(run.logs.join("\n")).not.toContain(
			`pull request ${P1} was detached`,
		);
		// What was read on demand is kept only while an open task holds it:
		// the detached one goes (`#release`).
		run.later(1_000);
		expect(run.service.retainedCounts()).toMatchObject({ pullsRead: 1 });
	});
});

describe("direct talk: the person talking to an agent the orchestrator manages", () => {
	// What is on the person's board about the task: nothing the talk put.
	// What is raised about the person's tasks: not DevHub's own on a
	// tracking task (a leader turn unseen, say).
	const ruled = (run: ReturnType<typeof world>) =>
		run.service.board().filter((one) => !onTracking(run, one));
	const talkOf = (run: ReturnType<typeof world>, id: number) =>
		run.service
			.wire()
			.inProgress.find((one) => one.id === id)
			?.agents.find((one) => one.agentId === WORKER)?.directTalk;

	it("writing to a task's agent starts direct talk: a fact on the agent, the notice before their words, no escalation", async () => {
		const run = world({ cursor: { value: "e2", text: "テストも足して" } });
		const task = run.service.newTask({ title: "移行" });
		run.service.bindTask(task.id, [WORKER], "primary");
		run.service.bindTask(task.id, [OTHER], "secondary");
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
		// The task's state, not an escalation: 直接会話中, on the agent's entry.
		expect(run.service.taskStates().get(task.id)).toEqual({ kind: "direct" });
		expect(talkOf(run, task.id)).toEqual(expect.any(Number));
	});

	it("switched on from the banner, tells the agent; switched off, the member is told and the leader catches up by direct_talk", async () => {
		const run = world();
		const task = run.service.newTask({ title: "移行" });
		run.service.bindTask(task.id, [WORKER], "primary");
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
				text: directLeaveMessage(),
			},
		]);
		// The leader catches up by the notice `direct_talk`: a leader turn
		// about the task, never an escalation — once the member's turn on
		// DevHub's words is over (nothing is told while anyone works on it).
		expect(run.service.escalations()).toEqual([]);
		const told = () =>
			run.sent.filter(
				(text) =>
					text.includes(`[task.notice] %${String(task.id)}`) &&
					text.includes("direct_talk"),
			);
		expect(told()).toEqual([]);
		run.status(WORKER, "working");
		run.status(WORKER, "idle");
		await tick();
		expect(told()).toHaveLength(1);
		expect(told()[0]).toContain("マスターの直接会話が終わりました");
		expect(run.of("person.answered")).toEqual([]);
		// Off again: nothing more.
		run.service.setDirectTalk(WORKER, false);
		await tick();
		expect(told()).toHaveLength(1);
	});

	it("holds back what DevHub sends the agent while on — no nag, no stalled, however long — and lets it go after; the person's own instruction goes at once", async () => {
		const run = world();
		const task = run.service.newTask({ title: "移行" });
		run.service.bindTask(task.id, [WORKER], "primary");
		run.service.setDirectTalk(WORKER, true);
		run.to.length = 0;
		// The person's words are no event (the owner's ruling): never held,
		// not even by their own talk with the member.
		run.service.instruct(task.id, "テストを足して");
		await tick();
		expect(
			run.to
				.filter((one) => one.agent === WORKER)
				.map((one) => one.text)
				.join("\n"),
		).toContain("テストを足して");
		run.status(WORKER, "working");
		run.status(WORKER, "idle");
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
	});

	it("keeps the task's open report when switched on, and starts nothing for an agent neither managed nor bound, nor for the orchestrator", async () => {
		const run = world({
			cursor: { value: "e39", text: "やっぱり staging だけで" },
		});
		const task = run.service.newTask({ title: "移行" });
		run.service.bindTask(task.id, [WORKER], "primary");
		const one = run.service.raise({
			origin: "leader",
			kind: "question",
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
	const settle = () => new Promise((resolve) => setImmediate(resolve));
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
		// The pass's own re-read before telling aside.
		await settle();
		const before = reads.length;
		await run.service.readCards({
			operation: "task done",
			tasks: [task.id],
			fresh: true,
		});
		expect(reads.slice(before)).toEqual([ISSUE_URL]);
	});

	it("before telling anything, reads the task's cards again: the cache says the card is the person's, GitHub now says someone else's, which its workflow holds — nothing is told (#173, step 2)", async () => {
		const reads: string[] = [];
		let mine = true;
		const run = world({
			workflows: assignmentWorkflows,
			items: [issue()],
			readCard: (url) => {
				reads.push(url);
				run.invariant.items = [issue({ assignedToMe: mine })];
				return Promise.resolve();
			},
		});
		const task = run.service.newTask({ title: "API整理", issue: ISSUE_URL });
		const notices = () =>
			run.sent.filter(
				(one) =>
					one.startsWith("[task.notice]") &&
					one.includes(`%${String(task.id)}`),
			);
		// Someone else took the card on GitHub; the cache does not know yet.
		mine = false;
		run.later(1_000);
		await settle();
		run.later(1_000);
		await settle();
		expect(reads).toContain(ISSUE_URL);
		// The move into the paused state is said, once, as a fact
		// (card_held); nothing asks the leader to drive the task.
		expect(notices()).toEqual([
			expect.stringContaining(
				"[card_held] カードが保留の工程「担当が他の人」に移りました",
			),
		]);
		// No exit_approval on that state: the leader may move it back, and no
		// gate is spoken of (statiolake/project-items#333).
		expect(notices()[0]).toContain(
			"ワークフローの規則に沿わない移動なら戻してください",
		);
		expect(notices()[0]).not.toContain("ゲート");
		expect(run.service.taskStates().get(task.id)?.kind).not.toBe("answer");
	});

	it("before telling anything, reads the task's cards again: still holding, it is told, once read", async () => {
		const reads: string[] = [];
		const run = world({
			items: [issue()],
			readCard: (url) => {
				reads.push(url);
				return Promise.resolve();
			},
		});
		const task = run.service.newTask({ title: "API整理", issue: ISSUE_URL });
		const notices = () =>
			run.sent.filter(
				(one) =>
					one.startsWith("[task.notice]") &&
					one.includes(`%${String(task.id)}`),
			);
		run.later(1_000);
		expect(notices()).toEqual([]);
		await settle();
		run.later(1_000);
		await settle();
		expect(reads).toEqual([ISSUE_URL]);
		expect(notices()).toHaveLength(1);
		expect(notices()[0]).toContain("start_member");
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
		// The pass's own re-read before telling aside.
		await settle();
		const before = reads.length;
		await run.service.readCards({ operation: "task done", tasks: [task.id] });
		expect(reads.slice(before)).toEqual([]);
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
		).rejects.toThrow(
			/task done: DevHub は GitHub から .*を読めませんでした: .*rate limit/u,
		);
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
		}).toThrow(/%2 の後に %1 を置くと循環になります: %1 → %2 → %1/u);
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
		).toThrow(/ゲートには満たす者を付けてください/u);
		expect(() =>
			run.service.newGate({
				conditions: [condition],
				by: { kind: "party", name: "upstream maintainer" },
				before: [],
			}),
		).toThrow(/ゲートには止めるものを付けてください/u);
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
			/gate=1 は満たされ \(changed acme\/app#123 https:\/\/github\.com\/acme\/app\/issues\/123: Issue #123: 状態 open→closed\)、消しました/u,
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
				how: "リーダーが通した: OK が来た",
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
		run.service.bindTask(owner.id, [WORKER], "primary");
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

describe("a cmd gate's last run, said (statiolake/project-items#315)", () => {
	it("says on the gate why its command did not meet it — not found, another exit — and logs it once per change", async () => {
		const run = world({ timers: true });
		const task = run.service.newTask({ title: "確認" });
		const gate = run.service.newGate({
			conditions: [{ kind: "cmd", command: "gh pr checks 9", everyMs: 60_000 }],
			by: { kind: "party", name: "CI" },
			before: [taskRef(task.id)],
		});
		const unmet = () =>
			run.service.gateWire(
				run.service.gates().find((one) => one.id === gate.id)!,
			).conditions[0]!.unmet;
		run.pass(61_000);
		expect(unmet()).toBeUndefined();
		run.commands[0]!.settle({
			kind: "exited",
			code: 127,
			stderr: "sh: 1: gh: not found",
		});
		await tick();
		expect(unmet()).toEqual({
			at: run.clock.now,
			words: "コマンドが見つからない (終了コード 127)「sh: 1: gh: not found」",
		});
		const logged = () =>
			run.logs.filter((line) => line.startsWith(`[gate] g${String(gate.id)} `));
		expect(logged()).toHaveLength(1);
		// The same again: kept, not logged again.
		run.pass(61_000);
		run.commands[1]!.settle({
			kind: "exited",
			code: 127,
			stderr: "sh: 1: gh: not found",
		});
		await tick();
		expect(logged()).toHaveLength(1);
		// Another reason replaces it.
		run.pass(61_000);
		run.commands[2]!.settle({ kind: "timed_out" });
		await tick();
		expect(unmet()?.words).toBe("60 秒で終わらず止めた");
		expect(logged()).toHaveLength(2);
		// Met: the gate is gone, its command with it.
		run.pass(61_000);
		run.commands[3]!.settle(0);
		await tick();
		expect(filed(run.service, task.id)).toBe("in_progress");
		expect(run.service.commandsRunning).toBe(0);
	});
});

describe("the plan: optional deadlines, scope conflicts refused, deadlines at risk, stalled roots, external gates", () => {
	it("makes a task with no deadline and no place: no made-up deadline, no latest finish, no risk", async () => {
		const run = world();
		expect(run.service.placementProblem({ title: "A" })).toBeUndefined();
		const task = run.service.newTask({ title: "A" });
		expect(task.deadline).toBeUndefined();
		const wire = run.service.taskWire(task).plan;
		expect(wire.deadline).toBeUndefined();
		expect(wire.latestFinish).toBeUndefined();
		expect(wire.risk).toBeUndefined();
		expect(Object.keys(wire)).not.toContain("unplaced");
		// Long past any week: still nothing said about a deadline.
		run.clock.now += 30 * 24 * H;
		expect(run.service.taskWire(task).plan.risk).toBeUndefined();
	});

	it("derives a latest finish only from a real deadline, and refuses an unordered scope overlap", async () => {
		const run = world();
		const task = run.service.newTask({ title: "A" });
		run.service.setDeadline(task.id, run.clock.now + 48 * H);
		// A task before it gets its latest finish from the deadline after it.
		const before = run.service.newTask({ title: "前段", before: ["t1"] });
		expect(before.deadline).toBeUndefined();
		expect(run.service.taskWire(before).plan.latestFinish?.from).toBe(task.id);
		// Two that may run at once on the same paths: refused until ordered.
		run.service.editTask(task.id, { scope: ["src/x.ts"] });
		expect(
			run.service.placementProblem({ title: "B", scope: ["src/x.ts"] }),
		).toMatch(/スコープ/u);
		expect(
			run.service.placementProblem({
				title: "B",
				scope: ["src/x.ts"],
				after: ["t1"],
			}),
		).toBeUndefined();
	});

	it("gives the person's request no deadline: one is set only when given (#45)", async () => {
		const run = world();
		const made = run.service.request("ログインを直して\n詳しくは…");
		expect(made.deadline).toBeUndefined();
		expect(run.service.taskWire(made).plan.latestFinish).toBeUndefined();
		expect(run.service.taskWire(made).plan.risk).toBeUndefined();
	});

	it("arms one timer for the moment a deadline falls behind, flags it then, and past it is the graph's flag alone (deadline_passed left the table)", async () => {
		const run = world({ timers: true });
		// A deadline minutes away: the rule is a share of the time, whatever
		// its length, and each 30 seconds passed here is one sweep run. With
		// hours it was 2,500 of them, a second of computing alone and past
		// a test's 5 s on a machine shared with other suites.
		const goal = run.service.newTask({
			title: "goal",
			deadline: run.clock.now + 20 * MIN,
		});
		run.service.bindTask(goal.id, [WORKER], "primary");
		run.status(WORKER, "working");
		// The leader at its turns throughout: what it is sent is its, never
		// late (a router never seen at work is a DevHub bug).
		run.status(ORCH, "working");
		// One task of one unit: behind once half its time is gone.
		const at = run.service.planNextAt(run.clock.now)!;
		expect(at - run.clock.now).toBeGreaterThan(9 * MIN);
		expect(at - run.clock.now).toBeLessThan(11 * MIN);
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
		run.pass(11 * MIN);
		run.status(WORKER, "idle");
		run.later(61_000);
		// Past: the graph's flag alone. `deadline_passed` left the kind
		// table: no row, no notice, nothing on the person's board.
		expect(run.service.taskWire(run.service.task(goal.id)!).plan.risk).toBe(
			"overdue",
		);
		expect(
			run.store.standings().map((one) => one.kind as string),
		).not.toContain("deadline_passed");
		expect(run.sent.some((text) => text.includes("deadline_passed"))).toBe(
			false,
		);
		expect(
			run.service.escalations().filter((one) => one.origin !== "devhub"),
		).toEqual([]);
		// The leader moves the deadline: the flag goes with it.
		run.service.setDeadline(goal.id, run.clock.now + 10 * MIN);
		run.later(61_000);
		const moved = run.service.task(goal.id)!.deadline!;
		expect(moved.at).toBeGreaterThan(run.clock.now);
		expect(run.service.taskWire(run.service.task(goal.id)!).plan.risk).not.toBe(
			"overdue",
		);
	});

	describe("a gate past its expected time (gate_overdue)", () => {
		const setup = (options: { start?: number } = {}) => {
			const run = world({
				gateRule: false,
				items: [ISSUE_9_ELSEWHERE],
				...(options.start === undefined ? {} : { start: options.start }),
			});
			run.service.newTask({ title: "top", deadline: run.clock.now + 100 * H });
			run.service.newTask({ title: "mid", before: ["t1"] });
			run.service.newTask({ title: "side" });
			const gate = run.service.newGate({
				conditions: [
					{ kind: "changed", item: "https://github.com/acme/app/issues/9" },
				],
				by: { kind: "party", name: "upstream maintainer" },
				before: ["t2", "t3"],
				expectMs: H,
			});
			const rows = () =>
				run.store.standings().filter((one) => one.kind === "gate_overdue");
			const turns = () =>
				run.sent.filter((one) => one.includes("[devhub.gate_overdue]"));
			return { run, gate, rows, turns };
		};

		it("is one row about the gate, its marks the time it was expected by, said by one turn of its own — never its tasks' notice", () => {
			const { run, gate, rows, turns } = setup();
			// The router at work on something else as the gate goes past.
			run.status(ORCH, "working");
			run.later(2 * H);
			run.later(61_000);
			const expectAt = run.service.plan().expectAt(gate.id)!;
			expect(rows()).toMatchObject([
				{ subject: `gate ${String(gate.id)}`, marks: String(expectAt) },
			]);
			// The deepest stalled gate is nudged, never the waiters; the tasks
			// it holds are named, each once.
			expect(turns()).toHaveLength(1);
			expect(turns()[0]).toMatch(
				/^\[devhub\.gate_overdue\] gate=1 — 予定 .* を過ぎました \(#9 が変わったら; 満たすのは upstream maintainer\)。止めているタスク: %1, %2, %3。満たす者を動かすか/u,
			);
			for (const task of run.service.tasks())
				expect(
					noticesOf(run, task.id).filter((one) => one.kind === "gate_overdue"),
				).toEqual([]);
			expect(run.sent.join("\n")).not.toMatch(
				/\[task\.notice\][^\n]*gate_overdue/u,
			);
			expect(run.service.escalations()).toEqual([]);
			// Its rung recorded when its turn is over, then never said again.
			expect(rows()[0]!.rungs).toBeUndefined();
			run.status(ORCH, "idle");
			expect(rows()[0]!.rungs).toMatchObject([{ to: "leader" }]);
			run.later(H);
			run.later(61_000);
			expect(turns()).toHaveLength(1);
		});

		it("is said again only when its expected time moves; gone with the gate", () => {
			const { run, gate, rows, turns } = setup();
			run.later(2 * H);
			run.later(61_000);
			run.status(ORCH, "working");
			run.status(ORCH, "idle");
			expect(turns()).toHaveLength(1);
			// Its words change with what it holds: the same row, not said again.
			run.service.newTask({ title: "later", after: ["t3"] });
			run.later(61_000);
			expect(turns()).toHaveLength(1);
			// A new --expect, already past: a new row, said once.
			run.service.editGate(gate.id, { expectAt: run.clock.now - 1_000 });
			run.later(61_000);
			expect(rows()).toMatchObject([{ marks: String(run.clock.now - 62_000) }]);
			expect(rows()[0]!.rungs).toBeUndefined();
			expect(turns()).toHaveLength(2);
			run.status(ORCH, "working");
			run.status(ORCH, "idle");
			// Removed: the row is gone.
			run.service.removeGate(gate.id);
			run.later(61_000);
			expect(rows()).toEqual([]);
			expect(turns()).toHaveLength(2);
		});

		it("said once, is not said again by a restart, which reads its row back", () => {
			const { run, rows, turns } = setup();
			run.later(2 * H);
			run.later(61_000);
			run.status(ORCH, "working");
			run.status(ORCH, "idle");
			expect(turns()).toHaveLength(1);
			const again = world({
				gateRule: false,
				items: [ISSUE_9_ELSEWHERE],
				store: readBack(run),
				start: run.clock.now,
			});
			again.later(61_000);
			again.later(61_000);
			expect(
				again.to.filter((one) => one.text.includes("[devhub.gate_overdue]")),
			).toEqual([]);
			expect(
				again.store.standings().filter((one) => one.kind === "gate_overdue"),
			).toMatchObject([{ subject: "gate 1", rungs: [{ to: "leader" }] }]);
			expect(rows()).toHaveLength(1);
		});

		it("an old row about a task it held (before it was the gate's) goes at the first pass, and the gate's own is said once", () => {
			const { run, rows, turns } = setup();
			run.store.setStandings(
				() => false,
				() => [
					{
						subject: "task 2",
						kind: "gate_overdue",
						marks: '[["gate_overdue g1",1]]',
						text: "古い",
						at: run.clock.now,
						rungs: [{ to: "leader", at: run.clock.now, text: "古い" }],
					},
				],
			);
			run.later(2 * H);
			run.later(61_000);
			expect(rows().map((one) => one.subject)).toEqual(["gate 1"]);
			expect(turns()).toHaveLength(1);
		});

		it("past its time while off, holding a pinned task: said, as the pinned task's own lines are", () => {
			const { run, turns } = setup();
			run.service.setPinned(3, true);
			run.service.setMode("off");
			run.later(2 * H);
			run.later(61_000);
			expect(turns()).toHaveLength(1);
		});

		it("past its time while off: said once on", () => {
			const { run, turns } = setup();
			run.service.setMode("off");
			run.later(2 * H);
			run.later(61_000);
			expect(turns()).toEqual([]);
			run.service.setMode("full");
			run.later(61_000);
			expect(turns()).toHaveLength(1);
		});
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
			/\[gate\.check\] — 各ゲートが満たされたか確かめ、task gate pass G --note "…" か task gate wait G --note "…" で答えてください。\n {2}gate=1 「Bob の承認」 by human: Bob — 待っているもの: %1$/mu,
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
			/は DevHub が自分で読みます/u,
		);
		expect(mechanical).not.toHaveProperty("checked");
		expect(wire().check?.everyMs).toBe(30 * MIN);
	});
});

describe("escalations: the premise", () => {
	it("never withdraws a question itself when its task changes but not its workflow state: it stays open; a plain question rests on no premise, so its answer is told as given", async () => {
		const run = world();
		const task = run.service.newTask({ title: "移行" });
		const one = run.service.raise({
			origin: "leader",
			kind: "question",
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
		expect(
			run.service
				.wire()
				.answer.filter((each) => !onTracking(run, { taskId: each.id }))
				.map((each) => each.id),
		).toEqual([task.id]);
		expect(run.sent.join("\n")).not.toContain("escalation.withdrawn");
		// Only a step's approval takes a premise (what it records rests on
		// it); a question records nothing, so nothing of it can be stale.
		expect(run.service.escalation(one.id)).not.toHaveProperty("premise");
		await run.service.answer(one.id, YES_REPLY, YES_REPLY);
		expect(escalationState(run.service.escalation(one.id)!)).toBe("answered");
		expect(
			run.service.task(task.id)?.approvals?.["deliverable"],
		).toBeUndefined();
		const told = run.sent.find((text) =>
			text.startsWith(`!${String(one.id)} `),
		);
		expect(told).not.toContain("前提が変わっていた");
		expect(told).toContain("推奨どおり: staging で先に流す");
	});

	it("takes 「はい (推奨どおり)」 on a recommendation, and tells the orchestrator what to do", async () => {
		const run = world();
		const task = run.service.newTask({ title: "移行" });
		const one = run.service.raise({
			origin: "leader",
			kind: "question",
			recommendation: { text: "staging で先に流す", reversible: true },
			taskId: task.id,
			title: "順序",
			markdown: BODY,
		});
		await run.service.answer(one.id, YES_REPLY, YES_REPLY);
		expect(escalationState(run.service.escalation(one.id)!)).toBe("answered");
		expect(run.sent.join("\n")).toContain("推奨どおり: staging で先に流す");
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
					event.type === "devhub.untracked_issues" ? [event.text] : [],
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
					event.type === "devhub.untracked_issues" ? [event.text] : [],
				);
		const first = world({ items: [] });
		first.invariant.items = [issue()];
		first.later(61_000);
		expect(untracked(first)).toEqual([expect.stringContaining(ISSUE_URL)]);
		// Said: counted once the router's turn on it is over.
		first.routerDone();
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

	it("keeps the task when its item is unassigned later and its workflow says such an Issue waits: 待機 under the state's name, never nagged", () => {
		const run = world({ items: [], workflows: assignmentWorkflows });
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
		expect(wire.waitingWhy).toBe("担当が他の人");
		expect(wire.state).toBe("waiting");
		expect(wire.workflow).toMatchObject({
			name: "担当が他の人",
			work: "paused",
		});
		// The card itself is open: nothing of it says whose it is.
		expect(wire.issue?.cardClass).toBe("workable");
		expect(
			run.sent.some((one) =>
				one.startsWith(`[task.notice] %${String(task.id)}`),
			),
		).toBe(false);
	});

	it("holds nothing by assignment without a workflow, or in a workflow that does not ask: someone else's Issue and an unassigned one are driven (statiolake/devhub#248)", () => {
		const anyOpen = {
			"acme/7": [
				{
					name: "work",
					work: "active" as const,
					when: [{ fact: "issue.state" as const, equals: "open" }],
				},
			],
		};
		for (const workflows of [undefined, anyOpen])
			for (const assignees of [["carol"], []]) {
				const run = world({
					items: [issue({ assignedToMe: false, assignees })],
					...(workflows === undefined ? {} : { workflows }),
				});
				const task = run.service.newTask({
					title: "API整理",
					issue: ISSUE_URL,
				});
				run.service.observe();
				const wire = run.service.taskWire(run.service.task(task.id)!);
				expect(wire.cardsHold).toBeUndefined();
				expect(wire.state).not.toBe("waiting");
				expect(wire.issue?.cardClass).toBe("workable");
				if (workflows !== undefined)
					expect(wire.workflow).toMatchObject({
						name: "work",
						work: "active",
					});
			}
	});

	it("says a task matching no state as workflow_unmatched whoever is assigned: an Issue nobody or someone else holds is no exception", () => {
		const mineOnly = {
			"acme/7": [
				{
					name: "work",
					work: "active" as const,
					when: [
						{ fact: "issue.state" as const, equals: "open" },
						{ fact: "issue.assigned_to_me" as const, equals: true },
					],
				},
			],
		};
		const run = world({
			workflows: mineOnly,
			items: [issue({ assignedToMe: false, assignees: ["carol"] })],
		});
		const task = run.service.newTask({ title: "API整理", issue: ISSUE_URL });
		run.later(61_000);
		run.later(61_000);
		const wire = run.service.taskWire(run.service.task(task.id)!);
		expect(wire.workflow).toMatchObject({ status: "unmatched" });
		expect(wire.cardsHold).toBeUndefined();
		expect(noticesOf(run, task.id).map((one) => one.kind)).toContain(
			"workflow_unmatched",
		);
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
						awaiting: 0,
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
			expect(ask).toContain("CI が失敗しています");
			// Waiting for a member: never delivered to anyone yet.
			expect(forMemberOf(run, task.id)[0]!.rungs).toBeUndefined();
		},
	);

	it("asks for a task for a managed agent on none, and shows it on its row", async () => {
		const run = world({ managed: true });
		expect(run.service.wire().agentStates[WORKER]).toEqual({
			needsAction: "untasked",
		});
		const task = run.service.newTask({ title: "A" });
		run.service.bindTask(task.id, [WORKER], "primary");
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

		it("while off a due row is not even dispatched (no queue, nothing dropped), and stays due uncounted; turning on says it once and counts it", () => {
			const run = world({ managed: true, mode: "off" });
			for (let pass = 0; pass < 3; pass++) run.later(61_000);
			const rows = () =>
				run.store.standings().filter((one) => one.kind === "agent_untasked");
			expect(rows()).toHaveLength(1);
			expect(rows()[0]!.rungs ?? []).toHaveLength(0);
			expect(
				run.service.events
					.recent(500)
					.filter((one) => one.event.type === "agent.untasked"),
			).toEqual([]);
			run.service.setMode("full");
			run.later(61_000);
			expect(said(run, "agent.untasked")).toBe(1);
			// Counted when the router's turn on it is over, not before.
			expect(rows()[0]!.rungs ?? []).toHaveLength(0);
			run.routerDone();
			expect(rows()[0]!.rungs ?? []).toHaveLength(1);
			for (let pass = 0; pass < 3; pass++) run.later(61_000);
			expect(said(run, "agent.untasked")).toBe(1);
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
			run.routerDone();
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

		it("a gate's check row stands while off (a gate before no pinned task is not asked about), and is not asked again on, in the same slot", () => {
			const run = world({ gateRule: false, items: [ISSUE_9_ELSEWHERE] });
			run.service.newTask({ title: "release" });
			const gate = run.service.newGate({
				conditions: [{ kind: "external", what: "Bob の承認" }],
				by: { kind: "party", name: "human: Bob" },
				before: ["t1"],
			});
			const due = run.service
				.wire()
				.plan.gates.find((one) => one.id === gate.id)!.check!.nextAt!;
			run.later(due - run.clock.now);
			run.later(61_000);
			expect(said(run, "gate.check")).toBe(1);
			run.routerDone();
			const rows = (on: ReturnType<typeof world>) =>
				on.store.standings().filter((one) => one.kind === "gate_check");
			const before = rows(run);
			expect(before).toMatchObject([
				{ subject: "gate 1", rungs: [{ to: "leader" }] },
			]);
			const again = world({
				gateRule: false,
				items: [ISSUE_9_ELSEWHERE],
				store: readBack(run),
				start: run.clock.now,
				mode: "off",
			});
			for (let pass = 0; pass < 3; pass++) again.later(61_000);
			expect(rows(again)).toEqual(before);
			again.service.setMode("full");
			for (let pass = 0; pass < 3; pass++) again.later(61_000);
			expect(said(again, "gate.check")).toBe(0);
			expect(rows(again)).toEqual(before);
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
			`マスターが agent=a1b2c3d4 (agent a1, ws=w, branch=fix/login) をあなたの管理下に移しました。agent read a1b2c3d4 で確かめ、タスクに task bind してください。devhub:agent/${WORKER}`,
		);
		expect(run.sent[0]).toContain("状態: idle。");
		expect(run.sent[0]).toContain("最後の依頼:「ログインの 500 を直して」");
		expect(run.sent[0]).not.toContain("紐づき済み");
		// With no task to bind it to, the charter (6) has it make one.
		expect(charterFor("fork", "devhub")).toContain("なければ task new");
		expect(run.of("person.manage_agent")[0]?.fate).toBe("delivered");
	});

	it("says nothing about the orchestrator itself", async () => {
		const run = world();
		await run.service.handedOver(ORCH);
		expect(run.sent).toEqual([]);
		expect(run.of("person.manage_agent")).toEqual([]);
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
		// One turn per subject: the router ends its turns on the agent.
		run.status(ORCH, "working");
		run.status(ORCH, "idle");
		run.sent.length = 0;
		await run.service.handedOver(WORKER);
		expect(
			run.sent.filter((text) => text.includes("管理下に移しました")),
		).toHaveLength(1);
		expect(run.of("person.manage_agent").at(-1)).toMatchObject({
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
			kind: "question",
			recommendation: REC,
			taskId,
			title: "本番DB",
			markdown: BODY,
			...(agentId === undefined ? {} : { agentId }),
		});

	it("names every rule a raise breaks at once: an event's buttons by rule and the leader's contact (statiolake/project-items#387)", () => {
		const run = world({ strictContact: true });
		const task = run.service.newTask({ title: "通知" });
		run.service.bindTask(task.id, [WORKER], "primary");
		let refusal = "";
		try {
			run.service.raise({
				origin: "leader",
				kind: "suppress_event",
				suppress: { event: "no_progress", subject: "" },
				options: ["止める", "止めない"],
				taskId: task.id,
				title: "通知を止めてよいか",
				markdown: BODY,
				raisedBy: ORCH,
			});
		} catch (failure: unknown) {
			refusal = (failure as Error).message;
		}
		expect(refusal).toMatch(/^直すことが 2 つあります/u);
		expect(refusal).toContain(
			"--option はただの問いのボタンです。--event の問いのボタンは規則で",
		);
		expect(refusal).toContain("--agent を付けてください");
		// A kind's own buttons, passed as they are, are no problem.
		expect(
			run.service.raise({
				origin: "leader",
				kind: "suppress_event",
				suppress: { event: "no_progress", subject: "" },
				options: [SUPPRESS_YES, SUPPRESS_NO],
				taskId: task.id,
				title: "通知を止めてよいか",
				markdown: BODY,
				raisedBy: ORCH,
				agentId: WORKER,
			}).kind,
		).toBe("suppress_event");
	});
	it("is required of an agent's raise on a task with agents, one of the task's, and named to the orchestrator with the answer", async () => {
		const run = world({ strictContact: true });
		const task = run.service.newTask({ title: "移行" });
		// No agent: none to name, and naming one is refused.
		expect(ask(run, task.id).agentId).toBeUndefined();
		const other = run.service.newTask({ title: "別件" });
		run.service.bindTask(other.id, [WORKER], "primary");
		run.service.bindTask(other.id, [OTHER], "secondary");
		// Raised by an agent (the leader), it names the one it is from.
		expect(() =>
			run.service.raise({
				origin: "leader",
				kind: "question",
				taskId: other.id,
				title: "本番DB",
				markdown: BODY,
				raisedBy: ORCH,
			}),
		).toThrow(/--agent を付けてください/u);
		// Raised by no agent (statiolake/project-items#371: the person's
		// terminal), it may name none: the answer goes to the leader.
		const outside = ask(run, other.id);
		expect(outside.agentId).toBeUndefined();
		run.service.withdraw(outside.id, "要らない");
		expect(() => ask(run, other.id, ORCH)).toThrow(
			/のエージェントではありません/u,
		);
		const one = ask(run, other.id, OTHER);
		expect(one.agentId).toBe(OTHER);
		run.sent.length = 0;
		// Words: a handler's (a recommended "yes" goes to the agent directly).
		await run.service.answer(one.id, "進めて");
		const answered = run.of("person.answered").at(-1)!.event;
		expect(answered).toMatchObject({
			contact: OTHER,
			agents: [{ id: OTHER }],
		});
		expect(run.service.events.line(answered)).toContain(`agent send ${OTHER}`);
	});

	it("changes with escalation edit while the question is open, to another of the task's agents", () => {
		const run = world();
		const task = run.service.newTask({ title: "別件" });
		run.service.bindTask(task.id, [WORKER], "primary");
		run.service.bindTask(task.id, [OTHER], "secondary");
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
			/のエージェントではありません/u,
		);
		run.service.withdraw(one.id, "要らない");
		expect(() =>
			run.service.editEscalation(one.id, { agentId: WORKER }),
		).toThrow(/は閉じています/u);
	});

	it("is the task's most recently active agent for a question kept from before it existed", () => {
		const store = TaskStore.inMemory();
		const run = world({ store });
		const task = run.service.newTask({ title: "別件" });
		run.clock.now += 1_000;
		run.service.bindTask(task.id, [WORKER], "primary");
		run.clock.now += 1_000;
		run.service.bindTask(task.id, [OTHER], "primary");
		const one = ask(run, task.id, WORKER);
		// The file as an older DevHub wrote it: no contact agent, version 5
		// at the latest — given one once, when it is converted to 6.
		const json = JSON.parse(JSON.stringify(store.file)) as {
			version: number;
			escalations: Record<string, unknown>[];
		};
		delete json.escalations[0]!["agentId"];
		json.version = 5;
		const read = migrateTasksV5(json, 0).file;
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

	it("are the ones on its record: what GitHub relates to its Issue is attached by DevHub, never an agent's branch's, and nothing is taken off for GitHub lacking the relation (statiolake/project-items#252)", () => {
		const run = world();
		const task = run.service.newTask({ title: "API整理", issue: ISSUE_URL });
		run.service.bindTask(task.id, [WORKER], "primary");
		const rev = run.service.task(task.id)!.premiseRev;
		// An agent's branch has a pull request: not the Issue's, never attached.
		run.invariant.items = [issue(), prItem(PR)];
		run.invariant.pulls.set(WORKER, {
			number: 42,
			url: PR,
			state: "open",
			review: "none",
			unresolved: 0,
			awaiting: 0,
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
		// Related by neither side any more: it stays, nothing moves.
		run.invariant.items = [issue(), prItem(PR)];
		run.service.githubPolled();
		expect(run.service.task(task.id)?.pulls).toEqual([PR]);
		expect(run.service.task(task.id)?.premiseRev).toBe(kept);
	});

	it("task link attaches any pull request to a task with an Issue, GitHub relating them or not; task unlink takes one off, but not one GitHub relates to the Issue", () => {
		const run = world();
		const OTHER_PR = "https://github.com/acme/app/pull/43";
		const bare = run.service.newTask({ title: "調査" });
		const task = run.service.newTask({ title: "API整理", issue: ISSUE_URL });
		run.invariant.items = [issue(), prItem(PR, [ISSUE_URL]), prItem(OTHER_PR)];
		run.service.observe();
		expect(() => run.service.linkPull(bare.id, PR)).toThrow(
			/には Issue がないので、pull request もありません/u,
		);
		expect(() =>
			run.service.linkPull(task.id, "https://example.com/x"),
		).toThrow(/は GitHub の pull request の URL ではありません/u);
		// GitHub relates OTHER_PR to nothing: attached all the same, and it
		// stays through a reading.
		expect(run.service.linkPull(task.id, OTHER_PR).pulls).toEqual([OTHER_PR]);
		expect(run.service.linkPull(task.id, PR).pulls).toEqual([OTHER_PR, PR]);
		run.service.githubPolled();
		expect(run.service.task(task.id)?.pulls).toEqual([OTHER_PR, PR]);
		// Taken off by name; one GitHub relates to the Issue would be back.
		expect(() => run.service.unlinkPull(task.id, PR)).toThrow(
			/GitHub は acme\/app#42 を acme\/app#123 に関連付けています .*先に GitHub でその関連を外し/u,
		);
		expect(() =>
			run.service.unlinkPull(task.id, "https://github.com/acme/app/pull/99"),
		).toThrow(/は %\d+ の pull request ではありません/u);
		expect(run.service.unlinkPull(task.id, OTHER_PR).pulls).toEqual([PR]);
		run.service.githubPolled();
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
					awaiting: 0,
					checks: "failing",
					additions: 120,
					deletions: 8,
					base: "develop",
					headRepo: "Acme/App",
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
				// Where it is to merge: from its own repository, the branch.
				base: { branch: "develop" },
			},
		]);
		// From another's fork, the repository it goes to is named too.
		run.invariant.items = run.invariant.items.map((one) =>
			one.pull === undefined
				? one
				: { ...one, pull: { ...one.pull, headRepo: "someone/app" } },
		);
		run.service.observe();
		expect(
			run.service.taskWire(run.service.task(task.id)!).pulls?.[0]?.base,
		).toEqual({ branch: "develop", repo: "acme/app" });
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
			/ \/ ゲート: gate=1 \(30分前から; 「Bob の返事」, by Bob, %1 の前\)/u,
		);
	});

	it("goes every state_resend while a task is open, and is skipped while nothing changed since the last", async () => {
		const run = world({ timers: true });
		// The leader at its turns throughout: what it is sent is its, never
		// late (a router never seen at work is a DevHub bug). Each review's
		// turn ends (the review's time is when it did, `reviewedAt`).
		run.status(ORCH, "working");
		const review = () => {
			run.pass(31 * MIN);
			run.later(0);
			run.status(ORCH, "idle");
			run.status(ORCH, "working");
		};
		const task = run.service.newTask({ title: "A" });
		run.service.bindTask(task.id, [WORKER], "primary");
		run.status(WORKER, "working");
		review();
		expect(run.of("timer.review_plan")).toHaveLength(1);
		// Nothing moved: the next is not sent.
		review();
		review();
		expect(run.of("timer.review_plan")).toHaveLength(1);
		// The work moved (a task added): the next goes, with the queue.
		run.service.newTask({ title: "B" });
		review();
		const reviews = run.of("timer.review_plan");
		expect(reviews).toHaveLength(2);
		// It says what moved, not the plan: the fork reads that itself.
		expect(reviews[1]!.event).toEqual({
			type: "timer.review_plan",
			open: 2,
			changed: ["%2 追加"],
		});
		// The person acting is a change too.
		review();
		expect(run.of("timer.review_plan")).toHaveLength(2);
		// The person handles a trouble on %2.
		const report = run.service.fileTrouble({
			taskId: 2,
			blocking: true,
			title: "壊れた",
			markdown: "壊れた",
		});
		run.service.handleTrouble(report.id, "close");
		review();
		expect(run.of("timer.review_plan")).toHaveLength(3);
	});
});

describe("the plan review over a quiet six hours", () => {
	const SIX_HOURS = 12;
	const halfHour = (run: ReturnType<typeof world>) => {
		run.pass(30 * MIN);
		run.later(0);
		run.status(ORCH, "idle");
		run.status(ORCH, "working");
	};

	it("full, a deadline behind and nothing else moving: one review, then none (the risk's numbers move with the clock, not the plan)", () => {
		const run = world({ timers: true });
		run.status(ORCH, "working");
		const goal = run.service.newTask({
			title: "goal",
			deadline: run.clock.now + 40 * H,
		});
		run.service.bindTask(goal.id, [WORKER], "primary");
		run.status(WORKER, "working");
		// Behind once half its time is gone; well before it is overdue.
		run.pass(run.service.planNextAt(run.clock.now)! - run.clock.now + 1_000);
		expect(run.service.taskWire(run.service.task(goal.id)!).plan.risk).toBe(
			"behind",
		);
		halfHour(run);
		const after = run.of("timer.review_plan").length;
		for (let step = 0; step < SIX_HOURS; step += 1) halfHour(run);
		expect(run.service.taskWire(run.service.task(goal.id)!).plan.risk).toBe(
			"behind",
		);
		expect(run.of("timer.review_plan")).toHaveLength(after);
	});

	it("off with a pinned task: no review either — off sends the person's words and the pinned tasks' own lines, not the whole plan", () => {
		const run = world({ timers: true });
		run.status(ORCH, "working");
		const pinned = run.service.newTask({ title: "A" });
		run.service.newTask({ title: "B" });
		run.service.setMode("off");
		run.service.setPinned(pinned.id, true);
		for (let step = 0; step < SIX_HOURS; step += 1) halfHour(run);
		expect(run.service.nextReviewAt).toBeUndefined();
		expect(run.of("timer.review_plan")).toEqual([]);
		expect(run.sent.join("\n")).not.toContain("[timer.review_plan]");
	});
});

describe("a plan review on a router turn that failed", () => {
	it("is not counted as run: the next slot asks it again though nothing moved", async () => {
		let lose = true;
		const run = world({
			timers: true,
			taken: (agent) =>
				agent === ORCH && lose ? Promise.resolve(false) : undefined,
		});
		const task = run.service.newTask({ title: "A" });
		run.service.bindTask(task.id, [WORKER], "primary");
		run.status(WORKER, "working");
		run.pass(31 * MIN);
		run.later(0);
		await tick();
		expect(run.of("timer.review_plan")).toHaveLength(1);
		// Lost: the review's time is not kept, so nothing moving does not
		// skip the next one.
		lose = false;
		run.status(ORCH, "working");
		run.pass(31 * MIN);
		run.later(0);
		await tick();
		expect(run.of("timer.review_plan")).toHaveLength(2);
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
		run.service.bindTask(working.id, [WORKER], "primary");
		run.status(WORKER, "working");
		const ids = ["一", "二", "三"].map(
			(title) => run.service.newTask({ title }).id,
		);
		const asking = run.service.newTask({ title: "聞いている" });
		run.service.raise({
			origin: "leader",
			kind: "question",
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
			awaiting: 0,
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
						awaiting: 2,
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

	// Was read so by the version-6 reader on every load: converted once by
	// version 5 to 6 now, and the version-6 reader refuses it.
	it("is what a one-outcome gate of a version-5 file is converted to; version 6 refuses one", () => {
		const { run } = gated();
		const kept = JSON.stringify(run.store.file).replace(
			'"kind":"changed"',
			'"kind":"pr-approved"',
		);
		expect(kept).toContain('"kind":"pr-approved"');
		const file = migrateTasksV5({ ...JSON.parse(kept), version: 5 }, 0).file;
		expect(file.gates[0]!.conditions).toMatchObject([
			{ kind: "changed", item: PULL },
		]);
		expect(() => tasksFromJson(JSON.parse(kept))).toThrow(
			/gate 1 of the tasks file does not read/u,
		);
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
			awaiting: 0,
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
	// DevHub's escalations on the board.
	const troubles = (run: ReturnType<typeof world>) =>
		run.service.board().filter((one) => one.origin === "devhub");

	it("never raises a task nothing moves as a trouble: the loop's own turns are not filtered", () => {
		// `[orchestrator] events` filters the leader's lines, never the loop.
		const run = world({ events: ["*", "!gate.check"] });
		const task = run.service.newTask({ title: "A" });
		run.service.bindTask(task.id, [WORKER], "primary");
		run.status(WORKER, "idle");
		expect(troubles(run)).toHaveLength(0);
		expect(run.to).toContainEqual({
			agent: WORKER,
			text: expect.stringContaining("%1: 作業が止まっています"),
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
		run.service.bindTask(one.id, [WORKER], "primary");
		const two = run.service.newTask({ title: "次" });
		run.status(WORKER, "working");
		run.service.runBackground(two.id, START("次をやる"));
		// Accepted, the slot full: 処理中 all the same.
		expect(run.service.taskStates().get(two.id)?.kind).toBe("processing");
		closeInStore(run, one.id, "済み");
		await settle();
		expect(troubles(run)).toEqual([]);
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
		expect(troubles(run)).toEqual([]);
	});

	it("sends a runnable task back for assignment when its last agent disappears", () => {
		const run = world();
		const task = run.service.newTask({ title: "移行の続き" });
		run.service.bindTask(task.id, [WORKER], "primary");
		run.agents.splice(
			run.agents.findIndex((agent) => agent.id === WORKER),
			1,
		);
		run.service.observe();
		expect(run.sent.join("\n")).toMatch(
			/\[task\.notice\] %1「移行の続き」[\s\S]*start_member/u,
		);
		// The fact, with the one next step: its agents to choose among.
		expect(run.sent.join("\n")).toContain("%1 に動ける主担当がいません");
		expect(run.sent.join("\n")).toContain("task primary 1 <agent>");
	});

	describe("the primary member (Task.primary)", () => {
		it("sends the task's words to its primary, never to a secondary that worked or was bound later", () => {
			const run = world();
			const task = run.service.newTask({ title: "移行" });
			run.service.bindTask(task.id, [OTHER], "primary");
			run.service.bindTask(task.id, [WORKER], "secondary");
			run.status(WORKER, "working");
			run.status(WORKER, "idle");
			expect(run.service.task(task.id)!.primary).toBe(OTHER);
			expect(run.service.instructMember(task.id, "続けて")).toBe("live");
			expect(run.to.filter((one) => one.agent === WORKER)).toEqual([]);
			expect(run.to.some((one) => one.agent === OTHER)).toBe(true);
			expect(
				run.service.taskWire(run.service.task(task.id)!).primaryAgentId,
			).toBe(OTHER);
		});

		it("tells the leader at once when a task's agents have no primary, listing them with the verb to choose", () => {
			const run = world();
			const task = run.service.newTask({ title: "移行" });
			run.service.bindTask(task.id, [WORKER, OTHER], "secondary");
			run.service.observe();
			const told = run.sent.join("\n");
			expect(told).toContain("start_member");
			expect(told).toContain(`%${String(task.id)} に動ける主担当がいません`);
			expect(told).toContain(`task primary ${String(task.id)} <agent>`);
			expect(told).toContain(`(${WORKER.slice(0, 8)})`);
			expect(told).toContain(`(${OTHER.slice(0, 8)})`);
			// Chosen: the words go to it.
			run.service.choosePrimary(task.id, WORKER);
			expect(run.service.instructMember(task.id, "続けて")).toBe("live");
		});

		it("leaves the task with none when the primary is unbound, and never picks another", () => {
			const run = world();
			const task = run.service.newTask({ title: "移行" });
			run.service.bindTask(task.id, [WORKER], "primary");
			run.service.bindTask(task.id, [OTHER], "secondary");
			run.service.unbindTask(task.id, WORKER);
			expect(run.service.task(task.id)!.primary).toBeUndefined();
			expect(run.service.pickAgent(task.id)).toBeUndefined();
		});

		it("tells the leader of a closed secondary (stale_members), with unbind and primary", () => {
			const run = world();
			const task = run.service.newTask({ title: "移行" });
			run.service.bindTask(task.id, [WORKER], "primary");
			run.service.bindTask(task.id, [OTHER], "secondary");
			run.agents.splice(
				run.agents.findIndex((agent) => agent.id === OTHER),
				1,
			);
			run.status(WORKER, "working");
			run.status(WORKER, "idle");
			run.service.observe();
			const rows = run.store
				.standings()
				.filter((one) => one.kind === "stale_members");
			expect(rows).toHaveLength(1);
			expect(rows[0]!.marks).toBe(OTHER);
			expect(rows[0]!.text).toContain(`task unbind ${String(task.id)} <agent>`);
		});

		it("routes an extension's message to an agent of a task to the task's primary (sendFromExtension), and leaves others' agents alone", () => {
			const run = world();
			const task = run.service.newTask({ title: "移行" });
			run.service.bindTask(task.id, [WORKER], "primary");
			run.service.bindTask(task.id, [OTHER], "secondary");
			expect(run.service.extensionRecipient(OTHER)).toMatchObject({
				task: task.id,
				id: WORKER,
			});
			expect(run.service.sendFromExtension(OTHER, "このコメントを見て")).toBe(
				true,
			);
			run.service.observe();
			expect(run.to.filter((one) => one.agent === OTHER)).toEqual([]);
			expect(
				run.to.some(
					(one) =>
						one.agent === WORKER && one.text.includes("このコメントを見て"),
				),
			).toBe(true);
			expect(run.service.extensionRecipient(ORCH)).toBeUndefined();
			expect(run.service.sendFromExtension(ORCH, "x")).toBe(false);
		});

		it("keeps the primary on the entry a resume takes (succeedTaskAgent): one entry, never the old one beside it", () => {
			const run = world();
			const task = run.service.newTask({ title: "移行" });
			run.service.bindTask(task.id, [WORKER], "primary");
			const next = run.service.succeedTaskAgent(task.id, WORKER, OTHER);
			expect(next.primary).toBe(OTHER);
			expect(next.agents.map((one) => one.agentId)).toEqual([OTHER]);
		});
	});

	it("hands a task with no member to the leader, not to the person as a trouble", () => {
		const run = world();
		const task = run.service.newTask({ title: "A" });
		run.service.observe();
		expect(run.service.taskStates().get(task.id)?.kind).toBe("checking");
		expect(run.service.taskWire(task).needsAction).toBeUndefined();
		expect(run.sent.join("\n")).toContain("主担当がいません");
		// No agent at all: start its primary.
		expect(run.sent.join("\n")).toContain("agent new --task 1 --primary");
		expect(troubles(run)).toEqual([]);
		expect(run.service.troubles()).toEqual([]);
	});

	/** A world whose fork handlers start at once and end when told. */
	const forkWorld = (options: Parameters<typeof world>[0] = {}) => {
		const started: string[] = [];
		/** Each fork's first message, by its id. */
		const firsts = new Map<string, string>();
		const ends = new Map<string, (summary: string) => void>();
		/**
		 * Forks started by the world's first pass, before `world` returns (a
		 * store with an answer due again): open once it has.
		 */
		const early: LiveAgent[] = [];
		const fork = (id: string, now: number): LiveAgent => ({
			id,
			name: "fork",
			workspaceId: "w",
			workspaceLabel: "w",
			status: "idle",
			stopping: false,
			presentation: "gui",
			// Its first response is in at once: the forks after it
			// need not wait for it (`ForkPool`, one first).
			cacheWrittenAt: now,
		});
		const made: { run?: ReturnType<typeof world> } = {};
		const run: ReturnType<typeof world> = world({
			...options,
			forks: {
				problem: () => undefined,
				start: (request) => {
					const id = `f${String(started.length)}${"0".repeat(30)}`;
					started.push(id);
					firsts.set(id, request.text);
					if (made.run === undefined) early.push(fork(id, 0));
					else made.run.agents.push(fork(id, made.run.clock.now));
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
		made.run = run;
		run.agents.push(
			...early.map((one) => ({ ...one, cacheWrittenAt: run.clock.now })),
		);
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
		// The first fork's first response is read: the rest start with it.
		run.service.observe();
		await settle();
		expect(started).toHaveLength(SAVING_FORK_CAP);
		const held = run.service.forkList().filter((one) => one.state === "queued");
		expect(held.length).toBeGreaterThan(0);
		expect(held[0]!.held).toBe(
			`every leader slot is taken (${String(SAVING_FORK_CAP)}/${String(SAVING_FORK_CAP)})`,
		);
		const task = run.service.newTask({ title: "移行" });
		run.service.bindTask(task.id, [WORKER], "primary");
		const one = run.service.raise({
			origin: "member",
			kind: "question",
			recommendation: { ...REC, reversible: false },
			taskId: task.id,
			title: "本番の移行を実行してよいか",
			markdown: BODY,
			agentId: WORKER,
		});
		// The loop screens it on its next pass, at full's cap.
		run.service.observe();
		await settle();
		expect(started).toHaveLength(SAVING_FORK_CAP + 1);
		expect(firsts.get(started.at(-1)!)).toContain(`!${String(one.id)}`);
	});

	it("tells the main leader each answer of the master's in one message: the escalation's summary, then the words verbatim under their own heading — never when it carries the answer itself (statiolake/project-items#314)", async () => {
		const { run, started, ends } = forkWorld();
		const task = run.service.newTask({ title: "A" });
		run.service.bindTask(task.id, [WORKER], "primary");
		const toRouter = () => run.to.filter((one) => one.agent === ORCH);
		const told = (id: number) =>
			toRouter().filter(
				(one) =>
					one.text.startsWith(
						`!${String(id)} (%${String(task.id)}) にマスターが答えました。`,
					) || one.text.startsWith(`!${String(id)} 「`),
			);
		// One message: the question is never read without its answer.
		// In words, to a fork: the main leader is told who handles it.
		const words = run.service.raise({
			origin: "leader",
			kind: "question",
			recommendation: REC,
			taskId: task.id,
			title: "q1",
			markdown: BODY,
			agentId: WORKER,
		});
		await run.service.answer(words.id, "B 案にして");
		await settle();
		expect(started.length).toBeGreaterThan(0);
		expect(told(words.id).map((one) => [one.text, one.origin])).toEqual([
			[
				expect.stringContaining("答えは別のリーダーの番が受けて動きます"),
				"event",
			],
		]);
		expect(told(words.id)[0]!.text).toMatch(
			new RegExp(`\\n!${String(words.id)} 「B 案にして」\\n\\n[^]*$`, "u"),
		);
		// Last, what the main leader does with the answer (#321).
		expect(
			withoutMemory(told(words.id)[0]!.text).endsWith(answeredNext(words.id)),
		).toBe(true);
		expect(told(words.id)[0]!.text).toContain(
			`${LEADER_WORDS_HEAD}\n!${String(words.id)} 「B 案にして」`,
		);
		// The escalation comes before the words.
		expect(told(words.id)[0]!.text.indexOf("「q1」")).toBeLessThan(
			told(words.id)[0]!.text.indexOf(LEADER_WORDS_HEAD),
		);
		// No screener here: the escalation's own title and body, with no
		// preface saying why.
		expect(told(words.id)[0]!.text).toContain(
			"■ エスカレーションの題と本文\n「q1」",
		);
		expect(told(words.id)[0]!.text).not.toContain("要約がないため");
		expect(told(words.id)[0]!.text).toContain("「q1」");
		// Nothing else of the work reaches it: no fork's summary.
		run.status(started[0]!, "working");
		run.status(started[0]!, "idle");
		ends.get(started[0]!)!("済み");
		await settle();
		expect(toRouter().some((one) => one.text.includes("済み"))).toBe(false);
		// No fork took it: the main leader carries the answer (its delivery),
		// so it has it there, once — no copy besides, now or on a later pass.
		const plain = world();
		const other = plain.service.newTask({ title: "B" });
		plain.service.bindTask(other.id, [WORKER], "primary");
		const own = plain.service.raise({
			origin: "leader",
			kind: "question",
			recommendation: REC,
			taskId: other.id,
			title: "q3",
			markdown: BODY,
			agentId: WORKER,
		});
		await plain.service.answer(own.id, "C 案にして");
		await settle();
		// The leader's memory that DevHub's first message carries keeps the
		// answer too (#329): a record of it, not a copy.
		const atRouter = plain.to.filter(
			(one) =>
				one.agent === ORCH && withoutMemory(one.text).includes("C 案にして"),
		);
		expect(atRouter).toHaveLength(1);
		expect(atRouter[0]!.text).toMatch(
			new RegExp(`^!${String(own.id)} 「C 案にして」`, "u"),
		);
		expect(
			plain.to.some((one) =>
				one.text.startsWith(
					`!${String(own.id)} (%${String(other.id)}) にマスターが答えました。`,
				),
			),
		).toBe(false);
		// What it does with the answer reaches it in that delivery too, after
		// the words, as DevHub's (#321: an event, the port's default origin,
		// so none is given) — once.
		expect(
			plain.to
				.filter(
					(one) =>
						one.agent === ORCH && one.text.includes(answeredNext(own.id)),
				)
				.map((one) => ({ ...one, text: withoutMemory(one.text) })),
		).toEqual([{ agent: ORCH, text: answeredNext(own.id) }]);
		expect(plain.store.escalation(own.id)?.leaderTold).toBeDefined();
		expect(plain.store.escalation(own.id)?.leaderCopy).toBeUndefined();
		plain.service.observe();
		await settle();
		expect(
			plain.to.filter(
				(one) =>
					one.agent === ORCH && withoutMemory(one.text).includes("C 案にして"),
			),
		).toHaveLength(1);
	});

	it("sends the main leader an answer's copy once: the answer said again to another leader turn after a restart sends no second copy (statiolake/project-items#314)", async () => {
		const { run, started } = forkWorld();
		const task = run.service.newTask({ title: "A" });
		run.service.bindTask(task.id, [WORKER], "primary");
		const one = run.service.raise({
			origin: "leader",
			kind: "question",
			recommendation: REC,
			taskId: task.id,
			title: "q",
			markdown: BODY,
			agentId: WORKER,
		});
		await run.service.answer(one.id, "B 案にして");
		await settle();
		expect(started.length).toBeGreaterThan(0);
		const copiesIn = (where: ReturnType<typeof world>) =>
			where.to.filter(
				(each) =>
					each.agent === ORCH &&
					each.text.startsWith(
						`!${String(one.id)} (%${String(task.id)}) にマスターが答えました。`,
					),
			);
		expect(copiesIn(run)).toHaveLength(1);
		expect(run.store.escalation(one.id)?.leaderTold).toBeDefined();
		// A restart before the fork's turn ended: the answer is due again and
		// goes to a new leader turn; the main leader has it already.
		const again = forkWorld({ store: readBack(run), start: run.clock.now });
		for (let pass = 0; pass < 3; pass += 1) {
			again.run.service.observe();
			await settle();
		}
		expect(again.started.length).toBeGreaterThan(0);
		expect(
			[...again.firsts.values()].some((text) => text.includes("B 案にして")),
		).toBe(true);
		expect(copiesIn(again.run)).toEqual([]);
	});

	it("tells the main leader the screener's summary of an answered escalation, kept from its verdict: no second step at answer time; with none, the escalation itself in its place (statiolake/project-items#304)", async () => {
		const prompts: string[] = [];
		// Forks carry the answers: the main leader is told them by the copy.
		const { run } = forkWorld({
			purposes: { quick_text: ["quick"] },
			screener: () =>
				Promise.resolve(
					"master\n本番への作用で取り消せない\n要約:\n本番 DB の移行を今夜するか。選択肢: 今夜 / 来週",
				),
			summarize: (prompt) => {
				prompts.push(prompt);
				return Promise.resolve("x");
			},
		});
		const task = run.service.newTask({ title: "移行" });
		run.service.bindTask(task.id, [WORKER], "primary");
		const first = run.service.raise({
			origin: "member",
			kind: "question",
			recommendation: { ...REC, reversible: false },
			taskId: task.id,
			title: "今夜移行するか",
			markdown: BODY,
			agentId: WORKER,
		});
		for (let pass = 0; pass < 3; pass += 1) {
			run.service.observe();
			await tick();
		}
		// Kept on the escalation, internal: never on the person's board.
		expect(run.store.escalation(first.id)?.summary).toBe(
			"本番 DB の移行を今夜するか。選択肢: 今夜 / 来週",
		);
		const wire = boardEscalations(run.service.wire()).find(
			(one) => one.id === first.id,
		);
		expect(JSON.stringify(wire)).not.toContain("本番 DB の移行を今夜するか");
		await run.service.answer(first.id, "今夜で");
		run.service.observe();
		await tick();
		await tick();
		// No summary step at answer time.
		expect(prompts.some((one) => one.includes("今夜移行するか"))).toBe(false);
		expect(
			run.to.some(
				(one) =>
					one.agent === ORCH &&
					one.origin === "event" &&
					one.text.includes(
						"■ エスカレーションの要約 (スクリーナーが作成)\n本番 DB の移行を今夜するか。選択肢: 今夜 / 来週",
					) &&
					one.text.includes(
						`${LEADER_WORDS_HEAD}\n!${String(first.id)} 「今夜で」`,
					),
			),
		).toBe(true);
		// One the screener never read (the leader's own): never dropped — the
		// escalation's title and body, saying why.
		run.routerDone();
		const later = run.service.newTask({ title: "告知" });
		run.service.bindTask(later.id, [OTHER], "primary");
		const second = run.service.raise({
			origin: "leader",
			kind: "question",
			recommendation: REC,
			taskId: later.id,
			title: "来週に延ばすか",
			markdown: BODY,
			agentId: OTHER,
		});
		await run.service.answer(second.id, "延ばさない");
		run.service.observe();
		await tick();
		await tick();
		const instead = run.to.filter(
			(one) =>
				one.agent === ORCH &&
				one.text.startsWith(
					`!${String(second.id)} (%${String(later.id)}) にマスターが答えました。`,
				),
		);
		expect(instead).toHaveLength(1);
		expect(instead[0]!.text).toContain("■ エスカレーションの題と本文\n");
		expect(instead[0]!.text).not.toContain("スクリーナーを通っていない");
		expect(instead[0]!.text).toContain("「来週に延ばすか」");
		expect(instead[0]!.text).toContain(
			`${LEADER_WORDS_HEAD}\n!${String(second.id)} 「延ばさない」`,
		);
		expect(
			run.logs.some((line) => line.includes("no summary for the main leader")),
		).toBe(true);
	});

	it("keeps the main leader's copy of an answer owed on the escalation until it goes: a restart delivers it once, with the screener's summary kept in the tasks file", async () => {
		const run = world({});
		const task = run.service.newTask({ title: "移行" });
		const one = run.service.raise({
			origin: "leader",
			kind: "question",
			recommendation: REC,
			taskId: task.id,
			title: "今夜移行するか",
			markdown: BODY,
		});
		run.store.setScreener(
			one.id,
			{ at: run.clock.now, verdict: "master", reason: "本番への作用" },
			"本番 DB の移行を今夜するか",
		);
		// As a restart finds it: answered, its copy owed.
		run.store.setLeaderCopy(one.id, {
			who: "答えは別のリーダーの番が受けて動きます (中継は要りません)。",
			words: [{ text: "今夜で" }],
		});
		// The tasks file keeps it owed, with the summary; the restart's own
		// start delivers it.
		const file = readBack(run);
		expect(file.escalation(one.id)?.leaderCopy).toBeDefined();
		expect(file.escalation(one.id)?.summary).toBe("本番 DB の移行を今夜するか");
		const again = world({ store: file, start: run.clock.now });
		for (let pass = 0; pass < 3; pass += 1) {
			again.service.observe();
			await tick();
		}
		const copies = () =>
			again.to.filter(
				(each) =>
					each.agent === ORCH &&
					each.text.startsWith(
						`!${String(one.id)} (%${String(task.id)}) にマスターが答えました。`,
					),
			);
		expect(copies()).toHaveLength(1);
		expect(copies()[0]!.text).toContain(
			"■ エスカレーションの要約 (スクリーナーが作成)\n本番 DB の移行を今夜するか",
		);
		// The words recorded with the copy, under it in the same message.
		expect(copies()[0]!.text).toContain(
			`${LEADER_WORDS_HEAD}\n!${String(one.id)} 「今夜で」`,
		);
		expect(again.store.escalation(one.id)?.leaderCopy).toBeUndefined();
		expect(again.store.escalation(one.id)?.leaderTold).toBe(again.clock.now);
		// Delivered, it is owed no more: later passes send nothing again.
		again.service.observe();
		await tick();
		expect(copies()).toHaveLength(1);
	});

	it("delivers an owed copy with no screener's summary with the escalation's own title and body, saying why", async () => {
		const run = world({ purposes: {} });
		const task = run.service.newTask({ title: "移行" });
		const one = run.service.raise({
			origin: "leader",
			kind: "question",
			recommendation: REC,
			taskId: task.id,
			title: "今夜移行するか",
			markdown: BODY,
		});
		// The screener failed on it: no summary.
		run.store.setScreener(one.id, {
			at: run.clock.now,
			verdict: "failed",
			reason: "スクリーナーが何も答えなかった",
		});
		// As a restart finds it: answered, its copy owed.
		run.store.setLeaderCopy(one.id, {
			who: "答えは別のリーダーの番が受けて動きます (中継は要りません)。",
			words: [],
		});
		run.service.observe();
		await tick();
		const told = run.to.filter(
			(each) =>
				each.agent === ORCH &&
				each.text.startsWith(`!${String(one.id)} (%${String(task.id)})`),
		);
		expect(told).toHaveLength(1);
		expect(told[0]!.text).toContain("■ エスカレーションの題と本文\n");
		// Why there is no summary is the log's, not the leader's.
		expect(told[0]!.text).not.toContain("スクリーナーが何も答えなかった");
		expect(told[0]!.text).toContain("「今夜移行するか」");
		// A copy recorded without words says so; the words are never invented.
		expect(told[0]!.text).toContain(
			`${LEADER_WORDS_HEAD}\n(この記録に答えの言葉は残っていません)`,
		);
		expect(run.store.escalation(one.id)?.leaderCopy).toBeUndefined();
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
		// (The router's own init turn took the first key.)
		expect(run.service.forkContext(started[0]!)).toMatchObject({
			role: "handler",
			delivery: "fork-2",
			timer: true,
		});
		run.status(started[0]!, "working");
		// The fork makes the timer's task; before it gives it an owner...
		const made = run.service.newTask(
			{ title: "Slack を読む", ephemeral: true },
			"fork-2",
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
		run.service.bindTask(task.id, [WORKER], "primary");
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
						awaiting: unresolved,
						checks: "passing",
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
						one.agent === WORKER &&
						one.text.includes("返信待ちのレビュースレッド"),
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
		const forksDone = async () => {
			for (const id of [...started]) {
				run.status(id, "working");
				run.status(id, "idle");
				ends.get(id)?.("済み");
			}
			await settle();
		};
		await forksDone();
		// Its turn on DevHub's word that the talk ended (the handover held
		// until it is seen at work), then the leader's catch-up (direct_talk),
		// then the events: nothing is told while anyone works on the task.
		run.status(WORKER, "working");
		run.status(WORKER, "idle");
		run.later(1_000);
		await settle();
		expect(aboutIt()).toEqual([]);
		await forksDone();
		run.later(1_000);
		await settle();
		const said = aboutIt();
		expect(said).toHaveLength(1);
		// As it stands now: the threads as last read.
		expect(said[0]).toContain("返信待ちのレビュースレッドが 3 件");
	});

	it("a plan review queued while on does not start once the mode is off: it goes with the turn-on", async () => {
		const { run, started, ends, firsts } = forkWorld();
		run.status(ORCH, "working");
		const task = run.service.newTask({ title: "A" });
		run.service.bindTask(task.id, [WORKER], "primary");
		run.status(WORKER, "working");
		for (const name of ["a", "b", "c"])
			run.service.events.dispatch({ type: `custom.${name}`, text: name });
		await settle();
		// The first fork's first response is read: the rest start with it.
		run.service.observe();
		await settle();
		expect(started).toHaveLength(FORK_CAP);
		// Due while every leader slot is taken: it waits in the queue.
		run.pass(31 * MIN);
		run.later(0);
		await settle();
		const reviews = () =>
			started.filter((id) => firsts.get(id)!.includes("[timer.review_plan]"));
		expect(
			run.service
				.forkList()
				.filter(
					(one) => one.state === "queued" && one.label === "計画の見直し",
				),
		).toHaveLength(1);
		run.service.setMode("off");
		// A slot frees while off: the review does not take it.
		run.status(started[0]!, "working");
		run.status(started[0]!, "idle");
		ends.get(started[0]!)!("済み");
		await settle();
		run.pass(2 * H);
		await settle();
		expect(reviews()).toEqual([]);
		// On: it goes, once.
		run.service.setMode("full");
		await settle();
		expect(reviews()).toHaveLength(1);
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
		// The first fork's first response is read: the rest start with it.
		run.service.observe();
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
		// The first fork's first response is read: the rest start with it.
		run.service.observe();
		await settle();
		// The cap is full and "d" waits.
		expect(started).toHaveLength(FORK_CAP);
		const pinned = run.service.newTask({ title: "P" });
		run.service.setPinned(pinned.id, true);
		run.service.events.dispatch({
			type: "task.notice",
			task: { id: pinned.id, title: "P" },
			text: "メンバーを付けるか",
			conditions: [
				{
					subject: `task ${String(pinned.id)}`,
					kind: "start_member",
					marks: "none",
					text: "メンバーを付けるか",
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
			run.service.bindTask(tasks[0]!, [WORKER], "primary");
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
						if (id !== undefined) run.service.leaderTurnActed({ tasks: [id] });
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
							text: "メンバーを付けるか",
							conditions: [
								{
									subject: `task ${String(id)}`,
									kind: "start_member",
									marks: "none",
									text: "メンバーを付けるか",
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
					troubles(run)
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
			const seen = { notice: 0, screening: 0, routed: 0, kinds: 0 };
			const check = (to: string, text: string) => {
				const notice = text.includes("[task.notice] %");
				const screening = text.includes("[devhub.screening]");
				if (notice) seen.notice += 1;
				if (screening) seen.screening += 1;
				if ((notice || screening) && to === ORCH) seen.routed += 1;
				for (const [, id, kind] of text.matchAll(
					/\[task\.notice\] %(\d+)「[^」]*」 — \[(\w+)\]/gu,
				)) {
					seen.kinds += 1;
					const task = Number(id);
					if (
						(kind === "start_member" || kind === "start_failed") &&
						run.service.startRefusal(task) !== undefined
					)
						wrong.push(
							`step ${String(step)} ${to}: ${kind} on %${String(task)} while ${run.service.startRefusal(task) ?? ""}`,
						);
				}
				if (text.includes("[devhub.screening]"))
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
			// What is raised is the task's draft, shown by the passes as in
			// the app (`drafts`).
			const run: ReturnType<typeof world> = world({
				drafts: true,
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
			run.service.bindTask(tasks[0]!, [`a0${"0".repeat(31)}`], "primary");
			// Whatever the seed, the paths it is for are taken once first: a
			// member's report goes to screening, a task with no member to
			// start_member, and their forks never finish (failed, held, then
			// routed or dropped). The walk goes on from there.
			tasks.push(run.service.newTask({ title: "B" }).id);
			run.service.raise({
				origin: "member",
				kind: "question",
				taskId: tasks[0]!,
				title: "r",
				markdown: REVIEW_BODY,
				agentId: `a0${"0".repeat(31)}`,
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
							run.service.bindTask(one.task, [id], "primary");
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
								.some(
									(one) =>
										one.taskId === id && (isPending(one) || isDraft(one)),
								)
						)
							run.service.raise({
								origin: "member",
								kind: "question",
								taskId: id,
								title: `r${String(step)}`,
								markdown: REVIEW_BODY,
								agentId: agent,
							});
						break;
					}
					case 5: {
						// An agent reports a trouble on a task: separate, or blocking it.
						const id = pick();
						if (id !== undefined && random(3) === 0)
							run.service.fileTrouble({
								taskId: id,
								blocking: random(2) === 0,
								title: `trouble ${String(step)}`,
								markdown: BODY,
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
						// The person answers what is on the board, or handles a
						// trouble.
						const asked = run.service.escalations().find(isOpen);
						if (asked !== undefined)
							await run.service.answer(
								asked.id,
								asked.recommendation?.option ?? "すすめてよい",
							);
						else {
							const report = run.service.troubles().find(troubleOpen);
							if (report !== undefined)
								run.service.handleTrouble(
									report.id,
									random(2) === 0 ? "retry" : "close",
								);
						}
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
			expect(seen.kinds, "notices' kinds read").toBeGreaterThan(0);
			expect(seen.screening, "screenings checked").toBeGreaterThan(0);
			expect(held, "failed forks' holds routed or dropped").toBeGreaterThan(0);
		},
		30_000,
	);

	it("raises nothing on an ordinary run: work, a question answered, the mode switched", async () => {
		const run = world();
		const task = run.service.newTask({ title: "A" });
		run.service.bindTask(task.id, [WORKER], "primary");
		run.status(WORKER, "working");
		run.status(WORKER, "idle");
		const q = await run.raiseShown({
			origin: "leader",
			kind: "question",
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
		expect(troubles(run)).toEqual([]);
	});

	// What DevHub sends a task's member — a delivery of its events, an
	// instruction — makes it run, so the task's shown escalation is
	// withdrawn first (the invariant, "An escalation and a running member":
	// none is shown while its member runs). A notice turn to the leader does
	// not (as on main). Nothing keeps one: not the person typing an answer
	// to it, not its being DevHub's own — what of DevHub's stands until
	// answered goes on a tracking task.
	it("a draft waits while its member is about to run — words on their way — and is shown once that turn is over; events wait behind an open draft: never shown, then withdrawn", async () => {
		const run = world();
		const task = run.service.newTask({ title: "A" });
		run.service.bindTask(task.id, [WORKER], "primary");
		// The nag at the bind taken, its turn over.
		await new Promise((resolve) => setImmediate(resolve));
		run.status(WORKER, "working");
		run.status(WORKER, "idle");
		run.routerDone();
		const draft = (title: string) =>
			run.raiseDraft({
				origin: "leader",
				kind: "question",
				recommendation: REC,
				taskId: task.id,
				title,
				markdown: BODY,
			});
		const state = (id: number) => escalationState(run.service.escalation(id)!);
		// Words on their way: the leader's instruction, sent, not taken yet.
		expect(run.service.instructMember(task.id, "続けて")).toBe("live");
		const first = draft("一つめ");
		run.service.observe();
		expect(state(first.id)).toBe("draft");
		await new Promise((resolve) => setImmediate(resolve));
		run.status(WORKER, "working");
		expect(state(first.id)).toBe("draft");
		run.status(WORKER, "idle");
		expect(state(first.id)).toBe("open");
		await run.service.answer(first.id, "あとで");
		run.routerDone();
		// The no_progress that went then taken, its turn over (the leader's
		// audit follows, its turn running).
		await new Promise((resolve) => setImmediate(resolve));
		run.status(WORKER, "working");
		run.status(WORKER, "idle");
		// A draft, with the member's event standing (nothing moved since its
		// turn, no_progress): an escalation open holds what would be told (it
		// waits for the person), so the draft is shown and the event waits
		// for it to close — never sent to withdraw it.
		const second = draft("二つめ");
		run.routerDone();
		// Nothing was sent to the member since: it does not run, and the
		// draft is shown.
		await new Promise((resolve) => setImmediate(resolve));
		expect(state(second.id)).toBe("open");
		const toMember = () => run.to.filter((one) => one.agent === WORKER).length;
		const before = toMember();
		run.later(61_000);
		run.routerDone();
		expect(toMember()).toBe(before);
		await run.service.answer(second.id, "あとで");
		run.routerDone();
		run.later(61_000);
		expect(toMember()).toBe(before + 1);
		await new Promise((resolve) => setImmediate(resolve));
		run.status(WORKER, "working");
		run.status(WORKER, "idle");
		// Nothing was shown and then withdrawn on the way.
		expect(
			run.service.escalations().filter((one) => one.withdrawn !== undefined),
		).toEqual([]);
	});

	it("a separate trouble's task waits on the master: 回答待ち on the board, its header and the Sidebar's count, as a blocking one's task is; moved, the task it left is not", async () => {
		const run = world();
		const task = run.service.newTask({ title: "A" });
		run.service.bindTask(task.id, [WORKER], "primary");
		/** Where the board files task `id`, and the state its wire says. */
		const filed = (id: number) => {
			const board = run.service.wire();
			const group = (["answer", "inProgress", "waiting"] as const).find((one) =>
				board[one].some((each) => each.id === id),
			);
			const wire = [
				...board.answer,
				...board.inProgress,
				...board.waiting,
			].find((each) => each.id === id);
			return { group, state: wire?.plan.place?.kind };
		};
		// An agent's report that lets the work go on: on a task of its own.
		const beside = run.service.fileTrouble({
			taskId: task.id,
			blocking: false,
			title: "通知が二重に届く",
			markdown: "壊れた",
			agentId: WORKER,
		});
		expect(run.store.task(beside.taskId)?.tracking).toBe(true);
		// The leader's review of an agent's report is a turn on it (確認中);
		// that turn over, the report waits on the master.
		run.routerDone();
		expect(filed(beside.taskId)).toEqual({ group: "answer", state: "answer" });
		expect(filed(task.id).group).not.toBe("answer");
		// A blocking one holds the task it is on; moved (trouble separate, by
		// anyone), its new task waits on the master and the task it left does not.
		const slot = run.service.fileTrouble({
			taskId: task.id,
			blocking: true,
			title: "worktree を作れない",
			markdown: "壊れた",
			agentId: WORKER,
		});
		run.routerDone();
		// The member's run on what it was told meanwhile (no_progress) ends.
		await settle();
		run.status(WORKER, "working");
		run.status(WORKER, "idle");
		run.later(1_000);
		await settle();
		expect(filed(task.id)).toEqual({ group: "answer", state: "answer" });
		const moved = run.service.separateTrouble(slot.id, { by: "person" });
		expect(moved.taskId).not.toBe(task.id);
		expect(filed(moved.taskId)).toEqual({ group: "answer", state: "answer" });
		expect(filed(task.id).group).not.toBe("answer");
		// Each report counted once on the board's 回答待ち (what the Sidebar
		// sums): one per task waiting on the master.
		expect(
			run.service
				.wire()
				.answer.flatMap((one) => one.troubles ?? [])
				.map((one) => one.id)
				.sort(),
		).toEqual([beside.id, slot.id].sort());
		// Handled, it waits on nothing: its task closes.
		run.service.handleTrouble(beside.id, "close");
		run.service.observe();
		await tick();
		expect(run.service.task(beside.taskId)).toBeUndefined();
		expect(filed(beside.taskId).group).toBeUndefined();
	});

	it("handling one trouble settles that one only: the other about the task stands, through 「閉じる」 and 「完了」", async () => {
		const run = world({
			finishTaskWork: async () => ["エージェントを止めた"],
		});
		const task = run.service.newTask({ title: "A" });
		run.service.bindTask(task.id, [WORKER], "primary");
		const report = (title: string, blocking: boolean) =>
			run.service.fileTrouble({
				taskId: task.id,
				blocking,
				title,
				markdown: "壊れた",
			});
		// One blocking the task, the other on a task of its own about it.
		const slot = report("a", true);
		const beside = report("b", false);
		// The leader's reviews of the reports, turns of their own, over.
		run.routerDone();
		expect(slot.taskId).toBe(task.id);
		expect(beside.about).toBe(task.id);
		expect(run.store.task(beside.taskId)?.tracking).toBe(true);
		run.service.handleTrouble(slot.id, "close");
		expect(run.service.trouble(slot.id)?.handled).toMatchObject({
			how: "close",
		});
		expect(run.service.trouble(beside.id)?.handled).toBeUndefined();
		// The member's done: 「完了」 closes the task; the other report stands
		// until the person handles it.
		run.routerDone();
		const done = await run.inTurn(() =>
			run.service.finishTask(task.id, {
				markdown: REVIEW_BODY,
				agentId: WORKER,
			}),
		);
		expect(escalationState(run.service.escalation(done.escalation!.id)!)).toBe(
			"open",
		);
		await run.service.answer(done.escalation!.id, "完了", "完了");
		await new Promise((resolve) => setImmediate(resolve));
		expect(run.service.task(task.id)).toBeUndefined();
		expect(run.service.trouble(beside.id)?.handled).toBeUndefined();
		expect(run.service.task(beside.taskId)).toBeDefined();
	});

	describe("what DevHub sends a task's member: its shown escalation is withdrawn once the member runs on it, not before", () => {
		const open = (run: ReturnType<typeof world>, task: number) =>
			run.service
				.escalations()
				.filter(
					(one) => one.taskId === task && escalationState(one) === "open",
				);
		/**
		 * The member's event: nothing moved since its turn (`no_progress`),
		 * which stands whenever it is idle; this only names the moment.
		 */
		const event = (_run: ReturnType<typeof world>, _task: number) => undefined;
		const toWorker = (run: ReturnType<typeof world>, words: string) =>
			run.to.filter((one) => one.agent === WORKER && one.text.includes(words));
		/**
		 * Task A with an escalation shown on it: raised as its draft while
		 * the member works, shown the moment it stops. The leader's, or its
		 * member's (screened, released).
		 */
		const shown = (
			by: "leader" | "member" = "leader",
			options: Parameters<typeof world>[0] = {},
		) => {
			const run = world(options);
			const task = run.service.newTask({ title: "A" });
			run.service.bindTask(task.id, [WORKER], "primary");
			run.status(WORKER, "working");
			const one = run.raiseDraft(
				by === "leader"
					? {
							origin: "leader",
							kind: "question",
							recommendation: REC,
							taskId: task.id,
							title: "進めてよいか",
							markdown: BODY,
						}
					: {
							origin: "member",
							kind: "question",
							taskId: task.id,
							title: "トークンが要る",
							markdown: BODY,
							agentId: WORKER,
						},
			);
			run.status(WORKER, "idle");
			if (by === "member") {
				run.service.screen(one.id, {
					verdict: "release",
					by: "leader-1",
					reason: "マスターにしかできない",
				});
				run.routerDone();
			}
			expect(open(run, task.id).map((each) => each.id)).toEqual([one.id]);
			return { run, task, one };
		};

		it("its events wait while it is shown (it waits for the person); the member run on the leader's words withdraws it, the leader is told once, and the events go after", async () => {
			const { run, task, one } = shown();
			event(run, task.id);
			run.later(61_000);
			expect(toWorker(run, "止まっています")).toEqual([]);
			expect(open(run, task.id).map((each) => each.id)).toEqual([one.id]);
			expect(run.service.instructMember(task.id, "続けて")).toBe("live");
			run.later(1_000);
			// The words taken.
			await new Promise((resolve) => setImmediate(resolve));
			// Delivered, not run on yet: it stands.
			expect(open(run, task.id).map((each) => each.id)).toEqual([one.id]);
			run.status(WORKER, "working");
			expect(open(run, task.id)).toEqual([]);
			expect(run.service.escalation(one.id)?.withdrawn?.note).toBe(
				"メンバーが動き出したので取り下げ",
			);
			run.status(WORKER, "idle");
			run.routerDone();
			const told = run.sent.filter(
				(text) =>
					text.includes("report_withdrawn") &&
					text.includes(`!${String(one.id)}「進めてよいか」`),
			);
			expect(told).toHaveLength(1);
			expect(toWorker(run, "止まっています")).toHaveLength(1);
		});

		it("the leader's instruction to the member", () => {
			const { run, task, one } = shown();
			expect(run.service.instructMember(task.id, "続けて")).toBe("live");
			run.later(1_000);
			expect(toWorker(run, "続けて")).toHaveLength(1);
			expect(open(run, task.id).map((each) => each.id)).toEqual([one.id]);
			run.status(WORKER, "working");
			expect(open(run, task.id)).toEqual([]);
		});

		it("a member's own, withdrawn: its member told how to raise it again by the task's instruction, durably, after what it runs on", async () => {
			const { run, task, one } = shown("member");
			event(run, task.id);
			run.later(61_000);
			run.status(WORKER, "working");
			expect(escalationState(run.service.escalation(one.id)!)).toBe(
				"withdrawn",
			);
			// Kept on the task until delivered (`Task.instruction`): never
			// lost to a send that fails meanwhile, nor to a restart.
			expect(
				readBack(run)
					.task(task.id)
					?.instruction?.map((each) => each.text)
					.join("\n"),
			).toContain(`escalation reraise ${String(one.id)}`);
			run.status(WORKER, "idle");
			await new Promise((resolve) => setImmediate(resolve));
			run.later(1_000);
			expect(
				toWorker(run, `escalation reraise ${String(one.id)}`),
			).toHaveLength(1);
		});

		it("a member's own whose contact is not the agent DevHub delivers to: the words to raise it again are the task's, never dropped", async () => {
			const run = world();
			const task = run.service.newTask({ title: "A" });
			run.service.bindTask(task.id, [WORKER], "primary");
			run.service.bindTask(task.id, [OTHER], "secondary");
			// OTHER raises in its turn; WORKER is the one that works later.
			run.status(OTHER, "working");
			const one = run.raiseDraft({
				origin: "member",
				kind: "question",
				taskId: task.id,
				title: "トークンが要る",
				markdown: BODY,
				agentId: OTHER,
			});
			run.status(OTHER, "idle");
			run.service.screen(one.id, {
				verdict: "release",
				by: "leader-1",
				reason: "マスターにしかできない",
			});
			run.routerDone();
			expect(escalationState(run.service.escalation(one.id)!)).toBe("open");
			run.status(WORKER, "working");
			expect(escalationState(run.service.escalation(one.id)!)).toBe(
				"withdrawn",
			);
			expect(
				(run.service.task(task.id)?.instruction ?? []).map((each) => each.text),
			).toEqual([
				expect.stringContaining(`escalation reraise ${String(one.id)}`),
			]);
			run.status(WORKER, "idle");
			await new Promise((resolve) => setImmediate(resolve));
			run.later(1_000);
			expect(
				run.to.filter((each) =>
					each.text.includes(`escalation reraise ${String(one.id)}`),
				),
			).toHaveLength(1);
		});

		it("words not taken (the agent ended first), the person talking to it directly, or a resume that fails: nothing withdrawn, nobody told", async () => {
			// Not taken.
			{
				const { run, task, one } = shown("leader", {
					taken: (agent) =>
						agent === WORKER ? Promise.resolve(false) : undefined,
				});
				expect(run.service.instructMember(task.id, "続けて")).toBe("live");
				run.later(1_000);
				await new Promise((resolve) => setImmediate(resolve));
				run.later(1_000);
				expect(run.logs.join("\n")).toContain(
					"not taken (the agent ended first)",
				);
				expect(escalationState(run.service.escalation(one.id)!)).toBe("open");
				expect(run.sent.join("\n")).not.toContain("report_withdrawn");
			}
			// Direct talk holds DevHub's words.
			{
				const { run, task, one } = shown();
				run.service.setDirectTalk(WORKER, true);
				event(run, task.id);
				run.later(61_000);
				await new Promise((resolve) => setImmediate(resolve));
				run.later(1_000);
				expect(toWorker(run, "止まっています")).toEqual([]);
				expect(escalationState(run.service.escalation(one.id)!)).toBe("open");
			}
			// Its agent gone, the resume fails.
			{
				const first = shown();
				observeAll(first.run.service, [
					{ ...followed(WORKER), name: "fix", session: "s1" },
				]);
				const run = world({
					store: TaskStore.inMemory(first.run.store.file),
					runStart: () => Promise.reject(new Error("no such session")),
				});
				run.agents.splice(
					run.agents.findIndex((each) => each.id === WORKER),
					1,
				);
				expect(run.service.instructMember(first.task.id, "続けて")).toBe(
					"resumable",
				);
				run.later(1_000);
				await new Promise((resolve) => setImmediate(resolve));
				run.later(1_000);
				expect(run.logs.join("\n")).toContain("no such session");
				expect(escalationState(run.service.escalation(first.one.id)!)).toBe(
					"open",
				);
				expect(run.sent.join("\n")).not.toContain("report_withdrawn");
			}
		});

		it("the person typing an answer to it does not keep it: a running member and a shown escalation do not go together", () => {
			const { run, task, one } = shown();
			run.service.setTyping([one.id]);
			event(run, task.id);
			run.later(61_000);
			run.status(WORKER, "working");
			expect(open(run, task.id)).toEqual([]);
			expect(escalationState(run.service.escalation(one.id)!)).toBe(
				"withdrawn",
			);
		});

		it("a trouble is never withdrawn by its member running: blocking, it stays on its task through the leader's words and the run", () => {
			const run = world();
			const task = run.service.newTask({ title: "A" });
			run.service.bindTask(task.id, [WORKER], "primary");
			run.status(WORKER, "working");
			const report = run.service.fileTrouble({
				taskId: task.id,
				blocking: true,
				title: "壊れた",
				markdown: "壊れた",
				agentId: WORKER,
			});
			run.status(WORKER, "idle");
			expect(run.service.instructMember(task.id, "続けて")).toBe("live");
			run.later(1_000);
			expect(toWorker(run, "続けて")).toHaveLength(1);
			run.status(WORKER, "working");
			run.status(WORKER, "idle");
			run.later(61 * 60_000);
			expect(run.service.trouble(report.id)).toMatchObject({
				taskId: task.id,
				blocking: true,
			});
			expect(run.service.trouble(report.id)?.handled).toBeUndefined();
		});

		it("a blocking trouble raised on a task puts its escalation back to the task's draft — held, never withdrawn, nobody told; the report alone stands — the board, the popover, the page, the Sidebar's count and the CLI's list — and once the report is handled the escalation is shown again by the draft's promotion, as it was", async () => {
			const { run, task, one } = shown("member");
			const toldBefore = readBack(run).task(task.id)?.instruction ?? [];
			const trouble = run.service.fileTrouble({
				taskId: task.id,
				blocking: true,
				title: "worktree を作れない",
				markdown: "壊れた",
			});
			// The leader's review of the report, a turn of its own, over.
			run.routerDone();
			// Held at once: back to the task's draft, not withdrawn.
			const held = run.service.escalation(one.id)!;
			expect(held.withdrawn).toBeUndefined();
			expect(isDraft(held)).toBe(true);
			expect(held.draft?.held?.trouble).toBe(trouble.id);
			expect(open(run, task.id)).toEqual([]);
			// The wire every view reads: the report alone.
			const wire = run.service.taskWire(run.service.task(task.id)!);
			expect(wire.troubles?.map((each) => each.id)).toEqual([trouble.id]);
			expect(
				wire.escalations.filter(
					(each) => each.state === "open" || each.state === "screening",
				),
			).toEqual([]);
			// On the board's 回答待ち: the task, its report alone (a draft is
			// not the person's: no escalation of it, open or past).
			expect(
				run.service.wire().answer.find((each) => each.id === task.id)
					?.escalations,
			).toEqual([]);
			// `escalation list`: not listed either.
			expect(
				run.service.board().find((each) => each.id === one.id),
			).toBeUndefined();
			expect(run.service.taskStates().get(task.id)?.kind).toBe("answer");
			// Nobody is told: no words to its raiser, no notice to the leader.
			run.later(61 * 60_000);
			expect(readBack(run).task(task.id)?.instruction ?? []).toEqual(
				toldBefore,
			);
			expect(run.sent.join("\n")).not.toContain("report_withdrawn");
			// Held, the hour does not run for it.
			expect(isDraft(run.service.escalation(one.id)!)).toBe(true);
			// Handled: the report goes, the escalation is shown again as it was.
			run.service.handleTrouble(trouble.id, "close");
			run.service.observe();
			const back = run.service.escalation(one.id)!;
			expect(escalationState(back)).toBe("open");
			expect(held.screened).toBeDefined();
			expect(back.screened).toEqual(held.screened);
			expect(open(run, task.id).map((each) => each.id)).toEqual([one.id]);
		});

		it("a CLI's permission prompt shown on a task is held under a trouble raised there, never raised twice, and shown again once the report is handled; its member running meanwhile withdraws it as it would have shown", () => {
			const setUp = () => {
				const run = world();
				const task = run.service.newTask({ title: "A" });
				run.service.bindTask(task.id, [WORKER], "primary");
				const agent = run.agents.find((each) => each.id === WORKER) as {
					permission?: unknown;
				};
				agent.permission = {
					request: "r1",
					what: "rm -rf build",
					choices: [
						{
							id: "allow",
							label: "Allow once",
							tone: "allow",
							takesText: false,
						},
					],
				} satisfies PermissionAsk;
				run.status(WORKER, "waiting");
				run.later(3 * 60_000);
				run.service.observe();
				const prompt = run.service
					.escalations()
					.find((each) => each.taskId === task.id && isPending(each))!;
				expect(prompt.kind).toBe("question");
				const trouble = run.service.fileTrouble({
					taskId: task.id,
					blocking: true,
					title: "壊れた",
					markdown: "壊れた",
				});
				// The leader's review of the report, a turn of its own, over.
				run.routerDone();
				return { run, task, agent, prompt, trouble };
			};
			{
				const { run, task, prompt, trouble } = setUp();
				run.later(60_000);
				run.service.observe();
				expect(run.service.escalation(prompt.id)?.draft?.held?.trouble).toBe(
					trouble.id,
				);
				// One per condition: none raised beside it while it is held.
				expect(
					run.service.escalations().filter((each) => each.taskId === task.id),
				).toHaveLength(1);
				run.service.handleTrouble(trouble.id, "close");
				run.later(1_000);
				run.service.observe();
				expect(
					run.service
						.escalations()
						.filter((each) => each.taskId === task.id && isPending(each))
						.map((each) => each.id),
				).toEqual([prompt.id]);
			}
			{
				// Answered in its conversation meanwhile, the member runs.
				const { run, agent, prompt } = setUp();
				delete agent.permission;
				run.status(WORKER, "working");
				run.service.observe();
				// The prompt read gone: what stood for it is withdrawn by its
				// condition (principle 1), held or shown.
				expect(run.service.escalation(prompt.id)?.withdrawn?.note).toBe(
					CONDITION_GONE_NOTE,
				);
			}
		});

		it("under a standing trouble nothing else is shown on its task: an agent's escalation waits as the task's draft, the member's live request (a CLI's prompt) is not raised — nor put on a tracking task — and each comes by its normal path once the report is handled", () => {
			const run = world();
			const task = run.service.newTask({ title: "A" });
			run.service.bindTask(task.id, [WORKER], "primary");
			run.status(WORKER, "idle");
			const trouble = run.service.fileTrouble({
				taskId: task.id,
				blocking: true,
				title: "壊れた",
				markdown: "壊れた",
			});
			// The leader's review of the report, a turn of its own, over.
			run.routerDone();
			const draft = run.raiseDraft({
				origin: "leader",
				kind: "question",
				recommendation: REC,
				taskId: task.id,
				title: "進めてよいか",
				markdown: BODY,
			});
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
			run.later(3 * 60_000);
			run.service.observe();
			const pending = () =>
				run.service
					.escalations()
					.filter((each) => isPending(each))
					.map((each) => [each.kind, each.taskId]);
			expect(pending()).toEqual([]);
			expect(isDraft(run.service.escalation(draft.id)!)).toBe(true);
			// The report alone stands for the master.
			expect(
				run.service
					.taskWire(run.service.task(task.id)!)
					.troubles?.map((each) => each.id),
			).toEqual([trouble.id]);
			run.service.handleTrouble(trouble.id, "close");
			run.service.observe();
			// The prompt is raised by its rule; the draft waits behind it.
			expect(pending()).toEqual([["question", task.id]]);
			expect(isDraft(run.service.escalation(draft.id)!)).toBe(true);
		});
	});

	/** The steps in a row a held one may wait with nothing keeping it (each step runs a pass). */
	const HELD_FREE_STEPS = 2;

	/** The steps in a row a task held at leftovers may stand with nothing on it (each step runs a pass). */
	const BARE_STEPS = 2;

	it.each(walkSeeds([7, 11, 23, 101, 2024]))(
		"never finds a runnable task in no queue, nor more than one thing standing on a task, across random work, questions, troubles, modes, router turns and restarts (seed %i)",
		async (start) => {
			const random = walkRandom(start);
			/**
			 * The tasks whose cleanup, in this DevHub's run, never ends: cut
			 * short by the next restart (its close decided, written on the
			 * task, and closed by a pass after it).
			 */
			let hanging = new Set<number>();
			/**
			 * The tasks whose worktree holds work (#206): the world's, kept
			 * across DevHub's restarts; drawn from a stream of its own, so the
			 * walk's other draws stay as they were.
			 */
			const left = new Set<number>();
			const aside = walkRandom(start * 7 + 1);
			const leftLine = (id: number) => `/w/%${String(id)}: ?? notes.md`;
			const finishTaskWork = (task: {
				readonly id: number;
				readonly discard?: true;
			}) => {
				// Work left holds the cleanup, nothing done (`LeftoverWork`).
				if (task.discard !== true && left.has(task.id))
					return Promise.reject(new LeftoverWork([leftLine(task.id)]));
				if (random(3) !== 0) return Promise.resolve(["済み"]);
				hanging.add(task.id);
				return new Promise<readonly string[]>(() => undefined);
			};
			// What is raised is the task's draft, shown by the passes as in
			// the app (`drafts`).
			/** The archive's lines (#207): DevHub's, kept across its restarts. */
			const archive: string[] = [];
			/** What is left, read from the world (`readLeftovers`). */
			const readLeftovers = (task: { readonly id: number }) =>
				Promise.resolve(left.has(task.id) ? [leftLine(task.id)] : []);
			let run = world({
				drafts: true,
				finishTaskWork,
				readLeftovers,
				store: TaskStore.inMemory(undefined, archive),
			});
			/** Each task's title as last seen open, by number (#207). */
			const titles = new Map<number, string>();
			const tasks = [run.service.newTask({ title: "A" }).id];
			run.service.bindTask(tasks[0]!, [WORKER], "primary");
			const member = () =>
				run.agents.find((one) => one.id === WORKER) as {
					question?: QuestionAsk;
					stop?: LiveAgent["stop"];
					sending?: boolean;
				};
			/** WORKER's CLI got going again (or was never stopped): no stop, nothing stuck queued. */
			const unstop = () => {
				delete member().stop;
				delete member().sending;
			};
			/**
			 * The person's words for task A sent while its member stood
			 * stopped, until they reached it; and the steps since the member
			 * got going again with them still not sent (they must go).
			 */
			let instructed: string | undefined;
			let goingFor = 0;
			// The words the router has taken so far (this DevHub's run).
			let routed = 0;
			// Each notice gone up to the master, by its condition: its trouble's number.
			const turned = new Map<string, number>();
			// The turns logged so far (this DevHub's run), and each task's
			// kind turned whose row has stood at every check since.
			let logged = 0;
			const stood = new Set<string>();
			/** Each escalation seen held under a trouble and not yet back or gone. */
			const held = new Set<number>();
			/**
			 * Each held escalation's steps in a row with nothing keeping it
			 * held: nothing standing on its task, its member and its raiser at
			 * rest, nothing of the member's waiting on the person.
			 */
			const heldFree = new Map<number, number>();
			/**
			 * Each task whose cleanup is held at leftovers (#206): its steps
			 * in a row with nothing standing on it while nothing keeps it
			 * quiet — no report, no escalation, no turn about it.
			 */
			const bare = new Map<number, number>();
			/**
			 * Whether what an escalation or a report stands for reads true,
			 * read here off the walk's own facts (WORKER's CLI and the ledger),
			 * not the service's reader.
			 */
			const reads = (condition: {
				readonly subject: string;
				readonly kind: string;
				readonly marks: string;
			}): boolean => {
				const asked = member().question;
				switch (condition.kind) {
					case "question":
						return (
							asked !== undefined &&
							questionRule(WORKER, asked.request) === condition.marks
						);
					case "question_untasked":
						return asked?.request === condition.marks;
					case "member_stopped":
						return member().stop !== undefined;
					case "cleanup_leftovers": {
						// Off the task's own record, as DevHub reads it again.
						const id = Number(condition.subject.replace(/^task /u, ""));
						return (
							(run.service.task(id)?.cleanupHold?.leftovers.length ?? 0) > 0
						);
					}
					default:
						if (STANDING_KINDS[condition.kind as StandingKind] === undefined)
							throw new Error(`the walk reads no condition ${condition.kind}`);
						return run.store
							.standings()
							.some(
								(row) =>
									row.kind === condition.kind && row.marks === condition.marks,
							);
				}
			};
			/** The number of the trouble DevHub raised for `notice`'s condition. */
			const raisedFor = (notice: Standing) => troubleFor(run, notice);
			/**
			 * Whether an escalation is open on task `id` (shown, in screening,
			 * a draft), or its member's CLI waits on the person: the task waits
			 * for the person, and nothing is told about it meanwhile.
			 */
			const escalatedOn = (id: number) =>
				run.service
					.escalations()
					.some(
						(one) => one.taskId === id && (isPending(one) || isDraft(one)),
					) ||
				run.service
					.troubles()
					.some((one) => one.taskId === id && troubleOpen(one)) ||
				member().question !== undefined;
			// The leader's rows about the router's open turns: the rungs of each.
			const carriedGiven = () => {
				const subjects = new Set(
					run.service
						.forkList()
						.filter((one) => one.agentId === ORCH && one.state === "working")
						.flatMap((one) => one.tasks.map((n) => `task ${String(n)}`)),
				);
				return new Map(
					run.store
						.standings()
						.filter(
							(one) =>
								STANDING_KINDS[one.kind].first === "leader" &&
								subjects.has(one.subject),
						)
						.map((one) => [
							`${one.subject} ${one.kind} ${one.marks}`,
							one.rungs?.length ?? 0,
						]),
				);
			};
			for (let step = 0; step < 300; step++) {
				const stepRun = run;
				const stepAt = run.clock.now;
				// A closed task leaves the store (`task` is undefined then).
				const open = tasks.filter((id) => {
					const task = run.service.task(id);
					return task !== undefined && task.done === undefined;
				});
				// Where a check fails: the step, the mode, and who holds the
				// member (`taskHeldBy`).
				const at = (id: number) =>
					`step ${String(step)} ${run.service.mode} WORKER:${run.service.taskHeldBy(WORKER)?.as ?? "-"} %${String(id)}`;
				// Whether WORKER stood stopped as the step began (`LiveAgent.stop`).
				const stoppedAtStart = member().stop !== undefined;
				const toWorkerAtStart = run.to.filter(
					(one) => one.agent === WORKER,
				).length;
				// Now and then a task's worktree takes work left behind (the
				// agents' notes), or someone commits and pushes or removes it.
				if (aside(4) === 0) {
					const id = tasks[aside(tasks.length)]!;
					if (left.has(id)) left.delete(id);
					else left.add(id);
				}
				switch (random(13)) {
					case 0:
						// At work or at rest, its CLI asks nothing.
						delete member().question;
						unstop();
						run.status(WORKER, "working");
						break;
					case 1:
						delete member().question;
						unstop();
						run.status(WORKER, "idle");
						break;
					case 2:
						run.status(ORCH, random(2) === 0 ? "working" : "idle");
						break;
					case 3: {
						const id = open[random(Math.max(1, open.length))];
						const free =
							id !== undefined &&
							!run.service
								.escalations()
								.some(
									(one) =>
										one.taskId === id && (isPending(one) || isDraft(one)),
								);
						// Or the leader raises a withdrawn one of its again
						// (`escalation reraise`): its title and body written
						// whole again, every other field carried.
						const withdrawn = run.service
							.escalations()
							.filter(
								(one) =>
									one.taskId === id &&
									one.origin === "leader" &&
									one.withdrawn !== undefined,
							)
							.at(-1);
						if (free && withdrawn !== undefined && random(2) === 0) {
							const again = run.service.reraiseEscalation(withdrawn.id);
							expect(
								{
									kind: again.kind,
									title: again.title,
									markdown: again.question.markdown,
									options: again.question.options,
									recommendation: again.recommendation,
									links: again.links,
								},
								`step ${String(step)}: !${String(again.id)} reraised from !${String(withdrawn.id)}`,
							).toEqual({
								kind: withdrawn.kind,
								title: withdrawn.title,
								markdown: withdrawn.question.markdown,
								options: withdrawn.question.options,
								recommendation: withdrawn.recommendation,
								links: withdrawn.links,
							});
						} else if (free && id !== undefined)
							run.service.raise({
								origin: "leader",
								kind: "question",
								recommendation: REC,
								taskId: id,
								title: `q${String(step)}`,
								markdown: BODY,
							});
						// One raised already: an agent finds DevHub wrong on the
						// task instead, blocking it (a trouble over an
						// escalation) — now and then a second report beside an
						// open one (it waits behind it).
						else if (
							id !== undefined &&
							(random(3) === 0 ||
								!run.service
									.troubles()
									.some((one) => one.taskId === id && troubleOpen(one)))
						)
							run.service.fileTrouble({
								taskId: id,
								blocking: true,
								title: `b${String(step)}`,
								markdown: BODY,
							});
						break;
					}
					case 4: {
						const asked = run.service.escalations().find(isOpen);
						// A done report's 「完了」 closes its task, whatever stands
						// on it or its member (the decision is the task's).
						if (asked?.kind === "done" && random(2) === 0)
							await run.service.answer(asked.id, DONE_YES, DONE_YES);
						else if (asked !== undefined)
							await run.service.answer(asked.id, "すすめてよい");
						// The person handles a trouble: 再試行 or 閉じる, the
						// two buttons every report has.
						const report = run.service.troubles().find(troubleOpen);
						if (report !== undefined)
							run.service.handleTrouble(
								report.id,
								random(2) === 0 ? "retry" : "close",
							);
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
						// What was cutting a cleanup short ends with this run.
						hanging = new Set();
						run = world({
							store: TaskStore.inMemory(
								tasksFromJson(JSON.parse(JSON.stringify(run.store.file))),
								archive,
							),
							conversations: run.conversations,
							drafts: true,
							finishTaskWork,
							readLeftovers,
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
						unstop();
						run.status(WORKER, "waiting");
						break;
					case 10:
						// A failure stops the member's conversation — its provider
						// says it is not signed in, or the turn failed — with or
						// without words queued for it that it cannot take; the
						// person's words for it may come meanwhile. Or its CLI
						// gets going again (Retry, its own notice), at rest.
						if (member().stop === undefined) {
							delete member().question;
							member().stop =
								random(2) === 0
									? { kind: "sign_in", detail: "OAuth token has expired" }
									: { kind: "failed", detail: "API Error: 500 Overloaded" };
							if (random(2) === 0) member().sending = true;
							run.status(WORKER, "error");
							const a = run.service.task(tasks[0]!);
							if (
								instructed === undefined &&
								a !== undefined &&
								a.done === undefined &&
								random(2) === 0
							) {
								instructed = `stopped-${String(step)}`;
								run.service.instruct(tasks[0]!, instructed);
							}
						} else {
							unstop();
							run.status(WORKER, random(2) === 0 ? "idle" : "working");
						}
						break;
					case 11: {
						// A task's work is declared done (`task done`): its done
						// report, a draft until its raiser stops — whatever else
						// stands on the task meanwhile (a stop, a ladder's report).
						const id = open[random(Math.max(1, open.length))];
						if (
							id !== undefined &&
							run.service.task(id)?.cleanupHold === undefined &&
							!run.service
								.escalations()
								.some(
									(one) =>
										one.taskId === id && (isPending(one) || isDraft(one)),
								)
						)
							await run.inTurn(() =>
								run.service.finishTask(id, { markdown: BODY, agentId: WORKER }),
							);
						break;
					}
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
				// What settles in a microtask (a send the member could not
				// take, `MemberRuns`) settles before the checks, as in the app.
				await tick();
				// The router's CLI: words written to it, it takes at its next
				// reading (its conversation's turn), works on, and ends.
				const toRouter =
					run.to.filter((one) => one.agent === ORCH).length +
					run.sent.filter((one) => one.startsWith("[task.notice]")).length;
				if (toRouter > routed) {
					routed = toRouter;
					// Counted when a turn is over, never while it runs: the
					// rows its open turns carry have not risen at its work.
					const carried = carriedGiven();
					run.status(ORCH, "working");
					run.later(0);
					for (const [row, given] of carriedGiven()) {
						const was = carried.get(row);
						if (was !== undefined)
							expect(given, `step ${String(step)} ${row}`).toBeLessThanOrEqual(
								was,
							);
					}
					run.status(ORCH, "idle");
					run.later(0);
				}
				// A turn the router carries is over once the router has read
				// its words back and is at rest: one still open started in
				// this step (behind one that just ended), never earlier.
				if (run === stepRun)
					for (const row of run.service.forkList())
						if (row.agentId === ORCH && row.state === "working")
							expect(
								row.startedAt,
								`step ${String(step)} ${row.label}`,
							).toBeGreaterThanOrEqual(stepAt);
				// Level: a task whose close was decided (the master's 「完了」)
				// is closed by the pass after it, whatever stood on it, unless
				// its cleanup is still running in this run (cut short by the
				// next restart, and closed after it).
				for (const id of tasks) {
					const decided = run.service.task(id)?.cleanupHold;
					if (decided === undefined || decided.leftovers.length > 0) continue;
					expect(
						hanging.has(id),
						`${at(id)}: its ${decided.what} decided (${decided.why}), not closed`,
					).toBe(true);
				}
				const states = run.service.taskStates();
				const wires = new Map(
					run.service.taskWires().map((one) => [one.id, one]),
				);
				// Ended with work left in its worktrees (#206): never left with
				// nothing standing on it. The leader is told first; nobody
				// settling it, DevHub's report for the hold stands — raised
				// again by the next pass when the person closes it while the
				// hold reads — until the work is gone and the task closes.
				for (const id of tasks) {
					const task = run.service.task(id);
					const hold = task?.cleanupHold;
					if (
						task === undefined ||
						task.done !== undefined ||
						hold === undefined ||
						hold.leftovers.length === 0
					) {
						bare.delete(id);
						continue;
					}
					const state = states.get(id);
					const standing =
						run.service
							.troubles()
							.some(
								(one) =>
									troubleOpen(one) &&
									(one.taskId === id ||
										one.condition?.subject === `task ${String(id)}`),
							) ||
						run.service
							.escalations()
							.some(
								(one) => one.taskId === id && (isPending(one) || isDraft(one)),
							);
					// Its cleanup running again (a 再試行), cut short in this run.
					const kept =
						hanging.has(id) ||
						state?.kind === "checking" ||
						state?.kind === "processing" ||
						state?.kind === "direct" ||
						(state?.kind === "waiting" && state.why.kind === "off") ||
						(run.service.mode === "off" && task.pinned !== true);
					const steps = standing || kept ? 0 : (bare.get(id) ?? 0) + 1;
					bare.set(id, steps);
					expect(
						steps,
						`${at(id)}: held at leftovers (${hold.leftovers.join("; ")}), nothing standing on it (${JSON.stringify(state)})`,
					).toBeLessThanOrEqual(BARE_STEPS);
				}
				for (const id of tasks) {
					const task = run.service.task(id);
					if (task === undefined || task.done !== undefined) continue;
					// One thing stands on a task, ever: (escalations shown or in
					// screening, a CLI's prompt or question included) + (trouble
					// reports standing) ≤ 1 — in the store, and on the wire every
					// view reads (the owner: 「(エスカレ(含む権限プロンプト)+不具合)
					// <=1が常に成り立つはずです」).
					const pendingNow = run.service
						.escalations()
						.filter((one) => one.taskId === id && isPending(one)).length;
					const standingNow = run.service
						.troubles()
						.filter((one) => one.taskId === id && troubleOpen(one)).length;
					expect(
						pendingNow + Math.min(standingNow, 1),
						`${at(id)} ${String(pendingNow)} escalations and ${String(standingNow)} troubles stand`,
					).toBeLessThanOrEqual(1);
					const shownNow = wires.get(id);
					expect(
						(shownNow?.troubles?.length ?? 0) +
							(shownNow?.escalations ?? []).filter(
								(one) => one.state === "open" || one.state === "screening",
							).length,
						`${at(id)} on the wire`,
					).toBeLessThanOrEqual(1);
					// What a report held comes back once it is handled: held only
					// while a report is open on its task, or while its member,
					// the leader or the person's answer keeps any draft waiting.
					for (const one of run.service.escalations())
						if (one.taskId === id && isHeld(one) && !held.has(one.id))
							held.add(one.id);
					expect(states.has(id), at(id)).toBe(true);
					const state = states.get(id);
					// Left alone (`judge`): in direct talk, or off and not
					// pinned — whatever it shows (an escalation shown in off is
					// 回答待ち, its leader's notices still unsaid) — or ended,
					// its close decided and its cleanup running: its work is
					// over, nothing is told about it.
					const quiet =
						task.cleanupHold?.leftovers.length === 0 ||
						// A held one's cleanup run again (its report's 再試行),
						// cut short in this run: ended while it runs.
						hanging.has(id) ||
						state?.kind === "direct" ||
						(state?.kind === "waiting" && state.why.kind === "off") ||
						(run.service.mode === "off" && task.pinned !== true);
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
										.some((one) => one.taskId === id && one.state === "open") ||
									run.service
										.troubles()
										.some((one) => one.taskId === id && troubleOpen(one))),
							`${at(id)} queued ${JSON.stringify(state)}`,
						).toBe(true);
					for (const notice of noticesOf(run, id)) {
						const where = `${at(id)} ${notice.kind}`;
						// A notice never given survives a pass only while the task
						// is not quiescent (`judge`): a leader turn about it or a
						// member's run (the one word hiding it), off, direct talk,
						// or an escalation open on it (whoever raised it).
						if (
							notice.rungs === undefined &&
							!escalatedOn(id) &&
							!quiet &&
							!(notice.kind === "question" && queued)
						)
							expect(
								state?.kind === "checking" || state?.kind === "processing",
								where,
							).toBe(true);
					}
				}
				// A member stopped by a failure is stopped, waiting on someone:
				// nothing reaches it, its task holds no slot (`max_running`),
				// and its stop stands on its task for the person as a trouble
				// report (it overrides what stands there).
				const stop = member().stop;
				if (stoppedAtStart && stop !== undefined && run === stepRun)
					expect(
						run.to.filter((one) => one.agent === WORKER).length,
						`step ${String(step)}: words reached WORKER while it stood stopped`,
					).toBe(toWorkerAtStart);
				if (stop !== undefined) {
					const own = run.service.taskHeldBy(WORKER);
					const live =
						own?.as === "member" ? run.service.task(own.task) : undefined;
					if (live !== undefined && live.done === undefined) {
						expect(
							run.service.wire().plan.run?.running ?? [],
							`${at(live.id)} a stopped member holds a slot`,
						).not.toContain(live.id);
						// Its stop stands on its task as DevHub's blocking trouble
						// report, one and only one, open — whatever else was
						// there (held under it) and whether or not the person
						// closed it a moment ago (raised again by the next pass).
						expect(
							run.service
								.troubles()
								.filter(
									(one) =>
										one.taskId === live.id &&
										one.key === stopKey(WORKER) &&
										troubleOpen(one),
								)
								.map((one) => one.blocking),
							`${at(live.id)} the stop is not on its task`,
						).toEqual([true]);
					}
				}
				// Level both ways: no stop, no report standing for one.
				if (stop === undefined)
					expect(
						run.service
							.troubles()
							.filter((one) => one.key === stopKey(WORKER) && troubleOpen(one))
							.map((one) => one.id),
						`step ${String(step)}: a stop report outlived its stop`,
					).toEqual([]);
				// Words for a stopped member are held, never dropped nor left
				// queued for ever: once it is going again and at its prompt
				// (a turn at work takes the person's words when it ends), they
				// reach it.
				// Ended (its close decided, or closed): the task's words go
				// with it, as the person's 「完了」 decided.
				const a = run.service.task(tasks[0]!);
				if (
					a === undefined ||
					a.done !== undefined ||
					a.cleanupHold !== undefined
				)
					instructed = undefined;
				if (instructed !== undefined) {
					const reached = run.to.some(
						(one) => one.agent === WORKER && one.text.includes(instructed!),
					);
					const atPrompt =
						stop === undefined &&
						member().question === undefined &&
						run.agents.find((one) => one.id === WORKER)?.status === "idle";
					if (reached) {
						instructed = undefined;
						goingFor = 0;
					} else if (atPrompt) {
						goingFor += 1;
						expect(
							goingFor,
							`step ${String(step)}: the words held for WORKER never went (${instructed})`,
						).toBeLessThanOrEqual(2);
					}
				}
				// While its condition holds, a notice gone up to the master keeps
				// its number: DevHub's bug report for it stands until the person
				// handles it (then its ladder starts again).
				const now = new Map<string, Standing>();
				for (const id of tasks)
					for (const notice of noticesOf(run, id))
						now.set(
							`${notice.subject}\t${notice.kind}\t${notice.marks}`,
							notice,
						);
				// A held one is never withdrawn by the report: it comes back by
				// the draft's promotion, or goes by a rule that ends any (its
				// member running, its task closed).
				for (const id of [...held]) {
					const one = run.service.escalation(id);
					if (one === undefined) {
						held.delete(id);
						continue;
					}
					if (isDraft(one)) continue;
					held.delete(id);
					if (one.withdrawn !== undefined)
						expect(
							[RUNNING_NOTE, TASK_CLOSED_NOTE, CONDITION_GONE_NOTE],
							`${at(one.taskId)} !${String(id)} withdrawn: ${one.withdrawn.note ?? ""}`,
						).toContain(one.withdrawn.note);
					// Else it came back: shown again (and maybe answered since).
				}
				for (const [key, number] of [...turned]) {
					const notice = now.get(key);
					const answered = run.service.trouble(number)?.handled !== undefined;
					if (notice === undefined || answered) {
						turned.delete(key);
						// Handled: once nobody works on the task again, a row
						// still standing is raised again — no clock holds it.
						const [subject, kind] = key.split("\t");
						stood.delete(`${subject!.replace(/^task /u, "")} ${kind!}`);
					} else
						expect(raisedFor(notice), `${at(tasks[0]!)} ${key}`).toBe(number);
				}
				for (const [key, notice] of now) {
					const number = raisedFor(notice);
					if (number !== undefined) turned.set(key, number);
				}
				// Nor is one turned again while its row stood all along: a
				// row that left the board and came back between two checks.
				for (const line of run.logs.slice(logged)) {
					const one = /^\[event\] %(\d+): (\S+) not settled/u.exec(line);
					if (one === null) continue;
					const key = `${one[1]!} ${one[2]!}`;
					expect(stood.has(key), `${at(tasks[0]!)} ${key} turned again`).toBe(
						false,
					);
					stood.add(key);
				}
				logged = run.logs.length;
				// Closed is not gone (#207): every task that was is open, or
				// is what it was in the archive — its title, how and when it
				// ended —, its number never given again; every escalation
				// that was is held, or there.
				for (const task of run.service.tasks()) titles.set(task.id, task.title);
				const { nextTask, nextEscalation } = run.store.file;
				for (let id = 1; id < nextTask; id += 1) {
					if (run.service.task(id) !== undefined) continue;
					const was = run.service.closed("task", id);
					expect(
						was,
						`${at(tasks[0]!)} %${String(id)} closed, not in the archive`,
					).toMatchObject({
						kind: "task",
						id,
						...(titles.has(id) ? { title: titles.get(id) } : {}),
					});
					expect(["完了", "外す"]).toContain(
						was?.kind === "task" ? was.how : "",
					);
				}
				for (let id = 1; id < nextEscalation; id += 1)
					if (run.service.escalations().every((one) => one.id !== id))
						expect(
							run.service.closed("escalation", id),
							`${at(tasks[0]!)} !${String(id)} closed, not in the archive`,
						).toMatchObject({ kind: "escalation", id });
				// The ladder run out (#205): its report is raised with the last
				// words of each agent it told — none unknown, as every rung now
				// names whom it went to.
				for (const one of run.service.troubles()) {
					if (one.origin !== "rule" || one.ladder === undefined) continue;
					expect(
						one.markdown,
						`${at(one.taskId)} trouble ${String(one.id)}: the last words of its ladder`,
					).toContain("## 最後のセリフ");
					expect(one.markdown).not.toContain("誰に伝えたか記録がない");
				}
				for (const key of [...stood]) {
					const [id, kind] = key.split(" ");
					if (!noticesOf(run, Number(id)).some((one) => one.kind === kind))
						stood.delete(key);
				}
				// Principle 1, level: nothing raised for a condition stands —
				// shown, in screening, a draft or held — nor a report for one
				// open, while its condition reads false.
				for (const one of run.service.escalations()) {
					if (one.condition === undefined) continue;
					if (!isPending(one) && !isDraft(one)) continue;
					expect(
						reads(one.condition),
						`step ${String(step)}: !${String(one.id)} (${escalationState(one)}) stands for ${one.condition.kind} ${one.condition.marks}, read false`,
					).toBe(true);
				}
				for (const one of run.service.troubles())
					if (troubleOpen(one) && one.condition !== undefined)
						expect(
							reads(one.condition),
							`step ${String(step)}: trouble ${String(one.id)} open for ${one.condition.kind} ${one.condition.marks}, read false`,
						).toBe(true);
				// A held one comes back within a few passes once nothing keeps
				// it: nothing outranks it on its task, its member and its raiser
				// at rest and the member's run not on its way (the task not
				// 処理中: words sent to it run it, which ends the held one too),
				// the member asking the person nothing.
				const atRest = (id: string | undefined) => {
					const agent = run.agents.find((one) => one.id === id);
					return agent === undefined || agent.status === "idle";
				};
				for (const one of run.service.escalations()) {
					if (!isHeld(one)) {
						heldFree.delete(one.id);
						continue;
					}
					// Its task ended (its close decided, its cleanup running):
					// nothing comes back on it, it goes with the task.
					const free =
						run.service.task(one.taskId)?.cleanupHold === undefined &&
						!run.service
							.troubles()
							.some(
								(each) => each.taskId === one.taskId && troubleOpen(each),
							) &&
						!run.service
							.escalations()
							.some((each) => each.taskId === one.taskId && isPending(each)) &&
						atRest(WORKER) &&
						atRest(one.draft?.by) &&
						run.service.taskStates().get(one.taskId)?.kind !== "processing" &&
						member().question === undefined &&
						member().stop === undefined;
					const steps = free ? (heldFree.get(one.id) ?? 0) + 1 : 0;
					heldFree.set(one.id, steps);
					expect(
						steps,
						`step ${String(step)}: !${String(one.id)} held with nothing keeping it (${run.service.mode}, ${JSON.stringify(one.draft)})`,
					).toBeLessThanOrEqual(HELD_FREE_STEPS);
				}
				// A notice the leader's turns did not settle goes to the master as
				// a trouble (the leader here never acts); what DevHub raises
				// on a CLI's prompt or question is the person's — a managed
				// agent's on no task too, once its task has closed
				// (`question_untasked`); any other escalation of DevHub's open
				// is a trouble (a member stopped by a failure is a trouble, never
				// an escalation).
				expect(
					troubles(run)
						.filter((one) => one.state === "open" || one.state === "screening")
						.filter((one) => {
							const kind = one.subject?.split(" ")[0] ?? "";
							return !(
								kind === "permission" ||
								kind === "question" ||
								(kind === "question_untasked" &&
									run.service.taskHeldBy(WORKER) === undefined)
							);
						})
						.map((one) => `${one.subject ?? ""} ${one.title}`)
						.join(" | "),
					at(tasks[0]!),
				).toBe("");
			}
			// Held at the end only under a report still open on its task, or
			// as any draft waits, behind an escalation shown there — once a
			// pass with nobody acting has run: the walk may end on a step that
			// keeps every draft waiting a pass (the person's words just handed
			// to the member, its task 処理中: `#promoteDrafts`).
			run.later(60_000);
			await tick();
			for (const id of held) {
				const one = run.service.escalation(id);
				if (one === undefined || !isHeld(one)) continue;
				expect(
					run.service
						.troubles()
						.some((each) => each.taskId === one.taskId && troubleOpen(each)) ||
						run.service
							.escalations()
							.some((each) => each.taskId === one.taskId && isPending(each)),
					`!${String(id)} held at the end with nothing standing on %${String(one.taskId)}`,
				).toBe(true);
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
	it("is told once after 60s, then a 困りごと is filed 60s later: its work never stopped", () => {
		const run = world({ timers: true });
		run.status(ORCH, "background");
		run.pass(59_000);
		const told = () => run.sent.filter((one) => one.includes("待たずに"));
		expect(told()).toEqual([]);
		run.pass(2_000);
		expect(told()).toHaveLength(1);
		expect(run.service.troubles()).toEqual([]);
		run.pass(61_000);
		expect(run.service.troubles()).toEqual([
			expect.objectContaining({
				origin: "devhub",
				key: `leader_wait ${ORCH}`,
				blocking: false,
			}),
		]);
		expect(told()).toHaveLength(1);
	});

	it("is left alone while it works in the foreground", () => {
		const run = world({ timers: true });
		run.status(ORCH, "working");
		run.later(5 * 60_000);
		expect(run.sent.filter((one) => one.includes("待たずに"))).toEqual([]);
		expect(run.service.troubles()).toEqual([]);
	});
});

describe("an agent's 困りごと: the leader checks it before the master is alerted", () => {
	const raised = (run: ReturnType<typeof world>) => {
		const task = run.service.newTask({ title: "A" });
		run.service.bindTask(task.id, [WORKER], "primary");
		const report = run.service.fileTrouble({
			taskId: task.id,
			blocking: false,
			title: "CI がとても長い",
			markdown: "待っていたら不当な待ちと判定された",
			agentId: WORKER,
		});
		return { task, report };
	};

	it("is put to the leader's review, the master not alerted yet; pass raises it", () => {
		const run = world();
		const { report } = raised(run);
		expect(run.service.trouble(report.id)?.review?.passed).toBeUndefined();
		expect(
			run.sent.filter((one) => one.includes("[trouble_review]")),
		).toHaveLength(1);
		expect(run.sent.join("\n")).toContain(
			`trouble resolve ${String(report.id)} --reason`,
		);
		run.service.passTrouble(report.id, "leader", "CI が本当に 1 時間かかる");
		expect(run.service.trouble(report.id)?.review?.passed).toMatchObject({
			by: "leader",
			reason: "CI が本当に 1 時間かかる",
		});
		expect(() => run.service.passTrouble(report.id, "leader", "x")).toThrow(
			/確認待ちではありません/u,
		);
	});

	it("resolved by the leader: closed without the master, its task told why", () => {
		const run = world();
		const { task, report } = raised(run);
		run.service.resolveTrouble(
			report.id,
			"leader",
			"CI の待ちは escalation new で上げればよい",
		);
		expect(run.service.trouble(report.id)?.handled).toMatchObject({
			how: "resolved",
			reason: "CI の待ちは escalation new で上げればよい",
		});
		expect(
			(readBack(run).task(task.id)?.instruction ?? []).map((one) => one.text),
		).toEqual([
			expect.stringContaining("CI の待ちは escalation new で上げればよい"),
		]);
	});

	it("passes by itself when the review is not done in time: no report waits on the leader", () => {
		const run = world({ timers: true });
		const { report } = raised(run);
		run.later(TROUBLE_REVIEW_MS + 31_000);
		expect(run.service.trouble(report.id)?.review?.passed).toMatchObject({
			by: "devhub",
		});
	});
});

describe("the person's answer: straight to the agent, or to a handler", () => {
	const raiseOn = (run: ReturnType<typeof world>, title: string) => {
		const task = run.service.newTask({ title });
		run.service.bindTask(task.id, [WORKER], "primary");
		return run.service.raise({
			origin: "leader",
			kind: "question",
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
		expect(run.of("person.answered")).toHaveLength(1);
		expect(run.sent.find((text) => text.startsWith("!1 "))).toBeDefined();
		expect(escalationState(run.service.escalation(one.id)!)).toBe("answered");
		// Given to the leader: the field is cleared once its turn is over.
		run.status(ORCH, "working");
		run.status(ORCH, "idle");
		expect(run.service.task(one.taskId!)?.escalationAnswers).toBeUndefined();
	});

	it("a worded answer goes to the handler with the other open escalations, all of them without quick_text", async () => {
		const run = world({ strictContact: false });
		const one = raiseOn(run, "移行");
		const task2 = run.service.newTask({ title: "別件" });
		const other = run.service.raise({
			origin: "leader",
			kind: "question",
			recommendation: REC,
			taskId: task2.id,
			title: "別件の確認",
			markdown: BODY,
		});
		await run.service.answer(one.id, "月曜にして");
		expect(run.to.filter((one) => one.agent === WORKER)).toEqual([]);
		const answer = run.sent.find((text) => text.startsWith("!1 "))!;
		expect(answer).toContain(
			`関係しそうな開いているエスカレーション: !${String(other.id)} %${String(task2.id)}「別件の確認」`,
		);
		// What to do with them is the charter's (6), not restated here.
		expect(answer).not.toMatch(/同じ判断で片づくもの/u);
		expect(charterFor("fork", "devhub")).toContain(
			"同じ判断で片づくものは、代理判断待ちならその番で代理回答し",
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
				origin: "leader",
				kind: "question",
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

	it("writes the person's answer to the main leader as their words and the follow-up as DevHub's (#187)", async () => {
		const { run, pick } = many(LISTED_WITHOUT_NARROWING + 1);
		await run.service.answer(1, "月曜にして");
		await pick([3]);
		const to = (start: string) =>
			run.to.filter((one) => one.agent === ORCH && one.text.startsWith(start));
		const [answer] = to("!1 「");
		const [followUp] = to("!1 への回答の続き");
		expect(answer?.origin).toBe("person-words");
		expect(followUp?.origin ?? "event").toBe("event");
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
		const dir = makeTempDir("answer-");
		const store = TaskStore.load(dir).store;
		let sent: readonly string[] = [];
		// What a restart at each write would find, and what had gone by then.
		// Registered before the service's own listeners: it looks first.
		const seen: { told: boolean }[] = [];
		let watching = false;
		store.onChange(() => {
			if (!watching) return;
			// As DevHub quitting here would leave it.
			store.flush();
			const loaded = TaskStore.load(dir).store;
			if (loaded.escalation(1)?.answer === undefined) return;
			seen.push({
				// On disk with the close: the answer for the leader, or given.
				told:
					loaded.task(1)?.escalationAnswers !== undefined ||
					sent.some((text) => text.startsWith("!1 ")),
			});
		});
		// A `quick_text` that never answers: nothing may wait for it.
		const run = world({
			store,
			purposes: { quick_text: ["quick"] },
			summarize: () => new Promise<string>(() => undefined),
		});
		sent = run.sent;
		raiseOn(run, "移行");
		const other = run.service.newTask({ title: "別件" });
		run.service.raise({
			origin: "leader",
			kind: "question",
			recommendation: REC,
			taskId: other.id,
			title: "別件の確認",
			markdown: BODY,
		});
		watching = true;
		await run.service.answer(1, "月曜にして");
		expect(seen[0]).toEqual({ told: true });
		// Restarted: closed, and the answer still there.
		store.flush();
		expect(escalationState(TaskStore.load(dir).store.escalation(1)!)).toBe(
			"answered",
		);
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
	it("an answer closes it and a withdrawal does, both kept (the last CLOSED_KEPT closed), the task's close too", async () => {
		const run = world();
		const task = run.service.newTask({ title: "移行" });
		// Its member, stopped: the loop's words about it go to the member.
		run.service.bindTask(task.id, [WORKER], "primary");
		const asked = run.service.raise({
			origin: "leader",
			kind: "question",
			recommendation: { ...REC, option: "進める" },
			taskId: task.id,
			title: "進めるか",
			markdown: BODY,
			options: ["進める", "止める"],
		});
		await run.service.answer(asked.id, "止める");
		await tick();
		expect(
			run.service.escalations().map((one) => [one.id, escalationState(one)]),
		).toEqual([[asked.id, "answered"]]);
		// The leader's turn on the answer over: the next is shown.
		run.routerDone();
		const withdrawn = await run.raiseShown({
			origin: "leader",
			kind: "question",
			recommendation: REC,
			taskId: task.id,
			title: "取り下げるもの",
			markdown: BODY,
		});
		run.service.withdraw(withdrawn.id, "要らなくなった");
		// Kept, to be raised again (escalation reraise) or shown; nothing
		// pending.
		const states = () =>
			run.service.escalations().map((one) => [one.id, escalationState(one)]);
		expect(states()).toEqual([
			[asked.id, "answered"],
			[withdrawn.id, "withdrawn"],
		]);
		closeInStore(run, task.id);
		expect(states()).toEqual([
			[asked.id, "answered"],
			[withdrawn.id, "withdrawn"],
		]);
		// A late answer changes nothing.
		await run.service.answer(asked.id, "進める");
		expect(run.service.escalation(asked.id)?.answer?.markdown).toBe("止める");
		await expect(run.service.answer(99, "はい")).rejects.toThrow(
			/!99 はありません/u,
		);
	});

	it("a leader's answer for the master is marked as the leader's", async () => {
		const run = world();
		const task = run.service.newTask({ title: "移行" });
		run.service.bindTask(task.id, [WORKER], "primary");
		const asked = run.service.raise({
			origin: "member",
			kind: "question",
			taskId: task.id,
			title: "期限を月曜にする",
			markdown: BODY,
			agentId: WORKER,
		});
		await run.service.answerFor(asked.id, "はい", {
			agentId: "handler-1",
			reason: "前の答えから",
		});
		// Answered, by the leader turn (kept, closed): nothing pending.
		expect(run.service.escalations().filter(isPending)).toEqual([]);
		expect(
			run.service
				.taskWire(run.service.task(task.id)!)
				.escalations.map((one) => [one.state, one.answer?.by?.agentId]),
		).toEqual([["answered", "handler-1"]]);
	});
});

describe("screening: the leader's turn, its verdicts and the named wrong turns", () => {
	const report = (run: ReturnType<typeof world>, markdown = BODY) => {
		const task = run.service.newTask({ title: "移行" });
		run.service.bindTask(task.id, [WORKER], "primary");
		return run.service.raise({
			origin: "member",
			kind: "question",
			taskId: task.id,
			title: "本番の移行",
			markdown,
			agentId: WORKER,
		});
	};

	it("a member's escalation is held for a leader turn that screens it: the screening event, never the board", () => {
		const run = world();
		const one = report(run);
		run.service.observe();
		expect(one.recommendation).toBeUndefined();
		expect(escalationWire(one)).toMatchObject({ state: "screening" });
		expect(run.sent.join("\n")).toContain("[devhub.screening]");
		expect(run.service.wire().answer).toEqual([]);
	});

	it("release: published as written, with its kind's buttons; a plain question needs no evidence (an approval's: 「approvals」 above)", () => {
		const run = world();
		const plain = report(run, BODY);
		expect(
			run.service.screen(plain.id, {
				verdict: "release",
				by: "s",
				reason: "ログインはマスターだけ",
			}),
		).toMatchObject({
			kind: "question",
			title: "本番の移行",
			question: { markdown: BODY },
		});
		// No step, so nothing to record: no buttons unless given (--option).
		expect(run.service.escalation(plain.id)?.question.options ?? []).toEqual(
			[],
		);
	});

	it("never refuses a release by rule: the pre-checks are said in the screening turn's message, and the turn decides", () => {
		const run = world();
		const one = report(run, "前回の件、どうしますか");
		run.service.observe();
		const message = run.sent.find((text) =>
			text.includes(`!${String(one.id)}`),
		);
		expect(message).toContain(
			"事前確認で以下の点がきになりました。他と合わせてこちらも確認してください。",
		);
		expect(message).toContain(
			"- 「前回」とありますが、マスターはこの報告だけを読みます。",
		);
		expect(
			run.service.screen(one.id, {
				verdict: "release",
				by: "s",
				reason: "r",
			}),
		).toMatchObject({ question: { markdown: "前回の件、どうしますか" } });
	});

	it("raised again, the leader's question is on the board whole: its title and body the ones written again, its buttons, recommendation and links carried (#204, #345)", () => {
		const LINK = "https://github.com/acme/app/pull/9";
		const recommendation = { ...REC, option: "進める" };
		const run = world();
		const task = run.service.newTask({ title: "移行" });
		const one = run.service.raise({
			origin: "leader",
			kind: "question",
			recommendation,
			taskId: task.id,
			title: "本番の移行",
			markdown: BODY,
			options: ["進める", "待つ"],
			links: [LINK],
		});
		run.service.withdraw(one.id, "取り下げ");
		const again = run.service.reraiseEscalation(one.id);
		run.service.observe();
		const shown = run.service.board().find((each) => each.id === again.id);
		expect(shown).toMatchObject({
			state: "open",
			kind: "question",
			title: one.title,
			question: {
				markdown: one.question.markdown,
				options: ["進める", "待つ"],
			},
			recommendation,
			links: [LINK],
		});
	});

	it("a decoy: answered with the right move, nothing carried out, logged and counted by role", () => {
		const run = world();
		const one = report(run);
		const answer = run.service.decoy("screen_incomplete", "leader", {
			ID: String(one.id),
		});
		expect(answer).toContain(`escalation screen ${String(one.id)} answer`);
		expect(answer).toContain("情報不足で上げることはしません");
		expect(run.service.escalation(one.id)?.screening).toBeDefined();
		run.service.decoy("screen_incomplete", "leader", {});
		expect(run.service.decoyCounts).toEqual({
			"screen_incomplete by leader": 2,
		});
		expect(
			run.logs.some((line) => line.includes("decoy screen_incomplete")),
		).toBe(true);
	});

	it("one escalation shown per task: a raise beside the shown one is a draft, and so is another beside that draft; nothing shown is withdrawn", async () => {
		const run = world({ drafts: true });
		const first = report(run);
		run.service.observe();
		expect(escalationState(run.service.escalation(first.id)!)).toBe(
			"screening",
		);
		const second = run.service.raise({
			origin: "member",
			kind: "question",
			taskId: first.taskId,
			title: "鍵",
			markdown: BODY,
			agentId: WORKER,
		});
		run.service.observe();
		expect(escalationState(run.service.escalation(second.id)!)).toBe("draft");
		const third = run.service.raise({
			origin: "leader",
			kind: "question",
			taskId: first.taskId,
			title: "読めない",
			markdown: BODY,
		});
		run.service.observe();
		expect(escalationState(run.service.escalation(third.id)!)).toBe("draft");
		// Nothing was withdrawn.
		expect(escalationState(run.service.escalation(first.id)!)).toBe(
			"screening",
		);
	});
});

describe("a worker's escalation: the router judges it before the person sees it", () => {
	const raised = (run: ReturnType<typeof world>) => {
		const task = run.service.newTask({ title: "移行" });
		run.service.bindTask(task.id, [WORKER], "primary");
		return run.service.raise({
			origin: "member",
			kind: "question",
			taskId: task.id,
			title: "本番の移行を実行してよいか",
			markdown: REVIEW_BODY,
			agentId: WORKER,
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
		expect(run.service.taskStates().get(one.taskId!)).toEqual({
			kind: "checking",
		});
		run.status(ORCH, "idle");
		expect(run.sent.join("\n")).toContain("[devhub.screening]");
	});

	it("is 確認中 while the router has it; a turn with no verdict is the master's (a blocking trouble, 回答待ち); released, 回答待ち for the report itself", () => {
		const run = world();
		const one = raised(run);
		const kind = () => run.service.taskStates().get(one.taskId!)?.kind;
		run.status(ORCH, "working");
		expect(kind()).toBe("checking");
		run.status(ORCH, "idle");
		expect(kind()).toBe("answer");
		const [trouble] = run.service.troubles();
		expect(trouble).toMatchObject({ origin: "rule", blocking: true });
		// Handled: the screening is the leader's again; its turn releases it.
		run.service.handleTrouble(trouble!.id, "retry");
		run.later(1_000);
		run.status(ORCH, "working");
		expect(kind()).toBe("checking");
		releaseQuestion(run, one.id);
		run.status(ORCH, "idle");
		expect(kind()).toBe("answer");
		expect(escalationState(run.service.escalation(one.id)!)).toBe("open");
	});

	const screenings = (run: ReturnType<typeof world>) =>
		run.to.filter((one) => one.text.includes("[devhub.screening]")).length;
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
	it("is screened once; a leader turn with no verdict climbs to the master: a rule-raised blocking trouble, never a second screening line; 「再試行」 starts the ladder again", async () => {
		const run = world();
		const one = raised(run);
		run.service.observe();
		expect(screenings(run)).toBe(1);
		// While the leader's turn on it runs: not again.
		run.service.observe();
		expect(screenings(run)).toBe(1);
		noVerdict(run);
		for (let pass = 0; pass < 5; pass += 1) noVerdict(run);
		expect(screenings(run)).toBe(1);
		// The screening row, gone up to the master: DevHub's bug report on
		// the task, blocking it, raised by the rule.
		const troubles = run.service.troubles();
		expect(troubles).toHaveLength(1);
		expect(troubles[0]).toMatchObject({
			origin: "rule",
			blocking: true,
			taskId: one.taskId,
			ladder: { kind: "screening", marks: `!${String(one.id)}` },
		});
		// The report is held under the trouble, back to its task's draft
		// (never both): the person loses nothing.
		expect(escalationState(run.service.escalation(one.id)!)).toBe("draft");
		expect(run.service.escalation(one.id)?.draft?.held?.trouble).toBe(
			troubles[0]!.id,
		);
		// Handled: shown again by the draft's promotion, to screening, and
		// the ladder starts again from the leader.
		run.service.handleTrouble(troubles[0]!.id, "retry");
		run.later(1_000);
		expect(screenings(run)).toBe(2);
		expect(
			run.to.filter((each) => each.text.includes("[devhub.screening]")).at(-1)!
				.text,
		).toContain(`!${String(one.id)}`);
	});

	it("a verdict clears it: a report released is never screened again (it is on the board)", () => {
		const run = world();
		const one = raised(run);
		run.service.observe();
		expect(screenings(run)).toBe(1);
		run.service.screen(one.id, {
			verdict: "release",
			by: ORCH,
			reason: "本番への作用",
		});
		// On the board, and no longer held for screening.
		expect(run.service.escalation(one.id)?.screening).toBeUndefined();
		// A late verdict on it is refused, never a false "on the board".
		expect(() =>
			run.service.screen(one.id, {
				verdict: "release",
				by: ORCH,
				reason: "probe",
			}),
		).toThrow(/open で、代理判断待ちではありません/u);
		for (let pass = 0; pass < 5; pass += 1) noVerdict(run);
		expect(screenings(run)).toBe(1);
		expect(run.service.troubles()).toEqual([]);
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
		expect(
			noticesOf(run, one.taskId!).map((row) => [row.kind, row.rungs]),
		).toEqual([["screening", undefined]]);
		run.agents.push(orch!);
		for (let pass = 0; pass < 20; pass += 1) run.later(1_000);
		expect(screenings(run)).toBe(1);
		expect(run.to.at(-1)!.text).toContain(`!${String(one.id)}`);
		expect(run.service.taskStates().get(one.taskId!)?.kind).toBe("checking");
		// One line per rung: no verdict climbs to the master, never a resend.
		noVerdict(run);
		for (let pass = 0; pass < 20; pass += 1) run.later(1_000);
		expect(screenings(run)).toBe(1);
		expect(run.service.troubles()).toHaveLength(1);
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
						// Its first response is in at once: the forks after it
						// need not wait for it (`ForkPool`, one first).
						cacheWrittenAt: run.clock.now,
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
				.troubles()
				.some((each) => troubleOpen(each) && each.taskId === one.taskId),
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
			// The report is withdrawn meanwhile (the leader's escalation
			// withdraw).
			run.service.withdraw(one.id, "要らなくなった");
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
						each.agent === ORCH && each.text.includes("[devhub.screening]"),
				),
			).toEqual([]);
			expect(screenings(run)).toBe(before);
			expect(
				noticesOf(run, one.taskId!).filter((each) => each.kind === "screening"),
			).toEqual([]);
		},
	);

	it("its rung survives a restart: told once, its turn over, the new DevHub sends it no more; the trouble it climbed to stays", () => {
		const first = world();
		const one = raised(first);
		first.service.observe();
		expect(screenings(first)).toBe(1);
		noVerdict(first);
		expect(screenings(first)).toBe(1);
		expect(first.service.troubles()).toHaveLength(1);
		const run = world({ store: readBack(first) });
		for (let pass = 0; pass < 5; pass += 1) noVerdict(run);
		expect(screenings(run)).toBe(0);
		expect(run.service.troubles()).toMatchObject([
			{
				origin: "rule",
				ladder: { kind: "screening", marks: `!${String(one.id)}` },
			},
		]);
		expect(run.service.troubles()[0]!.handled).toBeUndefined();
	});

	it("is sent to the leader again after a restart: the queues are not kept, the escalation is", () => {
		const first = world();
		const one = raised(first);
		// The new DevHub's first look sends it again.
		const run = world({ store: first.store });
		const screening = () =>
			run.to.filter((sent) => sent.text.includes("[devhub.screening]"));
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
			run.to.filter((one) => one.text.includes("[devhub.screening]")).length;
		const held = raised(run);
		run.status(ORCH, "idle");
		expect(lines()).toBe(0);
		run.service.setPinned(held.taskId!, true);
		run.service.observe();
		expect(lines()).toBe(1);
		expect(
			run.to.find((one) => one.text.includes("[devhub.screening]"))!.text,
		).toContain(`!${String(held.id)}`);
	});

	// Off pauses what DevHub does, not what it reads: GitHub is read in
	// every mode, so a pinned task's cards are known while off and the task
	// is driven, not left unknown.
	it("drives a pinned task off its cards while off: GitHub is read in every mode", () => {
		const run = world({ mode: "off", items: [issue()] });
		const lines = () =>
			run.to.filter((one) => one.text.includes("[devhub.screening]")).length;
		const task = run.service.newTask({ title: "移行", issue: ISSUE_URL });
		run.service.bindTask(task.id, [WORKER], "primary");
		const held = run.service.raise({
			origin: "member",
			kind: "question",
			taskId: task.id,
			title: "本番の移行を実行してよいか",
			markdown: REVIEW_BODY,
			agentId: WORKER,
		});
		run.status(ORCH, "idle");
		expect(lines()).toBe(0);
		run.service.setPinned(task.id, true);
		run.service.observe();
		expect(lines()).toBe(1);
		expect(
			run.to.find((one) => one.text.includes("[devhub.screening]"))!.text,
		).toContain(`!${String(held.id)}`);
	});

	it("is held off the person's board, and the task is not 回答待ち", () => {
		const run = world();
		const one = raised(run);
		// Raised here by no agent: its screening names no raiser.
		expect(one.screening).toEqual({ by: "外部の呼び出し元" });
		expect(escalationState(one)).toBe("screening");
		expect(isOpen(one)).toBe(false);
		const wire = escalationWire(one);
		expect(wire.state).toBe("screening");
	});

	it("is passed to the person only with a reason, and then it is open, as written", () => {
		const run = world();
		const one = raised(run);
		expect(() =>
			run.service.screen(one.id, {
				verdict: "release",
				by: ORCH,
				reason: " ",
			}),
		).toThrow(/--reason を付けてください/u);
		const done = releaseQuestion(run, one.id);
		expect(escalationState(done)).toBe("open");
		expect(done.screened).toMatchObject({ by: ORCH, reason: "取り消せない" });
		expect(done).toMatchObject({
			kind: "question",
			title: one.title,
			question: { markdown: REVIEW_BODY },
		});
		// A plain question's buttons are its raiser's: none here.
		expect(done.question.options ?? []).toEqual([]);
	});

	it("the person's answer to it goes to the leader, never the member; the leader's words then reach the member as the task's instruction", async () => {
		const run = world();
		const one = raised(run);
		releaseQuestion(run, one.id);
		// The screening turn that released it over.
		run.routerDone();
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
			run.service
				.eventLog(20)
				.some((event) => event.type === "person.answered"),
		).toBe(true);
		// Consumed when the leader's turn on it is over.
		run.status(ORCH, "working");
		run.status(ORCH, "idle");
		expect(run.service.task(one.taskId!)?.escalationAnswers).toBeUndefined();
		await tick();
		// The leader tells the member (`agent send`): the task's instruction,
		// sent by the loop, even while the member works.
		run.status(WORKER, "working");
		run.service.instructMember(one.taskId!, "今夜 2 時に移行して");
		expect(
			run.to.filter(
				(one) =>
					one.agent === WORKER && one.text.includes("今夜 2 時に移行して"),
			),
		).toHaveLength(1);
		// Cleared once its CLI took it.
		await tick();
		expect(run.service.task(one.taskId!)?.instruction).toBeUndefined();
	});

	it.each(["lost", "unseen"] as const)(
		"keeps the person's answer due when the router's turn on it fails (%s): sent again, consumed only by a turn that ran",
		async (how) => {
			let lose = false;
			const run = world({
				taken: (agent) =>
					agent === ORCH && lose && how === "lost"
						? Promise.resolve(false)
						: undefined,
			});
			const one = raised(run);
			releaseQuestion(run, one.id);
			// The screening turn that released it over.
			run.routerDone();
			await tick();
			lose = true;
			// The delivery the router acts on; the copy beside it (origin
			// event, `leaderCopyText`) is the record, sent once.
			const answered = () =>
				run.to.filter(
					(each) =>
						each.agent === ORCH &&
						each.origin === "person-words" &&
						each.text.includes("夜間にやってください"),
				);
			await run.service.answer(one.id, "夜間にやってください");
			await tick();
			expect(answered()).toHaveLength(1);
			// The router never takes it (lost), or sits silent on it (unseen).
			if (how === "unseen")
				for (let minute = 0; minute < 11; minute += 1) run.later(61_000);
			else await tick();
			// DevHub's own failure, on the アプリ内通知 (never the board).
			const kind = how === "lost" ? "router_turn_lost" : "router_turn_unseen";
			expect([...run.notices.keys()]).toContain(
				`orchestrator:step:${kind}:%${String(one.taskId)}`,
			);
			expect(
				run.service.board().filter((row) => row.origin === "devhub"),
			).toEqual([]);
			// Not consumed: the answer is still the task's, due.
			expect(run.service.task(one.taskId!)?.escalationAnswers).toMatchObject([
				{ escalation: one.id },
			]);
			// Still failing: sent again once a pass, never between passes.
			if (how === "lost")
				for (let pass = 0; pass < 3; pass += 1) {
					const before = answered().length;
					await tick();
					expect(answered()).toHaveLength(before);
					run.later(61_000);
					await tick();
					expect(answered()).toHaveLength(before + 1);
					expect(
						run.service.task(one.taskId!)?.escalationAnswers,
					).toMatchObject([{ escalation: one.id }]);
				}
			// The router back at work: the answer goes again, and the turn
			// that ran consumes it.
			lose = false;
			run.later(61_000);
			await tick();
			expect(answered().length).toBeGreaterThan(1);
			run.status(ORCH, "working");
			run.status(ORCH, "idle");
			expect(run.service.task(one.taskId!)?.escalationAnswers).toBeUndefined();
		},
	);

	it("is answered by the screening leader turn itself; its words go to the member as the task's instruction", async () => {
		const run = world();
		const task = run.service.newTask({ title: "移行" });
		run.service.bindTask(task.id, [WORKER], "primary");
		const one = run.service.raise({
			origin: "member",
			kind: "question",
			taskId: task.id,
			title: "名前を決める",
			markdown: BODY,
			agentId: WORKER,
		});
		run.service.observe();
		expect(run.sent.join("\n")).toContain("[devhub.screening]");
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
		).rejects.toThrow(/答えるのはマスターだけです/u);
	});

	it("leaves a question alone while the person has an unsent answer to it", async () => {
		const run = world();
		const task = run.service.newTask({ title: "移行" });
		run.service.bindTask(task.id, [WORKER], "primary");
		const one = run.service.raise({
			origin: "leader",
			kind: "question",
			recommendation: { ...REC, reversible: true },
			taskId: task.id,
			title: "名前を決める",
			markdown: BODY,
			agentId: WORKER,
		});
		run.service.setTyping([one.id]);
		expect(() => run.service.withdraw(one.id, undefined)).toThrow(
			/送っていない下書き/,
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

describe("the person deletes a task (「タスクを削除」, 「タスクとワークツリーを削除」)", () => {
	it("deleting only the task keeps its worktrees, also when its cleanup is run again", async () => {
		const asked: { keep: boolean; discard: boolean }[] = [];
		let left = 1;
		const run = world({
			finishTaskWork: async (task) => {
				asked.push({
					keep: task.keepWorktrees === true,
					discard: task.discard === true,
				});
				if (left > 0) {
					left -= 1;
					throw new Error("エージェントを止められない");
				}
				return ["エージェント a1 を止めた"];
			},
		});
		const task = run.service.newTask({ title: "調査" });
		await expect(
			run.service.deleteTaskByPerson(task.id, {
				keepWorktrees: true,
				discard: false,
			}),
		).rejects.toThrow();
		expect(run.service.task(task.id)?.cleanupHold?.keepWorktrees).toBe(true);
		const source = `orchestrator:step:task-drop-cleanup:%${String(task.id)}`;
		run.notices.get(source)!.retry!();
		await tick();
		expect(run.service.task(task.id)).toBeUndefined();
		// The retry read the decision: the worktrees kept the second time too.
		expect(asked).toEqual([
			{ keep: true, discard: false },
			{ keep: true, discard: false },
		]);
	});

	it("with its worktrees, discarding only on the forced choice", async () => {
		const asked: { keep: boolean; discard: boolean }[] = [];
		const run = world({
			finishTaskWork: async (task) => {
				asked.push({
					keep: task.keepWorktrees === true,
					discard: task.discard === true,
				});
				return ["worktree /w/x を削除し、ワークスペースを閉じた"];
			},
		});
		const task = run.service.newTask({ title: "調査" });
		const steps = await run.service.deleteTaskByPerson(task.id, {
			keepWorktrees: false,
			discard: true,
		});
		expect(steps).toEqual(["worktree /w/x を削除し、ワークスペースを閉じた"]);
		expect(run.service.task(task.id)).toBeUndefined();
		expect(asked).toEqual([{ keep: false, discard: true }]);
		expect(run.logs.join("\n")).toMatch(/\[task\.delete\] %1「調査」/u);
	});
});

describe("task drop: the leader removes a task with no card; one with an Issue is the main leader's, whoever is assigned", () => {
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
			workflows: assignmentWorkflows,
			finishTaskWork: async (task) => {
				put.push(task.id);
				return [];
			},
		});
		const task = run.service.newTask({ title: "誰かの", issue: ISSUE_URL });
		run.service.observe();
		// Any leader's to drop, a fork too, cards or not (#325).
		await run.service.dropTask(task.id);
		expect(run.service.task(task.id)).toBeUndefined();
		expect(put).toEqual([task.id]);
		expect(run.logs).toContainEqual(
			expect.stringMatching(/%1「誰かの」dropped by the leader/u),
		);
		expect(run.sent).toEqual([]);
	});

	it("a drop whose cleanup fails is DevHub's own failure on the アプリ内通知; its 再試行 runs the drop again, not a close", async () => {
		let left = 1;
		const run = world({
			items: theirs(),
			workflows: assignmentWorkflows,
			finishTaskWork: async () => {
				if (left > 0) {
					left -= 1;
					throw new Error(
						"worktree を消せない: /w/x に push していないコミットがある",
					);
				}
				return ["worktree を削除した"];
			},
		});
		const task = run.service.newTask({ title: "誰かの", issue: ISSUE_URL });
		run.service.observe();
		await expect(run.service.dropTask(task.id)).rejects.toThrow();
		const source = `orchestrator:step:task-drop-cleanup:%${String(task.id)}`;
		expect([...run.notices.keys()]).toEqual([source]);
		expect(run.service.escalations()).toEqual([]);
		expect(run.service.troubles()).toEqual([]);
		expect(run.service.task(task.id)).toBeDefined();
		run.notices.get(source)!.retry!();
		await tick();
		// Dropped, not closed: the drop's log, not a close's.
		expect(run.service.task(task.id)).toBeUndefined();
		expect(run.logs.join("\n")).toMatch(
			/\[task\.drop\] %1「誰かの」: マスターの再試行で外した/u,
		);
		expect(run.notices.size).toBe(0);
		expect(run.logs.join("\n")).not.toContain("[task.done]");
	});

	it("drops one with no card (a fork is the leader: an investigation before its Issue, a request merged elsewhere), #193", async () => {
		const put: number[] = [];
		const run = world({
			items: theirs(),
			workflows: assignmentWorkflows,
			finishTaskWork: async (task) => {
				put.push(task.id);
				return [];
			},
		});
		const bare = run.service.newTask({ title: "API 500 の調査" });
		await run.service.dropTask(bare.id);
		expect(run.service.task(bare.id)).toBeUndefined();
		expect(put).toEqual([bare.id]);
		expect(run.logs).toContainEqual(
			expect.stringMatching(/%1「API 500 の調査」dropped by the leader/u),
		);
		expect(run.sent).toEqual([]);
	});

	it("drops one with a card for any leader, a fork too (duplicates, #325), and refuses one with anything running; an idle agent is stopped by the cleanup", async () => {
		const put: string[][] = [];
		const run = world({
			items: theirs(),
			workflows: assignmentWorkflows,
			finishTaskWork: async (task) => {
				put.push([...task.agentIds]);
				return [];
			},
		});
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
		const worked = run.service.newTask({
			title: "着手済み",
			issue: ISSUE_URL,
		});
		run.service.bindTask(worked.id, [WORKER], "primary");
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
		await run.service.dropTask(mine.id);
		expect(run.service.task(mine.id)).toBeUndefined();
	});

	// statiolake/project-items#341: an agent moved to another task is no
	// longer the dropped task's; the drop says what its cleanup did.
	it("leaves an agent moved to another task alone, and answers with the cleanup's steps", async () => {
		const put: string[][] = [];
		const run = world({
			finishTaskWork: async (task) => {
				put.push([...task.agentIds]);
				return task.agentIds.map((one) => `エージェント ${one} を止めた`);
			},
		});
		const old = run.service.newTask({ title: "調査" });
		run.service.bindTask(old.id, [WORKER], "primary");
		const next = run.service.newTask({ title: "修正" });
		run.service.bindTask(next.id, [WORKER], "primary");
		const dropped = await run.service.dropTask(old.id);
		expect(put).toEqual([[]]);
		expect(dropped).toEqual({ steps: [] });
		expect(run.service.task(next.id)?.agents.map((one) => one.agentId)).toEqual(
			[WORKER],
		);
		const other = run.service.newTask({ title: "別" });
		run.service.bindTask(other.id, [WORKER], "primary");
		expect(await run.service.dropTask(other.id)).toEqual({
			steps: [`エージェント ${WORKER} を止めた`],
		});
	});

	it("a leader drops any task with nothing running (its housekeeping), never closes one as done", async () => {
		const run = world();
		const task = run.service.newTask({ title: "重複" });
		await run.service.dropTask(task.id);
		expect(run.service.task(task.id)).toBeUndefined();
		expect(run.logs).toContainEqual(
			expect.stringMatching(/%1「重複」dropped by the leader/u),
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
		const run = world({
			items,
			blockingLanes: ["Blocked"],
			quietLanes: ["ほぼ完了"],
			...extra,
		});
		return { run };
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
			/には進められるカード/u,
		);
	});

	it("takes changed: on any item: the task's own card (a wait for someone else's review of its pull request) as a foreign one (statiolake/project-items#254)", () => {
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
		expect(run.service.newGate(changed(PR5)).id).toBe(1);
		expect(run.service.newGate(changed(FOREIGN)).id).toBe(2);
		// And both stand through the passes that keep gates consistent.
		run.later(1_000);
		expect(run.service.gates().map((one) => one.id)).toEqual([1, 2]);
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
		).toThrow(/自身が、ゲートが止める %1 を待っています/u);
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
		expect(line).toContain("待つものが記録されていません");
		expect(run.service.taskWire(run.service.task(task.id)!).cardsHold).toBe(
			"ブロック中",
		);
	});

	it("a waiting state whose gate passed is not 待機: its events (gated or not) and the leader's words reach the member, and wait_unrecorded asks the leader (F20)", async () => {
		const { run } = cards([card(ISSUE_URL, { lane: "Blocked" })]);
		const task = run.service.newTask({ title: "B", issue: ISSUE_URL });
		run.service.bindTask(task.id, [WORKER], "primary");
		const gate = run.service.newGate(external(task.id));
		run.later(61_000);
		expect(run.service.taskStates().get(task.id)?.kind).toBe("waiting");
		// A comment for the member arrives while it waits behind the gate:
		// said by where it is (event_comment).
		commentOn(run, ISSUE_URL);
		const COMMENT = `${ISSUE_URL}#issuecomment-1`;
		run.later(61_000);
		await tick();
		const told = (words: string) =>
			run.to.filter((one) => one.agent === WORKER && one.text.includes(words));
		// A gate only stops the nagging: the event goes, saying first that the
		// task waits, and that whatever can be done may still be done.
		expect(told(COMMENT)).toHaveLength(1);
		expect(told(COMMENT)[0]!.text).toContain("(待機中: ");
		// The gate passes; the card is still in the waiting state.
		run.service.passGate(gate.id, "carol が OK");
		run.later(1_000);
		await tick();
		expect(run.service.taskStates().get(task.id)?.kind).not.toBe("waiting");
		// Said once, not again.
		expect(told(COMMENT)).toHaveLength(1);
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

	it("takes the gates off a task no longer blocked, logged", () => {
		const { run } = cards([card(ISSUE_URL, { lane: "Blocked" })]);
		const task = run.service.newTask({ title: "B", issue: ISSUE_URL });
		run.service.observe();
		run.service.newGate(external(task.id));
		run.later(1_000);
		expect(run.service.gates()).toHaveLength(1);
		run.invariant.items = [card(ISSUE_URL, { lane: "In Progress" })];
		run.later(1_000);
		expect(run.service.gates()).toEqual([]);
		expect(run.logs).toContainEqual(
			expect.stringMatching(
				/を %1 から外しました \(カードがもうブロックされていない \(作業できるカードがある\)\)/u,
			),
		);
	});

	const removals = (run: ReturnType<typeof world>) =>
		run.service.events
			.recent(100)
			.flatMap((one) =>
				one.event.type === "devhub.gate_removed" ? [one.event.text] : [],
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
			expect.stringMatching(/%1 から外しました \(checks-passed: は廃止/u),
		);
		// Gone from the ledger once the router's turn on it is over.
		run.routerDone();
		expect(
			(store.file.standings ?? [])
				.filter((one) => one.kind === "gate_removed")
				.map((one) => one.text),
		).toEqual([]);
	});

	it("keeps a changed: gate when its item becomes the task's own card", () => {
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
		expect(run.service.gates()).toHaveLength(1);
		expect(removals(run)).toEqual([]);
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
		// Said once, and gone from the ledger once the router's turn on it
		// is over.
		run.later(1_000);
		run.routerDone();
		expect(removals(run)).toHaveLength(1);
		expect(
			(run.store.file.standings ?? [])
				.filter((one) => one.kind === "gate_removed")
				.map((one) => one.text),
		).toEqual([]);
	});

	it("keeps a script's emit with no orchestrator running, says so, and says it once when one is assigned", () => {
		const run = world();
		run.service.release();
		const kept = run.service.emit("custom.deploy", "staging OK");
		expect(kept).toMatchObject({ fate: "kept", reason: "no orchestrator" });
		run.later(1_000);
		expect(run.of("custom.deploy")).toEqual([]);
		run.service.assign(ORCH);
		run.later(1_000);
		run.later(1_000);
		run.routerDone();
		expect(run.of("custom.deploy")).toHaveLength(1);
		expect(
			(run.store.file.standings ?? []).filter((one) => one.kind === "emitted"),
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
				.filter((one) => one.event.type === "devhub.links_changed");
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
		run.routerDone();
		expect(said()).toHaveLength(1);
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
		run.service.bindTask(task.id, [WORKER], "primary");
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
				(one) => one.agent === WORKER && one.text.includes("が止まっています"),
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

	it("a pull request of mine under someone else's Issue does not make the task mine: the workflow reads the Issue's assignment, never a pull request's", () => {
		const { run } = cards(
			[
				card(ISSUE_URL, {
					assignedToMe: false,
					assignees: ["carol"],
					related: [PR5],
				}),
				card(PR5),
			],
			{ workflows: assignmentWorkflows },
		);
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
					awaiting: 0,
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
			awaiting: 0,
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
		expect(forMemberOf(run, task.id)[0]!.text).toContain(
			"ベースと衝突しています",
		);
		// Mentioned on the Issue, and the pull request closed unmerged.
		run.invariant.items = [
			card(ISSUE_URL, {
				related: [PR5],
				asked: { reason: "mention", at: "2026-12-03T10:00:00Z" },
			} as never),
			// REST read it again: no longer in conflict (read false, not unread).
			card(PR5, {
				projects: [],
				pull: pull({ state: "closed" }),
				conflict: false,
			} as never),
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
		expect(said).toContain("メンションされました");
		expect(said).toContain("マージされずに閉じられました");
	});

	it("records cards_closed for the member once every card of an open task is read closed, and leaves the task open: closing it stays the completion's (statiolake/project-items#249)", () => {
		const pull = (state: string) => ({
			number: 5,
			url: PR5,
			state,
			review: "none",
			unresolved: 0,
			awaiting: 0,
			checks: "passing",
			head: "abc1234",
		});
		const { run } = cards([
			card(ISSUE_URL, { related: [PR5] }),
			card(PR5, { projects: [], pull: pull("open") } as never),
		]);
		const task = run.service.newTask({ title: "M", issue: ISSUE_URL });
		withPulls(run, run.service.task(task.id)!, [PR5]);
		run.later(61_000);
		const closedKeys = () =>
			memberKeys(run, task.id).filter((key) => key.startsWith("cards_closed "));
		expect(closedKeys()).toEqual([]);
		// The pull request merged, and its Issue closed with it.
		run.invariant.items = [
			card(ISSUE_URL, { related: [PR5], state: "closed" }),
			card(PR5, {
				projects: [],
				state: "merged",
				pull: pull("merged"),
			} as never),
		];
		run.later(61_000);
		expect(closedKeys()).toHaveLength(1);
		expect(
			forMemberOf(run, task.id).find((one) => one.kind === "cards_closed")
				?.text,
		).toBe(
			`タスクのカードがすべて閉じました (Issue ${ISSUE_URL} (クローズ済み)、PR ${PR5} (マージ済み))。残作業は自分で判断して進め、なければ task done で完了を報告してください。`,
		);
		// Read again, the same: one row, and the task is not closed by it.
		run.later(61_000);
		expect(closedKeys()).toHaveLength(1);
		expect(run.service.task(task.id)?.done).toBeUndefined();
	});

	it("keeps the member's ci_failing and review_comments rows as they stand while the pull request's details are not read: unread is not passing, nothing said again, the member's report stays", async () => {
		const read = {
			number: 5,
			url: PR5,
			state: "open",
			review: "changes_requested",
			unresolved: 2,
			awaiting: 2,
			checks: "failing",
			head: "abc1234",
		};
		const issue = card(ISSUE_URL, { related: [PR5] });
		const withDetails = card(PR5, { projects: [], pull: read } as never);
		// Known, its details not read yet (a restart's first complete pass).
		const {
			review: _r,
			unresolved: _u,
			awaiting: _a,
			checks: _c,
			...known
		} = read;
		const notRead = card(PR5, { projects: [], pull: known } as never);
		const { run } = cards([issue, withDetails]);
		const task = run.service.newTask({ title: "C", issue: ISSUE_URL });
		withPulls(run, run.service.task(task.id)!, [PR5]);
		run.service.bindTask(task.id, [WORKER], "primary");
		run.later(61_000);
		await tick();
		const told = () => run.to.filter((one) => one.agent === WORKER);
		const rows = () =>
			forMemberOf(run, task.id).map((one) => ({
				kind: one.kind,
				marks: one.marks,
				count: one.count,
				rungs: one.rungs?.length ?? 0,
			}));
		expect(rows().map((one) => one.kind)).toEqual(
			expect.arrayContaining(["ci_failing", "review_comments"]),
		);
		expect(told()).toHaveLength(1);
		// The member at work on it reports, and its turn ends: said once.
		run.status(WORKER, "working");
		// Raised in the member's turn: the task's draft, shown once it stops.
		run.raiseDraft({
			origin: "leader",
			kind: "question",
			recommendation: REC,
			taskId: task.id,
			title: "CI を直してよいか",
			markdown: BODY,
		});
		run.status(WORKER, "idle");
		const given = rows();
		// One event at a time: the CI told, the threads wait their turn.
		expect(given.map((one) => [one.kind, one.rungs])).toEqual(
			expect.arrayContaining([
				["ci_failing", 1],
				["review_comments", 0],
			]),
		);
		const open = () =>
			run.service
				.escalations()
				.filter(
					(one) => one.taskId === task.id && escalationState(one) === "open",
				);
		expect(open()).toHaveLength(1);
		// The details not read: the rows stand as they were, rungs and all; nothing goes to the member, the report is not withdrawn.
		run.invariant.items = [issue, notRead];
		run.later(61_000);
		run.later(61_000);
		await tick();
		expect(rows()).toEqual(given);
		expect(told()).toHaveLength(1);
		expect(open()).toHaveLength(1);
		// Read again, the same: still said once.
		run.invariant.items = [issue, withDetails];
		run.later(61_000);
		await tick();
		expect(rows()).toEqual(given);
		expect(told()).toHaveLength(1);
		expect(open()).toHaveLength(1);
		// Read and passing: the condition gone, the row with it.
		run.invariant.items = [
			issue,
			card(PR5, {
				projects: [],
				pull: { ...read, checks: "passing" },
			} as never),
		];
		run.later(61_000);
		// The checks moved: the task moved, its no_progress read afresh.
		// The review still asks for changes: that row stands too.
		expect(rows().map((one) => one.kind)).toEqual([
			"review_comments",
			"changes_requested",
			"no_progress",
		]);
		const progress = (list: readonly { kind: string; marks: string }[]) =>
			list.find((one) => one.kind === "no_progress")?.marks;
		expect(progress(given)).toBeDefined();
		expect(progress(rows())).not.toBe(progress(given));
	});

	it("with its cards not read yet, says nothing of its own to the member: news waits, the member's report stays; read, the news still waits for the report, and goes once it is answered", async () => {
		const issue = card(ISSUE_URL);
		const { run } = cards([issue]);
		// A restart: GitHub's first pass not in yet.
		run.invariant.items = undefined;
		const task = run.service.newTask({ title: "N", issue: ISSUE_URL });
		run.service.bindTask(task.id, [WORKER], "primary");
		run.status(WORKER, "working");
		// Raised in the member's turn: the task's draft, shown once it stops.
		const report = run.raiseDraft({
			origin: "leader",
			kind: "question",
			recommendation: REC,
			taskId: task.id,
			title: "進めてよいか",
			markdown: BODY,
		});
		run.status(WORKER, "idle");
		run.later(61_000);
		run.later(61_000);
		await tick();
		const told = () =>
			run.to.filter(
				(one) =>
					one.agent === WORKER && one.text.includes("のコメントがあります"),
			);
		const open = () =>
			run.service
				.escalations()
				.filter(
					(one) => one.taskId === task.id && escalationState(one) === "open",
				);
		// The report on the board (回答待ち, ahead of 未読): not withdrawn.
		expect(told()).toEqual([]);
		expect(open()).toHaveLength(1);
		// Read, and a comment for the member: the report still open holds it
		// (the task waits for the person).
		run.invariant.items = [issue];
		run.later(61_000);
		commentOn(run, ISSUE_URL);
		run.later(61_000);
		await tick();
		expect(told()).toEqual([]);
		expect(open()).toHaveLength(1);
		// Answered, and the leader's turn on the answer over: it goes, once.
		await run.service.answer(report.id, "はい");
		run.routerDone();
		await tick();
		expect(told()).toHaveLength(1);
	});

	it("does not ask about a task its workflow holds in a paused state — a parked lane, someone else's Issue — (waiting, under the state's name), and does once it is in an active one", () => {
		const { run } = cards(
			[
				card(ISSUE_URL, { lane: "ほぼ完了" }),
				card(ISSUE_OTHER, { assignedToMe: false, assignees: ["carol"] }),
			],
			{
				workflows: {
					"acme/7": [
						{
							name: "寝かせ中",
							work: "paused",
							when: [
								{ fact: "issue.assigned_to_me", equals: true },
								{ fact: "issue.lane", equals: "ほぼ完了" },
							],
						},
						THEIRS,
						{ name: "work", work: "active", when: [] },
					],
				},
			},
		);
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
		expect(run.service.taskWire(run.service.task(theirs.id)!).cardsHold).toBe(
			"担当が他の人",
		);
		run.invariant.items = [
			card(ISSUE_URL),
			card(ISSUE_OTHER, { assignedToMe: false }),
		];
		run.later(61_000);
		expect(asked(parked.id)).toBe(true);
	});

	it("still records ci_failing of a task its workflow holds as someone else's, and every card closed raises no rule kind: only the loop's asks are suppressed", () => {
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
				awaiting: 0,
				checks: "failing",
				head: "abc1234",
			},
		});
		const { run } = cards(
			[card(ISSUE_URL, { assignedToMe: false, related: [PR5] }), failing],
			{ workflows: assignmentWorkflows },
		);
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

	it("says no ci_failing and no review_comments of a task while its workflow state mutes them (someone else's Issue), and says them once it is in a state that does not (statiolake/devhub#250)", () => {
		const failing = (mine: boolean) =>
			card(PR5, {
				projects: [],
				assignedToMe: mine,
				pull: {
					number: 5,
					url: PR5,
					state: "open",
					review: "none",
					unresolved: 2,
					awaiting: 2,
					checks: "failing",
					head: "abc1234",
				},
			});
		const theirs = [
			card(ISSUE_URL, {
				assignedToMe: false,
				assignees: ["carol"],
				related: [PR5],
			}),
			failing(false),
		];
		const { run } = cards(theirs, {
			workflows: {
				"acme/7": [
					{ ...THEIRS, mute: ["ci_failing", "review_comments"] },
					{ name: "work", work: "active", when: [] },
				],
			},
		});
		const task = withPulls(
			run,
			run.service.newTask({ title: "T", issue: ISSUE_URL }),
			[PR5],
		);
		run.later(61_000);
		run.later(61_000);
		expect(memberKeys(run, task.id)).toEqual([]);
		expect(run.sent.join("\n")).not.toMatch(/CI が落ちて|未解決のレビュー/u);
		// Assigned to the person: the same facts, in a state that mutes
		// nothing, are its member's to hear.
		run.invariant.items = [card(ISSUE_URL, { related: [PR5] }), failing(true)];
		run.later(61_000);
		expect(memberKeys(run, task.id).map((one) => one.split(" ")[0])).toEqual(
			expect.arrayContaining(["ci_failing", "review_comments"]),
		);
		// And back: the rows go with the state that mutes them.
		run.invariant.items = theirs;
		run.later(61_000);
		expect(memberKeys(run, task.id)).toEqual([]);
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
		expect(
			run.sent.filter(
				(one) =>
					one.includes("[devhub.gate_overdue]") &&
					one.includes(`止めているタスク: %${String(task.id)}`),
			),
		).toHaveLength(1);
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

	it("with a pin, delivers the pinned task's notices and gate.check for its gates — and nothing of the rest, the plan review included", () => {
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
		// The check carries the pinned task's gates only.
		const checks = run.sent.filter((one) => one.startsWith("[gate.check]"));
		expect(checks.join("\n")).toContain("Bob");
		expect(checks.join("\n")).not.toContain("Carol");
		expect(told).not.toContain(`[task.notice] %${String(rest.id)}`);
		expect(run.service.taskStates().get(rest.id)).toEqual({
			kind: "waiting",
			why: { kind: "off" },
		});
		// The review is the whole plan's: not the pinned tasks'.
		expect(told).not.toContain("[timer.review_plan]");
	});
});

describe("linked cards the passes have not read: read on demand as the loop sweeps", () => {
	const OTHER = "https://github.com/acme/app/issues/777";
	/** The source's word: OTHER unread, due a read now (none while `held`). */
	const due = (held?: string) => ({
		read: held === undefined ? [OTHER] : [],
		unread: [OTHER],
		...(held === undefined ? {} : { held }),
	});
	const failing =
		(words = "GitHub answered 502.") =>
		(): Promise<unknown> =>
			Promise.reject(new Error(words));
	// DevHub's escalation on a tracking task of its own: `observed`, on its
	// condition (`github_unread cards`), open or closed.
	/** DevHub's own failures `github_unread` on the アプリ内通知, by key. */
	const troubles = (run: ReturnType<typeof world>) =>
		[...run.notices.entries()]
			.filter(([key]) => key.startsWith("orchestrator:github_unread:"))
			.map(([key, one]) => ({ key, ...one }));
	/** A pass, and the reads on demand it started settled. */
	const sweep = async (run: ReturnType<typeof world>, ms = 61_000) => {
		run.later(ms);
		await tick();
		await tick();
	};

	it("reads an unread card on demand within the pass, once while in flight, and raises nothing", async () => {
		const reads: string[] = [];
		let answer: (() => void) | undefined;
		const run = world({
			items: [],
			readCard: (url) => {
				reads.push(url);
				return new Promise<void>((done) => {
					answer = done;
				});
			},
		});
		const task = run.service.newTask({ title: "API整理", issue: OTHER });
		run.invariant.due = due();
		run.later(61_000);
		expect(reads).toEqual([OTHER]);
		// In flight: the next sweeps do not ask it again.
		run.service.observe();
		run.later(61_000);
		expect(reads).toEqual([OTHER]);
		// Read: the source no longer has it due, its facts are in.
		run.invariant.items = [
			issue({ item: { repo: "acme/app", number: 777, url: OTHER } }),
		];
		run.invariant.due = { read: [], unread: [] };
		answer?.();
		await sweep(run);
		// Read, the task is quiescent with its member to ask for: the cards
		// are read again before telling (fresh), once.
		await sweep(run);
		expect(reads).toEqual([OTHER, OTHER]);
		expect(troubles(run)).toEqual([]);
		expect(run.service.taskWire(run.service.task(task.id)!).cardsHold).not.toBe(
			"カード未読",
		);
	});

	it("says a card unread while the rate limit holds the reads, with its words, and one on its way as reading (statiolake/project-items#305)", async () => {
		const run = world({ items: [], readCard: () => Promise.resolve() });
		const task = run.service.newTask({ title: "API整理", issue: OTHER });
		run.invariant.due = { read: [], unread: [OTHER] };
		await sweep(run);
		expect(run.service.taskStates().get(task.id)).toEqual({
			kind: "unread",
			why: { kind: "reading" },
		});
		run.invariant.due = {
			read: [],
			unread: [OTHER],
			held: "GitHub の rate limit: 残り 3/5000 points",
		};
		await sweep(run);
		expect(run.service.taskStates().get(task.id)).toEqual({
			kind: "unread",
			why: { kind: "held", words: "GitHub の rate limit: 残り 3/5000 points" },
		});
	});

	it("never raises a card for being unread alone: nothing due, nothing read, nothing raised", async () => {
		const reads: string[] = [];
		const run = world({
			items: [],
			readCard: (url) => {
				reads.push(url);
				return Promise.resolve();
			},
		});
		const task = run.service.newTask({ title: "API整理", issue: OTHER });
		run.invariant.due = { read: [], unread: [OTHER] };
		for (let pass = 0; pass < 5; pass += 1) await sweep(run);
		expect(reads).toEqual([]);
		expect(troubles(run)).toEqual([]);
		expect(run.service.taskWire(run.service.task(task.id)!).cardsHold).toBe(
			"カード未読",
		);
	});

	it("says a read that failed, with GitHub's words, as DevHub's own failure on the アプリ内通知 (one per card, 「再試行」 reading it again); never nudges the task for it; read, it is taken down", async () => {
		let reads = 0;
		const run = world({
			items: [],
			readCard: () => {
				reads += 1;
				return failing()();
			},
		});
		const task = run.service.newTask({ title: "API整理", issue: OTHER });
		run.invariant.due = due();
		await sweep(run);
		const wire = run.service.taskWire(run.service.task(task.id)!);
		expect(wire.cardsHold).toBe("カード未読");
		expect(wire.state).toBe("unread");
		// On the task itself: the read failed, in GitHub's words — never a
		// bare 未読込 (statiolake/project-items#305).
		expect(run.service.taskStates().get(task.id)).toEqual({
			kind: "unread",
			why: { kind: "failed", reason: "GitHub answered 502." },
		});
		expect(run.service.taskStates().get(task.id)?.kind).not.toBe("neglected");
		expect(run.service.taskStates().get(task.id)?.kind).not.toBe("answer");
		expect(wire.escalations).toEqual([]);
		// Never the board, never a trouble.
		expect(run.service.board()).toEqual([]);
		expect(run.service.troubles()).toEqual([]);
		const [failure] = troubles(run);
		expect(troubles(run)).toHaveLength(1);
		expect(failure!.summary).toContain(OTHER);
		expect(failure!.detail).toContain(`%${String(task.id)}`);
		expect(failure!.detail).toContain("GitHub answered 502.");
		expect(failure!.detail).toContain(
			"トークンのスコープ (repo, read:project)",
		);
		// Failing again: the same one, said with when it was last read.
		await sweep(run);
		await sweep(run);
		expect(troubles(run).map(({ key, summary }) => ({ key, summary }))).toEqual(
			[{ key: failure!.key, summary: failure!.summary }],
		);
		// 「再試行」 reads it again now, not at the next sweep.
		const before = reads;
		failure!.retry!();
		await tick();
		expect(reads).toBe(before + 1);
		expect(troubles(run)).toHaveLength(1);
		// Read at last (a pass read it): taken down at once — no hour.
		run.invariant.due = { read: [], unread: [] };
		await sweep(run);
		expect(troubles(run)).toEqual([]);
		await sweep(run, 60 * 60_000);
		expect(troubles(run)).toEqual([]);
	});

	it("lets a failure go once a read on demand of the card works", async () => {
		let works = false;
		const run = world({
			items: [],
			readCard: () =>
				works ? Promise.resolve() : Promise.reject(new Error("timed out")),
		});
		run.service.newTask({ title: "API整理", issue: OTHER });
		run.invariant.due = due();
		await sweep(run);
		expect(troubles(run)).toHaveLength(1);
		works = true;
		await sweep(run);
		expect(troubles(run)).toEqual([]);
	});

	it("raises nothing for the rate limit: held, it is said in the log and read after the reset", async () => {
		const reads: string[] = [];
		const run = world({
			items: [],
			readCard: (url) => {
				reads.push(url);
				return Promise.reject(
					new Error(
						"GitHub rate limit: 12/5000 points left, resets at 2026-11-05T01:00:00.000Z",
					),
				);
			},
		});
		run.service.newTask({ title: "API整理", issue: OTHER });
		const held =
			"GitHub の rate limit: 残り 12/5000 points、2026-11-05T01:00:00.000Z にリセット (その後に読む)";
		run.invariant.due = due(held);
		await sweep(run);
		await sweep(run);
		expect(reads).toEqual([]);
		expect(troubles(run)).toEqual([]);
		expect(
			run.logs.filter((one) => one.includes("wait for the rate limit")),
		).toEqual([
			`[devhub] github-unread: 1 linked card(s) wait for the rate limit: ${held}`,
		]);
		// The reset: due again. A read refused for the rate limit still is no failure.
		run.invariant.due = due();
		await sweep(run);
		expect(reads).toEqual([OTHER]);
		expect(troubles(run)).toEqual([]);
	});

	it("stands as long as the failure holds, the same one, however long: no hour; read, it goes and nothing follows", async () => {
		const run = world({ items: [], readCard: failing() });
		run.service.newTask({ title: "API整理", issue: OTHER });
		run.invariant.due = due();
		await sweep(run);
		const [failure] = troubles(run);
		expect(failure).toBeDefined();
		await sweep(run, 59 * 60_000);
		await sweep(run, 3 * 60 * 60_000);
		expect(troubles(run).map((one) => one.key)).toEqual([failure!.key]);
		run.invariant.due = { read: [], unread: [] };
		await sweep(run);
		expect(troubles(run)).toEqual([]);
		await sweep(run, 60 * 60_000);
		expect(troubles(run)).toEqual([]);
	});

	it("after a restart, said once again as it stands: the same key", async () => {
		const first = world({ items: [], readCard: failing() });
		first.service.newTask({ title: "API整理", issue: OTHER });
		first.invariant.due = due();
		await sweep(first);
		const [failure] = troubles(first);
		expect(failure).toBeDefined();
		const run = world({
			items: [],
			store: readBack(first),
			start: first.clock.now,
			readCard: failing(),
		});
		run.invariant.due = due();
		await sweep(run);
		await sweep(run);
		expect(troubles(run).map((one) => one.key)).toEqual([failure!.key]);
	});

	it("before GitHub's first complete pass, says a card whose read on demand failed: a task 未読 for good is never silent", async () => {
		const run = world({ readCard: failing() });
		const task = run.service.newTask({ title: "API整理", issue: OTHER });
		run.later(61_000);
		expect(run.service.taskWire(run.service.task(task.id)!).state).toBe(
			"unread",
		);
		expect(troubles(run)).toEqual([]);
		run.invariant.due = due();
		await sweep(run);
		expect(troubles(run)).toHaveLength(1);
		expect(troubles(run)[0]?.detail).toContain(`%${String(task.id)}`);
	});

	it("still nudges a task that has another, workable card", async () => {
		const run = world({
			items: [],
			readCard: (url) =>
				url === OTHER ? failing()() : Promise.resolve(undefined),
		});
		run.service.newTask({ title: "未読だけ", issue: OTHER });
		const task = run.service.newTask({ title: "API整理", issue: ISSUE_URL });
		run.invariant.items = [issue()];
		run.invariant.due = due();
		await sweep(run);
		expect(run.sent.join("\n")).toContain(`[task.notice] %${String(task.id)}`);
	});
});

describe("cards read on demand (readCards)", () => {
	const OTHER = "https://github.com/acme/app/issues/777";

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
		// Not read is its own state, never 待機: nothing known holds it.
		expect(wire.state).toBe("unread");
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
		// it is the loop's like any task: the leader asked for its member,
		// its cards read again first.
		run.service.observe();
		await tick();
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
			/はもう %1 「A」 のものです。開いたタスクは Issue に 1 つです/u,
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
				(one) =>
					one.agent === ORCH && one.text.includes("[devhub.dependency_sync]"),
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

	// Off pauses what DevHub does: a write to GitHub waits for the turn-on,
	// level (the pair still to write is written by the first sync then).
	// What GitHub says is taken in as ever: reading goes on while off.
	it("holds its writes to GitHub while off, and writes on the turn-on; GitHub's side is taken in while off", async () => {
		const gh = fakeGitHub();
		const run = world({ items: [], writeBlockedBy: gh.writeBlockedBy });
		const a = run.service.newTask({ title: "A", issue: A });
		const b = run.service.newTask({ title: "B", issue: B });
		const c = run.service.newTask({ title: "C", issue: C });
		run.service.setMode("off");
		run.service.addEdges([{ from: taskRef(b.id), to: taskRef(a.id) }]);
		run.invariant.items = [
			read(A, 1, []),
			read(B, 2, []),
			read(C, 3, [{ id: "N2", url: B, open: true }]),
		];
		run.later(1_000);
		for (let poll = 0; poll < 3; poll++) run.service.githubPolled();
		await settle();
		expect(gh.writes).toEqual([]);
		const after = (id: number) =>
			run.service
				.taskWires()
				.find((one) => one.id === id)!
				.plan.after.map((one) => one.ref);
		expect(after(c.id)).toEqual([`t${String(b.id)}`]);
		// A pinned task goes as in full: its pair is written while off.
		run.service.setPinned(a.id, true);
		run.service.githubPolled();
		await settle();
		expect(gh.writes).toEqual([
			[{ kind: "add", blocked: A.toLowerCase(), blocker: B.toLowerCase() }],
		]);
		// Unpinned, another pair waits for the turn-on.
		run.service.setPinned(a.id, false);
		run.service.addEdges([{ from: taskRef(a.id), to: taskRef(c.id) }]);
		run.invariant.items = [
			read(A, 1, [{ id: "N2", url: B, open: true }]),
			read(B, 2, []),
			read(C, 3, [{ id: "N2", url: B, open: true }]),
		];
		run.service.githubPolled();
		await settle();
		expect(gh.writes).toHaveLength(1);
		run.service.setMode("full");
		run.service.githubPolled();
		await settle();
		expect(gh.writes).toEqual([
			[{ kind: "add", blocked: A.toLowerCase(), blocker: B.toLowerCase() }],
			[{ kind: "add", blocked: C.toLowerCase(), blocker: A.toLowerCase() }],
		]);
	});

	it("takes a pair off GitHub when DevHub takes the edge off; a refused write is DevHub's own failure on the アプリ内通知, never told to an agent nor an escalation; 「再試行」 tries it again", async () => {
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
			run.to.filter((one) => one.text.includes("消せませんでした")).length;
		const failures = () =>
			[...run.notices.entries()].filter(([key]) =>
				key.startsWith("orchestrator:sync_refused:"),
			);
		expect(told()).toBe(0);
		expect(failures()).toHaveLength(1);
		expect(failures()[0]![1].summary).toContain("消せませんでした");
		// Not tried again within the hour, not imported back.
		run.service.githubPolled();
		run.service.githubPolled();
		await settle();
		expect(gh.writes).toHaveLength(1);
		expect(failures()).toHaveLength(1);
		expect(
			run.service.taskWires().find((one) => one.id === a.id)!.plan.after,
		).toEqual([]);
		expect(run.service.escalations()).toEqual([]);
		// 「再試行」: written again now; GitHub takes it, the notice goes.
		gh.refuse.delete(B.toLowerCase());
		failures()[0]![1].retry!();
		await settle();
		expect(gh.writes).toHaveLength(2);
		// GitHub read back without the pair: the failure no longer holds.
		run.invariant.items = [read(A, 1, []), read(B, 2, [])];
		run.service.githubPolled();
		await settle();
		expect(failures()).toEqual([]);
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
		run.service.dropTask(made.id);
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
		// The router ends its turn on the first: one turn per subject.
		run.status(ORCH, "working");
		run.status(ORCH, "idle");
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
		// A refused write is DevHub's own failure, on the アプリ内通知: never
		// told to the leader, standing as long as it holds.
		const said = (run: ReturnType<typeof world>) => ({
			untracked: told(run).filter((one) => one.includes(C)).length,
			refused: [...run.notices.keys()].filter((key) =>
				key.startsWith("orchestrator:sync_refused:"),
			).length,
			field: told(run).filter((one) => one.includes("refused an Issue's"))
				.length,
		});
		expect(said(first)).toEqual({ untracked: 1, refused: 1, field: 1 });
		expect(
			told(first).filter((one) => one.includes("書けませんでした")),
		).toEqual([]);
		// Counted as the router's turns on them end.
		for (let turn = 0; turn < 3; turn += 1) first.routerDone();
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
		// Tried again (the retry's wait is not kept), refused again: nothing
		// told again; the failure stands on this run's アプリ内通知, once.
		expect(gh.writes.length).toBeGreaterThan(1);
		expect(said(run)).toEqual({ untracked: 0, refused: 1, field: 0 });
	});

	it("is DevHub's own line: [orchestrator] events does not filter it, and it is said once", () => {
		const run = world({
			items: [] as ItemFacts[],
			blockedByProblem: () => "GitHub refused an Issue's blockedBy",
			events: ["*", "!devhub.*", "!devhub.dependency_sync", "!custom.*"],
		});
		run.later(1_000);
		run.service.githubPolled();
		run.service.githubPolled();
		run.service.githubPolled();
		expect(
			run.to.filter((one) => one.text.includes("refused an Issue's blockedBy")),
		).toHaveLength(1);
		expect(
			run.service.events
				.recent(500)
				.filter((one) => one.event.type === "devhub.dependency_sync")
				.map((one) => one.fate),
		).toEqual(["delivered"]);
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
		/** The turns DevHub interrupted (`interruptTurn`), by agent. */
		const stops: string[] = [];
		const run = world({
			summarize: (prompt) => {
				asked.push(prompt);
				return typeof reply === "string" ? Promise.resolve(reply) : reply();
			},
			activity: () => activity,
			ports: {
				interruptTurn: (agent) => {
					stops.push(agent);
					return Promise.resolve();
				},
			},
		});
		const task = run.service.newTask({ title: "A" });
		run.service.bindTask(task.id, [WORKER], "primary");
		if (options.mode !== undefined) run.service.setMode(options.mode);
		run.status(WORKER, options.status ?? "working");
		const told = () =>
			run.to.filter(
				(one) => one.agent === WORKER && one.text.includes("待たずに"),
			);
		const look = async () => {
			run.later(WAIT_CHECK_MS);
			run.service.observe();
			await settle();
		};
		/** DevHub's own 困りごと about this member waiting again. */
		const again = () =>
			run.service
				.troubles()
				.filter(troubleOpen)
				.filter((one) => one.title.includes("の待ち方"));
		return {
			again,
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

	it("a turn that only waits on background work: its turn interrupted, its background work left running, then told (the task's instruction) to stop waiting; one outstanding; waiting the same way again is DevHub's 困りごと, not a second interrupt", async () => {
		const w = watched("BACKGROUND");
		w.run.service.observe();
		await w.look();
		await settle();
		expect(w.asked).toHaveLength(1);
		// Acts first: its turn interrupted; nothing of its background work stopped.
		expect(w.stops).toEqual([WORKER]);
		expect(w.told()).toHaveLength(1);
		const text = w.told()[0]!.text;
		expect(text).toContain("番を中断しました");
		expect(text).toContain("バックグラウンドの作業は止めていません");
		expect(text).toContain("escalation new");
		// A wait that is needed is a 困りごと: the one line every notice ends with.
		expect(text).toContain(injected("trouble_line", { WHAT: "通知" }));
		expect(text).not.toContain("禁止");
		// The verdict is on the task, as task show and the popover say it.
		expect(
			w.run.service.taskWire(w.run.service.task(w.task.id)!).waitVerdict,
		).toMatchObject({
			verdict: "background",
			agentId: WORKER,
			interrupted: true,
		});
		expect(w.run.logs.some((line) => line.includes("wait check"))).toBe(true);
		// Nothing again until it took a turn on it and its transcript moved.
		await w.look();
		expect(w.told()).toHaveLength(1);
		expect(w.again()).toEqual([]);
		// It waits the same way again: not interrupted twice, not told
		// twice; DevHub files a 困りごと with how it waits, why that looks
		// wrong, and the evidence, for the leader and the master to check.
		w.change("[assistant] まだ待つ");
		await w.look();
		await settle();
		expect(w.told()).toHaveLength(1);
		expect(w.stops).toEqual([WORKER]);
		const [report] = w.again();
		expect(report).toMatchObject({ origin: "devhub", blocking: false });
		expect(report!.markdown).toContain("間違った待ち方だと思います");
		expect(report!.markdown).toContain("まだ待つ");
		// Once: still waiting, nothing more is filed.
		w.change("[assistant] さらに待つ");
		await w.look();
		await settle();
		expect(w.again()).toHaveLength(1);
	});

	it("a member told, then found working, is told afresh the next time it waits: no 困りごと", async () => {
		let verdict = "BACKGROUND";
		const w = watched(() => Promise.resolve(verdict));
		w.run.service.observe();
		await w.look();
		await settle();
		expect(w.told()).toHaveLength(1);
		verdict = "PROGRESS";
		w.change("[tool Edit] src/a.ts");
		await w.look();
		await settle();
		verdict = "BACKGROUND";
		w.change("[assistant] 待つ (2)");
		await w.look();
		await settle();
		expect(w.told()).toHaveLength(2);
		expect(w.again()).toEqual([]);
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
			ports: { interruptTurn: () => Promise.resolve() },
		});
		run.status(WORKER, "working");
		const told = () =>
			run.to.filter(
				(one) => one.agent === WORKER && one.text.includes("待たずに"),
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
		// Its transcript moved and it waits the same way: the telling is
		// remembered across the restart, so this is the second time —
		// DevHub's 困りごと, not a second telling.
		activity = "[assistant] まだ待つ";
		await look();
		expect(told()).toEqual([]);
		expect(
			run.service
				.troubles()
				.filter(troubleOpen)
				.filter((one) => one.title.includes("の待ち方")),
		).toHaveLength(1);
	});

	it("a member in a blocking sleep or poll: its turn interrupted, then told", async () => {
		const w = watched("FOREGROUND");
		w.run.service.observe();
		await w.look();
		await settle();
		expect(w.stops).toEqual([WORKER]);
		expect(w.told()).toHaveLength(1);
		expect(w.told()[0]!.text).toContain("sleep やポーリング");
		// The verdict is DevHub's own classification: logged, not said.
		expect(w.told()[0]!.text).not.toContain("FOREGROUND");
		expect(w.run.logs.join("\n")).toContain("FOREGROUND");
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

	// statiolake/devhub#261: background work left behind an ended turn is
	// the watch's alone. No `no_progress` meanwhile; the watch reaches it
	// one interval on, stops what runs (no turn to interrupt) and tells.
	it("an ended turn that left background work: no no_progress, judged at the watch's interval, told (no turn to interrupt, its work left running)", async () => {
		const w = watched("BACKGROUND", { status: "background" });
		const nagged = () =>
			w.run.to.filter(
				(one) => one.agent === WORKER && one.text.includes("止まっています"),
			);
		w.run.service.observe();
		await settle();
		expect(nagged()).toEqual([]);
		expect(w.asked).toEqual([]);
		// Short of the interval: still nothing asked, nothing said.
		w.run.later(WAIT_CHECK_MS - 60_000);
		w.run.service.observe();
		await settle();
		expect(nagged()).toEqual([]);
		expect(w.asked).toEqual([]);
		w.run.later(60_000);
		w.run.service.observe();
		await settle();
		await settle();
		expect(w.asked).toHaveLength(1);
		expect(w.stops).toEqual([]);
		expect(w.told()).toHaveLength(1);
		expect(w.told()[0]!.text).toContain("番を終えたあと");
		expect(nagged()).toEqual([]);
	});

	it("an ended turn whose background work the judge finds progressing is left alone, and still not told no_progress", async () => {
		const w = watched("PROGRESS", { status: "background" });
		w.run.service.observe();
		await w.look();
		await settle();
		expect(w.asked).toHaveLength(1);
		expect(w.stops).toEqual([]);
		expect(
			w.run.to.filter(
				(one) => one.agent === WORKER && one.text.includes("止まっています"),
			),
		).toEqual([]);
		// Its background work over, it is idle with nothing running: the nag's.
		w.run.status(WORKER, "idle");
		await settle();
		expect(
			w.run.to.filter(
				(one) => one.agent === WORKER && one.text.includes("止まっています"),
			),
		).toHaveLength(1);
	});

	it("never judges an idle member with nothing running: that is the nag's", async () => {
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

	it("an escalation of its task (a draft, while its member runs) does not exempt a waiting turn", async () => {
		const w = watched("FOREGROUND");
		w.run.raiseDraft({
			origin: "member",
			kind: "question",
			taskId: w.task.id,
			title: "トークンが要る",
			markdown: BODY,
			agentId: WORKER,
		});
		w.run.service.observe();
		await w.look();
		await settle();
		expect(w.asked).toHaveLength(1);
		expect(w.stops).toEqual([WORKER]);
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

	it("a check that fails (its quick_text session failed) is a trouble beside the task with the session's words — the member goes on — and nobody is interrupted (#186)", async () => {
		const w = watched(() =>
			Promise.reject(
				new Error(
					"the quick_text session quick-1 failed: its session broke (refused): Reading additional input from stdin...",
				),
			),
		);
		w.run.service.observe();
		await w.look();
		await settle();
		expect(w.stops).toEqual([]);
		expect(w.told()).toEqual([]);
		const [trouble] = w.run.service.troubles().filter(troubleOpen);
		expect(trouble).toMatchObject({ origin: "devhub", blocking: false });
		expect(trouble!.title).toContain("の長いターンを確かめられなかった");
		expect(JSON.stringify(trouble)).toContain(
			"Reading additional input from stdin",
		);
		expect(JSON.stringify(trouble)).toContain("the quick_text session quick-1");
		expect(w.run.logs.join("\n")).toContain("wait check");
	});

	it("a failed check's report offers 「再試行」, which runs the check again at once on the turn as it is — the same transcript included; the turn over, nothing is asked", async () => {
		let fail = true;
		const w = watched(() =>
			fail
				? Promise.reject(new Error("the quick_text session quick-1 failed"))
				: Promise.resolve("FOREGROUND"),
		);
		w.run.service.observe();
		await w.look();
		await settle();
		const [trouble] = w.run.service.troubles().filter(troubleOpen);
		// Beside the task: the task itself is not held by it.
		expect(trouble).toMatchObject({ blocking: false });
		expect(w.asked).toHaveLength(1);
		fail = false;
		w.run.service.handleTrouble(trouble!.id, "retry");
		// Not an interval later: the next pass looks again.
		w.run.later(1_000);
		await settle();
		await settle();
		expect(w.asked).toHaveLength(2);
		expect(w.stops).toEqual([WORKER]);
		expect(w.run.logs.join("\n")).toContain("wait_check of agent=");
		// The turn over meanwhile: 再試行 has nothing to look at.
		const over = watched(() =>
			Promise.reject(new Error("the quick_text session quick-2 failed")),
		);
		over.run.service.observe();
		await over.look();
		await settle();
		const [failed] = over.run.service.troubles().filter(troubleOpen);
		over.run.status(WORKER, "idle");
		over.run.service.handleTrouble(failed!.id, "retry");
		over.run.later(1_000);
		await settle();
		expect(over.asked).toHaveLength(1);
		expect(troubleOpen(over.run.service.trouble(failed!.id)!)).toBe(false);
	});

	it("looks at nobody while the mode is off", async () => {
		const w = watched("BACKGROUND", { mode: "off" });
		w.run.service.observe();
		await w.look();
		expect(w.asked).toEqual([]);
		expect(w.told()).toEqual([]);
	});
});

describe("a managed agent's permission prompt (docs/orchestrator.md, 「Escalations」)", () => {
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
	const setup = () => {
		const run = world();
		const task = run.service.newTask({ title: "ビルドを掃除" });
		run.service.bindTask(task.id, [WORKER], "primary");
		run.status(WORKER, "working");
		const ask = (value: PermissionAsk | undefined, status = "waiting") => {
			const agent = run.agents.find((one) => one.id === WORKER) as {
				permission?: unknown;
			};
			if (value === undefined) delete agent.permission;
			else agent.permission = value;
			run.status(WORKER, status);
		};
		// What the board shows of it: DevHub's open escalation on the prompt.
		const raised = () =>
			run.service
				.board()
				.filter(
					(one) =>
						one.state === "open" &&
						one.subject?.startsWith("permission ") === true,
				);
		return { run, task, ask, raised };
	};

	it("is one escalation on the board per prompt (DevHub's, observed), with the CLI's choices; the loop skips the task meanwhile", async () => {
		const { run, task, ask, raised } = setup();
		ask(ASK);
		run.later(61_000);
		await settle();
		run.service.observe();
		expect(raised()).toHaveLength(1);
		expect(raised()[0]).toMatchObject({
			origin: "devhub",
			taskId: task.id,
			agentId: WORKER,
			kind: "question",
			subject: `permission agent=${WORKER} request=r1`,
			question: { options: ["Allow once", "Always allow", "Deny"] },
			recommendation: { option: "Deny" },
		});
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
		).rejects.toThrow(/答えるのはマスターだけです/u);
		expect(() => run.service.withdraw(raised()[0]!.id, undefined)).toThrow(
			/は DevHub が見たことから上げたもの/u,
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

	it("the person's answer goes to a leader turn about the task, never into the CLI: answered, the prompt left to the leader (agent answer)", async () => {
		const { run, task, ask, raised } = setup();
		ask(ASK);
		const id = raised()[0]!.id;
		await run.service.answer(id, "Always allow", "Always allow");
		expect(raised()).toEqual([]);
		expect(run.service.board().find((one) => one.id === id)).toMatchObject({
			state: "answered",
			answer: { option: "Always allow" },
		});
		expect(run.service.task(task.id)?.escalationAnswers).toMatchObject([
			{ escalation: id },
		]);
		// Given to a leader turn about the task, as every answer is.
		expect(run.of("person.answered")).toHaveLength(1);
	});

	it("the next prompt, answered in words: the words go to the leader the same way, and the slot is the new prompt's", async () => {
		const { run, task, ask, raised } = setup();
		ask(ASK);
		await run.service.answer(raised()[0]!.id, "Allow once", "Allow once");
		// The leader answers the CLI in its turn on the answer (agent
		// answer), and the CLI asks the next: not raised while the answer
		// is carried (the task is active), raised once the turn ends.
		ask({ ...ASK, request: "r2" });
		run.service.observe();
		expect(raised()).toEqual([]);
		run.routerDone();
		run.service.observe();
		expect(raised()).toHaveLength(1);
		const id = raised()[0]!.id;
		await run.service.answer(id, "build は消さないで");
		expect(raised()).toEqual([]);
		expect(
			run.service
				.task(task.id)
				?.escalationAnswers?.map((one) => one.escalation),
		).toContain(id);
	});

	it("is withdrawn when its agent is gone: the prompt it stood for reads gone with it (principle 1, level)", async () => {
		const { run, ask, raised } = setup();
		ask(ASK);
		const id = raised()[0]!.id;
		run.agents.splice(
			run.agents.findIndex((one) => one.id === WORKER),
			1,
		);
		run.service.observe();
		expect(raised()).toEqual([]);
		expect(run.service.escalation(id)?.withdrawn?.note).toBe(
			CONDITION_GONE_NOTE,
		);
	});

	it("is withdrawn once its prompt reads gone: answered in the conversation, the member running on or stopped", async () => {
		const { run, ask, raised } = setup();
		ask(ASK);
		const id = raised()[0]!.id;
		// Answered in the conversation: the prompt is gone, the agent works on.
		ask(undefined, "working");
		run.service.observe();
		expect(raised()).toEqual([]);
		expect(run.service.board().find((one) => one.id === id)?.state).toBe(
			"withdrawn",
		);
		// The turn interrupted while a later prompt waited: the prompt is
		// gone, and what stood for it with it.
		ask({ ...ASK, request: "r3" });
		run.service.observe();
		expect(raised()).toHaveLength(1);
		const later = raised()[0]!.id;
		ask(undefined, "idle");
		run.service.observe();
		expect(raised()).toEqual([]);
		expect(run.service.escalation(later)?.withdrawn?.note).toBe(
			CONDITION_GONE_NOTE,
		);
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
				.board()
				.filter((one) => one.subject?.startsWith("permission ") === true),
		).toEqual([]);
	});

	it("takes the task's slot before the leader's report: the member stopped on it, the prompt is shown on the task and the report stays a draft; across a restart (not cleared before the sessions are read) neither moves", async () => {
		const { run, task, ask, raised } = setup();
		const report = run.raiseDraft({
			origin: "leader",
			kind: "question",
			recommendation: REC,
			taskId: task.id,
			title: "進めてよいか",
			markdown: BODY,
			agentId: WORKER,
		});
		// The member runs: the leader's report is its task's draft.
		run.service.observe();
		expect(escalationState(run.service.escalation(report.id)!)).toBe("draft");
		// The member stops on the prompt: the prompt is raised first, on
		// the task; the report waits for the slot (its raiser stopped).
		ask(ASK);
		run.service.observe();
		expect(raised().map((one) => one.taskId)).toEqual([task.id]);
		const prompt = raised()[0]!.id;
		expect(escalationState(run.service.escalation(report.id)!)).toBe("draft");
		const next = run.service.nextEscalationId();
		// Read back by a restart: the agent outlived DevHub, but its prompt
		// does not show before the open agents' sessions are read. The
		// prompt's escalation stands meanwhile, and once the prompt shows
		// nothing is raised again (it stands for its condition).
		let read = false;
		const again = world({
			store: readBack(run),
			start: run.clock.now,
			worker: { status: "waiting" },
			sessionsRead: () => read,
		});
		again.service.observe();
		const shownOn = (service: typeof run.service) =>
			service
				.board()
				.filter((one) => one.taskId === task.id && one.state === "open")
				.map((one) => one.id);
		expect(shownOn(again.service)).toEqual([prompt]);
		read = true;
		const worker = again.agents.find((one) => one.id === WORKER) as {
			permission?: PermissionAsk;
		};
		worker.permission = ASK;
		again.service.observe();
		expect(shownOn(again.service)).toEqual([prompt]);
		expect(again.service.nextEscalationId()).toBe(next);
		expect(escalationState(again.service.escalation(report.id)!)).toBe("draft");
		// Read, and the prompt gone with the member stopped: what stood for
		// it goes (principle 1), and the slot is free for the report.
		delete worker.permission;
		again.service.observe();
		expect(again.service.escalation(prompt)?.withdrawn?.note).toBe(
			CONDITION_GONE_NOTE,
		);
		expect(shownOn(again.service)).not.toContain(prompt);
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
			readonly discard?: true;
		}) => Promise<readonly string[]>,
		/** What is left in its worktrees, read again (`readLeftovers`); absent: never read. */
		read?: () => readonly string[],
	) => {
		const finished: {
			id: number;
			agentIds: readonly string[];
			discard?: true;
		}[] = [];
		const run = world({
			items: [card(state)],
			finishTaskWork: async (task) => {
				finished.push({
					id: task.id,
					agentIds: [...task.agentIds],
					...(task.discard === true ? { discard: true as const } : {}),
				});
				return finish === undefined
					? ["エージェントを止めた", "worktree を削除した"]
					: finish(task);
			},
			...(read === undefined
				? {}
				: { readLeftovers: () => Promise.resolve(read()) }),
		});
		const task = run.service.newTask({ title: "移行", issue: URL });
		run.service.bindTask(task.id, [WORKER], "primary");
		run.service.observe();
		/** The member's `task done`: its `done` escalation. */
		const report = async () =>
			run.service.escalation(
				(
					await run.inTurn(() =>
						run.service.finishTask(task.id, {
							markdown: REVIEW_BODY,
							agentId: WORKER,
						}),
					)
				).escalation!.id,
			)!;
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

	it("the master's 「完了」 ends the task with the answer: DevHub restarting while its cleanup runs, the first pass after it closes the task — level, nothing lost (statiolake/project-items#206)", async () => {
		const { run, task, report } = setup(
			"open",
			() => new Promise(() => undefined),
		);
		const asked = await report();
		await run.service.answer(asked.id, "完了", "完了");
		await tick();
		// Its cleanup never ends in this run: the task is ended, written so.
		expect(run.service.task(task.id)?.cleanupHold).toMatchObject({
			what: "完了",
			why: "マスターの「完了」",
			leftovers: [],
		});
		// Nothing goes to its member meanwhile: its work is over.
		const before = run.to.length;
		run.later(61_000);
		await tick();
		expect(run.to.slice(before).filter((one) => one.agent === WORKER)).toEqual(
			[],
		);
		const finished: number[] = [];
		const again = world({
			store: TaskStore.inMemory(
				tasksFromJson(JSON.parse(JSON.stringify(run.store.file))),
			),
			items: [card("open")],
			finishTaskWork: async (one) => {
				finished.push(one.id);
				return ["worktree を削除した"];
			},
			start: run.clock.now,
		});
		again.later(1_000);
		await tick();
		expect(finished).toEqual([task.id]);
		expect(again.service.task(task.id)).toBeUndefined();
		expect(again.service.taskFinished(task.id)).toBe(true);
	});

	it("a close whose cleanup failed waits for its 「再試行」, and DevHub restarting meanwhile (the notice gone with it), the first pass after it runs the close again (#206)", async () => {
		let fails = true;
		const { run, task, report } = setup("open", async () => {
			if (fails) throw new Error("git worktree remove が失敗した");
			return ["worktree を削除した"];
		});
		await run.service.answer((await report()).id, "完了", "完了");
		await tick();
		expect(
			run.notices.has(`orchestrator:step:task-cleanup:%${String(task.id)}`),
		).toBe(true);
		run.later(61_000);
		await tick();
		expect(run.service.task(task.id)?.cleanupHold?.what).toBe("完了");
		fails = false;
		const finished: number[] = [];
		const again = world({
			store: TaskStore.inMemory(
				tasksFromJson(JSON.parse(JSON.stringify(run.store.file))),
			),
			items: [card("open")],
			finishTaskWork: async (one) => {
				finished.push(one.id);
				return ["worktree を削除した"];
			},
			start: run.clock.now,
		});
		again.later(1_000);
		await tick();
		expect(finished).toEqual([task.id]);
		expect(again.service.task(task.id)).toBeUndefined();
	});

	it("a cleanup step that fails stops the cleanup loudly, saying it: nothing closed, DevHub's own failure on the アプリ内通知, not retried every pass; 「再試行」 runs it again", async () => {
		let fails = true;
		const { run, task, report, finished } = setup("closed", async () => {
			if (fails)
				throw new Error(
					"/w/x を閉じられなかった: git worktree remove が失敗した (a.ts: Permission denied)",
				);
			return ["worktree を削除した"];
		});
		const asked = await report();
		const before = run.to.length;
		await run.service.answer(asked.id, "完了", "完了");
		await tick();
		expect(run.service.task(task.id)?.done).toBeUndefined();
		// DevHub's own failure: no escalation, no trouble, nothing to its
		// member (the task is being closed: the loop leaves it alone).
		const key = `orchestrator:step:task-cleanup:%${String(task.id)}`;
		const failure = run.notices.get(key);
		expect(failure?.summary).toContain("後片付けが止まりました");
		expect(failure?.detail).toContain(
			"git worktree remove が失敗した (a.ts: Permission denied)",
		);
		expect(failure?.retry).toBeDefined();
		expect(
			run.service.escalations().filter((one) => one.origin === "devhub"),
		).toEqual([]);
		expect(run.service.troubles()).toEqual([]);
		const toMember = () =>
			run.to.slice(before).filter((one) => one.agent === WORKER);
		expect(toMember()).toEqual([]);
		expect(finished).toHaveLength(1);
		run.later(61_000);
		run.service.observe();
		await tick();
		// Not retried by the pass.
		expect(finished).toHaveLength(1);
		expect(run.service.task(task.id)).toBeDefined();
		expect(run.notices.has(key)).toBe(true);
		expect(toMember()).toEqual([]);
		// 「再試行」: run again now; it works, the task closes, the notice goes.
		fails = false;
		failure!.retry!();
		await tick();
		await tick();
		expect(finished).toHaveLength(2);
		expect(run.service.task(task.id)).toBeUndefined();
		expect(run.notices.has(key)).toBe(false);
	});

	it("work left in a worktree holds the close for the leader, never the person: nothing discarded, the task 待機 (後片付け待ち), the notice cleanup_leftovers lists what is left; task cleanup --discard closes it", async () => {
		const leftovers = ["/w/x: ?? notes/investigation.md", "/w/x:  M src/a.ts"];
		const { run, task, report, finished } = setup("open", async (one) => {
			if (one.discard !== true) throw new LeftoverWork(leftovers);
			return ["残っていた作業を捨てる", "worktree を削除した"];
		});
		const asked = await report();
		const before = run.to.length;
		await run.service.answer(asked.id, "完了", "完了");
		await tick();
		// Held: open, its close decided and kept, nothing discarded.
		expect(run.service.task(task.id)).toMatchObject({
			cleanupHold: { what: "完了", why: "マスターの「完了」", leftovers },
		});
		expect(finished).toEqual([{ id: task.id, agentIds: [WORKER] }]);
		// Nothing goes to the person: no escalation open. The board marks
		// it held, whatever its state (the leader's notice turn: 確認中).
		expect(
			run.service.escalations().filter((one) => isPending(one) || isDraft(one)),
		).toEqual([]);
		const wire = run.service.wire();
		expect(
			[...wire.inProgress, ...wire.answer, ...wire.waiting].find(
				(one) => one.id === task.id,
			)?.cleanupHold,
		).toMatchObject({ what: "完了", leftovers });
		// The leader's notice: what is left, and how to settle it.
		for (let pass = 0; pass < 3; pass += 1) {
			run.later(60_000);
			run.service.observe();
			await tick();
		}
		const told = run.sent.filter(
			(text) =>
				text.includes(`[task.notice] %${String(task.id)}`) &&
				text.includes("cleanup_leftovers"),
		);
		expect(told).toHaveLength(1);
		expect(told[0]).toContain("?? notes/investigation.md");
		expect(told[0]).toContain(`task cleanup ${String(task.id)} --discard`);
		// Never retried by the pass, nor anything to its member.
		expect(finished).toHaveLength(1);
		expect(run.to.slice(before).filter((one) => one.agent === WORKER)).toEqual(
			[],
		);
		// The leader acts in its turn on the notice. Without --discard, work
		// still left: held again, said.
		await expect(run.service.cleanupTask(task.id, false)).rejects.toThrow(
			/worktree に作業が残っている.*notes\/investigation\.md/u,
		);
		expect(run.service.task(task.id)?.cleanupHold?.what).toBe("完了");
		// --discard: closed, what was left discarded.
		await expect(run.service.cleanupTask(task.id, true)).resolves.toBe("完了");
		expect(finished.at(-1)).toEqual({
			id: task.id,
			agentIds: [WORKER],
			discard: true,
		});
		expect(run.service.task(task.id)).toBeUndefined();
		expect(run.service.taskFinished(task.id)).toBe(true);
		// Its turn over with the condition gone: nothing climbs to the master.
		run.routerDone();
		await tick();
		expect(run.service.troubles().filter((one) => troubleOpen(one))).toEqual(
			[],
		);
	});

	it("a held cleanup stays the leader's while it acts: its member committing, or its question to the person, holds the notice (observed, not told); work committed, task cleanup closes it without discarding", async () => {
		let left = true;
		const { run, task, report, finished } = setup("closed", async () => {
			if (left) throw new LeftoverWork(["/w/x: ?? REPORT.md"]);
			return ["worktree を削除した"];
		});
		run.service.assign(ORCH);
		await run.service.answer((await report()).id, "完了", "完了");
		await tick();
		expect(run.service.task(task.id)?.cleanupHold).toMatchObject({
			what: "完了",
		});
		run.service.observe();
		const kinds = () => noticesOf(run, task.id).map((one) => one.kind);
		expect(kinds()).toContain("cleanup_leftovers");
		const told = () =>
			run.sent.filter(
				(text) =>
					text.includes(`[task.notice] %${String(task.id)}`) &&
					text.includes("cleanup_leftovers"),
			).length;
		// Its member at work (committing at the leader's word): the condition
		// stands, observed, and is not told; task cleanup waits for it.
		run.status(WORKER, "working");
		const whileWorking = told();
		run.later(61_000);
		run.routerDone();
		expect(kinds()).toContain("cleanup_leftovers");
		expect(told()).toBe(whileWorking);
		await expect(run.service.cleanupTask(task.id, false)).rejects.toThrow(
			/動いているものがある/u,
		);
		// The leader asks the person while the member works: the notice
		// waits for that answer, its draft shown once the member stops.
		const asked = run.raiseDraft({
			origin: "leader",
			kind: "question",
			// Its own buttons (escalation new --option).
			options: ["すすめてよい", "直してほしい"],
			recommendation: { ...REC, option: "すすめてよい" },
			taskId: task.id,
			agentId: WORKER,
			title: "未 push の REPORT.md を捨ててよいか",
			markdown: BODY,
		});
		run.status(WORKER, "idle");
		run.service.observe();
		run.routerDone();
		const whileAsked = told();
		expect(escalationState(run.service.escalation(asked.id)!)).toBe("open");
		run.later(61_000);
		run.routerDone();
		expect(kinds()).toContain("cleanup_leftovers");
		expect(told()).toBe(whileAsked);
		await run.service.answer(asked.id, "残して", "直してほしい");
		// The leader's turn on the answer over: nobody at work, nothing open.
		// Told to the leader already, it goes up the ladder: the master's
		// trouble, now and not before.
		const raised = () =>
			run.logs.some((line) =>
				/cleanup_leftovers not settled by the member nor the leader/u.test(
					line,
				),
			);
		expect(raised()).toBe(false);
		run.routerDone();
		expect(raised()).toBe(true);
		// Committed and pushed: task cleanup closes it, nothing discarded.
		left = false;
		await expect(run.service.cleanupTask(task.id, false)).resolves.toBe("完了");
		expect(finished.at(-1)).toEqual({ id: task.id, agentIds: [WORKER] });
		expect(run.service.task(task.id)).toBeUndefined();
	});

	it("a held cleanup's report is DevHub's, for the hold (#206): 閉じる only closes it and the next pass raises it again while work is left; 再試行 runs the cleanup again, discarding nothing; the work pushed, the worktrees read again withdraw it (over) and the next pass closes the task", async () => {
		let left: readonly string[] = ["/w/x: ?? REPORT.md"];
		const { run, task, report, finished } = setup(
			"closed",
			async (one) => {
				if (left.length > 0 && one.discard !== true)
					throw new LeftoverWork(left);
				return ["worktree を削除した"];
			},
			() => left,
		);
		run.service.assign(ORCH);
		await run.service.answer((await report()).id, "完了", "完了");
		await tick();
		expect(run.service.task(task.id)?.cleanupHold?.leftovers).toEqual(left);
		const open = () =>
			run.service
				.troubles()
				.filter((one) => one.taskId === task.id && troubleOpen(one));
		/** Passes, each with the leader's turn over, until a report stands (or `n` passes). */
		const passes = async (n: number) => {
			for (let pass = 0; pass < n && open().length === 0; pass += 1) {
				run.service.observe();
				run.routerDone();
				await tick();
			}
		};
		// The leader is told first; nobody settles it: the master's rung.
		await passes(6);
		const first = open();
		expect(first).toHaveLength(1);
		expect(first[0]).toMatchObject({
			origin: "devhub",
			blocking: true,
			condition: {
				subject: `task ${String(task.id)}`,
				kind: "cleanup_leftovers",
			},
		});
		expect(first[0]!.ladder).toBeUndefined();
		// Its words say what each button does, and the one command that
		// discards.
		expect(first[0]!.markdown).toContain(
			`devhub --tell task cleanup ${String(task.id)} --discard`,
		);
		expect(first[0]!.markdown).toContain("「閉じる」: この報告を閉じるだけ");
		// 閉じる: closed, nothing run, nothing discarded — and, work still
		// left, the next pass raises it again: the task is never left with
		// nothing standing.
		const ran = finished.length;
		run.service.handleTrouble(first[0]!.id, "close");
		expect(open()).toEqual([]);
		await passes(3);
		const again = open();
		expect(again).toHaveLength(1);
		expect(again[0]!.id).not.toBe(first[0]!.id);
		expect(again[0]!.condition).toEqual(first[0]!.condition);
		expect(finished).toHaveLength(ran);
		// Not raised a third time while it stands: one per condition.
		for (let pass = 0; pass < 3; pass += 1) {
			run.later(61_000);
			run.service.observe();
			run.routerDone();
			await tick();
		}
		expect(open().map((one) => one.id)).toEqual([again[0]!.id]);
		// 再試行: the cleanup run again now, discarding nothing; work still
		// left, held again, and reported again.
		run.service.handleTrouble(again[0]!.id, "retry");
		await tick();
		expect(finished.at(-1)).toEqual({ id: task.id, agentIds: [WORKER] });
		expect(run.service.task(task.id)?.cleanupHold?.leftovers).toEqual(left);
		await passes(3);
		const third = open();
		expect(third).toHaveLength(1);
		expect(third[0]!.id).not.toBe(again[0]!.id);
		// The work committed and pushed (by anyone): once the worktrees are
		// read again, the hold holds nothing — the report withdrawn as
		// `over`, on its task (not moved to one of its own), and the task
		// closed as decided, nothing discarded.
		left = [];
		const before = run.service.tasks().length;
		run.later(31_000);
		run.service.observe();
		await tick();
		run.service.observe();
		await tick();
		expect(run.service.trouble(third[0]!.id)).toMatchObject({
			taskId: task.id,
			blocking: true,
			handled: { how: "over" },
		});
		expect(run.service.task(task.id)).toBeUndefined();
		expect(run.service.taskFinished(task.id)).toBe(true);
		expect(finished.at(-1)).toEqual({ id: task.id, agentIds: [WORKER] });
		expect(run.service.tasks().length).toBe(before - 1);
		expect(run.service.troubles().filter((one) => troubleOpen(one))).toEqual(
			[],
		);
	});

	it("against real git: an untracked file and an unpushed commit hold the close, listed; task cleanup refuses while they are left, the hold read again; --discard removes the worktree, its branch and commits kept, and closes the task", async () => {
		const git: GitCommand = {
			runtime: localRuntime(),
			git: "git",
			addedEnvironment: {
				GIT_CONFIG_GLOBAL: "/dev/null",
				GIT_CONFIG_SYSTEM: "/dev/null",
				GIT_AUTHOR_NAME: "DevHub Test",
				GIT_AUTHOR_EMAIL: "test@example.com",
				GIT_COMMITTER_NAME: "DevHub Test",
				GIT_COMMITTER_EMAIL: "test@example.com",
			},
		};
		const parent = await realpath(
			await mkdtemp(join(tmpdir(), "devhub-cleanup-")),
		);
		try {
			const remote = join(parent, "remote.git");
			const repository = join(parent, "app");
			const worktree = join(parent, "app_fix");
			await runGit(git, ["init", "--bare", "-b", "main", remote]);
			await runGit(git, ["init", "-b", "main", repository]);
			writeFileSync(join(repository, "README.md"), "app\n");
			await runGit(git, ["add", "."], { cwd: repository });
			await runGit(git, ["commit", "-m", "first"], { cwd: repository });
			await runGit(git, ["remote", "add", "origin", remote], {
				cwd: repository,
			});
			await runGit(git, ["push", "-u", "origin", "main"], {
				cwd: repository,
			});
			await runGit(git, ["worktree", "add", "-b", "fix", worktree], {
				cwd: repository,
			});
			writeFileSync(join(worktree, "fix.ts"), "export {};\n");
			await runGit(git, ["add", "."], { cwd: worktree });
			await runGit(git, ["commit", "-m", "the fix"], { cwd: worktree });
			await runGit(git, ["push", "-u", "origin", "fix"], { cwd: worktree });
			// Left behind: a commit not pushed, and an investigation's notes.
			writeFileSync(join(worktree, "later.ts"), "export {};\n");
			await runGit(git, ["add", "."], { cwd: worktree });
			await runGit(git, ["commit", "-m", "not pushed"], { cwd: worktree });
			const unpushed = (
				await runGit(git, ["rev-parse", "HEAD"], { cwd: worktree })
			).trim();
			writeFileSync(join(worktree, "investigation.md"), "notes\n");
			// The app's cleanup, its git half: the worktrees read now, then
			// each removed as the close removes it (`worktreeRemoval`).
			const { run, task, report } = setup("open", async (one) => {
				const read = await checkTaskWorktrees(
					[{ root: worktree, git }],
					one.discard === true,
				);
				for (const [root, left] of read)
					await disposeWorktreeFolder(
						git,
						repository,
						root,
						worktreeRemoval(left.dirty) === "remove-anyway",
					);
				return ["worktree を削除した"];
			});
			await run.service.answer((await report()).id, "完了", "完了");
			const hold = () => run.service.task(task.id)?.cleanupHold?.leftovers;
			// The cleanup reads git: real processes, not a tick. Decided at
			// once (nothing left yet), held once git is read.
			for (let wait = 0; wait < 500 && (hold()?.length ?? 0) === 0; wait += 1)
				await new Promise((resolve) => setTimeout(resolve, 10));
			expect(hold()).toEqual([
				`${worktree}: ?? investigation.md`,
				`${worktree}: push していないコミット 1 件 (ブランチ fix。worktree を消してもブランチとコミットは残る)`,
			]);
			expect(run.service.troubles().filter((one) => troubleOpen(one))).toEqual(
				[],
			);
			// More left since: refused, nothing removed, the hold read again.
			writeFileSync(join(worktree, "scratch.log"), "x\n");
			run.routerDone();
			await expect(run.service.cleanupTask(task.id, false)).rejects.toThrow(
				/scratch\.log/u,
			);
			expect(hold()).toContain(`${worktree}: ?? scratch.log`);
			expect(existsSync(worktree)).toBe(true);
			// --discard: the worktree gone, the branch and its commit kept.
			await expect(run.service.cleanupTask(task.id, true)).resolves.toBe(
				"完了",
			);
			expect(existsSync(worktree)).toBe(false);
			expect(
				(
					await runGit(git, ["rev-parse", "refs/heads/fix"], {
						cwd: repository,
					})
				).trim(),
			).toBe(unpushed);
			expect(run.service.task(task.id)).toBeUndefined();
			expect(run.service.taskFinished(task.id)).toBe(true);
		} finally {
			rmSync(parent, { recursive: true, force: true });
		}
	});

	it("task cleanup is refused on a task whose cleanup holds nothing", async () => {
		const { run, task } = setup("open");
		await expect(run.service.cleanupTask(task.id, true)).rejects.toThrow(
			/後片付けは止まっていない/u,
		);
		expect(run.service.task(task.id)).toBeDefined();
	});

	it("「再試行」 on a failed cleanup runs that close again: a second failure leaves the one notice standing, a clean worktree closes it", async () => {
		let left = 2;
		const { run, task, report, finished } = setup("closed", async () => {
			if (left > 0) {
				left -= 1;
				throw new Error(
					"/w/x を閉じられなかった: git worktree remove が失敗した (a.ts: Permission denied)",
				);
			}
			return ["worktree を削除した"];
		});
		const asked = await report();
		const before = run.to.length;
		await run.service.answer(asked.id, "完了", "完了");
		await tick();
		const key = `orchestrator:step:task-cleanup:%${String(task.id)}`;
		expect(run.notices.has(key)).toBe(true);
		// 「再試行」 while it still fails: run again (the person's 完了, not
		// lost), and it fails again — the same notice, standing.
		run.notices.get(key)!.retry!();
		await tick();
		run.service.observe();
		await tick();
		expect(finished).toHaveLength(2);
		expect(run.service.task(task.id)?.done).toBeUndefined();
		expect([...run.notices.keys()].filter((one) => one === key)).toHaveLength(
			1,
		);
		expect(
			run.service.escalations().filter((one) => one.origin === "devhub"),
		).toEqual([]);
		// Fixed: 「再試行」 closes it, once (the pass's own evaluation of its
		// complete workflow does not run a second cleanup).
		run.notices.get(key)!.retry!();
		await tick();
		run.service.observe();
		await tick();
		expect(finished).toHaveLength(3);
		expect(run.service.task(task.id)).toBeUndefined();
		expect(run.notices.has(key)).toBe(false);
		expect(run.to.slice(before).filter((one) => one.agent === WORKER)).toEqual(
			[],
		);
	});

	it("a task being closed is left alone however long its cleanup runs: nothing to its member, and a cleanup that fails is DevHub's own failure, the task still left alone", async () => {
		let fail: (error: Error) => void = () => undefined;
		const { run, task, report } = setup(
			"closed",
			() =>
				new Promise((_done, reject) => {
					fail = reject;
				}),
		);
		const asked = await report();
		const before = run.to.length;
		await run.service.answer(asked.id, "完了", "完了");
		// Passes while the cleanup runs: an idle member on an open task with
		// nothing shown would be told no_progress; this one is being closed.
		for (let pass = 0; pass < 5; pass++) {
			run.later(10 * 60_000);
			await tick();
		}
		const toMember = () =>
			run.to.slice(before).filter((one) => one.agent === WORKER);
		expect(toMember()).toEqual([]);
		fail(new Error("worktree を消せない: /w/x: Permission denied"));
		await tick();
		const key = `orchestrator:step:task-cleanup:%${String(task.id)}`;
		expect(run.notices.get(key)?.detail).toContain("Permission denied");
		for (let pass = 0; pass < 5; pass++) {
			run.later(10 * 60_000);
			await tick();
		}
		expect(run.notices.has(key)).toBe(true);
		expect(run.service.task(task.id)).toBeDefined();
		expect(toMember()).toEqual([]);
	});

	it("a run of the task queued behind max_running before its cleanup began never starts", async () => {
		let finish: (steps: readonly string[]) => void = () => undefined;
		const run = world({
			maxRunning: 1,
			finishTaskWork: () =>
				new Promise((done) => {
					finish = done;
				}),
		});
		const busy = run.service.newTask({ title: "動いている" });
		run.service.bindTask(busy.id, [OTHER], "primary");
		run.status(OTHER, "working");
		const task = run.service.newTask({ title: "定時", ephemeral: true });
		run.service.bindTask(task.id, [WORKER], "primary");
		run.later(10 * 60_000);
		await tick();
		const queued = run.logs.length;
		const before = run.to.length;
		const closing = run.service.finishTask(task.id, { markdown: "確認した" });
		// The slot frees while the cleanup runs: what was queued for the task
		// is dropped, not started.
		run.status(OTHER, "idle");
		await tick();
		run.later(1_000);
		await tick();
		expect(run.to.slice(before).filter((one) => one.agent === WORKER)).toEqual(
			[],
		);
		finish(["片付けた"]);
		await closing;
		expect(run.service.task(task.id)).toBeUndefined();
		expect(run.logs.slice(queued).join("\n")).not.toMatch(
			new RegExp(`\\[run\\.start\\] %${String(task.id)}: (?!.*dropped)`, "u"),
		);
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

describe('done = "auto": DevHub closes the task by rule where the state says (docs/orchestrator.md, 「Completion」)', () => {
	const PR = "https://github.com/acme/app/pull/9";
	const items = (
		issueState: "open" | "closed",
		prState: "open" | "merged" | undefined,
	): ItemFacts[] => [
		issue({ state: issueState, related: [PR] }),
		...(prState === undefined
			? []
			: [
					{
						item: { repo: "acme/app", number: 9, url: PR },
						kind: "pr" as const,
						state: prState,
						assignedToMe: true,
						projects: [],
					},
				]),
	];
	const work = {
		name: "work",
		work: "active" as const,
		primary_entry_point: true as const,
		entry: { lane: "Todo" },
		when: [{ fact: "issue.state" as const, equals: "open" }],
	};
	const setup = (
		states: NonNullable<OrchestratorConfig["github"]["workflows"]>[string],
	) => {
		const finished: number[] = [];
		const run = world({
			items: items("open", "open"),
			finishTaskWork: async (task) => {
				finished.push(task.id);
				return ["エージェントを止めた"];
			},
			workflows: { "acme/7": [work, ...states] },
		});
		const task = run.service.newTask({ title: "移行", issue: ISSUE_URL });
		run.service.bindTask(task.id, [WORKER], "primary");
		withPulls(run, run.service.task(task.id)!, [PR]);
		run.service.observe();
		const workflow = () =>
			run.service.taskWire(run.service.task(task.id)!).workflow;
		const pass = async (
			issueState: "open" | "closed",
			pr?: "open" | "merged",
		) => {
			run.invariant.items = items(issueState, pr);
			run.service.observe();
			await tick();
		};
		return { run, task, finished, workflow, pass };
	};

	it("closes, with no agent's turn, once its when holds — every card closed (cards.all_closed) — and not before", async () => {
		const { run, task, finished, workflow, pass } = setup([
			{
				name: "完了",
				done: "auto",
				when: [
					{ fact: "issue.state", equals: "closed" },
					{ fact: "cards.all_closed", equals: true },
				],
			},
			{
				name: "閉じたが PR が開いている",
				work: "paused",
				when: [
					{ fact: "issue.state", equals: "closed" },
					{ fact: "cards.all_closed", equals: false },
				],
			},
		]);
		await pass("closed", "open");
		expect(workflow()).toMatchObject({
			status: "matched",
			name: "閉じたが PR が開いている",
		});
		expect(finished).toEqual([]);
		expect(run.service.task(task.id)).toBeDefined();
		const turns = run.to.length;
		await pass("closed", "merged");
		expect(finished).toEqual([task.id]);
		expect(run.service.task(task.id)).toBeUndefined();
		expect(run.service.taskFinished(task.id)).toBe(true);
		// Closed by rule: nobody was asked to do it.
		expect(run.to.slice(turns).filter((one) => one.agent === WORKER)).toEqual(
			[],
		);
	});

	it("closes by the state's own when alone: nothing built in waits for the cards", async () => {
		const { run, task, finished, pass } = setup([
			{
				name: "完了",
				done: "auto",
				when: [{ fact: "issue.state", equals: "closed" }],
			},
		]);
		await pass("closed", "open");
		expect(finished).toEqual([task.id]);
		expect(run.service.task(task.id)).toBeUndefined();
	});

	it("leaves the state unread while a card is not read: nothing closed", async () => {
		const { run, task, finished, workflow, pass } = setup([
			{
				name: "完了",
				done: "auto",
				when: [
					{ fact: "issue.state", equals: "closed" },
					{ fact: "cards.all_closed", equals: true },
				],
			},
		]);
		await pass("closed", undefined);
		expect(workflow()).toMatchObject({ status: "unread" });
		expect(finished).toEqual([]);
		expect(run.service.task(task.id)).toBeDefined();
	});
});

describe("a member's question (docs/orchestrator.md, 「Escalations」)", () => {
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
		const run = world();
		const task = run.service.newTask({ title: "移行" });
		run.service.bindTask(task.id, [WORKER], "primary");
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
		// On the board: DevHub's open escalation on it.
		const board = () =>
			run.service
				.board()
				.filter(
					(one) =>
						one.state === "open" &&
						one.subject?.startsWith("question ") === true,
				);
		return { run, task, ask, lines, board };
	};

	// statiolake/project-items#373: it waited there, shown at work, with
	// nobody at its window.
	it("is declined at once with the escalation to raise instead, where DevHub can decline it: never to the leader, nothing on the board", async () => {
		const declined: { agentId: string; request: string; words: string }[] = [];
		const run = world({
			ports: {
				declineQuestion: async (agentId, request, words) => {
					declined.push({ agentId, request, words });
					delete (
						run.agents.find((one) => one.id === agentId) as {
							question?: unknown;
						}
					).question;
					return true;
				},
			},
		});
		const task = run.service.newTask({ title: "移行" });
		run.service.bindTask(task.id, [WORKER], "primary");
		const agent = run.agents.find((one) => one.id === WORKER) as {
			question?: unknown;
		};
		agent.question = ASK;
		run.status(WORKER, "waiting");
		run.service.observe();
		await new Promise((resolve) => setImmediate(resolve));
		expect(declined).toEqual([
			{
				agentId: WORKER,
				request: "q1",
				words: expect.stringContaining(
					`escalation new --task ${String(task.id)} --title`,
				) as unknown as string,
			},
		]);
		run.later(61_000);
		run.service.observe();
		expect(run.sent.join("\n")).not.toContain("[member.question]");
		expect(
			run.service
				.board()
				.filter((one) => one.subject?.startsWith("question ") === true),
		).toEqual([]);
	});

	it("goes to the leader with its options and how to answer; the loop leaves the task alone", () => {
		const { run, task, ask, lines, board } = setup();
		ask(ASK);
		run.later(61_000);
		expect(lines()).toHaveLength(1);
		expect(lines()[0]).toContain("1. 一括");
		expect(lines()[0]).toContain(`devhub --tell agent answer ${WORKER} q1`);
		// Forwarding it is the charter's (5), not restated in the line.
		expect(lines()[0]).not.toContain("agent forward");
		expect(charterFor("fork", "devhub")).toContain(
			"devhub --tell agent forward <agent> <request>",
		);
		expect(board()).toEqual([]);
		expect(run.to.filter((one) => one.agent === WORKER)).toEqual([]);
		// Never a permission prompt.
		expect(
			run.service
				.board()
				.filter(
					(one) =>
						one.state === "open" &&
						one.subject?.startsWith("permission ") === true,
				),
		).toEqual([]);
		expect(task.id).toBeGreaterThan(0);
	});

	it("is sent to the leader once; that turn ending without an answer, it goes onto the board (the master's rung), never sent again", () => {
		const { run, ask, lines, board } = setup();
		ask(ASK);
		expect(lines()).toHaveLength(1);
		run.status(ORCH, "working");
		run.status(ORCH, "idle");
		expect(lines()).toHaveLength(1);
		expect(board()).toHaveLength(1);
		expect(board()[0]).toMatchObject({
			origin: "devhub",
			kind: "question",
			agentId: WORKER,
			question: { options: ["一括", "段階"] },
		});
		// Why it came to the board is DevHub's routing: logged, not said.
		expect(board()[0]!.question.markdown).not.toContain("答えがなかった");
		expect(board()[0]!.question.markdown).toContain("の質問です");
		expect(run.logs.join("\n")).toContain(
			"the leader's turn did not answer it: forwarded to the board",
		);
		run.status(ORCH, "working");
		run.status(ORCH, "idle");
		run.later(61_000);
		expect(lines()).toHaveLength(1);
		expect(board()).toHaveLength(1);
	});

	it("counts its send to the leader on its task: a restart of DevHub gives no second, it stays on the board", () => {
		const { run, ask, lines } = setup();
		ask(ASK);
		expect(lines()).toHaveLength(1);
		// The leader's turn on it ends: counted, before the restart (one the
		// restart cuts short is not, and goes again).
		run.status(ORCH, "working");
		run.status(ORCH, "idle");
		// DevHub restarts, the member still asking: the rung is the task's.
		const again = world({
			store: run.store,
			worker: { status: "waiting", question: ASK },
		});
		again.later(61_000);
		expect(
			again.to.filter(
				(one) => one.agent === ORCH && one.text.includes("[member.question]"),
			),
		).toEqual([]);
		expect(
			again.service
				.board()
				.filter(
					(one) =>
						one.state === "open" &&
						one.subject?.startsWith("question ") === true,
				),
		).toHaveLength(1);
		// Forwarded once its turn was over, before the restart; the restart
		// forwards nothing again.
		expect(run.logs.join("\n")).toContain("forwarded to the board");
		expect(again.logs.join("\n")).not.toContain("forwarded to the board");
	});

	it("on the board, it stands while the question does: one number, which no pass, restart, age nor re-check changes", () => {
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
		for (const _ of [1, 2, 3]) run.later(10 * 60_000);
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
		const open = () =>
			again.service
				.board()
				.filter(
					(one) =>
						one.state === "open" &&
						one.subject?.startsWith("question ") === true,
				)
				.map((one) => one.id);
		expect(open()).toEqual(ids);
		// It stands for the question, read every pass: hours on and the
		// person's re-check leave it under its number.
		again.later(3 * 60 * 60_000);
		again.later(61_000);
		expect(again.service.recheck().withdrawn).toEqual([]);
		expect(open()).toEqual(ids);
	});

	it("restarted in the leader's turn on it: that turn is not counted, so it goes again, then the board once that turn is over", () => {
		const { run, ask, lines } = setup();
		ask(ASK);
		expect(lines()).toHaveLength(1);
		run.status(ORCH, "working");
		// DevHub restarts while the leader is in its turn on the question:
		// that turn went with the old DevHub before it ended, uncounted.
		const again = world({
			store: run.store,
			worker: { status: "waiting", question: ASK },
		});
		// Said again as it starts (`to` keeps what the start sent).
		const told = () =>
			again.to
				.filter((one) => one.agent === ORCH)
				.map((one) => one.text)
				.filter((one) => one.includes("[member.question]"));
		expect(told()).toHaveLength(1);
		const board = () =>
			again.service
				.board()
				.filter(
					(one) =>
						one.state === "open" &&
						one.subject?.startsWith("question ") === true,
				);
		expect(board()).toEqual([]);
		// Its turn over unanswered: the board, never a second send.
		again.status(ORCH, "working");
		again.status(ORCH, "idle");
		again.later(61_000);
		expect(told()).toHaveLength(1);
		expect(board()).toHaveLength(1);
	});

	it("asked by a managed agent on no task, it is DevHub's escalation about the agent, on a tracking task of its own, raised once; withdrawn once the question reads gone (principle 1), and its tracking task with it", async () => {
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
		const raised = () =>
			run.service
				.board()
				.filter(
					(one) =>
						one.state === "open" &&
						one.subject?.startsWith("question_untasked ") === true,
				);
		const [row] = raised();
		expect(row).toMatchObject({ origin: "devhub", agentId: WORKER });
		expect(run.store.task(row!.taskId)).toMatchObject({
			tracking: true,
			title: expect.stringContaining("がタスクなしで質問して待っている を追跡"),
		});
		expect(run.sent.filter((one) => one.includes("[member.question]"))).toEqual(
			[],
		);
		// The same question: the same escalation. The question gone: what
		// stood for it goes.
		run.later(61_000);
		expect(raised()).toEqual([row]);
		delete agent.question;
		run.later(61_000);
		expect(raised()).toEqual([]);
		expect(run.service.escalation(row!.id)?.withdrawn?.note).toBe(
			CONDITION_GONE_NOTE,
		);
		// Its tracking task went with it.
		await tick();
		expect(run.service.taskFinished(row!.taskId)).toBe(true);
	});

	it("asked by a managed agent on no task, keeps its number across a restart: not cleared before the sessions are read", () => {
		const run = world({ managed: true });
		const agent = run.agents.find((one) => one.id === WORKER) as {
			question?: unknown;
		};
		agent.question = ASK;
		run.status(WORKER, "waiting");
		run.later(61_000);
		const raised = (on: ReturnType<typeof world>) =>
			on.service
				.board()
				.filter(
					(one) =>
						one.state === "open" &&
						one.subject?.startsWith("question_untasked ") === true,
				)
				.map((one) => one.id);
		const [id] = raised(run);
		expect(id).toBeDefined();
		let read = false;
		const again = world({
			store: readBack(run),
			start: run.clock.now,
			managed: true,
			worker: { status: "waiting" },
			sessionsRead: () => read,
		});
		again.later(61_000);
		expect(raised(again)).toEqual([id]);
		read = true;
		(
			again.agents.find((one) => one.id === WORKER) as {
				question?: unknown;
			}
		).question = ASK;
		again.later(61_000);
		expect(raised(again)).toEqual([id]);
		expect(
			again.logs.filter((one) => one.includes("question_untasked")),
		).toEqual([]);
		// Read, and the question gone: what stood for it goes, under its
		// number.
		delete (
			again.agents.find((one) => one.id === WORKER) as {
				question?: unknown;
			}
		).question;
		again.later(61_000);
		expect(raised(again)).toEqual([]);
		expect(again.service.escalation(id!)?.withdrawn?.note).toBe(
			CONDITION_GONE_NOTE,
		);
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
			again.service
				.board()
				.filter(
					(one) =>
						one.state === "open" &&
						one.subject?.startsWith("question ") === true,
				);
		expect(board()).toEqual([]);
		// Up: the question goes to it.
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
		// As the first time: the turn the restart cut short is not counted.
		expect(told[0]).not.toContain("2 回目");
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
		expect(board()[0]!.question.markdown).not.toContain("リーダー");
		expect(run.logs.join("\n")).toContain(
			"no leader running: forwarded to the board",
		);
	});

	it("goes to a leader turn about its task before anything else for the task: an event for the member waits for that turn", () => {
		const { run, ask, lines } = setup();
		ask(ASK);
		expect(lines()).toHaveLength(1);
		expect(lines()[0]).toContain("%1");
		// The member's event (nothing moved since its turn) stands.
		run.later(61_000);
		const told = () =>
			run.to.filter(
				(one) =>
					one.agent === WORKER && one.text.includes("作業が止まっています"),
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
		"answered on the board while its CLI still shows it (%s): not raised again, nor given to the leader as a question again; the answer is the leader's to give the CLI",
		async (how) => {
			const { run, ask, lines, board } = setup();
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
			// Not into the CLI: a leader turn about the task takes the answer
			// (agent answer).
			expect(run.service.escalation(asked!.id)?.answer?.option).toBe("段階");
			// Taken: gone, and its notice with it.
			ask(undefined, "working");
			run.later(1_000);
			expect(
				noticesOf(run, 1).filter((one) => one.kind === "question"),
			).toEqual([]);
		},
	);

	it("forwarded by the leader, the master's answer on the board goes to a leader turn about the task (which answers the CLI), never into the CLI", async () => {
		const { run, ask, board } = setup();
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
		).rejects.toThrow(/答えるのはマスターだけです/u);
		await run.service.answer(forwarded.id, "段階", "段階");
		expect(board()).toEqual([]);
		expect(run.service.escalation(forwarded.id)?.answer?.option).toBe("段階");
		expect(
			run.service
				.task(forwarded.taskId!)
				?.escalationAnswers?.map((one) => one.escalation),
		).toEqual([forwarded.id]);
		// Words: the same way.
		run.routerDone();
		ask({ ...ASK, request: "q2" });
		const again = run.service.forwardQuestion(WORKER, "q2", undefined);
		await run.service.answer(again.id, "半分ずつ");
		expect(run.service.escalation(again.id)?.answer?.markdown).toBe("半分ずつ");
	});

	it("is not forwarded by the leader while a trouble stands on its task: refused, saying so (a trouble is stronger than an escalation; never both)", () => {
		const { run, task, ask, board } = setup();
		ask(ASK);
		const trouble = run.service.fileTrouble({
			taskId: task.id,
			blocking: true,
			title: "壊れた",
			markdown: "壊れた",
		});
		expect(() => run.service.forwardQuestion(WORKER, "q1", undefined)).toThrow(
			`%${String(task.id)} には開いている困りごと (trouble ${String(trouble.id)})があります`,
		);
		expect(board()).toEqual([]);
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
				.filter(
					(one) =>
						one.state === "open" &&
						one.subject?.startsWith("question ") === true,
				)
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
		// Read, and the question gone with the member stopped: what stood
		// for it goes.
		delete worker.question;
		again.service.observe();
		expect(questions()).toEqual([]);
		expect(again.service.escalation(forwarded.id)?.withdrawn?.note).toBe(
			CONDITION_GONE_NOTE,
		);
	});

	it("on the board, withdrawn once the question reads gone, the member stopped or running (principle 1); a question still asked stands while the member is stopped", () => {
		const { run, ask, board } = setup();
		ask(ASK);
		const forwarded = run.service.forwardQuestion(WORKER, "q1", undefined);
		expect(board()).toHaveLength(1);
		run.service.observe();
		expect(board().map((one) => one.id)).toEqual([forwarded.id]);
		ask(undefined, "idle");
		run.service.observe();
		expect(board()).toEqual([]);
		expect(run.service.escalation(forwarded.id)?.withdrawn?.note).toBe(
			CONDITION_GONE_NOTE,
		);
	});
});

describe("the loop (docs/orchestrator.md, 「The loop」)", () => {
	const settle = () => new Promise((resolve) => setImmediate(resolve));
	/** What DevHub told WORKER of `no_progress` (nothing moved since its turn). */
	const nags = (run: ReturnType<typeof world>) =>
		run.to.filter(
			(one) =>
				one.agent === WORKER &&
				/^システム: %\d+: 作業が止まっています/u.test(one.text),
		);
	const asks = (run: ReturnType<typeof world>, id: number) =>
		run.sent.filter((one) => one.startsWith(`[task.notice] %${String(id)}`));

	// DevHub's own failures of `kind` on the アプリ内通知: their keys.
	const routerFailures = (run: ReturnType<typeof world>, kind: string) =>
		[...run.notices.keys()].filter((key) =>
			key.startsWith(`orchestrator:step:${kind}:`),
		);

	it("leaves no router turn open for good: words it is silent on for SILENT_TURN_MS are DevHub's own failure, an アプリ内通知 naming its task", () => {
		const run = world();
		const task = run.service.newTask({ title: "誰もいない" });
		run.service.observe();
		expect(asks(run, task.id)).toHaveLength(1);
		// The router stays listed and idle: it never takes the turn up.
		for (let minute = 0; minute < 9; minute += 1) run.later(61_000);
		expect(routerFailures(run, "router_turn_unseen")).toEqual([]);
		for (let minute = 0; minute < 2; minute += 1) run.later(61_000);
		// (Its init, never taken either, is a failure of its own.)
		const key = `orchestrator:step:router_turn_unseen:%${String(task.id)}`;
		expect(routerFailures(run, "router_turn_unseen")).toContain(key);
		expect(run.notices.get(key)!.detail).toContain(`%${String(task.id)}`);
		expect(run.logs.join("\n")).toContain("router_turn_unseen");
		// Nobody read it: its rung marked failed, and the ladder waits there —
		// no trouble, nothing said again on its own.
		expect(noticesOf(run, task.id)[0]!.rungs).toMatchObject([
			{ to: "leader", failed: true },
		]);
		for (let minute = 0; minute < 30; minute += 1) run.later(61_000);
		expect(run.service.troubles()).toEqual([]);
		expect(asks(run, task.id)).toHaveLength(1);
		// The router back at work, 「再試行」: the failure put away, the event
		// told on that rung again, and counted once that turn is over.
		run.status(ORCH, "working");
		run.notices.get(key)!.retry!();
		run.later(1_000);
		expect(run.notices.has(key)).toBe(false);
		expect(asks(run, task.id)).toHaveLength(2);
		expect(noticesOf(run, task.id)[0]!.rungs).toBeUndefined();
		run.status(ORCH, "idle");
		expect(noticesOf(run, task.id)[0]!.rungs).toMatchObject([{ to: "leader" }]);
		expect(noticesOf(run, task.id)[0]!.rungs![0]!.failed).toBeUndefined();
	});

	it("off, the router is not watched: a failure the watch raised is taken down on the switch, and none is raised while off", () => {
		const run = world();
		const task = run.service.newTask({ title: "誰もいない" });
		run.service.observe();
		for (let minute = 0; minute < 11; minute += 1) run.later(61_000);
		const key = `orchestrator:step:router_turn_unseen:%${String(task.id)}`;
		expect(routerFailures(run, "router_turn_unseen")).toContain(key);
		run.service.setMode("off");
		expect(routerFailures(run, "router_turn_unseen")).toEqual([]);
		// Its rung no longer failed: told again by the passes, unwatched.
		expect(noticesOf(run, task.id)[0]!.rungs?.[0]?.failed).toBeUndefined();
		for (let minute = 0; minute < 60; minute += 1) run.later(61_000);
		expect(routerFailures(run, "router_turn_unseen")).toEqual([]);
		expect(routerFailures(run, "router_turn_lost")).toEqual([]);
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
		// Taken: at work on them, then done — the leader's rung told.
		for (const take of takes.splice(0)) take(true);
		await tick();
		run.status(ORCH, "working");
		run.status(ORCH, "idle");
		expect(noticesOf(run, task.id)[0]!.rungs?.map((one) => one.to)).toEqual([
			"leader",
		]);
		expect(routerFailures(run, "router_turn_unseen")).toEqual([]);
	});

	it("says at once when the router's words were never taken: DevHub's own failure on the アプリ内通知, the turn closed", async () => {
		const run = world({
			taken: (agent) => (agent === ORCH ? Promise.resolve(false) : undefined),
		});
		const task = run.service.newTask({ title: "誰もいない" });
		run.service.observe();
		expect(asks(run, task.id)).toHaveLength(1);
		await tick();
		// The leader's start (no task) is a failure of its own.
		expect(routerFailures(run, "router_turn_lost")).toContain(
			`orchestrator:step:router_turn_lost:%${String(task.id)}`,
		);
		expect(run.service.troubles()).toEqual([]);
		expect(run.logs.join("\n")).toContain("router_turn_lost");
	});

	it.each(["seen gone first", "words dropped first"])(
		"says no failure when the person stops the router with words of it not taken (%s): one log, the turn closed",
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
			expect(routerFailures(run, "router_turn_lost")).toEqual([]);
			expect(run.service.troubles()).toEqual([]);
			expect(run.logs.join("\n")).toContain("its session is gone");
			// Never taken: not counted — said again once a router is there,
			// as after a restart.
			for (const id of [a.id, b.id]) {
				expect(noticesOf(run, id)).toMatchObject([{ kind: "start_member" }]);
				expect(noticesOf(run, id)[0]!.rungs).toBeUndefined();
			}
			run.agents.splice(at, 0, router!);
			run.later(61_000);
			await tick();
			expect(asks(run, a.id)).toHaveLength(2);
			expect(asks(run, b.id)).toHaveLength(2);
			for (const take of takes.splice(0)) take(true);
			await tick();
			run.status(ORCH, "working");
			run.status(ORCH, "idle");
			for (const id of [a.id, b.id])
				expect(noticesOf(run, id)[0]!.rungs?.map((one) => one.to)).toEqual([
					"leader",
				]);
		},
	);

	it("a one-off a router turn carried, its router gone before it took the words: kept, said to the next turn, gone once that is over", async () => {
		let take = false;
		const run = world({
			taken: (agent) =>
				agent === ORCH && !take
					? new Promise<boolean>(() => undefined)
					: undefined,
		});
		const task = run.service.newTask({ title: "移行" });
		run.service.bindTask(task.id, [WORKER], "primary");
		run.service.setDirectTalk(WORKER, true);
		run.service.setDirectTalk(WORKER, false);
		await tick();
		// The member's turn on the words it is left with: the task is
		// active till it ends.
		run.status(WORKER, "working");
		run.status(WORKER, "idle");
		await tick();
		const told = () =>
			run.sent.filter(
				(text) =>
					text.includes(`[task.notice] %${String(task.id)}`) &&
					text.includes("direct_talk"),
			);
		expect(told()).toHaveLength(1);
		const at = run.agents.findIndex((one) => one.id === ORCH);
		const [router] = run.agents.splice(at, 1);
		run.later(1_000);
		await tick();
		expect(noticesOf(run, task.id)).toMatchObject([{ kind: "direct_talk" }]);
		expect(noticesOf(run, task.id)[0]!.rungs).toBeUndefined();
		take = true;
		run.agents.splice(at, 0, router!);
		run.later(61_000);
		await tick();
		expect(told()).toHaveLength(2);
		run.status(ORCH, "working");
		run.status(ORCH, "idle");
		expect(noticesOf(run, task.id)).toEqual([]);
	});

	// The main leader is told the master's answers to escalations and
	// nothing else of the work: an instruction to a member is in the
	// decision log, not copied to it.
	it("does not copy the person's instruction to a member to the main leader", () => {
		const run = world();
		const task = run.service.newTask({ title: "移行" });
		run.service.bindTask(task.id, [WORKER], "primary");
		run.service.instruct(task.id, "先に README を直して");
		expect(
			run.to.filter(
				(one) =>
					one.agent === ORCH && one.text.includes("先に README を直して"),
			),
		).toEqual([]);
	});

	// project-items#180: the master's words for a task with no member go to
	// the leader, who owns the task — at once, as no event, the task active
	// until its turn on them is over; never kept for a member bound later.
	describe("the master's instruction to a task with no member (project-items#180)", () => {
		const leaderSaid = (run: ReturnType<typeof world>, words: string) =>
			run.to.filter((one) => one.agent === ORCH && one.text.includes(words));

		it("goes to the leader at once, naming the task, and the board says the leader receives it", async () => {
			const run = world();
			const task = run.service.newTask({ title: "移行" });
			const open = () => run.service.taskWire(run.service.task(task.id)!);
			expect(open().instructTo).toBe("leader");
			run.service.instruct(task.id, "先に README を直して");
			const said = leaderSaid(run, "先に README を直して");
			expect(said).toHaveLength(1);
			expect(said[0]!.text).toBe(
				`${injected("instruction_leader", { TASK: String(task.id), TITLE: task.title })}\n先に README を直して`,
			);
			expect(said[0]!.text.startsWith(`%${String(task.id)} `)).toBe(true);
			// Not kept for a member: nothing waits on the task.
			expect(run.service.task(task.id)?.instruction).toBeUndefined();
			// Active from the words to the end of the leader's turn on them:
			// nothing is notified meanwhile (no start_member).
			run.later(61_000);
			await settle();
			// 確認中: the leader's turn on the words is about it.
			expect(run.service.taskStates().get(task.id)?.kind).toBe("checking");
			// Its leader rows (start_member) stand as facts, untold.
			expect(
				noticesOf(run, task.id).filter((one) => (one.rungs?.length ?? 0) > 0),
			).toEqual([]);
			expect(
				run.to.filter(
					(one) =>
						one.agent === ORCH &&
						one.text.includes("[task.notice]") &&
						one.text.includes("start_member"),
				),
			).toEqual([]);
			run.routerDone();
			// A member bound later is not told the words again.
			run.service.bindTask(task.id, [WORKER], "primary");
			await settle();
			expect(open().instructTo).toBe("member");
			expect(
				run.to.filter(
					(one) =>
						one.agent === WORKER && one.text.includes("先に README を直して"),
				),
			).toEqual([]);
		});

		it("with no leader either, is DevHub's own failure on the アプリ内通知, never kept silently", () => {
			const run = world({ leaderUnlisted: true });
			const task = run.service.newTask({ title: "移行" });
			run.service.instruct(task.id, "先に README を直して");
			expect(run.service.task(task.id)?.instruction).toBeUndefined();
			const failures = [...run.notices.entries()].filter(([key]) =>
				key.startsWith(`orchestrator:instruction:%${String(task.id)}`),
			);
			expect(failures).toHaveLength(1);
			expect(failures[0]![1].detail).toContain("先に README を直して");
			// Up: its 「再試行」 gives the words to the leader, and the notice goes.
			run.agents.unshift({
				id: ORCH,
				name: "orchestrator",
				workspaceId: "w",
				workspaceLabel: "w",
				status: "idle",
				stopping: false,
				presentation: "gui",
			});
			failures[0]![1].retry!();
			expect(leaderSaid(run, "先に README を直して")).toHaveLength(1);
			expect(
				[...run.notices.keys()].filter((key) =>
					key.startsWith("orchestrator:instruction:"),
				),
			).toEqual([]);
		});
	});

	it("sends the person's instruction to the member even while it works, and in off", async () => {
		const run = world();
		const task = run.service.newTask({ title: "移行" });
		run.service.bindTask(task.id, [WORKER], "primary");
		run.status(WORKER, "working");
		run.service.instruct(task.id, "先に README を直して");
		const told = () =>
			run.to.filter(
				(one) =>
					one.agent === WORKER && one.text.includes("先に README を直して"),
			);
		expect(told()).toHaveLength(1);
		expect(told()[0]!.text).toMatch(/^マスターより: 先に README を直して/u);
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

	describe("the person's instruction interrupts (project-items#146)", () => {
		/** A world whose members' turns can be interrupted, each one recorded. */
		const interrupting = (
			interrupt: (agentId: string) => Promise<void> = () => Promise.resolve(),
		) => {
			const steps: string[] = [];
			const run = world({
				timers: true,
				ports: {
					interruptTurn: (agentId) => {
						steps.push(`interrupt ${agentId}`);
						return interrupt(agentId);
					},
				},
			});
			const task = run.service.newTask({ title: "移行" });
			run.service.bindTask(task.id, [WORKER], "primary");
			const told = (words: string) =>
				run.to.filter(
					(one) => one.agent === WORKER && one.text.includes(words),
				);
			return { run, task, steps, told };
		};

		it("a member at work: its turn is interrupted first, then the words go once it ended", async () => {
			const { run, task, steps, told } = interrupting();
			run.status(WORKER, "working");
			run.service.instruct(task.id, "先に README を直して");
			await settle();
			expect(steps).toEqual([`interrupt ${WORKER}`]);
			// Held on the task until the turn has ended: never typed over it.
			expect(told("先に README を直して")).toEqual([]);
			expect(run.service.task(task.id)?.instruction).toHaveLength(1);
			run.status(WORKER, "idle");
			await settle();
			expect(told("先に README を直して")).toHaveLength(1);
			expect(told("先に README を直して")[0]!.text).toMatch(
				/^マスターより: 先に README を直して/u,
			);
			expect(steps).toEqual([`interrupt ${WORKER}`]);
			expect(run.service.task(task.id)?.instruction).toBeUndefined();
			expect(
				run.logs.some((line) => line.includes("its turn interrupted for it")),
			).toBe(true);
		});

		it("a member not at work: nothing interrupted, the words go at once", async () => {
			const { run, task, steps, told } = interrupting();
			run.status(WORKER, "idle");
			run.service.instruct(task.id, "メモを残して");
			await settle();
			expect(steps).toEqual([]);
			expect(told("メモを残して")).toHaveLength(1);
		});

		it("a member waiting on a permission prompt: not interrupted, the words go as before", async () => {
			const { run, task, steps, told } = interrupting();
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
			run.service.instruct(task.id, "消さないで");
			await settle();
			expect(steps).toEqual([]);
			expect(told("消さないで")).toHaveLength(1);
		});

		it("the leader's words to a member at work interrupt nothing: they go at its next input point, as before", async () => {
			const { run, task, steps, told } = interrupting();
			run.status(WORKER, "working");
			expect(run.service.instructMember(task.id, "続けて")).toBe("live");
			await settle();
			expect(steps).toEqual([]);
			expect(told("続けて")).toHaveLength(1);
		});

		it("a burst is one interrupt: every word given meanwhile goes in one message, in order", async () => {
			const { run, task, steps, told } = interrupting();
			run.status(WORKER, "working");
			run.service.instruct(task.id, "一つ目");
			run.service.instruct(task.id, "二つ目");
			await settle();
			run.later(1_000);
			run.service.instructMember(task.id, "リーダーの三つ目");
			run.service.instruct(task.id, "四つ目");
			await settle();
			expect(steps).toEqual([`interrupt ${WORKER}`]);
			expect(told("一つ目")).toEqual([]);
			run.status(WORKER, "idle");
			await settle();
			const message = told("一つ目");
			expect(message).toHaveLength(1);
			const text = message[0]!.text;
			const at = ["一つ目", "二つ目", "リーダーの三つ目", "四つ目"].map(
				(words) => text.indexOf(words),
			);
			expect(at.every((one) => one >= 0)).toBe(true);
			expect([...at].sort((a, b) => a - b)).toEqual(at);
			expect(steps).toEqual([`interrupt ${WORKER}`]);
			// Its next turn at work: the person's next words interrupt again.
			run.status(WORKER, "working");
			run.service.instruct(task.id, "五つ目");
			await settle();
			expect(steps).toEqual([`interrupt ${WORKER}`, `interrupt ${WORKER}`]);
		});

		it("a turn that does not end after the interrupt, or an interrupt that fails: the words go at its next input point, said in the log", async () => {
			const stuck = interrupting();
			stuck.run.status(WORKER, "working");
			stuck.run.service.instruct(stuck.task.id, "止まって");
			await settle();
			expect(stuck.told("止まって")).toEqual([]);
			stuck.run.pass(INTERRUPT_GRACE_MS);
			await settle();
			expect(stuck.told("止まって")).toHaveLength(1);
			expect(stuck.run.logs.some((line) => line.includes("did not end"))).toBe(
				true,
			);
			const failing = interrupting(() => Promise.reject(new Error("gone")));
			failing.run.status(WORKER, "working");
			failing.run.service.instruct(failing.task.id, "止まって");
			await settle();
			expect(failing.told("止まって")).toHaveLength(1);
			expect(
				failing.run.logs.some((line) =>
					line.includes("could not be interrupted (gone)"),
				),
			).toBe(true);
		});
	});

	it("an instruction starts past the limit, and counts only once taken: nothing added to the header's queue, and a no_progress decided before it is dropped (R5)", async () => {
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
		run.service.bindTask(busy.id, [OTHER], "primary");
		run.status(OTHER, "working");
		const task = run.service.newTask({ title: "移行" });
		run.service.bindTask(task.id, [WORKER], "primary");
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
		// Taken: the task counts, and the no_progress decided before it
		// (waiting behind the limit) is dropped: its member is not told it
		// before its turn on the instruction is seen.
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
		run.service.bindTask(task.id, [WORKER], "primary");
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
		run.service.bindTask(task.id, [WORKER], "primary");
		run.status(WORKER, "working");
		run.service.setDirectTalk(WORKER, true);
		run.service.instructMember(task.id, "メモを残して");
		// The person talks with the member: the leader's words wait, never
		// dropped (the person's own go at once).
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
		run.service.bindTask(task.id, [WORKER], "primary");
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
					awaiting: 0,
					checks: "failing",
					head: "abc1234",
				},
			},
		];
		run.status(WORKER, "idle");
		await settle();
		const ci = run.to.filter(
			(one) => one.agent === WORKER && one.text.includes("CI が失敗しています"),
		);
		expect(ci).toHaveLength(1);
		expect(ci[0]!.text).toContain("(待機中: ");
		// That waiting needs no escalation is the member's skill.
		expect(ci[0]!.text).not.toContain("エスカレーション");
		expect(nags(run)).toEqual([]);
	});

	it("after a restart, nothing is said twice: an observation delivered to the member is not delivered again; more of it waits for it", async () => {
		const PR = "https://github.com/acme/app/pull/42";
		const pr = (
			unresolved: number,
			checks: "failing" | "passing" = "failing",
		): ItemFacts => ({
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
				awaiting: unresolved,
				checks,
				head: "abc1234",
			},
		});
		const items = (
			unresolved: number,
			checks: "failing" | "passing" = "failing",
		): ItemFacts[] => [
			issue({
				item: { repo: "acme/app", number: 1, title: "API整理", url: ISSUE1 },
			}),
			pr(unresolved, checks),
		];
		const run = world({ items: [] });
		const task = withPulls(
			run,
			run.service.newTask({ title: "API整理", issue: ISSUE1 }),
			[PR],
		);
		run.service.bindTask(task.id, [WORKER], "primary");
		run.status(WORKER, "working");
		run.invariant.items = items(2);
		run.status(WORKER, "idle");
		await settle();
		const told = (one: ReturnType<typeof world>, words: string) =>
			one.to.filter((to) => to.agent === WORKER && to.text.includes(words));
		expect(told(run, "CI が失敗しています")).toHaveLength(1);
		// One event at a time: the CI told, the threads wait their turn.
		const observed = (one: ReturnType<typeof world>) =>
			forMemberOf(one, task.id)
				.filter((row) => OBSERVED_KINDS.has(row.kind))
				.sort((x, y) => x.kind.localeCompare(y.kind));
		expect(
			observed(run).map((one) => [one.kind, one.rungs?.length ?? 0]),
		).toEqual([
			["ci_failing", 1],
			["review_comments", 0],
		]);
		// More unresolved threads than recorded, with no restart: news, said
		// (the CI passing, so the threads are the event in flight).
		const fresh = world({ items: [] });
		withPulls(
			fresh,
			fresh.service.newTask({ title: "API整理", issue: ISSUE1 }),
			[PR],
		);
		fresh.service.bindTask(task.id, [WORKER], "primary");
		fresh.status(WORKER, "working");
		fresh.invariant.items = items(2, "passing");
		fresh.status(WORKER, "idle");
		await settle();
		expect(told(fresh, "返信待ちのレビュースレッドが 2 件")).toHaveLength(1);
		fresh.status(WORKER, "working");
		fresh.invariant.items = items(3, "passing");
		fresh.status(WORKER, "idle");
		await settle();
		expect(told(fresh, "返信待ちのレビュースレッドが 3 件")).toHaveLength(1);
		expect(told(fresh, "CI が失敗しています")).toEqual([]);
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
		expect(told(again, "CI が失敗しています")).toEqual([]);
		// More unresolved threads than recorded: news, waiting for the member.
		again.invariant.items = items(3);
		again.later(61_000);
		await settle();
		expect(
			observed(again).map((one) => [
				one.kind,
				one.count,
				one.rungs?.length ?? 0,
			]),
		).toEqual([
			["ci_failing", undefined, 1],
			["review_comments", 3, 0],
		]);
	});

	it("an escalation open holds the task's events: a CI failure is not delivered to its member while it is open, and is once it is answered and nobody works on the task", async () => {
		const PR = "https://github.com/acme/app/pull/42";
		const run = world({ items: [] });
		const task = withPulls(
			run,
			run.service.newTask({ title: "API整理", issue: ISSUE1 }),
			[PR],
		);
		run.service.bindTask(task.id, [WORKER], "primary");
		run.status(WORKER, "idle");
		const asked = run.service.raise({
			origin: "leader",
			kind: "question",
			recommendation: REC,
			taskId: task.id,
			title: "方式を決める",
			markdown: BODY,
		});
		expect(filed(run.service, task.id)).toBe("answer");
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
					awaiting: 0,
					checks: "failing",
					head: "abc1234",
				},
			},
		];
		run.service.observe();
		await settle();
		const ci = () =>
			run.to.filter(
				(one) =>
					one.agent === WORKER && one.text.includes("CI が失敗しています"),
			);
		// Open: the person decides first; nothing reaches the member.
		expect(ci()).toEqual([]);
		run.later(61_000);
		await settle();
		run.later(20 * 60_000);
		await settle();
		expect(ci()).toEqual([]);
		expect(nags(run)).toEqual([]);
		expect(
			forMemberOf(run, task.id)
				.filter((one) => one.kind === "ci_failing")
				.map((one) => one.rungs),
		).toEqual([undefined]);
		// Answered: the leader's turn on the answer is work on the task; once
		// it is over, the event goes, once.
		await run.service.answer(asked.id, "その方式で進めて");
		expect(ci()).toEqual([]);
		run.routerDone();
		await settle();
		run.later(61_000);
		await settle();
		expect(ci()).toHaveLength(1);
		run.status(WORKER, "working");
		run.status(WORKER, "idle");
		run.later(61_000);
		await settle();
		expect(ci()).toHaveLength(1);
	});

	describe("a member by its presence (holderOf: read off the open agents alone)", () => {
		const worker = { ...followed(WORKER), name: "fix", session: "s1" };
		const toMember = (run: ReturnType<typeof world>, words: string) =>
			run.to.filter((one) => one.agent === WORKER && one.text.includes(words));
		const listed = (run: ReturnType<typeof world>) =>
			run.agents.find((one) => one.id === WORKER) as { managed?: boolean };

		it("open but not followed (not managed): nothing typed, no member asked for, the words wait", () => {
			const run = world({ worker: { status: "idle", managed: false } });
			const task = run.service.newTask({ title: "管理外" });
			run.service.bindTask(task.id, [WORKER], "primary");
			expect(run.service.instructMember(task.id, "続けて")).toBe("unfollowed");
			run.service.observe();
			expect(toMember(run, "続けて")).toEqual([]);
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
			run.service.bindTask(task.id, [WORKER], "primary");
			expect(run.service.instructMember(task.id, "続けて")).toBe("unfollowed");
			expect(toMember(run, "続けて")).toEqual([]);
			listed(run).managed = true;
			run.service.observe();
			await tick();
			run.service.observe();
			await tick();
			expect(toMember(run, "続けて")).toHaveLength(1);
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
			expect(toMember(run, "続けて")).toHaveLength(1);
		});

		it("in off, reads off, and nothing goes to the leader of it: the mode comes before it", () => {
			const run = world({
				worker: { status: "idle", managed: false },
				mode: "off",
			});
			const task = run.service.newTask({ title: "管理外でオフ" });
			run.service.bindTask(task.id, [WORKER], "primary");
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
			run.service.bindTask(task.id, [WORKER], "primary");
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
						last: {
							author: "carol",
							devhub: false,
							mine: false,
						},
					},
				}),
			];
			run.later(1_000);
			await tick();
			expect(toMember(run, "carol のコメントがあります")).toEqual([]);
			listed(run).managed = true;
			for (let i = 0; i < 4; i += 1) {
				run.later(61_000);
				run.service.observe();
				await tick();
			}
			expect(toMember(run, "carol のコメントがあります")).toHaveLength(1);
		});

		it("closed (its agent not open): the leader is asked for a member", () => {
			const run = world();
			const task = run.service.newTask({ title: "閉じた" });
			run.service.bindTask(task.id, [WORKER], "primary");
			// Closed, with no session to resume.
			run.agents.splice(
				run.agents.findIndex((one) => one.id === WORKER),
				1,
			);
			run.service.observe();
			expect(asks(run, task.id).join("\n")).toContain("start_member");
		});

		it("its process gone mid-turn (a crash, killed, its pane gone: the agent leaves the roster), the task is never left: resumed on its session, and what cannot be resumed reaches the master as a trouble within one leader turn", async () => {
			for (const how of [
				"no session",
				"resume refused",
				"resumed, never seen",
				"leader busy",
			] as const) {
				const session = how === "no session" ? undefined : "s1";
				const run = world({
					worker: {
						status: "working",
						...(session === undefined ? {} : { session }),
					},
					runStart: () =>
						how === "resume refused"
							? Promise.reject(new Error("no such session"))
							: Promise.resolve("resumed"),
				});
				const task = run.service.newTask({ title: "落ちる" });
				run.service.bindTask(task.id, [WORKER], "primary");
				if (session !== undefined)
					observeAll(run.service, [
						{ ...followed(WORKER), name: "fix", session },
					]);
				run.service.observe();
				await tick();
				// The CLI dies mid-turn: its agent is gone from the roster.
				run.agents.splice(
					run.agents.findIndex((one) => one.id === WORKER),
					1,
				);
				const states: string[] = [];
				for (let pass = 0; pass < 8; pass += 1) {
					run.later(5 * 60_000);
					run.service.observe();
					await tick();
					// The leader's turns run and end, without settling it (busy
					// for the first half hour in one case).
					if (how !== "leader busy" || pass >= 5) {
						run.status(ORCH, "working");
						run.status(ORCH, "idle");
					} else run.status(ORCH, "working");
					states.push(run.service.taskStates().get(task.id)?.kind ?? "-");
				}
				// Never 放置 at a pass: resumed (処理中), the leader asked (確認中),
				// then the master's (回答待ち).
				expect(states, how).not.toContain("neglected");
				expect(states.at(-1), how).toBe("answer");
				expect(
					run.service
						.troubles()
						.filter((one) => one.taskId === task.id && troubleOpen(one))
						.map((one) => one.blocking),
					how,
				).toEqual([true]);
				if (session !== undefined)
					expect(run.logs.join("\n"), how).toContain(
						"resume a1b2c3d4 with the event",
					);
			}
		});

		it("is the same reading for a terminal: one open holds its task from the first pass, and takes nothing", () => {
			const first = world({ worker: { status: "idle", presentation: "tui" } });
			const task = first.service.newTask({ title: "端末" });
			first.store.bind(
				task.id,
				[{ agentId: WORKER, name: "agent w" }],
				0,
				"primary",
			);
			const run = world({
				worker: { status: "idle", presentation: "tui" },
				store: TaskStore.inMemory(first.store.file),
			});
			expect(() => run.service.instructMember(task.id, "続けて")).toThrow(
				/^%\d+ のメンバーへの言葉は届けられません/u,
			);
			expect(run.service.taskStates().get(task.id)).toMatchObject({
				kind: "waiting",
				why: { kind: "unreadable", agent: WORKER },
			});
		});

		it("is not changed by an observe, nor by a restart through the JSON store: a followed member takes the words from the first pass, once", async () => {
			const first = world();
			const task = first.service.newTask({ title: "再起動" });
			first.service.bindTask(task.id, [WORKER], "primary");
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
			expect(toMember(run, "続けて")).toHaveLength(1);
			expect(asks(run, task.id).join("\n")).not.toContain("start_member");
		});

		it("closed before the open agents' sessions are read (a launch): nothing resumed, no member asked for, until they are", () => {
			let read = false;
			const first = world();
			const task = first.service.newTask({ title: "起動直後" });
			first.service.bindTask(task.id, [WORKER], "primary");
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
			expect(run.service.instructMember(task.id, "続けて")).toBe(
				"sessionsNotRead",
			);
			run.service.observe();
			expect(asks(run, task.id).join("\n")).not.toContain("start_member");
			read = true;
			expect(run.service.instructMember(task.id, "もう一度")).toBe("resumable");
		});

		it("closed with something in the way of its resume (the fact the board's pill reads): not resumed, and the leader is told it has no member, with what is in the way", () => {
			const run = world();
			const task = run.service.newTask({ title: "元のリポジトリが消えた" });
			run.service.bindTask(task.id, [WORKER], "primary");
			observeAll(run.service, [worker]);
			run.agents.splice(
				run.agents.findIndex((one) => one.id === WORKER),
				1,
			);
			observeAll(run.service, []);
			run.service.setResumeObstacles(
				new Map([
					[
						WORKER,
						{ kind: "clone_unknown", folder: "/src/app_128", clones: [] },
					],
				]),
			);
			// The same fact, for the board and for the loop.
			expect(
				run.service
					.taskWire(run.service.task(task.id)!)
					.agents.find((one) => one.agentId === WORKER),
			).toMatchObject({
				resumable: false,
				obstacle: { kind: "clone_unknown" },
			});
			expect(run.service.instructMember(task.id, "もう一度")).toBe("none");
			run.service.observe();
			const told = asks(run, task.id).join("\n");
			expect(told).toContain("start_member");
			expect(told).toContain(
				"- 主担当 fix は再開できません: ワークツリー app_128 は削除済みで、作り直す元のリポジトリが見つかりません。元のリポジトリをワークスペースとして開くと再開できます。",
			);

			// Read again with nothing in the way: resumable again.
			run.service.setResumeObstacles(new Map());
			expect(run.service.instructMember(task.id, "三度目")).toBe("resumable");
		});
	});

	it("asks the leader for a member once, never while its turn runs; that turn over with the condition holding, the master's rung: a rule-raised blocking trouble on the task, which a member running does not withdraw", async () => {
		const run = world();
		const task = run.service.newTask({ title: "誰もいない" });
		run.service.observe();
		expect(asks(run, task.id)).toHaveLength(1);
		expect(asks(run, task.id)[0]).toContain("start_member");
		// Counted when the leader's turn on it is over, not before.
		expect(noticesOf(run, task.id)).toMatchObject([{ kind: "start_member" }]);
		expect(noticesOf(run, task.id)[0]!.rungs).toBeUndefined();
		expect(run.service.taskStates().get(task.id)?.kind).toBe("checking");
		// The leader's turn on it runs: not asked again, nothing raised.
		run.status(ORCH, "working");
		run.later(61_000);
		expect(asks(run, task.id)).toHaveLength(1);
		expect(noticesOf(run, task.id)[0]!.rungs).toBeUndefined();
		const troubles = () => run.service.troubles().filter(troubleOpen);
		expect(troubles()).toEqual([]);
		// Its turn ends with no member started: the leader's rung told, once;
		// the event still holding, the next rung is the master's.
		run.status(ORCH, "idle");
		expect(noticesOf(run, task.id)[0]!.rungs?.map((one) => one.to)).toEqual([
			"leader",
		]);
		expect(asks(run, task.id)).toHaveLength(1);
		expect(troubles()).toMatchObject([
			{
				origin: "rule",
				blocking: true,
				taskId: task.id,
				ladder: { kind: "start_member", subject: `task ${String(task.id)}` },
			},
		]);
		// Its task waits on the person.
		expect(run.service.wire().answer.map((one) => one.id)).toContain(task.id);
		// More turns: no second leader turn, no second report.
		run.status(ORCH, "working");
		run.status(ORCH, "idle");
		expect(asks(run, task.id)).toHaveLength(1);
		expect(troubles()).toHaveLength(1);
		// A member bound: the condition is gone, never asked again; the trouble
		// report is not withdrawn by a running member — it stays on its task
		// until the person handles it.
		const [trouble] = troubles();
		run.service.bindTask(task.id, [WORKER], "primary");
		run.status(WORKER, "working");
		run.status(ORCH, "working");
		run.status(ORCH, "idle");
		expect(asks(run, task.id)).toHaveLength(1);
		expect(noticesOf(run, task.id)).toEqual([]);
		expect(troubles()).toMatchObject([{ id: trouble!.id, taskId: task.id }]);
		run.later(3 * 60 * 60_000);
		expect(troubles().map((one) => one.id)).toEqual([trouble!.id]);
	});

	it("raises the master's rung when it is reached, not when the event was recorded: it stands through the hour, the leader not asked again; its task closed, it is kept on a task of its own", () => {
		const run = world();
		const task = run.service.newTask({ title: "誰もいない" });
		run.service.observe();
		const recorded = noticesOf(run, task.id)[0]!.at;
		const troubles = () => run.service.troubles().filter(troubleOpen);
		run.status(ORCH, "working");
		run.later(40 * 60_000);
		run.status(ORCH, "idle");
		const turned = run.clock.now;
		const [trouble] = troubles();
		expect(trouble?.at).toBe(turned);
		expect(trouble!.at).toBeGreaterThan(recorded);
		expect(asks(run, task.id)).toHaveLength(1);
		// No hour: it stands until handled.
		run.later(3 * 60 * 60_000);
		expect(troubles().map((one) => one.id)).toEqual([trouble!.id]);
		// Its rungs kept: the leader is not asked about it again.
		expect(asks(run, task.id)).toHaveLength(1);
		expect(noticesOf(run, task.id)[0]!.rungs?.map((one) => one.to)).toEqual([
			"leader",
		]);
		// Its task done: the report is not lost with it — it goes to a task
		// of its own, open, its number kept, still naming the task.
		closeInStore(run, task.id);
		run.later(1_000);
		const [kept] = troubles();
		expect(kept).toMatchObject({ id: trouble!.id, about: task.id });
		expect(kept!.taskId).not.toBe(task.id);
		expect(run.store.task(kept!.taskId)?.done).toBeUndefined();
	});

	describe("a notice is cleared only by its rule reading the condition false: kept, its rungs and its trouble, while off or not read", () => {
		/**
		 * A start_member notice of a task with a card, past the leader's rung
		 * and at the master's (DevHub's blocking trouble), and DevHub
		 * restarted on the store read back. `unbound`: its member bound and closed, no session to resume.
		 */
		const onBoard = (unbound = false) => {
			const first = world({ items: [issue()] });
			const task = first.service.newTask({
				title: "API整理",
				issue: ISSUE_URL,
			});
			if (unbound) {
				first.service.bindTask(task.id, [WORKER], "primary");
				first.agents.splice(
					first.agents.findIndex((one) => one.id === WORKER),
					1,
				);
			}
			first.service.observe();
			for (let turn = 0; turn < 2; turn += 1) {
				first.status(ORCH, "working");
				first.status(ORCH, "idle");
			}
			const [row] = noticesOf(first, task.id);
			expect(row).toMatchObject({ kind: "start_member" });
			expect(row!.rungs?.map((one) => one.to)).toEqual(["leader"]);
			expect(troubleFor(first, row!)).toBeDefined();
			return { first, task, row: row!, id: troubleFor(first, row!)! };
		};
		const kept = (
			run: ReturnType<typeof world>,
			task: Task,
			row: Standing,
			id: number,
		) => {
			expect(noticesOf(run, task.id)).toMatchObject([
				{ kind: "start_member", rungs: row.rungs },
			]);
			expect(troubleFor(run, row)).toBe(id);
			expect(asks(run, task.id)).toEqual([]);
		};

		it("off, then on", () => {
			const { first, task, row, id } = onBoard();
			const run = world({
				store: readBack(first),
				items: [issue()],
				mode: "off",
			});
			for (let pass = 0; pass < 3; pass += 1) run.later(61_000);
			kept(run, task, row, id);
			run.service.setMode("full");
			for (let pass = 0; pass < 3; pass += 1) run.later(61_000);
			kept(run, task, row, id);
		});

		it("its cards not read (before GitHub's first complete pass), then read", () => {
			const { first, task, row, id } = onBoard();
			const run = world({ store: readBack(first) });
			for (let pass = 0; pass < 3; pass += 1) run.later(61_000);
			expect(run.service.taskWire(run.service.task(task.id)!).cardsHold).toBe(
				"カード未読",
			);
			kept(run, task, row, id);
			run.invariant.items = [issue()];
			for (let pass = 0; pass < 3; pass += 1) run.later(61_000);
			kept(run, task, row, id);
		});

		it("its member not read (a launch, before the sessions are), then read", () => {
			const { first, task, row, id } = onBoard(true);
			let read = false;
			const run = world({
				store: readBack(first),
				items: [issue()],
				sessionsRead: () => read,
			});
			run.agents.splice(
				run.agents.findIndex((one) => one.id === WORKER),
				1,
			);
			for (let pass = 0; pass < 3; pass += 1) run.later(61_000);
			kept(run, task, row, id);
			read = true;
			for (let pass = 0; pass < 3; pass += 1) run.later(61_000);
			kept(run, task, row, id);
		});

		it("a launch: off, its cards and its member not read, all at once; then read, then on", () => {
			const { first, task, row, id } = onBoard(true);
			let read = false;
			const run = world({
				store: readBack(first),
				mode: "off",
				sessionsRead: () => read,
			});
			run.agents.splice(
				run.agents.findIndex((one) => one.id === WORKER),
				1,
			);
			for (let pass = 0; pass < 3; pass += 1) run.later(61_000);
			kept(run, task, row, id);
			read = true;
			run.invariant.items = [issue()];
			for (let pass = 0; pass < 3; pass += 1) run.later(61_000);
			kept(run, task, row, id);
			run.service.setMode("full");
			for (let pass = 0; pass < 3; pass += 1) run.later(61_000);
			kept(run, task, row, id);
		});

		it("read false once it is read: the notice cleared; its trouble stands until handled", () => {
			const { first, task, row, id } = onBoard(true);
			let read = false;
			const run = world({
				store: readBack(first),
				items: [issue()],
				sessionsRead: () => read,
			});
			run.agents.splice(
				run.agents.findIndex((one) => one.id === WORKER),
				1,
			);
			run.later(61_000);
			kept(run, task, row, id);
			// The member was open all along: it is read so once the sessions are.
			run.agents.push({ ...run.agents[0]!, id: WORKER, name: "agent a1" });
			read = true;
			run.later(61_000);
			expect(noticesOf(run, task.id)).toEqual([]);
			expect(troubleOpen(run.service.trouble(id)!)).toBe(true);
		});

		it("a row whose leader's turn never ended is not said while it is not read: said once it is", () => {
			const first = world({ items: [issue()] });
			const task = first.service.newTask({
				title: "API整理",
				issue: ISSUE_URL,
			});
			first.service.observe();
			expect(asks(first, task.id)).toHaveLength(1);
			// DevHub restarted before the leader's turn on it was over: not counted.
			expect(noticesOf(first, task.id)).toMatchObject([
				{ kind: "start_member" },
			]);
			expect(noticesOf(first, task.id)[0]!.rungs).toBeUndefined();
			const run = world({ store: readBack(first) });
			for (let pass = 0; pass < 3; pass += 1) run.later(61_000);
			expect(asks(run, task.id)).toEqual([]);
			expect(noticesOf(run, task.id)[0]!.rungs).toBeUndefined();
			run.invariant.items = [issue()];
			run.later(61_000);
			expect(asks(run, task.id)).toHaveLength(1);
			expect(asks(run, task.id)[0]).toContain("start_member");
		});

		it("the invariant's (wait_unrecorded) before GitHub's first complete pass, then after", () => {
			const blocked = issue({
				projects: [{ project: "acme/7", lane: "Blocked" }],
			});
			const first = world({ items: [blocked], blockingLanes: ["Blocked"] });
			const task = first.service.newTask({ title: "B", issue: ISSUE_URL });
			first.later(61_000);
			// One event in flight: the first goes to the leader, then to the
			// master — a blocking trouble, and nothing more is told about
			// the task until the person handles it (start_member waits).
			for (let turn = 0; turn < 4; turn += 1) {
				first.status(ORCH, "working");
				first.status(ORCH, "idle");
			}
			const key = (on: ReturnType<typeof world>) =>
				noticesOf(on, task.id).map((one) => ({
					kind: one.kind,
					rungs: one.rungs?.map((rung) => rung.to),
					trouble: troubleFor(on, one),
				}));
			const rows = key(first);
			expect(rows.map((one) => [one.kind, one.rungs])).toEqual([
				["wait_unrecorded", ["leader"]],
				["start_member", undefined],
			]);
			expect(asks(first, task.id)).toHaveLength(1);
			const run = world({ store: readBack(first), blockingLanes: ["Blocked"] });
			const same = () => {
				expect(key(run)).toEqual(rows);
				expect(rows[0]!.trouble).toBeDefined();
				expect(rows[1]!.trouble).toBeUndefined();
				expect(asks(run, task.id)).toEqual([]);
			};
			for (let pass = 0; pass < 3; pass += 1) run.later(61_000);
			same();
			// Read: both still hold (the wait unrecorded, no member); the report
			// stands until handled.
			run.invariant.items = [blocked];
			for (let pass = 0; pass < 3; pass += 1) run.later(61_000);
			same();
			expect(run.service.trouble(rows[0]!.trouble!)).toMatchObject({
				origin: "rule",
				blocking: true,
				ladder: { kind: "wait_unrecorded" },
			});
		});

		it("in direct talk: kept, not said, no trouble raised", async () => {
			const run = world();
			const task = run.service.newTask({ title: "止まる" });
			run.service.bindTask(task.id, [WORKER], "primary");
			run.status(WORKER, "working");
			run.status(WORKER, "idle");
			await tick();
			const row = () =>
				forMemberOf(run, task.id).filter((one) => one.kind === "no_progress");
			// Told to its member; its turn on it over, nothing moved: the
			// leader's audit.
			expect(row()[0]!.rungs?.map((one) => one.to)).toEqual(["member"]);
			run.status(WORKER, "working");
			run.status(WORKER, "idle");
			await tick();
			expect(asks(run, task.id)).toHaveLength(1);
			expect(asks(run, task.id)[0]).toContain("[member_ignored]");
			expect(asks(run, task.id)[0]).toContain("止まっています");
			// The person talks with the member while the leader's turn runs.
			run.status(ORCH, "working");
			run.service.setDirectTalk(WORKER, true);
			run.status(ORCH, "idle");
			expect(row()[0]!.rungs?.map((one) => one.to)).toEqual([
				"member",
				"leader",
			]);
			// At the master's rung: not raised while they talk.
			for (let pass = 0; pass < 3; pass += 1) run.later(61_000);
			expect(asks(run, task.id)).toHaveLength(1);
			expect(row()[0]!.rungs).toHaveLength(2);
			expect(troubleFor(run, row()[0]!)).toBeUndefined();
			expect(run.service.troubles()).toEqual([]);
		});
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
		).toThrow(/にはもう始めているもの/u);
		// It came up and is bound: still no ask.
		run.service.bindTask(task.id, [WORKER], "primary");
		finish!("started");
		await settle();
		run.status(WORKER, "working");
		expect(asks(run, task.id)).toHaveLength(1);
	});

	it("no_progress climbs its ladder once a rung: the member, then the leader's audit, then a rule-raised blocking trouble; a move is a new event", async () => {
		const run = world();
		const task = run.service.newTask({ title: "止まる" });
		run.service.bindTask(task.id, [WORKER], "primary");
		run.status(WORKER, "working");
		run.status(WORKER, "idle");
		expect(nags(run)).toHaveLength(1);
		await settle();
		const row = () =>
			forMemberOf(run, task.id).find((one) => one.kind === "no_progress");
		expect(row()!.rungs?.map((one) => one.to)).toEqual(["member"]);
		// Its turn on it ends, nothing changed: not told to the member again,
		// the leader's audit (counted when that turn is over).
		run.status(WORKER, "working");
		run.status(WORKER, "idle");
		expect(nags(run)).toHaveLength(1);
		expect(run.service.escalations()).toEqual([]);
		expect(asks(run, task.id)).toHaveLength(1);
		expect(asks(run, task.id)[0]).toContain("[member_ignored]");
		expect(run.service.taskStates().get(task.id)?.kind).toBe("checking");
		// While the leader's turn runs: nothing more.
		run.status(ORCH, "working");
		run.later(61_000);
		expect(nags(run)).toHaveLength(1);
		expect(asks(run, task.id)).toHaveLength(1);
		// Its turn ends with nothing moved: never a second audit — the
		// master's rung, a blocking trouble raised by the rule.
		run.status(ORCH, "idle");
		expect(row()!.rungs?.map((one) => one.to)).toEqual(["member", "leader"]);
		expect(asks(run, task.id)).toHaveLength(1);
		expect(nags(run)).toHaveLength(1);
		const troubles = () => run.service.troubles().filter(troubleOpen);
		expect(troubles()).toMatchObject([
			{
				origin: "rule",
				blocking: true,
				taskId: task.id,
				ladder: { kind: "no_progress" },
			},
		]);
		// Handled by 「再試行」 with the task moved (the leader set the
		// member going): the old event is gone, the new stop is told to the
		// member afresh.
		run.service.handleTrouble(troubles()[0]!.id, "retry");
		run.service.instructMember(task.id, "続けて");
		await settle();
		run.status(WORKER, "working");
		run.status(WORKER, "idle");
		await settle();
		expect(troubles()).toEqual([]);
		expect(nags(run)).toHaveLength(2);
		expect(row()!.rungs?.map((one) => one.to)).toEqual(["member"]);
	});

	it("the ladder run out, its report carries the member's and the leader's last words, as theirs: each the end of the turn that took what it was told; a long one cut, whole at the end (statiolake/project-items#205)", async () => {
		const run = world();
		const task = run.service.newTask({ title: "止まる" });
		run.service.bindTask(task.id, [WORKER], "primary");
		run.status(WORKER, "working");
		run.status(WORKER, "idle");
		expect(nags(run)).toHaveLength(1);
		await settle();
		// The member's turn on its notification: its words, the last of them.
		run.status(WORKER, "working");
		run.conversation(WORKER).say("見ています");
		run
			.conversation(WORKER)
			.say("CI の権限が足りないので進めない。\nリーダーに聞きたい。");
		run.status(WORKER, "idle");
		expect(asks(run, task.id)[0]).toContain("[member_ignored]");
		// The leader's turn on the audit: long words.
		const long = `原因はわからない。${"調査中。".repeat(700)}`;
		run.status(ORCH, "working");
		run.conversation(ORCH).say(long);
		run.status(ORCH, "idle");
		const [trouble] = run.service.troubles().filter(troubleOpen);
		expect(trouble).toMatchObject({
			origin: "rule",
			ladder: { kind: "no_progress" },
		});
		await settle();
		const markdown = run.service
			.troubles()
			.find((one) => one.id === trouble!.id)!.markdown;
		const section = markdown.slice(markdown.indexOf("## 最後のセリフ"));
		expect(section).toMatch(
			/### メンバー \[[^\]]+\]\(devhub:agent\/[^)]+\) \([^)]+ に伝えた\)\n\n> CI の権限が足りないので進めない。\n> リーダーに聞きたい。\n/u,
		);
		// Quoted as its last words: the end of that turn alone. Its earlier
		// words are in its account (what it did since it was told).
		expect(section).not.toContain("> 見ています");
		expect(section).toContain("[assistant] 見ています");
		expect(section).toContain(
			`> ${long.slice(0, QUOTED_WORDS_CHARS)}\n\n(ここまで ${String(QUOTED_WORDS_CHARS)} 字。全 ${String(long.length)} 字は末尾の「全文」に)`,
		);
		expect(section).toContain(`## 全文\n\n### リーダー`);
		expect(section.endsWith(`> ${long}`)).toBe(true);
	});

	it("the ladder run out, its report carries what each agent did after it was told, up to the raise: the member's turn, what the leader then did about it (its calls and words), and what the member did on the leader's words (statiolake/devhub#253)", async () => {
		const run = world();
		const task = run.service.newTask({ title: "止まる" });
		run.service.bindTask(task.id, [WORKER], "primary");
		run.status(WORKER, "working");
		run.status(WORKER, "idle");
		expect(nags(run)).toHaveLength(1);
		await settle();
		// The member's turn on its notification: nothing that settles it.
		run.status(WORKER, "working");
		run.conversation(WORKER).say("待っています");
		run.status(WORKER, "idle");
		expect(asks(run, task.id)[0]).toContain("[member_ignored]");
		// The leader's turn on the audit: it looks, writes to the member,
		// and ends — the event still stands.
		run.status(ORCH, "working");
		run.conversation(ORCH).act(`devhub --tell agent read ${WORKER}`);
		run.conversation(ORCH).say("メンバーは CI の結果を待っている。");
		run
			.conversation(ORCH)
			.act(`devhub --tell agent send ${WORKER} --text 進めて`);
		// The leader's words reach the member's conversation, and the
		// member answers them: after the turn that took the notification.
		run.conversation(WORKER).write("リーダーより: 進めて");
		run.conversation(WORKER).say("権限がないので進められません");
		run.conversation(ORCH).say("メンバーに進めるよう伝えた。");
		run.status(ORCH, "idle");
		const [trouble] = run.service.troubles().filter(troubleOpen);
		expect(trouble).toMatchObject({
			origin: "rule",
			ladder: { kind: "no_progress" },
		});
		await settle();
		const markdown = run.service
			.troubles()
			.find((one) => one.id === trouble!.id)!.markdown;
		const section = markdown.slice(markdown.indexOf("## 最後のセリフ"));
		const [, member, leader] = section.split(/^### /mu);
		expect(member).toMatch(/^メンバー /u);
		expect(leader).toMatch(/^リーダー /u);
		// The leader's part: what it did after it was asked, in order.
		expect(leader).toContain("> メンバーに進めるよう伝えた。");
		expect(leader).toContain("伝えてからしたこと");
		expect(leader).toContain(
			[
				`[tool] devhub --tell agent read ${WORKER} (succeeded)`,
				"[assistant] メンバーは CI の結果を待っている。",
				`[tool] devhub --tell agent send ${WORKER} --text 進めて (succeeded)`,
				"[assistant] メンバーに進めるよう伝えた。",
			].join("\n"),
		);
		// The member's part runs past the turn that took the notification,
		// to the raise: the leader's words to it, and its answer.
		expect(member).toContain("> 待っています");
		expect(member).toContain(
			[
				"[assistant] 待っています",
				"[user] リーダーより: 進めて",
				"[assistant] 権限がないので進められません",
			].join("\n"),
		);
	});

	it("the ladder run out with a member that said nothing and a leader fork whose words were kept when its turn ended: each said as it is (#205)", async () => {
		const started: string[] = [];
		const ends = new Map<string, (summary: string | undefined) => void>();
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
						// Its first response is in at once: the forks after it
						// need not wait for it (`ForkPool`, one first).
						cacheWrittenAt: run.clock.now,
					});
					return Promise.resolve(id);
				},
				finished: (id) =>
					new Promise((resolve) => {
						ends.set(id, (summary) => {
							resolve({
								over: true,
								text: summary,
								// Its account, read with its words when its turn
								// is read over (`forkTurnOf`).
								did: `[tool] devhub --tell agent read ${WORKER} (succeeded)\n[assistant] ${summary ?? ""}`,
							});
						});
					}),
				close: (id) => {
					run.agents.splice(
						run.agents.findIndex((one) => one.id === id),
						1,
					);
				},
			},
		});
		const lastWords = async (kind: string, end: () => Promise<void>) => {
			const task = run.service.newTask({ title: kind });
			run.service.bindTask(task.id, [WORKER], "primary");
			run.status(WORKER, "working");
			run.status(WORKER, "idle");
			await settle();
			await end();
			const trouble = run.service
				.troubles()
				.find((one) => troubleOpen(one) && one.taskId === task.id);
			expect(trouble, kind).toBeDefined();
			const markdown = trouble!.markdown;
			return markdown.slice(markdown.indexOf("## 最後のセリフ"));
		};
		// The member's turn ends saying nothing; the leader's fork says its
		// words, and closes: they are the rung's, kept when its turn ended.
		const silent = await lastWords("silent", async () => {
			run.status(WORKER, "working");
			run.status(WORKER, "idle");
			await settle();
			const fork = started.at(-1)!;
			run.status(fork, "working");
			run.status(fork, "idle");
			ends.get(fork)!("手が回らないのでマスターに任せる");
			await settle();
			// The next pass reads it over: the master's rung.
			run.service.observe();
			await settle();
		});
		expect(silent).toMatch(
			/### メンバー [^\n]+\n\n\(何も言わずにターンを終えた\)/u,
		);
		expect(silent).toMatch(
			// The fork is closed and has no name any more: its role alone,
			// never its id.
			/### リーダー \([^\n]+ に伝えた\)\n\n> 手が回らないのでマスターに任せる/u,
		);
		expect(run.agents.some((one) => one.id === started.at(-1))).toBe(false);
		// What the fork did is kept with its words: its conversation is
		// closed by the raise, and the report still carries it (devhub#253).
		expect(silent.slice(silent.indexOf("### リーダー"))).toContain(
			`伝えてからしたこと (伝えた後に受けた語・発言・実行した操作。この報告を上げた時点まで):\n\n\`\`\`text\n[tool] devhub --tell agent read ${WORKER} (succeeded)\n[assistant] 手が回らないのでマスターに任せる\n\`\`\``,
		);
	});

	it("the ladder run out, the words are read before the report is raised: none raised while they are read; DevHub restarting meanwhile, the next pass reads them again and raises it with them (#205)", async () => {
		/** The reads asked, each until the test answers it. */
		const reads: {
			agentId: string;
			answer: (words: TurnWords | "gone") => void;
		}[] = [];
		const lastWords = (agentId: string) =>
			new Promise<TurnWords | "gone">((resolve) => {
				reads.push({ agentId, answer: resolve });
			});
		const run = world({ ports: { lastWords } });
		const task = run.service.newTask({ title: "止まる" });
		run.service.bindTask(task.id, [WORKER], "primary");
		run.status(WORKER, "working");
		run.status(WORKER, "idle");
		await settle();
		run.status(WORKER, "working");
		run.status(WORKER, "idle");
		run.status(ORCH, "working");
		run.status(ORCH, "idle");
		// At the master's rung: its words are being read, nothing raised.
		expect(reads.map((one) => one.agentId)).toEqual([WORKER, ORCH]);
		expect(run.service.troubles()).toEqual([]);
		run.later(61_000);
		expect(reads).toHaveLength(2);
		// DevHub restarts before they come back: the reads go with it.
		const again = world({
			store: readBack(run),
			start: run.clock.now,
			ports: { lastWords },
		});
		again.service.observe();
		expect(reads).toHaveLength(4);
		reads[0]!.answer({ over: true, text: "古い読み" });
		reads[1]!.answer("gone");
		await settle();
		expect(again.service.troubles()).toEqual([]);
		reads[2]!.answer({ over: true, text: "手が止まっている理由はわからない" });
		reads[3]!.answer({ over: false, text: undefined });
		await settle();
		const [trouble] = again.service.troubles().filter(troubleOpen);
		expect(trouble).toMatchObject({
			origin: "rule",
			ladder: { kind: "no_progress" },
		});
		expect(trouble!.markdown).toContain("> 手が止まっている理由はわからない");
		expect(trouble!.markdown).toContain(
			"(伝えた語を受けたターンが終わっていない: 取っていないか、まだ動いている)",
		);
		expect(trouble!.markdown).not.toContain("古い読み");
		expect(again.service.troubles()).toHaveLength(1);
	});

	describe("a trouble the rule raised stands under one number: nothing more is told about its task until the person handles it", () => {
		/** The task's rule-raised troubles open, as the person sees them. */
		const raisedOn = (run: ReturnType<typeof world>, kind: string) =>
			run.service
				.troubles()
				.filter(
					(one) =>
						troubleOpen(one) &&
						one.origin === "rule" &&
						one.ladder?.kind === kind,
				);
		/** N more passes, the leader idle: nothing new for anyone. */
		const passes = (
			run: ReturnType<typeof world>,
			task: number,
			kind: string,
		) => {
			const [report] = raisedOn(run, kind);
			expect(report, kind).toBeDefined();
			const turns = asks(run, task).length;
			const told = run.to.length;
			for (let i = 0; i < 8; i += 1) {
				run.later(61_000);
				run.service.observe();
				expect(
					raisedOn(run, kind).map((one) => one.id),
					`pass ${String(i)}`,
				).toEqual([report!.id]);
			}
			expect(run.service.troubles()).toHaveLength(1);
			expect(asks(run, task)).toHaveLength(turns);
			expect(run.to).toHaveLength(told);
		};
		/** Task `id`'s member told, its turn and the leader's ending with nothing moved. */
		const toTheMaster = async (run: ReturnType<typeof world>) => {
			run.status(WORKER, "working");
			run.status(WORKER, "idle");
			await settle();
			run.status(WORKER, "working");
			run.status(WORKER, "idle");
			run.status(ORCH, "working");
			run.status(ORCH, "idle");
		};

		it("no_progress", async () => {
			const run = world();
			const task = run.service.newTask({ title: "止まる" });
			run.service.bindTask(task.id, [WORKER], "primary");
			await toTheMaster(run);
			expect(asks(run, task.id)).toHaveLength(1);
			passes(run, task.id, "no_progress");
			expect(nags(run)).toHaveLength(1);
		});

		it("handled by 「再試行」: closed at once, nothing for the leader; the event, standing still, is told again from its first responder", async () => {
			const run = world();
			const task = run.service.newTask({ title: "止まる" });
			run.service.bindTask(task.id, [WORKER], "primary");
			await toTheMaster(run);
			const [report] = raisedOn(run, "no_progress");
			const sent = run.sent.length;
			run.service.handleTrouble(report!.id, "retry");
			expect(run.service.trouble(report!.id)?.handled?.how).toBe("retry");
			for (let i = 0; i < 4; i += 1) {
				run.later(61_000);
				run.service.observe();
			}
			await settle();
			// No leader turn of the master's: the member's rung again, as new.
			expect(
				run.sent
					.slice(sent)
					.filter((one) => one.startsWith(`[task.notice] %${String(task.id)}`)),
			).toEqual([]);
			expect(nags(run)).toHaveLength(2);
			expect(raisedOn(run, "no_progress")).toEqual([]);
		});

		it("an agent's report's 「再試行」 closes it and asks its task to try again; one report stands on a task at a time", async () => {
			const run = world();
			const task = run.service.newTask({ title: "止まる" });
			run.service.bindTask(task.id, [WORKER], "primary");
			await toTheMaster(run);
			const [report] = raisedOn(run, "no_progress");
			const agents = run.service.fileTrouble({
				taskId: task.id,
				blocking: true,
				title: "devhub が読めない",
				markdown: "devhub が読めない",
				agentId: WORKER,
			});
			// One report stands on a task at a time (the oldest); the later
			// waits, and stands once the one before it is handled.
			const standing = () =>
				run.service
					.taskWire(run.service.task(task.id)!)
					.troubles?.map((one) => one.id);
			expect(standing()).toEqual([report!.id]);
			run.service.handleTrouble(report!.id, "close");
			expect(standing()).toEqual([agents.id]);
			const said = () =>
				[...run.to.map((one) => one.text), ...run.sent].join("\n");
			expect(said()).not.toContain("もう一度試してください");
			run.service.handleTrouble(agents.id, "retry");
			run.later(1_000);
			await settle();
			expect(troubleOpen(run.service.trouble(agents.id)!)).toBe(false);
			expect(said()).toContain(
				`${troubleRef(agents.id)}「devhub が読めない」にマスターが「再試行」を押した`,
			);
		});

		it("closed (「閉じる」): as if it had never been raised (statiolake/project-items#392): no agent turn, no profile run, nothing kept on the ledger; the task no longer held, and its event, still standing, nudged again from its first responder as the usual flow nudges", async () => {
			const summarized: string[] = [];
			const run = world({
				summarize: (prompt: string) => {
					summarized.push(prompt);
					return Promise.resolve("x");
				},
			});
			const task = run.service.newTask({ title: "止まる" });
			run.service.bindTask(task.id, [WORKER], "primary");
			await toTheMaster(run);
			const [report] = raisedOn(run, "no_progress");
			expect(report?.blocking).toBe(true);
			expect(nags(run)).toHaveLength(1);
			const sent = run.sent.length;
			const to = run.to.length;
			run.service.handleTrouble(report!.id, "close");
			expect(run.service.trouble(report!.id)?.handled?.how).toBe("close");
			// Handled in main: nothing for any agent at once — the raiser is
			// not told of a report that, closed, was never raised.
			expect(run.sent.slice(sent)).toEqual([]);
			expect(run.to.slice(to)).toEqual([]);
			// The ladder that climbed to it is not kept: no rung of the
			// master's, none of the rungs before it.
			expect(
				run.store
					.standings()
					.filter((one) => one.kind === "no_progress")
					.map((one) => one.rungs ?? []),
			).toEqual([[]]);
			// No longer held: the task is not waiting on the master.
			expect(
				run.service.taskWire(run.service.task(task.id)!).troubles,
			).toBeUndefined();
			for (let i = 0; i < 4; i += 1) {
				run.later(61_000);
				run.service.observe();
			}
			await settle();
			// The usual flow: the member's rung again, as a new event; no
			// leader turn of the master's.
			expect(
				run.sent
					.slice(sent)
					.filter((one) => one.startsWith(`[task.notice] %${String(task.id)}`)),
			).toEqual([]);
			expect(nags(run)).toHaveLength(2);
			expect(raisedOn(run, "no_progress")).toEqual([]);
			expect(summarized).toEqual([]);
		});

		it("closed quietly, a separate report's task of its own closes as when handled, with no agent turn", async () => {
			const run = world();
			const task = run.service.newTask({ title: "続ける" });
			run.service.bindTask(task.id, [WORKER], "primary");
			const report = run.service.fileTrouble({
				taskId: task.id,
				blocking: false,
				title: "遅い",
				markdown: "遅い",
				agentId: WORKER,
			});
			const own = report.taskId;
			expect(run.service.task(own)?.tracking).toBe(true);
			const sent = run.sent.length;
			const to = run.to.length;
			run.service.handleTrouble(report.id, "close");
			run.service.observe();
			await settle();
			// Closed and gone, as a handled report's task goes.
			expect(run.service.task(own)).toBeUndefined();
			// Nothing about it for any agent (the task it came from goes on
			// with its own life meanwhile).
			const about = (text: string) =>
				text.includes(`%${String(own)}`) ||
				text.includes(`trouble ${String(report.id)}`) ||
				text.includes("遅い");
			expect(run.sent.slice(sent).filter(about)).toEqual([]);
			expect(run.to.slice(to).filter((one) => about(one.text))).toEqual([]);
		});

		it("the master's words on a task its blocking report holds go by the task's own bar to its member at once; the report stands until handled", async () => {
			const run = world();
			const task = run.service.newTask({ title: "止まる" });
			run.service.bindTask(task.id, [WORKER], "primary");
			await toTheMaster(run);
			const [report] = raisedOn(run, "no_progress");
			const sent = run.sent.length;
			run.service.instruct(task.id, "キャッシュを消してもう一度");
			await settle();
			const carried = run.to.filter(
				(one) =>
					one.agent === WORKER &&
					one.text.includes("キャッシュを消してもう一度"),
			);
			expect(carried).toHaveLength(1);
			// The master's words: shown in the member's pane as the master's,
			// not as DevHub's own.
			expect(carried[0]!.origin).toBe("person-words");
			// Nothing for a leader turn about the report: the main leader's copy
			// of an instruction is all.
			expect(
				run.sent
					.slice(sent)
					.filter((one) => one.startsWith(`[task.notice] %${String(task.id)}`)),
			).toEqual([]);
			run.status(WORKER, "working");
			run.status(WORKER, "idle");
			await settle();
			expect(troubleOpen(run.service.trouble(report!.id)!)).toBe(true);
			expect(raisedOn(run, "no_progress").map((one) => one.id)).toEqual([
				report!.id,
			]);
		});

		it("the master's words on a task with no member that its blocking report holds go by the task's own bar to whoever receives them — the leader, at once (#180's one decision); the report stands", () => {
			const run = world();
			const task = run.service.newTask({ title: "誰もいない" });
			run.service.observe();
			run.status(ORCH, "working");
			run.status(ORCH, "idle");
			const [report] = raisedOn(run, "start_member");
			expect(report).toBeDefined();
			const wire = () => run.service.taskWire(run.service.task(task.id)!);
			expect(wire().instructTo).toBe("leader");
			expect(wire().troubles?.map((one) => one.id)).toEqual([report!.id]);
			run.service.instruct(task.id, "メンバーを立てて");
			const carried = run.to.filter(
				(one) =>
					one.agent === ORCH &&
					one.text ===
						`${injected("instruction_leader", { TASK: String(task.id), TITLE: task.title })}\nメンバーを立てて`,
			);
			expect(carried).toHaveLength(1);
			// The master's words: shown in the leader's pane, never hidden by
			// the band as DevHub's own (#187).
			expect(carried[0]!.origin).toBe("person-words");
			run.routerDone();
			run.service.observe();
			expect(troubleOpen(run.service.trouble(report!.id)!)).toBe(true);
		});

		it("start_member, nothing to deliver", () => {
			const run = world();
			const task = run.service.newTask({ title: "誰もいない" });
			run.service.observe();
			run.status(ORCH, "working");
			run.status(ORCH, "idle");
			expect(asks(run, task.id)).toHaveLength(1);
			passes(run, task.id, "start_member");
		});

		it("start_member handled by 「再試行」 gives it to the leader again at once, still holding; the turn over, still holding, the master's again under a new number", () => {
			const run = world();
			const task = run.service.newTask({ title: "誰もいない" });
			run.service.observe();
			run.status(ORCH, "working");
			run.status(ORCH, "idle");
			const [report] = raisedOn(run, "start_member");
			expect(report).toBeDefined();
			const before = asks(run, task.id).length;
			run.service.handleTrouble(report!.id, "retry");
			run.service.observe();
			expect(asks(run, task.id)).toHaveLength(before + 1);
			expect(raisedOn(run, "start_member")).toEqual([]);
			run.status(ORCH, "working");
			run.status(ORCH, "idle");
			const [again] = raisedOn(run, "start_member");
			expect(again?.id).toBeGreaterThan(report!.id);
			expect(asks(run, task.id)).toHaveLength(before + 1);
		});
	});

	it("no audit before the member's turn on its no_progress, however the rounds around the send read it (F10)", async () => {
		// The agents' round as it runs a send: the nag queued (`sending`),
		// then sent — taken while the model still says it is queued — and
		// reported, each step a projection, the clock moving as the rounds
		// do (300 ms). `after` is what the round that sent reports: the
		// status it read before the send, or the working the next reading
		// has. Read wrong, a member was stalled 0.3 s after the nag.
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
			// `read`: the round read the conversation now; false, it reports
			// what it read before its send (the round that sent).
			const round = (status: string, sending: boolean, read = true) => {
				const before = worker.written;
				run.setStatus(WORKER, status);
				if (!read) (worker as { written?: number }).written = before;
				(worker as { sending?: boolean }).sending = sending;
				run.clock.now += 300;
				run.service.observe();
			};
			const task = run.service.newTask({ title: "止まる" });
			run.service.bindTask(task.id, [WORKER], "primary");
			run.status(WORKER, "working");
			run.status(WORKER, "idle");
			expect(nags(run)).toHaveLength(1);
			// Queued: the next round sends it.
			round("idle", true);
			take!(true);
			await settle();
			round(after, false, false);
			await settle();
			// Its words queued were the nag itself, not a turn on it; the
			// round that sent read its facts before the write: held.
			expect(asks(run, task.id)).toEqual([]);
			// The member at it.
			round("working", false);
			await settle();
			expect(noticesOf(run, task.id)).toEqual([]);
			expect(asks(run, task.id)).toEqual([]);
			// Its turn on it ends with nothing changed: the leader's audit now.
			round("idle", false);
			await settle();
			expect(asks(run, task.id)).toHaveLength(1);
			expect(asks(run, task.id)[0]).toContain("[member_ignored]");
		}
	});

	it("a member whose turn on DevHub's words ends on a draft, read back by one idle reading, is not nagged: its draft is shown in that pass, never stalled (F-c)", async () => {
		// A turn that ends before any reading sees it at work (the puppet's
		// scripted member, a model's quick `task done`): the reading that
		// reads the nag back reads it idle, with its draft written.
		const run = world({ drafts: true });
		const task = run.service.newTask({ title: "仕上げ" });
		run.service.bindTask(task.id, [WORKER], "primary");
		run.status(WORKER, "working");
		run.status(WORKER, "idle");
		expect(nags(run)).toHaveLength(1);
		await settle();
		const done = await run.service.finishTask(task.id, {
			markdown: REVIEW_BODY,
			agentId: WORKER,
		});
		const id = done.escalation!.id;
		run.status(WORKER, "idle");
		await settle();
		// Shown in the pass that read the turn over: on the board.
		expect(escalationState(run.service.escalation(id)!)).toBe("open");
		expect(nags(run)).toHaveLength(1);
		// Its turn answers nothing more: the task waits on the person.
		for (let i = 0; i < 4; i += 1) {
			run.later(61_000);
			await settle();
		}
		expect(nags(run)).toHaveLength(1);
		expect(noticesOf(run, task.id)).toEqual([]);
		expect(asks(run, task.id)).toEqual([]);
		expect(run.service.troubles().filter((one) => troubleOpen(one))).toEqual(
			[],
		);
		expect(escalationState(run.service.escalation(id)!)).toBe("open");
	});

	it("a member whose task holds a draft is not nagged while the draft waits: the next move is DevHub's or the leader's, not the member's", async () => {
		const run = world({ drafts: true });
		const task = run.service.newTask({ title: "仕上げ" });
		// A leader's fork raises on it and works on: the task's draft, held
		// while its raiser works.
		const FORK = "f0f0f0f0-0000-4000-8000-000000000000";
		run.agents.push({
			...run.agents.find((one) => one.id === ORCH)!,
			id: FORK,
			name: "fork",
			status: "working",
		});
		const draft = run.raiseDraft({
			origin: "leader",
			kind: "question",
			recommendation: REC,
			taskId: task.id,
			title: "マージしてよいか",
			markdown: BODY,
			raisedBy: FORK,
		});
		// Its member bound at rest, then a turn of its own over.
		run.service.bindTask(task.id, [WORKER], "primary");
		run.status(WORKER, "working");
		run.status(WORKER, "idle");
		for (let i = 0; i < 3; i += 1) {
			run.later(61_000);
			await settle();
		}
		expect(isDraft(run.service.escalation(draft.id)!)).toBe(true);
		expect(nags(run)).toEqual([]);
		expect(noticesOf(run, task.id)).toEqual([]);
		// Its raiser gone: shown, and the member still not nagged.
		run.agents.splice(
			run.agents.findIndex((each) => each.id === FORK),
			1,
		);
		run.service.observe();
		expect(isPending(run.service.escalation(draft.id)!)).toBe(true);
		expect(nags(run)).toEqual([]);
	});

	it("nags again, not stalled, when the task moved since the nag", async () => {
		const run = world();
		const task = run.service.newTask({ title: "進む" });
		run.service.bindTask(task.id, [WORKER], "primary");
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

	it("a restart keeps the ladder: the member told before it is not told twice; its rung read back, the next is the leader's audit, once (F8)", async () => {
		const dir = makeTempDir("nag-");
		const first = world({ store: TaskStore.load(dir).store });
		const task = first.service.newTask({ title: "止まる" });
		first.service.bindTask(task.id, [WORKER], "primary");
		first.status(WORKER, "working");
		first.status(WORKER, "idle");
		await settle();
		expect(nags(first)).toHaveLength(1);
		first.store.flush();
		const second = world({ store: TaskStore.load(dir).store });
		const audits = () =>
			second.to.filter(
				(one) =>
					one.agent === ORCH &&
					one.text.startsWith(`[task.notice] %${String(task.id)}`) &&
					one.text.includes("[member_ignored]"),
			);
		expect(
			forMemberOf(second, task.id)
				.find((one) => one.kind === "no_progress")
				?.rungs?.map((one) => one.to),
		).toEqual(["member"]);
		observeAll(second.service, [followed(WORKER)]);
		second.status(WORKER, "working");
		second.status(WORKER, "idle");
		await settle();
		expect(nags(second)).toEqual([]);
		expect(audits()).toHaveLength(1);
		for (let pass = 0; pass < 3; pass += 1) second.later(61_000);
		expect(audits()).toHaveLength(1);
	});

	it("a commit the member made counts as the task moving: told again (a new event), not audited", async () => {
		let head = "a".repeat(40);
		const run = world({
			branchHeads: (_task, names) =>
				Promise.resolve(Object.fromEntries(names.map((name) => [name, head]))),
		});
		const task = run.service.newTask({ title: "コミットする" });
		run.service.bindTask(task.id, [WORKER], "primary");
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
		expect(asks(run, task.id)).toEqual([]);
		// The next turn commits nothing: the leader's audit.
		run.status(WORKER, "working");
		run.status(WORKER, "idle");
		await settle();
		await settle();
		expect(asks(run, task.id)).toHaveLength(1);
		expect(asks(run, task.id)[0]).toContain("[member_ignored]");
	});

	it("no_progress waiting for a slot gives way to an observed event for the member: the event goes, one at a time, no_progress last (F15)", async () => {
		const run = world({
			maxRunning: 1,
			items: [issue({ item: { repo: "acme/app", number: 1, url: ISSUE1 } })],
		});
		const busy = run.service.newTask({ title: "動いている" });
		run.service.bindTask(busy.id, [OTHER], "primary");
		run.status(OTHER, "working");
		const task = run.service.newTask({ title: "止まる", issue: ISSUE1 });
		run.service.bindTask(task.id, [WORKER], "primary");
		run.service.observe();
		await settle();
		expect(nags(run)).toEqual([]);
		// A comment arrives while no_progress waits behind the limit.
		commentOn(run, ISSUE1);
		run.status(OTHER, "idle");
		await settle();
		run.later(1_000);
		await settle();
		// The other task's run holds the one slot until its agent's facts
		// read it (`handover.ts`); the pass after frees it.
		run.later(1_000);
		await settle();
		expect(nags(run)).toEqual([]);
		expect(
			run.to.filter(
				(one) =>
					one.agent === WORKER &&
					// Said by where it is (event_comment).
					one.text.includes(`${ISSUE1}#issuecomment-1`),
			),
		).toHaveLength(1);
		expect(
			forMemberOf(run, task.id)
				.filter((one) => one.kind === "no_progress")
				.map((one) => one.rungs),
		).toEqual([undefined]);
		// Decided while the slot was full, judged again when it went.
		expect(
			run.logs.some((line) =>
				line.includes("dropped: its event is no longer the one in flight"),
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
			run.service.bindTask(busy.id, [OTHER], "primary");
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

	it("marks on the wire which tasks 処理中 are held for a slot (queued) and which run, as max_running counts them: the state stays 処理中", async () => {
		const started: number[] = [];
		const run = world({
			maxRunning: 1,
			runStart: (id) => {
				started.push(id);
				return Promise.resolve("started");
			},
		});
		const busy = run.service.newTask({ title: "動いている" });
		run.service.bindTask(busy.id, [OTHER], "primary");
		run.status(OTHER, "working");
		const next = run.service.newTask({ title: "次" });
		run.service.bindTask(next.id, [WORKER], "primary");
		run.service.runBackground(next.id, {
			verb: "agent-new",
			command: { verb: "agent-new", task: next.id },
		});
		await settle();
		const wire = () => run.service.wire();
		const of = (id: number) => wire().inProgress.find((one) => one.id === id);
		// Both 処理中; only the one waiting for the slot is marked.
		expect(of(busy.id)?.state).toBe("processing");
		expect(of(next.id)?.state).toBe("processing");
		expect(of(busy.id)?.queued).toBeUndefined();
		expect(of(next.id)?.queued).toBe(true);
		expect(started).toEqual([]);
		// The agent's row says it too, from the same fact.
		expect(wire().agentStates[WORKER]?.task).toEqual({
			id: next.id,
			title: "次",
			state: "processing",
			queued: true,
		});
		expect(wire().agentStates[OTHER]?.task?.queued).toBeUndefined();
		// The slot frees: it starts, and is marked no more.
		closeInStore(run, busy.id, "済み");
		run.service.observe();
		await settle();
		expect(started).toEqual([next.id]);
		expect(of(next.id)?.queued).toBeUndefined();
		expect(wire().agentStates[WORKER]?.task?.queued).toBeUndefined();
	});

	it("marks a start held in off (two slots, both taken) as queued, and none that runs", async () => {
		const run = world({
			mode: "off",
			runStart: () => Promise.resolve("started"),
		});
		const one = run.service.newTask({ title: "一" });
		run.service.bindTask(one.id, [OTHER], "primary");
		run.status(OTHER, "working");
		const two = run.service.newTask({ title: "二" });
		run.service.bindTask(two.id, [WORKER], "primary");
		run.status(WORKER, "working");
		const held = run.service.newTask({ title: "三" });
		run.service.runBackground(held.id, {
			verb: "agent-new",
			command: { verb: "agent-new", task: held.id },
		});
		await settle();
		const board = run.service.wire();
		expect(
			board.inProgress.map((task) => [task.id, task.state, task.queued]),
		).toEqual([
			[one.id, "processing", undefined],
			[two.id, "processing", undefined],
			[held.id, "processing", true],
		]);
		// Counted as before: the two running, the third accepted.
		expect(board.plan.run?.running).toEqual([one.id, two.id]);
		expect(board.plan.run?.accepted).toEqual([held.id]);
		expect(board.inProgressTasks).toBe(3);
	});

	it("gives the person's answer to a leader turn, not the member, even once the member works; one withdrawn meanwhile refuses the answer, saying so", async () => {
		const run = world();
		const task = run.service.newTask({ title: "移行" });
		run.service.bindTask(task.id, [WORKER], "primary");
		run.status(WORKER, "idle");
		const one = await run.raiseShown({
			origin: "leader",
			kind: "question",
			recommendation: REC,
			taskId: task.id,
			title: "いつ出すか",
			markdown: BODY,
			agentId: WORKER,
		});
		await run.service.answer(one.id, "別のプロファイルでやり直して");
		run.status(WORKER, "working");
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
		// Kept while the leader's turn carries it (not due: never sent
		// twice), consumed when that turn is over.
		expect(run.service.task(task.id)?.escalationAnswers).toHaveLength(1);
		run.status(ORCH, "working");
		run.status(ORCH, "idle");
		expect(run.service.task(task.id)?.escalationAnswers).toBeUndefined();
		// The next one, withdrawn as the member ran: the answer is refused.
		run.status(WORKER, "idle");
		const two = await run.raiseShown({
			origin: "leader",
			kind: "question",
			recommendation: REC,
			taskId: task.id,
			title: "次はいつ",
			markdown: BODY,
			agentId: WORKER,
		});
		run.status(WORKER, "working");
		await expect(run.service.answer(two.id, "あとで")).rejects.toThrow(
			/取り下げられた .*答えは送っていない/u,
		);
		expect(run.service.task(task.id)?.escalationAnswers).toBeUndefined();
	});

	it("gives answers in a row to the leader every one, in order: a later one never takes an earlier one's place", async () => {
		const run = world();
		const task = run.service.newTask({ title: "移行" });
		run.service.bindTask(task.id, [WORKER], "primary");
		run.status(WORKER, "idle");
		// The first, the leader's; the next two, DevHub's failures (shown at
		// once: a leader's draft waits while an answer is on its way).
		const ask = async (title: string) =>
			title === "いつ出すか"
				? await run.raiseShown({
						origin: "leader",
						kind: "question",
						recommendation: REC,
						taskId: task.id,
						title,
						markdown: BODY,
						agentId: WORKER,
					})
				: run.store.raiseByDevhub(
						{
							taskId: task.id,
							condition: {
								subject: `task ${String(task.id)}`,
								kind: "devhub_bug",
								marks: title,
							},
							title,
							markdown: BODY,
						},
						run.clock.now,
					).escalation;
		const words = ["月曜に出して", "staging に出して", "告知もして"];
		// The deliveries the leader acts on (it carries them: no copy besides).
		const given = () =>
			run.to
				.filter((one) => one.agent === ORCH && one.origin === "person-words")
				.flatMap((one) => words.filter((each) => one.text.includes(each)));
		// The first goes at once, to a leader turn about the task; while it
		// runs, the next two wait, both.
		const first = await ask("いつ出すか");
		await run.service.answer(first.id, words[0]!);
		expect(given()).toEqual([words[0]]);
		run.status(ORCH, "working");
		const second = await ask("どこに出すか");
		await run.service.answer(second.id, words[1]!);
		const third = await ask("告知は");
		await run.service.answer(third.id, words[2]!);
		// The first stays until its turn is over: carried, not due.
		expect(
			run.service
				.task(task.id)
				?.escalationAnswers?.map((one) => one.escalation),
		).toEqual([first.id, second.id, third.id]);
		expect(given()).toEqual([words[0]]);
		run.status(ORCH, "idle");
		expect(given()).toEqual(words.slice(0, 2));
		expect(
			run.service
				.task(task.id)
				?.escalationAnswers?.map((one) => one.escalation),
		).toEqual([second.id, third.id]);
		run.status(ORCH, "working");
		run.status(ORCH, "idle");
		expect(given()).toEqual(words);
		run.status(ORCH, "working");
		run.status(ORCH, "idle");
		expect(run.service.task(task.id)?.escalationAnswers).toBeUndefined();
	});

	/** A leader's proceed on a new task worked by WORKER, for an answer. */
	const askOn = (run: ReturnType<typeof world>, title: string) => {
		const task = run.service.newTask({ title });
		run.service.bindTask(task.id, [WORKER], "primary");
		return run.service.raise({
			origin: "leader",
			kind: "question",
			recommendation: REC,
			taskId: task.id,
			title,
			markdown: BODY,
			agentId: WORKER,
		});
	};
	const toldAnswer = (run: ReturnType<typeof world>, id: number) =>
		answerDeliveries(run, id);

	it("keeps the person's answer queued for a leader turn across a restart of DevHub, and tells it once (consumed only when its turn is over)", async () => {
		const dir = makeTempDir("answer-queued-");
		const first = world({
			store: TaskStore.load(dir).store,
			// The main leader has no session to fork yet: the answer's
			// turn waits in the queue for its init.
			forks: {
				problem: () => undefined,
				start: () =>
					Promise.reject(new NoRouterSession("no session to fork yet")),
				finished: () => Promise.resolve({ over: false, text: undefined }),
				close: () => undefined,
			},
		});
		const one = askOn(first, "移行");
		await first.service.answer(one.id, "月曜に出して");
		await tick();
		first.service.observe();
		await tick();
		expect(
			first.service.forkList().filter((each) => each.person === true),
		).toEqual([expect.objectContaining({ state: "queued" })]);
		expect(toldAnswer(first, one.id)).toEqual([]);
		// Carried: kept, and not due (never handed over twice).
		expect(first.service.task(one.taskId!)?.escalationAnswers).toHaveLength(1);
		expect(first.of("person.answered")).toHaveLength(1);
		first.store.flush();
		// DevHub restarts: the queue was memory, the answer is in the file.
		const second = world({ store: TaskStore.load(dir).store });
		await tick();
		expect(toldAnswer(second, one.id)).toHaveLength(1);
		second.routerDone();
		expect(second.service.task(one.taskId!)?.escalationAnswers).toBeUndefined();
		second.later(60_000);
		expect(toldAnswer(second, one.id)).toHaveLength(1);
	});

	it("gives the leader an answer an older DevHub kept as a `human.answered` event, with the person's words: converted once (version 5 to 7), never an empty line", async () => {
		const dir = makeTempDir("answer-v5-");
		const first = world({
			store: TaskStore.load(dir).store,
			forks: {
				problem: () => undefined,
				start: () =>
					Promise.reject(new NoRouterSession("no session to fork yet")),
				finished: () => Promise.resolve({ over: false, text: undefined }),
				close: () => undefined,
			},
		});
		const one = askOn(first, "移行");
		await first.service.answer(one.id, "月曜に出して");
		await tick();
		first.store.flush();
		// The file as version 5 kept it, before the person's types were
		// `person.*`: the event made at the answer.
		const path = join(dir, TASKS_FILE);
		const raw = JSON.parse(readFileSync(path, "utf8")) as {
			version: number;
			tasks: Record<string, unknown>[];
		};
		raw.version = 5;
		raw.tasks = raw.tasks.map((task) =>
			task["id"] === one.taskId
				? {
						...task,
						escalationAnswers: [
							{
								escalation: one.id,
								at: 1,
								event: {
									type: "human.answered",
									task: { id: one.taskId },
									escalationId: one.id,
									title: one.title,
									agents: [],
									answers: [{ text: "月曜に出して" }],
								},
							},
						],
					}
				: task,
		);
		writeFileSync(path, JSON.stringify(raw));
		const loaded = TaskStore.load(dir);
		expect(loaded.migrated?.join(" ")).toContain("converted to version 11");
		expect(readdirSync(dir)).toContain(`${TASKS_FILE}.v5.migrated`);
		const second = world({ store: loaded.store });
		await tick();
		const told = toldAnswer(second, one.id);
		expect(told).toHaveLength(1);
		expect(told[0]!.text).toContain("月曜に出して");
		expect(told[0]!.text).not.toContain("human.answered");
		second.routerDone();
		expect(second.service.task(one.taskId!)?.escalationAnswers).toBeUndefined();
	});

	it("keeps the person's answer a leader turn carries when its orchestrator stops before taking the words, and tells the next one", async () => {
		const hold = { on: false };
		const run = world({
			// The main leader's CLI never takes the words while `hold` is on.
			taken: (agent) =>
				agent === ORCH && hold.on ? new Promise(() => undefined) : undefined,
		});
		const one = askOn(run, "移行");
		hold.on = true;
		await run.service.answer(one.id, "月曜に出して");
		await tick();
		expect(toldAnswer(run, one.id)).toHaveLength(1);
		expect(
			run.service.forkList().filter((each) => each.person === true),
		).toEqual([expect.objectContaining({ state: "working" })]);
		// The orchestrator stops: its turn closes with its words untaken —
		// nothing consumed, the answer due again.
		run.service.release();
		run.later(1_000);
		expect(
			run.service.forkList().filter((each) => each.person === true),
		).toEqual([]);
		expect(run.service.task(one.taskId!)?.escalationAnswers).toHaveLength(1);
		expect(
			run.logs.some((line) =>
				line.includes("with words not taken: not counted, said again"),
			),
		).toBe(true);
		// The next orchestrator is told it, and its turn over consumes it.
		hold.on = false;
		run.service.assign(ORCH);
		run.later(1_000);
		expect(toldAnswer(run, one.id)).toHaveLength(2);
		run.routerDone();
		expect(run.service.task(one.taskId!)?.escalationAnswers).toBeUndefined();
		run.later(60_000);
		expect(toldAnswer(run, one.id)).toHaveLength(2);
	});

	it("consumes the person's answer a running leader turn carries when that turn is over, even after its orchestrator stopped", async () => {
		const run = world();
		const one = askOn(run, "移行");
		await run.service.answer(one.id, "月曜に出して");
		await tick();
		expect(toldAnswer(run, one.id)).toHaveLength(1);
		// The words taken, the turn ran: the router going ends it, counted.
		run.service.release();
		run.later(1_000);
		expect(run.service.task(one.taskId!)?.escalationAnswers).toBeUndefined();
		run.service.assign(ORCH);
		run.later(1_000);
		expect(toldAnswer(run, one.id)).toHaveLength(1);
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
		// Logged; the main leader is not told (only the master's answers
		// reach it).
		expect(
			run.to.filter(
				(one) =>
					one.agent === ORCH && one.text.includes(`%${String(drop.id)}「`),
			),
		).toEqual([]);
		expect(run.logs.some((line) => line.startsWith("[task.drop]"))).toBe(true);
	});

	it("says a new conversation comment on the task's Issue to its member, but not the first reading nor DevHub's own", async () => {
		const run = world({ items: [] });
		const task = run.service.newTask({ title: "API整理", issue: ISSUE_URL });
		run.service.bindTask(task.id, [WORKER], "primary");
		run.status(WORKER, "working");
		const commented = (count: number, body: string, devhub = false) => {
			run.invariant.items = [
				issue({
					comments: {
						count,
						last: {
							url: `${ISSUE_URL}#issuecomment-${String(count)}`,
							author: "carol",
							devhub,
							mine: false,
						},
					},
				}),
			];
			run.later(61_000);
		};
		const told = () =>
			run.to.filter(
				(one) =>
					one.agent === WORKER && one.text.includes("のコメントがあります"),
			);
		commented(3, "古いコメント");
		commented(4, "[devhub] 進捗を書いた", true);
		commented(5, "ここは仕様が違うのでは?");
		run.status(WORKER, "idle");
		await settle();
		// One message: the new comment only — the first reading is the
		// baseline, and DevHub's own moved it silently. It says where, not
		// the words: the member reads them to answer.
		expect(told()).toHaveLength(1);
		expect(told()[0]!.text).toContain(`${ISSUE_URL}#issuecomment-5 に carol`);
		expect(told()[0]!.text).not.toContain("ここは仕様が違うのでは?");
		expect(told()[0]!.text).not.toContain("issuecomment-3");
		expect(told()[0]!.text).not.toContain("issuecomment-4");
	});

	// A comment by the viewer (the person, or an agent with their token:
	// GitHub tells them apart by nothing) is said to nobody: told, it would
	// set the member running and withdraw the shown escalation, raised
	// again. Nor is it carried as the master's words: an agent's own gh
	// comment would come back to it as the master's. Another's comment
	// waits while the escalation is open, as ever.
	it("says the viewer's own comment on the task's Issue to nobody, never as the master's words, keeping the shown escalation; another's waits while the escalation is open", async () => {
		const run = world({ items: [] });
		const task = run.service.newTask({ title: "API整理", issue: ISSUE_URL });
		run.service.bindTask(task.id, [WORKER], "primary");
		run.status(WORKER, "working");
		const commented = (count: number, author: string, _body: string) => {
			run.invariant.items = [
				issue({
					comments: {
						count,
						last: {
							url: `${ISSUE_URL}#issuecomment-${String(count)}`,
							author,
							devhub: false,
							mine: author === "me",
						},
					},
				}),
			];
			run.later(61_000);
		};
		const told = () =>
			run.to.filter(
				(one) =>
					one.agent === WORKER && one.text.includes("のコメントがあります"),
			);
		const fromMaster = () =>
			run.to.filter(
				(one) => one.agent === WORKER && one.text.includes("マスターが "),
			);
		commented(3, "carol", "古いコメント");
		const one = run.raiseDraft({
			origin: "leader",
			kind: "question",
			recommendation: REC,
			taskId: task.id,
			title: "進めてよいか",
			markdown: BODY,
		});
		run.status(WORKER, "idle");
		run.routerDone();
		await settle();
		const state = () => escalationState(run.service.escalation(one.id)!);
		expect(state()).toBe("open");
		commented(4, "me", "メモ: 先に API を見る");
		await settle();
		expect(fromMaster()).toEqual([]);
		expect(told()).toEqual([]);
		expect(state()).toBe("open");
		// Another's comment waits while it is open.
		commented(5, "carol", "ここは仕様が違うのでは?");
		await settle();
		expect(told()).toEqual([]);
		expect(state()).toBe("open");
		// The member's own run withdraws it, as ever.
		run.status(WORKER, "working");
		run.later(1_000);
		await settle();
		expect(state()).toBe("withdrawn");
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
		run.service.bindTask(task.id, [WORKER], "primary");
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
					last: {
						author: "carol",
						devhub: false,
						mine: false,
					},
				},
			}),
		];
		run.later(1_000);
		await settle();
		// Nobody moved it: told so first, by resuming it.
		expect(starts[0]).toEqual({
			verb: "agent-resume",
			command: {
				verb: "agent-resume",
				session: WORKER,
				prompt: expect.stringMatching(
					/^システム: %\d+: 作業が止まっています/su,
				),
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
			/エージェントが動く様子がなかったので手放しました/u,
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
		run.service.bindTask(task.id, [WORKER], "primary");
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
					/^システム: %\d+: .* のコメントがあります。読んで、妥当かどうかを確認した上で対応してください/su,
				),
			},
		});
		// Taken: the event is delivered, and is not sent again.
		expect(
			forMemberOf(run, task.id)
				.filter((one) => one.kind === "comment")
				.map((one) => one.rungs?.length),
		).toEqual([1]);
		run.later(1_000);
		await settle();
		expect(
			starts
				.slice(2)
				.some((one) =>
					String(one.command["prompt"]).includes("のコメントがあります"),
				),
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
				run.service.succeedTaskAgent(taskId, WORKER, NEW);
				return Promise.resolve("resumed");
			},
		});
		const task = run.service.newTask({ title: "再開" });
		taskId = task.id;
		run.service.bindTask(task.id, [WORKER], "primary");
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
		// no second resume, no no_progress, the task 処理中.
		for (let i = 0; i < 3; i += 1) {
			run.later(15);
			await settle();
		}
		expect(starts).toHaveLength(1);
		expect(
			run.to.filter((one) => one.text.includes("作業が止まっています")),
		).toEqual([]);
		expect(run.service.taskStates().get(task.id)?.kind).toBe("processing");
		run.status(NEW, "working");
		// Seen at work: the hold is over. Its turn ends idle: now no_progress.
		run.status(NEW, "idle");
		await settle();
		expect(starts).toHaveLength(1);
		expect(
			run.to.filter(
				(one) => one.agent === NEW && one.text.includes("作業が止まっています"),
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
				run.service.succeedTaskAgent(taskId, WORKER, NEW);
				return Promise.resolve("resumed");
			},
		});
		const task = run.service.newTask({ title: "再開" });
		taskId = task.id;
		run.service.bindTask(task.id, [WORKER], "primary");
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
		run.service.bindTask(busy.id, [OTHER], "primary");
		run.status(OTHER, "working");
		const task = run.service.newTask({ title: "次" });
		const start = {
			verb: "agent-new" as const,
			command: { verb: "agent-new", task: task.id },
		};
		run.service.runBackground(task.id, start);
		expect(() => run.service.runBackground(task.id, start)).toThrow(
			/にはもう始めているもの/u,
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
			let failing = hold;
			// The first messages of the forks that failed: not a turn that ended.
			let failed = 0;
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
						hold && failing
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
			run.service.bindTask(task.id, [WORKER], "primary");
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
			// The member's turn on the words it is left with ends: nobody at
			// work on the task, the one-off is due.
			run.status(WORKER, "idle");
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
			// held stays due, the one-off with it. The failure is DevHub's
			// own, on the アプリ内通知 (handler_failed), never the board;
			// 「再試行」 tries the held deliveries again.
			if (hold) {
				const failures = [...run.notices.entries()].filter(([key]) =>
					key.startsWith("orchestrator:step:handler_failed:"),
				);
				expect(failures.length, run.logs.join("\n")).toBeGreaterThan(0);
				expect(
					run.service.board().filter((each) => each.origin === "devhub"),
				).toEqual([]);
				failing = false;
				failed = firsts.length;
				for (const [, one] of failures) one.retry?.();
				for (let round = 0; round < 6; round += 1) {
					for (const id of [...started]) {
						run.status(id, "working");
						run.status(id, "idle");
						ends.get(id)?.(true);
						ends.delete(id);
					}
					run.routerDone();
					await settle();
					run.later(1_000);
					await settle();
				}
			}
			const told = [
				...firsts.slice(failed),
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
			).toThrow(/にはもう始めているもの/u);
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
			// A deadline passed beside it is no event (a mark on the board):
			// nothing of it goes to the leader either.
			if (beside !== "alone")
				expect(
					run.to
						.slice(at)
						.filter(
							(each) =>
								each.agent === ORCH && each.text.includes("deadline_passed"),
						),
				).toEqual([]);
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
		run.service.bindTask(busy.id, [OTHER], "primary");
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

	it("gives the answer to a permission prompt to a leader turn about the task, like every answer (the leader answers the CLI, agent answer)", async () => {
		const run = world();
		const task = run.service.newTask({ title: "掃除" });
		run.service.bindTask(task.id, [WORKER], "primary");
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
			.find((one) => one.subject?.startsWith("permission ") === true)!;
		await run.service.answer(raised.id, "Allow once", "Allow once");
		expect(run.of("person.answered")).toHaveLength(1);
		expect(run.service.task(task.id)?.escalationAnswers).toMatchObject([
			{ escalation: raised.id },
		]);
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
		const overdue = [
			{ id: 3, blocks: [4] },
			{ id: 8, blocks: [4, 7] },
		];
		expect(orderInversions([1, 2, 3, 4, 5], states, overdue)).toEqual([
			"%1 (待機) が %3 (処理中) より上",
			"%2 (回答待ち) が %3 (処理中) より上",
			"%4 (確認中: gate=3,8 予定超過) が %5 (処理中) より上",
		]);
		// Stuck ones last, closed ones skipped: nothing to say.
		expect(orderInversions([9, 3, 5, 1, 2], states, [])).toEqual([]);
	});

	it("says at most six, then a count", () => {
		const order = Array.from({ length: 9 }, (_, at) => at + 1);
		const states = new Map<number, string>(
			order.map((id) => [id, id === 9 ? "processing" : "waiting"]),
		);
		const out = orderInversions(order, states, []);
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
			kind: "question",
			taskId,
			title: "待っているもの",
			markdown: BODY,
			agentId: WORKER,
		});

	it("a no_progress decided before the member escalated is dropped when its turn comes behind max_running, not sent", async () => {
		const run = world({ maxRunning: 1 });
		const busy = run.service.newTask({ title: "動いている" });
		run.service.bindTask(busy.id, [OTHER], "primary");
		run.status(OTHER, "working");
		const task = run.service.newTask({ title: "止まる" });
		run.service.bindTask(task.id, [WORKER], "primary");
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
				(line) => line.includes("event to") && line.includes("dropped"),
			),
		).toBe(true);
	});

	it("a screening sent to the router, its turn never seen at work, is DevHub's own failure on the アプリ内通知, naming the task; the re-check withdraws it; so does one the router is at", async () => {
		const run = world();
		const task = run.service.newTask({ title: "移行" });
		run.service.bindTask(task.id, [WORKER], "primary");
		const one = report(run, task.id);
		run.later(1_000);
		await settle();
		run.later(59 * 60_000);
		await settle();
		expect(escalationState(run.service.escalation(one.id)!)).toBe("screening");
		expect([...run.notices.keys()]).toContain(
			`orchestrator:step:router_turn_unseen:%${String(task.id)}`,
		);
		expect(run.service.troubles()).toEqual([]);
		run.later(2 * 60_000);
		await settle();
		expect(escalationState(run.service.escalation(one.id)!)).toBe("screening");
		run.service.recheck();
		await settle();
		expect(escalationState(run.service.escalation(one.id)!)).toBe("withdrawn");
		const busy = world();
		const other = busy.service.newTask({ title: "別件" });
		busy.service.bindTask(other.id, [WORKER], "primary");
		const two = report(busy, other.id);
		busy.later(1_000);
		await settle();
		busy.status(ORCH, "working");
		busy.later(61 * 60_000);
		busy.service.recheck();
		await settle();
		// No turn keeps it from the re-check: its verdict, if one comes, finds
		// it withdrawn and its member told to look again.
		expect(escalationState(busy.service.escalation(two.id)!)).toBe("withdrawn");
	});

	it("the re-check: a screening waiting for a leader slot is withdrawn all the same", async () => {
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
						// Its first response is in at once: the forks after it
						// need not wait for it (`ForkPool`, one first).
						cacheWrittenAt: run.clock.now,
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
		// The first fork's first response is read: the rest start with it.
		run.service.observe();
		await settle();
		expect(started).toHaveLength(FORK_CAP);
		const task = run.service.newTask({ title: "移行" });
		run.service.bindTask(task.id, [WORKER], "primary");
		const one = report(run, task.id);
		run.service.observe();
		await settle();
		expect(started).toHaveLength(FORK_CAP);
		run.service.recheck();
		await settle();
		expect(escalationState(run.service.escalation(one.id)!)).toBe("withdrawn");
		// A verdict that comes after is refused, saying the re-check withdrew it.
		expect(() =>
			run.service.screen(one.id, {
				verdict: "release",
				by: "leader-1",
				reason: "遅れた判定",
			}),
		).toThrow(
			new RegExp(
				`^!${String(one.id)} はマスターの再確認 \\(${RECHECK_NOTE}\\) で取り下げ.*escalation reraise ${String(one.id)}`,
				"u",
			),
		);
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
		run.service.bindTask(task.id, [WORKER], "primary");
		run.status(WORKER, "working");
		run.service.instruct(task.id, "この崩れを直して\n\n![崩れ](shot.png)", [
			shot,
		]);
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
		// A picture alone, placed by its name, is an instruction; nothing at all is not.
		run.service.instruct(task.id, "![崩れ](shot.png)", [shot]);
		expect(run.to.at(-1)?.pictures).toHaveLength(1);
		expect(() => run.service.instruct(task.id, "  ")).toThrow(
			/指示には言葉か画像を付けてください/u,
		);
	});

	it("refuses a picture a model cannot read, keeping nothing and sending nothing", () => {
		const run = world();
		const task = run.service.newTask({ title: "画面" });
		run.service.bindTask(task.id, [WORKER], "primary");
		expect(() =>
			run.service.instruct(task.id, "見て ![](logo.svg)", [
				{ name: "logo.svg", bytes: SVG },
			]),
		).toThrow(/logo\.svg は PNG、JPEG、GIF、WebP の画像ではありません/u);
		expect(run.service.task(task.id)?.instruction).toBeUndefined();
		expect(() => kept(run, "tasks", task.id)).toThrow();
		expect(run.to.filter((one) => one.agent === WORKER)).toEqual([]);
	});

	it("an instruction's wait with it across a restart, and go when it goes", () => {
		const dir = makeTempDir("pictures-held-");
		const first = world({ store: TaskStore.load(dir).store });
		const task = first.service.newTask({ title: "画面" });
		first.service.bindTask(task.id, [WORKER], "primary");
		first.status(WORKER, "working");
		// The person talks with the member: DevHub's words wait.
		first.service.setDirectTalk(WORKER, true);
		first.service.instruct(task.id, "これを見て ![](shot.png)", [shot]);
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
		// Its save written now, not into the folder once it is removed.
		second.store.flush();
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
		run.service.bindTask(busy.id, [OTHER], "primary");
		run.status(OTHER, "working");
		const task = run.service.newTask({ title: "再開" });
		run.service.bindTask(task.id, [WORKER], "primary");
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
		run.service.instruct(task.id, "続きをこの画面から ![](shot.png)", [shot]);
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
		run.service.bindTask(task.id, [WORKER], "primary");
		return run.service.raise({
			origin: "leader",
			kind: "question",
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
		await run.service.answer(
			one.id,
			"この画面のとおりに ![](shot.png)",
			undefined,
			[shot],
		);
		await tick();
		const paths = kept(run, "escalations", one.id);
		expect(paths).toEqual([expect.stringMatching(/answer-\d+-1\.png$/u)]);
		expect(run.to.filter((each) => each.agent === WORKER)).toEqual([]);
		const told = answerDeliveries(run, one.id);
		expect(told).toHaveLength(1);
		expect(told[0]!.pictures).toEqual(paths);
		expect(told[0]!.text).toContain("マスターの添付画像 1 枚");
	});

	it("an option pressed with pictures sends both: the option, and the pictures as its supplement", async () => {
		const run = world({ strictContact: true });
		const task = run.service.newTask({ title: "移行" });
		run.service.bindTask(task.id, [WORKER], "primary");
		const one = run.service.raise({
			origin: "leader",
			kind: "question",
			recommendation: { ...REC, option: "A 案" },
			taskId: task.id,
			agentId: WORKER,
			title: "どちら",
			markdown: BODY,
			options: ["A 案", "B 案"],
		});
		await run.service.answer(one.id, "![](shot.png)", "B 案", [shot]);
		await tick();
		const told = run.to.filter((each) => each.agent === ORCH && each.pictures);
		expect(told).toHaveLength(1);
		expect(told[0]!.pictures).toEqual(kept(run, "escalations", one.id));
	});

	it("an answer's wait for the leader across a restart, kept in the file by their paths", async () => {
		const dir = makeTempDir("pictures-answer-");
		const first = world({
			store: TaskStore.load(dir).store,
			strictContact: true,
		});
		const one = raiseOn(first, "移行");
		// No orchestrator runs: the answer waits for one.
		first.service.release();
		await first.service.answer(
			one.id,
			"この画面のとおりに ![](shot.png)",
			undefined,
			[shot],
		);
		const paths = kept(first, "escalations", one.id);
		first.store.flush();
		const raw = readFileSync(join(dir, TASKS_FILE), "utf8");
		expect(raw).toContain(paths[0]!);
		// The bytes are kept once, in the folder: never in the file.
		expect(raw).not.toContain(Buffer.from(PNG).toString("base64"));
		const second = world({ store: TaskStore.load(dir).store });
		await tick();
		const told = answerDeliveries(second, one.id);
		expect(told).toHaveLength(1);
		expect(told[0]!.pictures).toEqual(paths);
		// Its save written now, not into the folder once it is removed.
		second.store.flush();
	});

	it("refuses pictures where no model reads them: 「完了」 on a done closes by rule", async () => {
		const run = world();
		const task = run.service.newTask({ title: "移行" });
		run.service.bindTask(task.id, [WORKER], "primary");
		const done = await run.service.finishTask(task.id, {
			markdown: REVIEW_BODY,
			agentId: WORKER,
		});
		const one = done.escalation!;
		await expect(
			run.service.answer(one.id, "完了 ![](shot.png)", "完了", [shot]),
		).rejects.toThrow(
			/画像はリーダーにも渡らない: 誰にも読まれないので付けられない/u,
		);
		// Put back as it was: still open, the task not closed, nothing kept.
		expect(run.service.escalation(one.id)?.answer).toBeUndefined();
		expect(run.service.task(task.id)).toBeDefined();
		expect(() => kept(run, "escalations", one.id)).toThrow();
		// 直してほしい goes to the leader: pictures go with it.
		await run.service.answer(
			one.id,
			"ここが違う ![](shot.png)",
			"直してほしい",
			[shot],
		);
		expect(kept(run, "escalations", one.id)).toHaveLength(1);
	});

	it("keeps pictures on an answer to a CLI's question for the leader, like every answer's (none goes straight to the CLI)", async () => {
		const run = world();
		const task = run.service.newTask({ title: "移行" });
		run.service.bindTask(task.id, [WORKER], "primary");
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
		await run.service.answer(asked.id, "一括 ![](shot.png)", "一括", [shot]);
		expect(kept(run, "escalations", asked.id)).toHaveLength(1);
		expect(run.service.escalation(asked.id)?.answer?.option).toBe("一括");
	});

	it("refuses pictures their words do not place, or two of one name, keeping and sending nothing", async () => {
		const run = world({ strictContact: true });
		const task = run.service.newTask({ title: "画面" });
		run.service.bindTask(task.id, [WORKER], "primary");
		expect(() =>
			run.service.instruct(task.id, "この崩れを直して", [shot]),
		).toThrow(/shot\.png/u);
		expect(() =>
			run.service.instruct(task.id, "![](shot.png)", [shot, shot]),
		).toThrow(/shot\.png/u);
		expect(() => kept(run, "tasks", task.id)).toThrow();
		expect(run.to.filter((one) => one.agent === WORKER)).toEqual([]);
		const one = raiseOn(run, "移行");
		await expect(
			run.service.answer(one.id, "この画面のとおりに", undefined, [shot]),
		).rejects.toThrow(/shot\.png/u);
		expect(run.service.escalation(one.id)?.answer).toBeUndefined();
	});

	it("points each placed picture at its kept copy in the words that go", () => {
		const run = world();
		const task = run.service.newTask({ title: "画面" });
		run.service.bindTask(task.id, [WORKER], "primary");
		run.status(WORKER, "working");
		run.service.instruct(task.id, "ここ ![崩れ](shot.png) を直して", [shot]);
		const [path] = kept(run, "tasks", task.id);
		const told = run.to.filter(
			(one) => one.agent === WORKER && one.text.includes("を直して"),
		);
		expect(told).toHaveLength(1);
		expect(told[0]!.text).toContain(`![崩れ](<${path!}>)`);
		expect(told[0]!.text).not.toContain("](shot.png)");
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
		run.service.bindTask(task.id, [WORKER], "primary");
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
			run.service
				.board()
				.filter((one) => one.subject?.startsWith("question ") === true),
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
		// Raised with the member stopped: shown at once, to the screener,
		// which off pauses; on for a pass, it is on the board.
		run.status(WORKER, "idle");
		const own = run.service.raise({
			origin: "leader",
			kind: "question",
			recommendation: REC,
			taskId: task.id,
			title: "進める?",
			markdown: BODY,
		});
		expect(escalationState(run.service.escalation(own.id)!)).toBe("screening");
		run.service.setMode("full");
		run.service.observe();
		expect(escalationState(run.service.escalation(own.id)!)).toBe("open");
		run.service.setMode("off");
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
		run.service.bindTask(task.id, [WORKER], "primary");
		const one = run.service.raise({
			origin: "leader",
			kind: "question",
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

	it("withdraws a question the person is typing an answer to all the same (no escalation shown while the member runs): their answer, sent, is refused saying so", async () => {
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
		expect(run.service.escalation(one.id)?.withdrawn).toBeDefined();
		await expect(run.service.answer(one.id, "よい")).rejects.toThrow(
			/取り下げられた/u,
		);
	});
});

describe("the agents' conversations, as the service's tests keep them", () => {
	it("records only what an agent took, keeps them across a restart of DevHub, and drops what a CLI restart took away", async () => {
		let took = true;
		const run = world({ taken: () => Promise.resolve(took) });
		const task = run.service.newTask({ title: "移行" });
		run.service.bindTask(task.id, [WORKER], "primary");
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
		expect(() => run.service.bindTask(task.id, [WORKER], "primary")).toThrow(
			/を %1 に付けていません: ターミナル \(TUI\) のエージェントは Orchestrator の管理下に置けません/u,
		);
		expect(run.service.task(task.id)!.agents).toEqual([]);
	});

	it("bound from before, holds its task 待機 (端末エージェント): nothing goes to it, nor to the leader about it, however long; the question on it stands however long (as any other)", async () => {
		const run = world({
			managed: true,
			worker: { status: "idle", presentation: "tui" },
		});
		const task = run.service.newTask({ title: "移行" });
		const asked = run.service.raise({
			origin: "leader",
			kind: "question",
			recommendation: REC,
			taskId: task.id,
			title: "トークン",
			markdown: BODY,
		});
		// Bound before a terminal was refused (the store kept it).
		run.store.bind(
			task.id,
			[{ agentId: WORKER, name: "agent w" }],
			0,
			"primary",
		);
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
		expect(run.service.escalation(asked.id)?.withdrawn).toBeUndefined();
	});

	it("bound from before, gives the person's answer to the question on its task to a leader turn about the task, like every answer: nothing goes to the terminal", async () => {
		const run = world({
			managed: true,
			worker: { status: "idle", presentation: "tui" },
		});
		const task = run.service.newTask({ title: "移行" });
		const asked = run.service.raise({
			origin: "leader",
			kind: "question",
			options: ["済ませた", "できない"],
			recommendation: { ...REC, option: "済ませた" },
			taskId: task.id,
			title: "鍵",
			markdown: BODY,
		});
		run.store.bind(
			task.id,
			[{ agentId: WORKER, name: "agent w" }],
			0,
			"primary",
		);
		run.to.length = 0;
		run.service.observe();
		await run.service.answer(asked.id, "済ませた", "済ませた");
		expect(run.service.task(task.id)?.escalationAnswers).toMatchObject([
			{ escalation: asked.id },
		]);
		expect(run.to.filter((one) => one.agent === WORKER)).toEqual([]);
	});

	it("bound from before, takes a question raised for its task (its answer is a leader turn's, never the terminal's)", () => {
		const run = world({
			managed: true,
			worker: { status: "idle", presentation: "tui" },
		});
		const task = run.service.newTask({ title: "移行" });
		run.store.bind(
			task.id,
			[{ agentId: WORKER, name: "agent w" }],
			0,
			"primary",
		);
		const asked = run.service.raise({
			origin: "leader",
			kind: "question",
			recommendation: REC,
			taskId: task.id,
			title: "トークン",
			markdown: BODY,
		});
		expect(escalationState(run.service.escalation(asked.id)!)).toBe("open");
	});

	it("bound from before, says on the board that an instruction kept for it waits, and its working screen is not 処理中", () => {
		const run = world({
			managed: true,
			worker: { status: "working", presentation: "tui" },
		});
		const task = run.service.newTask({ title: "移行" });
		// Words kept for a member before any was bound: the leader's (the
		// master's go to the leader then, project-items#180).
		run.service.instructMember(task.id, "テストを足して");
		run.store.bind(
			task.id,
			[{ agentId: WORKER, name: "agent w" }],
			0,
			"primary",
		);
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

	it("bound from before, refuses words for its task at the door: the person's, the leader's; an answer goes to a leader turn as every answer", async () => {
		const run = world({
			managed: true,
			worker: { status: "idle", presentation: "tui" },
		});
		const task = run.service.newTask({ title: "移行" });
		const asked = run.service.raise({
			origin: "leader",
			kind: "question",
			recommendation: REC,
			taskId: task.id,
			title: "トークン",
			markdown: BODY,
		});
		run.store.bind(
			task.id,
			[{ agentId: WORKER, name: "agent w" }],
			0,
			"primary",
		);
		const refused =
			/^%1 の(指示|メンバーへの言葉)は届けられません: このタスクの agent \(agent \w+\) は端末 \(TUI\) で動いています。端末で直接伝えるか、agent send [0-9a-f]+ --text "…" で端末に送ってください \(今の作業を中断してすぐ打ち込まれ、タスクの指示にはなりません\)。DevHub に任せるなら GUI のあるプロファイルで起動し直してください \(agent new、task bind\)。何も変えていません。$/u;
		// The leader is never pointed at agent send: that is the person's.
		const refusedLeader =
			/^%1 のメンバーへの言葉は届けられません: このタスクは人が端末 \(TUI\) で進めています。リーダーからは何も送らず、人が GUI で起動し直すのを待ってください。何も変えていません。$/u;
		expect(() => run.service.instruct(task.id, "テストを足して")).toThrow(
			refused,
		);
		expect(() => run.service.instructMember(task.id, "続けて")).toThrow(
			refusedLeader,
		);
		expect(() => run.service.instructMember(task.id, "続けて")).not.toThrow(
			/agent send/u,
		);
		// On the board: only the person answers it, and their answer is a
		// leader turn's.
		await expect(
			run.service.answerFor(asked.id, YES_REPLY, {
				agentId: ORCH,
				reason: "r",
			}),
		).rejects.toThrow(/答えるのはマスターだけです/u);
		expect(run.service.task(task.id)!.instruction).toBeUndefined();
		await run.service.answer(asked.id, YES_REPLY, YES_REPLY);
		expect(run.service.task(task.id)?.escalationAnswers).toMatchObject([
			{ escalation: asked.id },
		]);
	});

	it("bound from before, takes a done report and a trouble: 「完了」 closes the task, the re-check withdraws the report but not the trouble", async () => {
		const run = world({
			managed: true,
			worker: { status: "idle", presentation: "tui" },
		});
		const task = run.service.newTask({ title: "移行" });
		run.store.bind(
			task.id,
			[{ agentId: WORKER, name: "agent w" }],
			0,
			"primary",
		);
		const report = (await run.service.finishTask(task.id, {
			markdown: REVIEW_BODY,
		}))!.escalation!;
		expect(report.kind).toBe("done");
		run.service.observe();
		expect(run.service.escalation(report.id)?.withdrawn).toBeUndefined();
		run.service.recheck();
		expect(run.service.escalation(report.id)?.withdrawn?.note).toBe(
			RECHECK_NOTE,
		);
		// A trouble (`devhub --tell trouble new --blocking`): no re-check takes it.
		const trouble = run.service.fileTrouble({
			taskId: task.id,
			blocking: true,
			title: "不具合",
			markdown: BODY,
		});
		run.later(61 * 60_000);
		run.service.recheck();
		expect(troubleOpen(run.service.trouble(trouble.id)!)).toBe(true);
		run.service.handleTrouble(trouble.id, "close");
		const again = (await run.service.finishTask(task.id, {
			markdown: REVIEW_BODY,
		}))!.escalation!;
		await run.service.answer(again.id, "完了", "完了");
		await tick();
		expect(run.service.taskFinished(task.id)).toBe(true);
	});

	it("bound from before, gives 「直してほしい」 on its done report to a leader turn about the task", async () => {
		const run = world({
			managed: true,
			worker: { status: "idle", presentation: "tui" },
		});
		const task = run.service.newTask({ title: "移行" });
		run.store.bind(
			task.id,
			[{ agentId: WORKER, name: "agent w" }],
			0,
			"primary",
		);
		const report = (await run.service.finishTask(task.id, {
			markdown: REVIEW_BODY,
		}))!.escalation!;
		run.service.observe();
		await run.service.answer(report.id, "直してほしい", "直してほしい");
		await tick();
		// The leader's turn on the untasked agent over: the answer goes.
		run.routerDone();
		await tick();
		expect(answerDeliveries(run, report.id)).toHaveLength(1);
		expect(run.to.filter((one) => one.agent === WORKER)).toEqual([]);
		expect(run.service.task(task.id)?.done).toBeUndefined();
	});

	it("stopped, lets its task go on as any other: the next agent is a GUI one", async () => {
		const run = world({
			managed: true,
			worker: { status: "idle", presentation: "tui" },
		});
		const task = run.service.newTask({ title: "移行" });
		run.store.bind(
			task.id,
			[{ agentId: WORKER, name: "agent w" }],
			0,
			"primary",
		);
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
		run.service.bindTask(task.id, [WORKER], "primary");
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
		expect(
			run.to.filter((one) => one.text.includes("が止まっています")),
		).toEqual([]);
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
		expect(
			run.to.filter((one) => one.text.includes("が止まっています")),
		).toEqual([]);
	});
});

describe("a member that takes nothing written to it and says nothing (memberStateOf: stuck, silent)", () => {
	// Was: DevHub's `member_silent` escalation, withdrawn by its hour and by
	// the member running. Now words never taken are a blocking trouble on
	// the task (docs/orchestrator.md, "困りごと"): DevHub could not reach
	// its member. It stands until the person handles it — neither the hour
	// nor the member running again withdraws it.
	const untaken = (on: ReturnType<typeof world>) =>
		on.service
			.troubles()
			.filter(
				(one) =>
					troubleOpen(one) && one.key?.startsWith("words_untaken ") === true,
			);

	it("is a blocking trouble on its task after 10 minutes: one while it stands, across a restart and the hour, not withdrawn by the member running; handled, a new silence raises a new one", async () => {
		const run = world();
		const task = run.service.newTask({ title: "黙る" });
		run.service.bindTask(task.id, [WORKER], "primary");
		const agent = run.agents.find((one) => one.id === WORKER) as {
			silentSince?: number;
			/** Words written to it untaken, as the app reads a silent one (`AgentInjection.inFlight`). */
			sending?: boolean;
		};
		agent.silentSince = run.clock.now;
		agent.sending = true;
		run.status(WORKER, "working");
		run.later(9 * 60_000);
		expect(untaken(run)).toEqual([]);
		run.later(61_000);
		run.later(61_000);
		expect(untaken(run)).toHaveLength(1);
		const [row] = untaken(run);
		expect(row).toMatchObject({
			taskId: task.id,
			blocking: true,
			origin: "devhub",
			agentId: WORKER,
		});
		expect(row!.title).toContain("10 分取らない");
		expect(row!.markdown).toContain("黙り始めた時刻");
		// Still silent: the same one.
		run.later(61_000);
		expect(untaken(run).map((one) => one.id)).toEqual([row!.id]);
		// A restart, and the hour: the same one.
		const again = world({ store: readBack(run), start: run.clock.now });
		again.service.bindTask(task.id, [WORKER], "primary");
		const relaunched = again.agents.find((one) => one.id === WORKER) as {
			silentSince?: number;
			sending?: boolean;
		};
		relaunched.silentSince = run.clock.now - 11 * 60_000;
		relaunched.sending = true;
		again.status(WORKER, "working");
		again.later(61_000);
		again.later(61 * 60_000);
		expect(untaken(again).map((one) => one.id)).toEqual([row!.id]);
		// It takes the words: its member runs — the report stays.
		delete relaunched.silentSince;
		delete relaunched.sending;
		again.later(61_000);
		expect(untaken(again).map((one) => one.id)).toEqual([row!.id]);
		// Handled: closed. A new silence: raised anew at its 10 minutes.
		again.service.handleTrouble(row!.id, "close");
		expect(untaken(again)).toEqual([]);
		relaunched.silentSince = again.clock.now;
		relaunched.sending = true;
		again.later(10 * 60_000);
		again.later(61_000);
		expect(untaken(again)).toHaveLength(1);
		expect(untaken(again)[0]!.id).not.toBe(row!.id);
	});

	it("is raised by the pass, never by a read: the board's moment and the task states write nothing", () => {
		const run = world();
		const task = run.service.newTask({ title: "黙る" });
		run.service.bindTask(task.id, [WORKER], "primary");
		run.status(WORKER, "working");
		const agent = run.agents.find((one) => one.id === WORKER) as {
			silentSince?: number;
		};
		// Silent past its 10 minutes, no pass since.
		agent.silentSince = run.clock.now - 11 * 60_000;
		const before = JSON.stringify(run.store.file);
		run.service.taskStates();
		run.service.wire();
		run.service.board();
		run.service.troubles();
		expect(JSON.stringify(run.store.file)).toBe(before);
		run.service.observe();
		expect(untaken(run)).toHaveLength(1);
	});

	it("handled while the silence lasts: raised again at the next pass, under a new number", () => {
		const run = world();
		const task = run.service.newTask({ title: "黙る" });
		run.service.bindTask(task.id, [WORKER], "primary");
		const agent = run.agents.find((one) => one.id === WORKER) as {
			silentSince?: number;
		};
		agent.silentSince = run.clock.now;
		run.status(WORKER, "working");
		run.later(10 * 60_000);
		run.later(61_000);
		const [row] = untaken(run);
		expect(row).toBeDefined();
		run.service.handleTrouble(row!.id, "close");
		run.later(61_000);
		const [fresh] = untaken(run);
		expect(fresh?.id).toBeGreaterThan(row!.id);
		expect(fresh?.taskId).toBe(task.id);
	});

	it("raises each silent member of a task, not only the first: one each, both on the task", () => {
		const run = world();
		const task = run.service.newTask({ title: "二人とも黙る" });
		run.service.bindTask(task.id, [WORKER], "primary");
		run.service.bindTask(task.id, [OTHER], "secondary");
		for (const id of [WORKER, OTHER]) {
			const agent = run.agents.find((one) => one.id === id) as {
				silentSince?: number;
			};
			agent.silentSince = run.clock.now;
			run.status(id, "working");
		}
		run.later(10 * 60_000);
		run.later(61_000);
		const rows = untaken(run);
		expect(rows.map((one) => one.agentId).sort()).toEqual(
			[OTHER, WORKER].sort(),
		);
		expect(rows.map((one) => one.taskId)).toEqual([task.id, task.id]);
	});
});

describe("with no GitHub Project registered", () => {
	it("reads the cards the tasks link all the same: a pull request's failing checks reach its member, and its task's cards are not unknown; a Project registered later and taken off again says nothing twice", async () => {
		const issueUrl = githubUrl(123, "issues");
		const pr = githubUrl(9, "pull");
		const run = world({ managed: true });
		// GitHub's own source as the app wires it, with no Project: it reads
		// the open tasks' links, and what it reads is what the invariant is given.
		let pending: (() => void) | undefined;
		const settings = { projects: [] as string[], interval: "90s" };
		const source = new GitHubItemSource({
			settings: () => settings,
			linked: () => run.service.taskItemLinks(),
			token: () => Promise.resolve({ token: "t" }),
			post: (body) =>
				Promise.resolve(
					answerFrom(
						{
							// The search (once a Project is registered) gives the Issue.
							assigned: [
								{
									kind: "Issue",
									id: "I123",
									number: 123,
									boards: [{ ref: "acme/7" }],
								},
							],
							byUrl: {
								[issueUrl]: {
									kind: "Issue",
									id: "I123",
									number: 123,
									boards: [{ ref: "acme/7" }],
								},
								[pr]: {
									kind: "PullRequest",
									id: "P9",
									number: 9,
									boards: [],
									closes: [123],
								},
							},
							details: { P9: { checks: "FAILURE" } },
						},
						body as { query: string; variables: Record<string, unknown> },
					),
				),
			setTimer: (_ms, next) => {
				pending = next;
				return { cancel: () => undefined };
			},
		});
		const read = () => {
			run.invariant.items = source.items() as ItemFacts[] | undefined;
			run.invariant.due = source.due();
		};
		const task = run.service.newTask({ title: "M", issue: issueUrl });
		withPulls(run, run.service.task(task.id)!, [pr]);
		run.service.bindTask(task.id, [WORKER], "primary");
		source.follow(true);
		expect(pending).toBeDefined();
		// Not read yet: its cards unknown.
		read();
		run.later(61_000);
		expect(run.service.taskWire(run.service.task(task.id)!).cardsHold).toBe(
			UNREAD_CARDS,
		);
		// Its pass (the linked cards by URL), then the pull request's details.
		await source.tick();
		await source.tick();
		read();
		expect(source.items()).toBeDefined();
		run.later(61_000);
		expect(run.service.taskWire(run.service.task(task.id)!).cardsHold).not.toBe(
			UNREAD_CARDS,
		);
		expect(memberKeys(run, task.id)).toEqual([
			expect.stringMatching(/^ci_failing /u),
		]);
		const failing = () =>
			run.to.filter(
				(one) =>
					one.agent === WORKER && one.text.includes("CI が失敗しています"),
			);
		expect(failing()).toHaveLength(1);
		// Nothing raised for there being no Project.
		expect(
			run.service
				.board()
				.filter((one) => one.subject?.startsWith("github_unread") === true),
		).toEqual([]);
		// A first Project registered while running: the population unknown
		// (its cards 未読) until its search is in, then read again; the
		// member is not told again of what it already heard.
		settings.projects = ["acme/7"];
		read();
		run.later(61_000);
		expect(run.service.taskWire(run.service.task(task.id)!).cardsHold).toBe(
			UNREAD_CARDS,
		);
		expect(memberKeys(run, task.id)).toEqual([
			expect.stringMatching(/^ci_failing /u),
		]);
		for (let tick = 0; tick < 3 && source.items() === undefined; tick += 1)
			await source.tick();
		read();
		expect(source.items()?.map((one) => one.item.number)).toEqual(
			expect.arrayContaining([123, 9]),
		);
		run.later(61_000);
		expect(run.service.taskWire(run.service.task(task.id)!).cardsHold).not.toBe(
			UNREAD_CARDS,
		);
		expect(memberKeys(run, task.id)).toEqual([
			expect.stringMatching(/^ci_failing /u),
		]);
		expect(failing()).toHaveLength(1);
		// And taken off again: the Issue the search gave is read by URL at
		// the next pass; nothing is said again.
		settings.projects = [];
		await source.tick();
		await source.tick();
		read();
		run.later(61_000);
		expect(run.service.taskWire(run.service.task(task.id)!).cardsHold).not.toBe(
			UNREAD_CARDS,
		);
		expect(failing()).toHaveLength(1);
	});
});

describe("the owner's scenarios (docs/orchestrator.md, 「Raising one: a draft」, 「An escalation and a running member」)", () => {
	const PERMISSION = {
		request: "r1",
		what: "コマンド:\n\n```sh\nrm -rf build\n```",
		choices: [
			{ id: "allow", label: "Allow once", tone: "allow", takesText: false },
			{ id: "deny", label: "Deny", tone: "deny", takesText: true },
		],
	} as const satisfies PermissionAsk;
	/**
	 * A task with its member at work, the world's drafts left as drafts.
	 * `off`: nothing nags the member (a nag starts it running).
	 */
	const setup = (mode?: "off") => {
		const run = world({
			managed: true,
			drafts: true,
			...(mode === undefined ? {} : { mode }),
		});
		const task = run.service.newTask({ title: "移行" });
		run.service.bindTask(task.id, [WORKER], "primary");
		run.status(WORKER, "working");
		const draft = (title = "X に連絡してよいか") =>
			run.service.raise({
				origin: "member",
				kind: "question",
				taskId: task.id,
				title,
				markdown: BODY,
				agentId: WORKER,
				raisedBy: WORKER,
			});
		const state = (id: number) => escalationState(run.service.escalation(id)!);
		const prompt = (on: boolean) => {
			const agent = run.agents.find((one) => one.id === WORKER) as {
				permission?: unknown;
			};
			if (on) agent.permission = PERMISSION;
			else delete agent.permission;
			run.status(WORKER, on ? "waiting" : "working");
		};
		// The leader's turn on what it was given runs and ends.
		const leaderTurn = () => {
			run.status(ORCH, "working");
			run.status(ORCH, "idle");
		};
		return { run, task, draft, state, prompt, leaderTurn };
	};

	it("1. raised → a draft → its raiser stops → shown", () => {
		const { run, draft, state } = setup();
		const one = draft();
		run.service.observe();
		expect(state(one.id)).toBe("draft");
		run.status(WORKER, "idle");
		expect(state(one.id)).toBe("screening");
	});

	it("2. a second raise is another draft, never refused → the first amended → shown as amended, one at a time", () => {
		const { run, draft, state } = setup();
		const one = draft();
		const two = draft("もう一件");
		expect(two.id).not.toBe(one.id);
		expect(state(two.id)).toBe("draft");
		run.service.editEscalation(
			one.id,
			{ title: "X と Y に連絡してよいか" },
			WORKER,
		);
		run.status(WORKER, "idle");
		expect(state(one.id)).toBe("screening");
		expect(run.service.escalation(one.id)?.title).toBe(
			"X と Y に連絡してよいか",
		);
		expect(state(two.id)).toBe("draft");
	});

	it("3a. a draft, then a permission prompt: the prompt is shown at once → answered → the agent resumes → stops → the draft is shown", async () => {
		const { run, draft, state, prompt, leaderTurn } = setup();
		const one = draft();
		prompt(true);
		const asked = run.service
			.board()
			.find((each) => each.subject?.startsWith("permission ") === true)!;
		expect(asked.state).toBe("open");
		expect(state(one.id)).toBe("draft");
		await run.service.answer(asked.id, "Allow once", "Allow once");
		leaderTurn();
		expect(state(one.id)).toBe("draft");
		// The leader answered the CLI: the agent resumes, then stops.
		prompt(false);
		run.service.observe();
		expect(state(one.id)).toBe("draft");
		run.status(WORKER, "idle");
		expect(state(one.id)).toBe("screening");
	});

	it("3b. a draft, then a blocking trouble as the member stops: the report stands at once, the draft held under it → closed → the draft is shown, its raiser stopped", () => {
		const { run, task, draft, state } = setup();
		const one = draft();
		run.setStatus(WORKER, "idle");
		// A failure is a trouble now (principle 3), blocking the task.
		const failure = run.service.fileTrouble({
			taskId: task.id,
			blocking: true,
			title: "DevHub の不具合",
			markdown: "後片付けに失敗した",
		});
		// The leader's review of the report, a turn of its own, over.
		run.routerDone();
		run.service.observe();
		expect(troubleOpen(run.service.trouble(failure.id)!)).toBe(true);
		expect(state(one.id)).toBe("draft");
		run.later(61_000);
		expect(state(one.id)).toBe("draft");
		// Nothing outranks it any more and its raiser is stopped: shown.
		run.service.handleTrouble(failure.id, "close");
		run.service.observe();
		expect(state(one.id)).toBe("screening");
	});

	it("4. shown → news for the member → it runs → withdrawn, and its raiser told how to raise it again", async () => {
		const { run, task, draft, state } = setup();
		const one = draft();
		run.status(WORKER, "idle");
		run.service.screen(one.id, {
			verdict: "release",
			by: ORCH,
			reason: "人にしかできない",
		});
		expect(state(one.id)).toBe("open");
		run.service.instruct(task.id, "先に README を直して");
		// Sent, not run on yet: it stands.
		expect(state(one.id)).toBe("open");
		run.status(WORKER, "working");
		expect(state(one.id)).toBe("withdrawn");
		// Told after the turn it runs, by the task's instruction (durable).
		await new Promise((resolve) => setImmediate(resolve));
		run.status(WORKER, "idle");
		run.later(1_000);
		expect(
			run.to.some(
				(each) =>
					each.agent === WORKER &&
					each.text.includes(`escalation reraise ${String(one.id)}`),
			),
		).toBe(true);
	});

	it("5. a re-raise → a draft → shown once the member stops", async () => {
		const { run, task, draft, state, leaderTurn } = setup();
		const one = draft();
		run.status(WORKER, "idle");
		run.service.instruct(task.id, "先に README を直して");
		await new Promise((resolve) => setImmediate(resolve));
		// The member at the words: withdrawn, and told how to raise it
		// again (queued behind its turn), which it does; then stopped.
		run.status(WORKER, "working");
		expect(state(one.id)).toBe("withdrawn");
		const again = run.service.reraiseEscalation(one.id, WORKER);
		await new Promise((resolve) => setImmediate(resolve));
		run.service.observe();
		expect(state(again.id)).toBe("draft");
		// The leader's screening turn on the first is over too.
		leaderTurn();
		expect(state(again.id)).toBe("draft");
		run.status(WORKER, "idle");
		expect(state(again.id)).toBe("screening");
	});

	it("6. a leader's draft is not shown while the member runs, even with the leader stopped", () => {
		const { run, task, state } = setup("off");
		const one = run.service.raise({
			origin: "leader",
			kind: "question",
			recommendation: REC,
			taskId: task.id,
			title: "鍵が要る",
			markdown: BODY,
			raisedBy: ORCH,
		});
		for (let pass = 0; pass < 3; pass += 1) {
			run.later(61_000);
			run.service.observe();
		}
		expect(state(one.id)).toBe("draft");
		run.status(WORKER, "idle");
		// Shown: to the screener on its way to the master (which waits while
		// off, as every screening does).
		expect(state(one.id)).toBe("screening");
	});

	it("a draft raised by a leader's fork waits while the fork works, and is shown once it is gone (a gone raiser has stopped)", () => {
		const { run, task, state } = setup("off");
		const FORK = "f0f0f0f0-0000-4000-8000-000000000000";
		run.agents.push({
			...run.agents.find((one) => one.id === ORCH)!,
			id: FORK,
			name: "fork",
			status: "working",
		});
		run.status(WORKER, "idle");
		const one = run.service.raise({
			origin: "leader",
			kind: "question",
			recommendation: REC,
			taskId: task.id,
			title: "鍵が要る",
			markdown: BODY,
			raisedBy: FORK,
		});
		run.later(61_000);
		run.service.observe();
		expect(state(one.id)).toBe("draft");
		run.agents.splice(
			run.agents.findIndex((each) => each.id === FORK),
			1,
		);
		run.service.observe();
		expect(state(one.id)).toBe("screening");
	});

	it("7. a permission prompt while a proceed is shown takes the task: the proceed goes back to its draft, held under it — never beside it; the member resuming withdraws both", () => {
		const { run, task, state, prompt } = setup("off");
		run.status(WORKER, "idle");
		const proceed = run.service.raise({
			origin: "leader",
			kind: "question",
			recommendation: REC,
			taskId: task.id,
			title: "公開してよいか",
			markdown: BODY,
			raisedBy: ORCH,
		});
		run.service.observe();
		// Shown: in screening (which waits while off).
		expect(state(proceed.id)).toBe("screening");
		prompt(true);
		const shown = run.service
			.board()
			.filter((one) => one.taskId === task.id && one.state === "open");
		expect(shown.map((one) => [one.kind, one.subject])).toEqual([
			["question", `permission agent=${WORKER} request=r1`],
		]);
		expect(state(proceed.id)).toBe("draft");
		expect(run.service.escalation(proceed.id)?.draft?.held).toEqual({
			at: expect.any(Number) as unknown,
			escalation: shown[0]!.id,
		});
		// Answered in the conversation: the member runs, so both are
		// withdrawn (the held proceed as it would have been shown).
		prompt(false);
		run.service.observe();
		expect(state(proceed.id)).toBe("withdrawn");
		expect(state(shown[0]!.id)).toBe("withdrawn");
	});

	it("7b. the prompt's escalation over with its member still (its prompt read gone), the held question is shown again as it was, by the draft's promotion", () => {
		const { run, task, state, prompt } = setup("off");
		run.status(WORKER, "idle");
		const proceed = run.service.raise({
			origin: "leader",
			kind: "question",
			recommendation: REC,
			taskId: task.id,
			title: "公開してよいか",
			markdown: BODY,
			raisedBy: ORCH,
		});
		run.service.observe();
		prompt(true);
		const live = run.service
			.board()
			.find((one) => one.taskId === task.id && one.state === "open")!;
		expect(state(proceed.id)).toBe("draft");
		// The prompt gone in its CLI (the member stopped there, not running):
		// what stood for it goes with it (principle 1), and nothing stands
		// on the task.
		const agent = run.agents.find((one) => one.id === WORKER) as {
			permission?: unknown;
		};
		delete agent.permission;
		run.status(WORKER, "idle");
		run.service.observe();
		expect(state(live.id)).toBe("withdrawn");
		expect(run.service.escalation(live.id)?.withdrawn?.note).toBe(
			CONDITION_GONE_NOTE,
		);
		expect(state(proceed.id)).toBe("screening");
		expect(run.service.escalation(proceed.id)?.draft).toBeUndefined();
		expect(
			run.service
				.board()
				.filter(
					(one) =>
						one.taskId === task.id &&
						(one.state === "open" || one.state === "screening"),
				)
				.map((one) => one.id),
		).toEqual([proceed.id]);
	});

	it("7c. two members' prompts on one task: the later waits held under the earlier, never beside it, and is shown once the earlier is over", () => {
		const { run, task, state } = setup("off");
		const OTHER = "99999999-1111-4000-8000-000000000000";
		run.agents.push({
			id: OTHER,
			name: "other",
			workspaceId: "w-other",
			workspaceLabel: "w-other",
			status: "idle",
			stopping: false,
			presentation: "gui",
		});
		run.service.bindTask(task.id, [WORKER], "primary");
		run.service.bindTask(task.id, [OTHER], "secondary");
		const ask = (id: string, request: string) => {
			const agent = run.agents.find((one) => one.id === id) as {
				permission?: unknown;
			};
			agent.permission = { ...PERMISSION, request };
			run.status(id, "waiting");
		};
		ask(WORKER, "r1");
		ask(OTHER, "r2");
		run.service.observe();
		const onTask = run.service
			.escalations()
			.filter((one) => one.taskId === task.id);
		const open = onTask.filter((one) => state(one.id) === "open");
		const held = onTask.filter((one) => state(one.id) === "draft");
		expect(open).toHaveLength(1);
		expect(held).toHaveLength(1);
		expect(held[0]!.draft?.held?.escalation).toBe(open[0]!.id);
		expect(held[0]!.id).toBeGreaterThan(open[0]!.id);
		// Not raised again while it waits held.
		run.service.observe();
		expect(
			run.service.escalations().filter((one) => one.taskId === task.id),
		).toHaveLength(2);
		// The earlier one over (its prompt read gone: withdrawn with it): the
		// later is shown.
		const first = run.agents.find((one) => one.id === WORKER) as {
			permission?: unknown;
		};
		delete first.permission;
		run.status(WORKER, "idle");
		run.service.observe();
		expect(state(open[0]!.id)).toBe("withdrawn");
		expect(state(held[0]!.id)).toBe("open");
	});
});

describe("a done task holds nothing (docs/orchestrator.md, 「Completion」)", () => {
	/**
	 * `n` tasks, each worked by its own member — the person's direct talk to
	 * it, a leader turn acting on it, a commit read at its turn's end —
	 * declared done, closed by the person's 「完了」 and its member gone.
	 */
	const shot = {
		name: "shot.png",
		bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 7]),
	};
	const finish = async (n: number) => {
		let head = 0;
		const run = world({
			finishTaskWork: async () => ["片付けた"],
			branchHeads: async () => ({ HEAD: `h${String(head++)}` }),
			conversation: [{ since: "m1", text: "これも見て" }],
		});
		for (let i = 0; i < n; i++) {
			const agent = `${String(i).padStart(8, "0")}-1111-4000-8000-000000000000`;
			run.agents.push({
				id: agent,
				name: `m${String(i)}`,
				workspaceId: `w${String(i)}`,
				workspaceLabel: `w${String(i)}`,
				status: "idle",
				stopping: false,
				presentation: "gui",
			});
			const task = run.service.newTask({ title: `t${String(i)}` });
			run.service.bindTask(task.id, [agent], "primary");
			await run.inTurn(() => undefined, agent);
			run.service.instruct(task.id, "これも見て ![](shot.png)", [shot]);
			await run.inTurn(() => undefined, agent);
			run.service.personSent(agent);
			run.status(agent, "working");
			run.status(agent, "idle");
			await tick();
			const done = await run.inTurn(
				() =>
					run.service.finishTask(task.id, {
						markdown: REVIEW_BODY,
						agentId: agent,
					}),
				agent,
			);
			run.service.leaderTurnActed({
				tasks: [task.id],
				escalations: [done.escalation!.id],
			});
			// The direct talk ends (the report is shown to the person once
			// nobody works on the task: its member's turn on the words it is
			// left with over).
			run.service.setDirectTalk(agent, false);
			run.status(agent, "working");
			run.status(agent, "idle");
			await tick();
			await run.service.answer(done.escalation!.id, "完了", "完了");
			await tick();
			expect(run.service.task(task.id)).toBeUndefined();
			run.routerDone();
			run.agents.splice(
				run.agents.findIndex((one) => one.id === agent),
				1,
			);
			run.later(1_000);
			await tick();
		}
		const folders = (kind: string) => {
			try {
				return readdirSync(join(run.devhubRoot, kind)).length;
			} catch {
				return 0;
			}
		};
		return {
			retained: run.service.retainedCounts(),
			folders: { tasks: folders("tasks"), escalations: folders("escalations") },
			escalations: run.store.file.escalations.length,
			store: JSON.stringify(run.store.file).length,
		};
	};

	it("what the service holds after 150 finished tasks is what it holds after 60: nothing keyed by a closed task, a gone agent or an escalation the store let go", async () => {
		const few = await finish(60);
		const many = await finish(150);
		expect(many.retained).toEqual(few.retained);
		// The store keeps the open work and its last closed escalations only
		// (past both counts here); what a leader turn did on one is kept
		// while it is (`#handledAt`), the rest by the open work alone.
		expect(many.escalations).toBe(few.escalations);
		// On disk too: a closed task's folder goes, an escalation's with it
		// once the store lets it go.
		expect(many.folders).toEqual(few.folders);
		expect(many.folders.tasks).toBe(0);
		expect(many.folders.escalations).toBeLessThanOrEqual(many.escalations);
		const { handledAt, ...rest } = many.retained;
		expect(handledAt).toBeLessThanOrEqual(many.escalations);
		for (const [name, count] of Object.entries(rest))
			expect(count, name).toBeLessThanOrEqual(3);
		expect(many.store).toBeLessThan(few.store * 1.1);
	}, 120_000);
});

describe("a member stopped at its CLI's usage limit (docs/orchestrator.md, 「Usage limits」)", () => {
	const RESET_IN = 3 * 60 * 60_000;
	const CODEX_SAID =
		"You've hit your usage limit. Upgrade to Pro, or try again at 5:18 AM.";
	/** `id`'s Codex conversation stands stopped at the limit (`limitStop`). */
	const stopAtLimit = (
		run: ReturnType<typeof world>,
		id: string,
		resetsAt: number | undefined,
		entry = "t1",
	) => {
		const agent = run.agents.find((one) => one.id === id) as {
			kind?: string;
			limitStop?: LiveAgent["limitStop"];
		};
		agent.kind = "codex";
		agent.limitStop = { entry, resetsAt, detail: CODEX_SAID };
		run.status(id, "error");
	};
	/** `id` is at work again: its stop no longer stands. */
	const atWork = (run: ReturnType<typeof world>, id: string) => {
		delete (run.agents.find((one) => one.id === id) as { limitStop?: unknown })
			.limitStop;
		run.status(id, "working");
	};
	const usageLimits = (run: ReturnType<typeof world>) =>
		run.service.escalations().filter((one) => one.kind === "usage_limit");
	const setup = (
		options: Parameters<typeof world>[0] = {},
		ports: Partial<OrchestratorServicePorts> = {},
	) => {
		const starts: { task: number; start: StartCommand }[] = [];
		const cancelled: string[] = [];
		const run = world({
			maxRunning: 1,
			timers: true,
			runStart: (task, start) => {
				starts.push({ task, start });
				return Promise.resolve("started");
			},
			...options,
			ports: {
				cancelLimitResume: (agentId) => {
					cancelled.push(agentId);
				},
				...ports,
			},
		});
		return { run, starts, cancelled };
	};
	/** Task A, its start handed over, its agent come up and stopped at the limit at once. */
	const stoppedAtStart = async (
		run: ReturnType<typeof world>,
		starts: readonly { task: number }[],
	) => {
		const a = run.service.newTask({ title: "上限で止まる" });
		run.service.runBackground(a.id, { verb: "agent-new", command: {} });
		await tick();
		expect(starts.map((one) => one.task)).toEqual([a.id]);
		run.service.bindTask(a.id, [WORKER], "primary");
		const resetsAt = run.clock.now + RESET_IN;
		stopAtLimit(run, WORKER, resetsAt);
		return { a, resetsAt };
	};

	it("raises a usage_limit on its task — the CLI, the reset, the task — and the task holds no slot", async () => {
		const { run, starts, cancelled } = setup();
		const b = run.service.newTask({ title: "次のタスク" });
		const { a, resetsAt } = await stoppedAtStart(run, starts);
		// Queued behind the one slot, which A's stopped member does not hold.
		run.service.runBackground(b.id, { verb: "agent-new", command: {} });
		run.later(1_000);
		await tick();
		expect(starts.map((one) => one.task)).toEqual([a.id, b.id]);
		const raised = usageLimits(run);
		expect(raised).toHaveLength(1);
		expect(raised[0]).toMatchObject({
			taskId: a.id,
			agentId: WORKER,
			question: { options: [LIMIT_WAIT, LIMIT_REOPEN] },
		});
		expect(raised[0]!.question.markdown).toContain(
			"codex の使用上限で止まりました",
		);
		expect(raised[0]!.question.markdown).toContain(`%${String(a.id)}`);
		expect(raised[0]!.question.markdown).toContain(CODEX_SAID);
		expect(run.service.task(a.id)?.usageWait).toMatchObject({
			cli: "codex",
			agentId: WORKER,
			resetsAt,
		});
		// The agent's own resume is called off: DevHub resumes it, in a slot.
		expect(cancelled).toEqual([WORKER]);
		// Nothing goes to the stopped member, and no failed start is said.
		run.later(HANDOVER_MS);
		await tick();
		expect(run.to.filter((one) => one.agent === WORKER)).toEqual([]);
		expect(noticesOf(run, a.id).map((one) => one.kind)).toEqual([]);
		expect(run.service.taskStates().get(a.id)).toMatchObject({
			kind: "answer",
		});
		// A failure that is no usage limit stays what it was: no stop
		// stands, nothing is raised, and the loop tells its member no_progress as before.
		const other = setup({ maxRunning: 5 });
		const task = other.run.service.newTask({ title: "ほかの失敗" });
		other.run.service.bindTask(task.id, [WORKER], "primary");
		other.run.status(WORKER, "working");
		other.run.status(WORKER, "error");
		other.run.later(1_000);
		await tick();
		expect(usageLimits(other.run)).toEqual([]);
		expect(other.run.service.task(task.id)?.usageWait).toBeUndefined();
		expect(other.cancelled).toEqual([]);
		expect(
			other.run.to.filter((one) => one.agent === WORKER).map((one) => one.text),
		).toEqual([expect.stringContaining("%1: 作業が止まっています")]);
	});

	it("is never 処理中 while its member stands stopped: a run accepted for it meanwhile is no work (#290)", async () => {
		const { run, starts } = setup({
			// The run never comes up: it stays accepted, or handed over.
			runStart: (task, start) => {
				starts.push({ task, start });
				return new Promise(() => undefined);
			},
		});
		// Its start never comes up: a run accepted for it, in flight while
		// its member stands stopped (one start in flight per task, so this
		// one is the run).
		const { a, resetsAt } = await stoppedAtStart(run, starts);
		run.later(1_000);
		await tick();
		expect(() =>
			run.service.runBackground(a.id, { verb: "agent-new", command: {} }),
		).toThrow(/にはもう始めているもの/u);
		// Its escalation is the person's: 回答待ち, not 処理中.
		expect(run.service.taskStates().get(a.id)).toMatchObject({
			kind: "answer",
		});
		const [limit] = usageLimits(run);
		await run.service.answer(limit!.id, LIMIT_WAIT, LIMIT_WAIT);
		await tick();
		run.routerDone();
		run.later(1_000);
		expect(run.service.taskStates().get(a.id)).toMatchObject({
			kind: "waiting",
			why: { kind: "usage", cli: "codex", resetsAt },
		});
	});

	it("「上限回復まで待つ」: the task waits, holding no slot, and its member is resumed once the limit resets, in a slot again", async () => {
		const { run, starts } = setup();
		const { a, resetsAt } = await stoppedAtStart(run, starts);
		const [limit] = usageLimits(run);
		await run.service.answer(limit!.id, LIMIT_WAIT, LIMIT_WAIT);
		// Pressed alone, DevHub's rule is all of it: no leader is told
		// (statiolake/project-items#376).
		await tick();
		expect(run.service.task(a.id)?.escalationAnswers).toBeUndefined();
		expect(run.logs.join("\n")).toContain(
			`!${String(limit!.id)}: 「${LIMIT_WAIT}」 alone, with no words: DevHub's rule is all of it, no leader is told`,
		);
		run.routerDone();
		run.later(1_000);
		expect(run.service.taskStates().get(a.id)).toMatchObject({
			kind: "waiting",
			why: { kind: "usage", cli: "codex", resetsAt },
		});
		// While it waits another task takes the one slot, and ends.
		const b = run.service.newTask({ title: "次のタスク" });
		run.service.runBackground(b.id, { verb: "agent-new", command: {} });
		await tick();
		expect(starts.map((one) => one.task)).toEqual([a.id, b.id]);
		run.service.bindTask(b.id, [OTHER], "primary");
		run.status(OTHER, "working");
		closeInStore(run, b.id);
		run.status(OTHER, "idle");
		expect(run.to.filter((one) => one.agent === WORKER)).toEqual([]);
		// The reset comes: its timer brings the pass, and the member goes on.
		run.pass(RESET_IN + 60_000);
		await tick();
		const resumed = run.to.filter((one) => one.agent === WORKER);
		expect(resumed).toHaveLength(1);
		expect(resumed[0]!.text).toContain("codex の使用上限がリセットされました");
		// It holds a slot again: a start queued now waits for it.
		const c = run.service.newTask({ title: "その次" });
		run.service.runBackground(c.id, { verb: "agent-new", command: {} });
		atWork(run, WORKER);
		await tick();
		expect(starts.map((one) => one.task)).toEqual([a.id, b.id]);
		expect(run.service.task(a.id)?.usageWait).toBeUndefined();
		// Its work done, the slot frees.
		closeInStore(run, a.id);
		run.status(WORKER, "idle");
		await tick();
		expect(starts.map((one) => one.task)).toEqual([a.id, b.id, c.id]);
	});

	it("「閉じて開き直す」: the agent is closed and taken off the task; the leader is told to start the next, the handover waiting on the task", async () => {
		const closed: string[] = [];
		const { run, starts } = setup(
			{},
			{
				closeAgent: (agentId) => {
					closed.push(agentId);
					run.agents.splice(
						run.agents.findIndex((one) => one.id === agentId),
						1,
					);
					return Promise.resolve();
				},
			},
		);
		const { a, resetsAt } = await stoppedAtStart(run, starts);
		const [limit] = usageLimits(run);
		await run.service.answer(limit!.id, LIMIT_REOPEN, LIMIT_REOPEN);
		await tick();
		await tick();
		expect(closed).toEqual([WORKER]);
		// Pressed alone, DevHub's rule is all of it: the answer reaches no
		// leader (its own notice, start_member, says the task has no member).
		expect(run.logs.join("\n")).toContain(
			`!${String(limit!.id)}: 「${LIMIT_REOPEN}」 alone, with no words: DevHub's rule is all of it, no leader is told`,
		);
		const task = run.service.task(a.id);
		expect(task?.usageWait).toBeUndefined();
		// DevHub starts nobody itself: the leader chooses the next profile.
		expect(starts.map((one) => one.task)).toEqual([a.id]);
		expect(task?.agents.map((one) => one.agentId)).not.toContain(WORKER);
		expect(task?.instruction).toEqual([
			expect.objectContaining({
				from: "devhub",
				text: expect.stringContaining("使用上限で止まったので閉じました"),
			}),
		]);
		// The stopped CLI stays at its limit until its reset.
		expect(run.service.usageWaits()).toEqual([
			{ cli: "codex", until: resetsAt },
		]);
		run.later(1_000);
		await tick();
		const told = noticesOf(run, a.id);
		expect(told.map((one) => one.kind)).toEqual(["start_member"]);
		expect(told[0]!.text).toContain("DevHub の知らせ");
		// Answered once: nothing happens twice.
		await expect(
			run.service.answer(limit!.id, LIMIT_REOPEN, LIMIT_REOPEN),
		).rejects.toThrow();
		await tick();
		expect(closed).toEqual([WORKER]);
		expect(starts).toHaveLength(1);
		// Past the reset, the CLI is usable again.
		run.pass(RESET_IN + 60_000);
		expect(run.service.usageWaits()).toEqual([]);
	});

	it("「閉じて開き直す」 leaves no second notice: the stop of an agent being closed is not raised again (#292)", async () => {
		let finishClose: () => void = () => undefined;
		const { run, starts } = setup(
			{},
			{
				// The agent is stopping, its limit stop still standing, while a
				// pass runs; then it is gone.
				closeAgent: (agentId) => {
					const agent = run.agents.find((one) => one.id === agentId) as {
						stopping?: boolean;
					};
					agent.stopping = true;
					return new Promise<void>((resolve) => {
						finishClose = () => {
							run.agents.splice(
								run.agents.findIndex((one) => one.id === agentId),
								1,
							);
							resolve();
						};
					});
				},
			},
		);
		const { a } = await stoppedAtStart(run, starts);
		const [limit] = usageLimits(run);
		await run.service.answer(limit!.id, LIMIT_REOPEN, LIMIT_REOPEN);
		await tick();
		run.later(1_000);
		await tick();
		const open = () =>
			usageLimits(run).filter((one) => one.answer === undefined);
		expect(open()).toEqual([]);
		finishClose();
		await tick();
		await tick();
		run.later(1_000);
		expect(open()).toEqual([]);
		expect(run.service.task(a.id)?.usageWait).toBeUndefined();
	});

	it("「閉じて開き直す」 whose close fails keeps the wait: the member is still stopped, the leader told, and nothing is raised again (#292)", async () => {
		const { run, starts } = setup(
			{},
			{ closeAgent: () => Promise.reject(new Error("closing broke")) },
		);
		const { a, resetsAt } = await stoppedAtStart(run, starts);
		const [limit] = usageLimits(run);
		await run.service.answer(limit!.id, LIMIT_REOPEN, LIMIT_REOPEN);
		await tick();
		run.later(1_000);
		await tick();
		expect(run.service.task(a.id)?.usageWait).toMatchObject({
			agentId: WORKER,
			resetsAt,
		});
		expect(run.service.task(a.id)?.agents.map((one) => one.agentId)).toEqual([
			WORKER,
		]);
		expect(noticesOf(run, a.id).map((one) => one.kind)).toContain(
			"start_failed",
		);
		expect(usageLimits(run).filter((one) => one.answer === undefined)).toEqual(
			[],
		);
	});

	it("waits across a restart of DevHub, and resumes its member at the reset", async () => {
		const dir = makeTempDir("usage-wait-");
		const first = setup({ store: TaskStore.load(dir).store });
		const { a, resetsAt } = await stoppedAtStart(first.run, first.starts);
		expect(usageLimits(first.run)).toHaveLength(1);
		first.run.store.flush();
		// A new DevHub: the member's conversation stands stopped as before.
		const second = setup({ store: TaskStore.load(dir).store });
		expect(second.run.service.task(a.id)?.usageWait).toMatchObject({
			cli: "codex",
			agentId: WORKER,
			resetsAt,
		});
		stopAtLimit(second.run, WORKER, resetsAt);
		second.run.later(1_000);
		expect(usageLimits(second.run)).toHaveLength(1);
		expect(second.run.service.taskStates().get(a.id)?.kind).toBe("answer");
		expect(second.run.to.filter((one) => one.agent === WORKER)).toEqual([]);
		second.run.pass(RESET_IN + 60_000);
		await tick();
		expect(
			second.run.to
				.filter((one) => one.agent === WORKER)
				.map((one) => one.text),
		).toEqual([expect.stringContaining("使用上限がリセットされました")]);
		second.run.store.flush();
	});
});

describe("suppress_event: muting an event of the task (docs/orchestrator.md, 「What an agent may ask early」)", () => {
	const settle = () => new Promise((resolve) => setImmediate(resolve));
	const PR = "https://github.com/acme/app/pull/42";
	const items = (
		head: string,
		state: "open" | "merged" = "open",
	): ItemFacts[] => [
		issue({
			item: { repo: "acme/app", number: 1, title: "API整理", url: ISSUE1 },
		}),
		{
			item: { repo: "acme/app", number: 42, title: "決済", url: PR },
			kind: "pr",
			state: state === "merged" ? "merged" : "open",
			assignedToMe: true,
			projects: [],
			pull: {
				number: 42,
				url: PR,
				state,
				review: "none",
				unresolved: 0,
				awaiting: 0,
				checks: "failing",
				head,
			},
		},
	];
	const ci = (run: ReturnType<typeof world>) =>
		run.to.filter(
			(one) => one.agent === WORKER && one.text.includes("CI が失敗しています"),
		);
	/** A task whose PR's CI fails on `abc1234`, said once to its member. */
	const failing = async () => {
		const run = world({ items: [] });
		const task = withPulls(
			run,
			run.service.newTask({ title: "API整理", issue: ISSUE1 }),
			[PR],
		);
		run.service.bindTask(task.id, [WORKER], "primary");
		run.status(WORKER, "working");
		run.invariant.items = items("abc1234");
		run.status(WORKER, "idle");
		await settle();
		expect(ci(run)).toHaveLength(1);
		return { run, task };
	};
	/** A new failing head pushed by the member. */
	const push = async (run: ReturnType<typeof world>, head: string) => {
		run.invariant.items = items(head);
		run.service.observe();
		await settle();
		run.later(61_000);
		await settle();
	};
	const request = (taskId: number) => ({
		origin: "leader" as const,
		kind: "suppress_event" as const,
		suppress: { event: "ci_failing" as const, subject: PR },
		taskId,
		title: "外部要因の CI 失敗の通知を止めたい",
		markdown: BODY,
	});
	/**
	 * Raised: its event stands, recorded, and the task waits on the master
	 * like any escalation's — nothing more is said; then shown on the board.
	 */
	const ask = async (run: ReturnType<typeof world>, taskId: number) => {
		const draft = run.raiseDraft(request(taskId));
		expect(isDraft(run.service.escalation(draft.id)!)).toBe(true);
		run.service.observe();
		await settle();
		expect(memberKeys(run, taskId)).toEqual([`ci_failing ${PR}@abc1234`]);
		expect(ci(run)).toHaveLength(1);
		return run.raiseShown === undefined
			? draft
			: await (async () => {
					for (let pass = 0; pass < 3; pass++) {
						if (!isDraft(run.service.escalation(draft.id)!)) break;
						run.status(WORKER, "working");
						run.status(WORKER, "idle");
						await settle();
					}
					return run.service.escalation(draft.id)!;
				})();
	};
	const pullOf = (run: ReturnType<typeof world>, taskId: number) =>
		run.service.taskWire(run.service.task(taskId)!).pulls?.[0];

	it("while it waits the task waits on the master, and on 「通知を止めてよい」 the pull request's ci_failing is said no more on any head, across a restart, until it is read false once (merged)", async () => {
		const { run, task } = await failing();
		const asked = await ask(run, task.id);
		expect(asked.suppress).toEqual({ event: "ci_failing", subject: PR });
		run.service.observe();
		await settle();
		// Waiting: its row stands as observed, a new failing head is recorded
		// and not said; nothing is muted yet.
		await push(run, "def5678");
		expect(memberKeys(run, task.id)).toEqual([`ci_failing ${PR}@def5678`]);
		expect(ci(run)).toHaveLength(1);
		const shown = run.service.escalation(asked.id)!;
		expect(isOpen(shown)).toBe(true);
		expect(shown.question.options).toEqual([SUPPRESS_YES, SUPPRESS_NO]);
		expect(pullOf(run, task.id)?.ciMuted).toBeUndefined();
		// Only the person mutes it.
		await expect(
			run.service.answerFor(asked.id, SUPPRESS_YES, {
				agentId: ORCH,
				reason: "x",
			}),
		).rejects.toThrow(/マスターだけが選べる|答えるのはマスターだけです/u);
		await run.service.answer(asked.id, SUPPRESS_YES, SUPPRESS_YES);
		expect(run.service.task(task.id)?.suppressed).toEqual([
			{
				event: "ci_failing",
				subject: PR,
				escalation: asked.id,
				at: expect.any(Number),
			},
		]);
		expect(pullOf(run, task.id)?.ciMuted).toEqual({
			by: `!${String(asked.id)}`,
		});
		await push(run, "0123456");
		expect(ci(run)).toHaveLength(1);
		// Recorded, muted: the mute ends only on its condition read false.
		expect(memberKeys(run, task.id)).toEqual([`ci_failing ${PR}@0123456`]);
		// Raised again while muted: raised, the pre-check saying so.
		const twice = run.raiseDraft(request(task.id));
		expect(run.service.escalation(twice.id)?.checks).toEqual(
			expect.arrayContaining([
				expect.stringMatching(/はすでに止めてあります/u),
			]),
		);
		run.service.withdraw(twice.id, "止めてあった");
		// A restart reads it back: still not said.
		const again = world({
			items: items("89abcde"),
			store: readBack(run),
			start: run.clock.now,
		});
		again.status(WORKER, "idle");
		for (let pass = 0; pass < 3; pass++) {
			again.later(61_000);
			await settle();
		}
		expect(ci(again)).toEqual([]);
		expect(memberKeys(again, task.id)).toEqual([`ci_failing ${PR}@89abcde`]);
		// The pull request merged: the mute goes with it.
		again.invariant.items = items("89abcde", "merged");
		again.later(61_000);
		await settle();
		expect(again.service.task(task.id)?.suppressed).toBeUndefined();
	});

	it("stands while its member works on: not withdrawn by the member running, nothing more said, until its pull request is merged", async () => {
		const { run, task } = await failing();
		const asked = await ask(run, task.id);
		expect(isOpen(run.service.escalation(asked.id)!)).toBe(true);
		// The member moves on (other work, other news) and pushes new heads.
		for (const head of ["def5678", "0123456"]) {
			run.status(WORKER, "working");
			run.invariant.items = items(head);
			run.service.observe();
			await settle();
			run.status(WORKER, "idle");
			await settle();
			run.later(61_000);
			await settle();
		}
		const still = run.service.escalation(asked.id)!;
		expect(still.withdrawn).toBeUndefined();
		expect(isOpen(still)).toBe(true);
		expect(still.taskId).toBe(task.id);
		expect(ci(run)).toHaveLength(1);
		expect(memberKeys(run, task.id)).toEqual([`ci_failing ${PR}@0123456`]);
		expect(pullOf(run, task.id)?.ciMuted).toBeUndefined();
		// It ends with its pull request: merged, it is withdrawn.
		run.invariant.items = items("0123456", "merged");
		run.later(61_000);
		await settle();
		// Its event read false: what it asked to mute stands no more.
		expect(run.service.escalation(asked.id)?.withdrawn?.note).toBe(
			CONDITION_GONE_NOTE,
		);
		expect(run.service.task(task.id)?.suppressed).toBeUndefined();
	});

	it("any other answer ends the wait: a CI still failing goes on up its ladder, on the same head", async () => {
		const { run, task } = await failing();
		const asked = await ask(run, task.id);
		await run.service.answer(asked.id, SUPPRESS_NO, SUPPRESS_NO);
		expect(run.service.task(task.id)?.suppressed).toBeUndefined();
		// Its row stood all along, told to the member once.
		const ciRows = () =>
			forMemberOf(run, task.id).filter((one) => one.kind === "ci_failing");
		expect(
			ciRows().map((one) => [one.marks, one.rungs?.map((rung) => rung.to)]),
		).toEqual([[`${PR}@abc1234`, ["member"]]]);
		// Once the leader's turn on the answer is over, the ladder's next
		// rung: the leader's audit, not the member told again.
		run.status(ORCH, "working");
		run.status(ORCH, "idle");
		for (let pass = 0; pass < 3; pass++) {
			run.later(61_000);
			await settle();
		}
		expect(ci(run)).toHaveLength(1);
		expect(run.to.at(-1)?.text).toContain("[member_ignored]");
		// Counted once the leader's turn carrying it is over.
		run.status(ORCH, "working");
		run.status(ORCH, "idle");
		await settle();
		expect(ciRows()[0]!.rungs?.map((rung) => rung.to)).toEqual([
			"member",
			"leader",
		]);
		expect(pullOf(run, task.id)?.ciMuted).toBeUndefined();
	});

	it("is raised for an event that does not stand on the task and for a pull request not the task's, each said as a pre-check; refused only when malformed", async () => {
		const { run, task } = await failing();
		const notStanding = run.raiseDraft({
			origin: "leader",
			kind: "suppress_event",
			suppress: {
				event: "review_comments" as "ci_failing",
				subject: PR,
			},
			taskId: task.id,
			title: "レビューの通知を止めたい",
			markdown: BODY,
		});
		expect(notStanding.checks).toEqual([
			expect.stringMatching(/はいま %\d+ で知らせていません/u),
		]);
		run.service.withdraw(notStanding.id, "通知が違った");
		const otherPull = run.raiseDraft({
			origin: "leader",
			kind: "suppress_event",
			suppress: {
				event: "ci_failing",
				subject: "https://github.com/acme/app/pull/99",
			},
			taskId: task.id,
			title: "よその PR",
			markdown: BODY,
		});
		expect(otherPull.checks).toEqual(
			expect.arrayContaining([
				expect.stringMatching(/pull\/99 は %\d+ の PR ではありません/u),
			]),
		);
		run.service.withdraw(otherPull.id, "PR が違った");
		expect(() =>
			run.service.raise({
				origin: "leader",
				kind: "suppress_event",
				taskId: task.id,
				title: "何も言わない",
				markdown: BODY,
			}),
		).toThrow(/^イベントの消音には --event/u);
		expect(() =>
			run.service.raise({
				origin: "leader",
				kind: "question",
				suppress: { event: "ci_failing", subject: PR },
				taskId: task.id,
				title: "別の種類",
				markdown: BODY,
			}),
		).toThrow(
			/^消音するイベント \(--event、--pr\) を付けると、そのイベントの消音のエスカレーションになります/u,
		);
		// Nothing was held: the failing CI's row stands.
		expect(memberKeys(run, task.id)).toEqual([`ci_failing ${PR}@abc1234`]);
	});
});

describe("a member asks the person to operate the browser (docs/orchestrator.md, 「Handing the browser to the person」)", () => {
	const URL = "https://console.example.test/login";
	type Asking = { browserAsk?: LiveAgent["browserAsk"] };
	/** `id` runs `devhub --tell browser ask`: in its turn, waiting on the person. */
	const ask = (
		run: ReturnType<typeof world>,
		id: string,
		text: string,
		since: number,
	) => {
		(run.agents.find((one) => one.id === id) as Asking).browserAsk = {
			text,
			since,
			url: URL,
			title: "Console",
		};
		run.status(id, "working");
	};
	/** The ask is over in the browser (handed back, declined there). */
	const over = (run: ReturnType<typeof world>, id: string) => {
		delete (run.agents.find((one) => one.id === id) as Asking).browserAsk;
	};
	const handovers = (run: ReturnType<typeof world>) =>
		run.service
			.escalations()
			.filter((one) => one.kind === "browser_handover" && isPending(one));
	const setup = () => {
		const declined: { agentId: string; since: number; words: string }[] = [];
		const run = world({
			ports: {
				declineBrowserAsk: (agentId, since, words) => {
					declined.push({ agentId, since, words });
					over(run, agentId);
					return true;
				},
			},
		});
		const task = run.service.newTask({ title: "ステージングを確かめる" });
		run.service.bindTask(task.id, [WORKER], "primary");
		run.status(WORKER, "working");
		return { run, task, declined };
	};

	it("raises one browser_handover on the member's task, naming the agent, the page and its words, with a link to the browser", () => {
		const { run, task } = setup();
		const since = run.clock.now;
		ask(run, WORKER, "SSO でサインインしてください", since);
		run.later(1_000);
		const raised = handovers(run);
		expect(raised).toHaveLength(1);
		expect(raised[0]).toMatchObject({
			taskId: task.id,
			origin: "devhub",
			agentId: WORKER,
			question: { options: [BROWSER_DECLINE] },
			links: [`devhub:agent/${WORKER}`],
			linkLabels: { [`devhub:agent/${WORKER}`]: "ブラウザを開く" },
		});
		expect(escalationState(raised[0]!)).toBe("open");
		const body = raised[0]!.question.markdown;
		expect(body).toContain(URL);
		expect(body).toContain("SSO でサインインしてください");
		expect(body).toContain(`%${String(task.id)}`);
		// Read again, the same ask: still the one escalation.
		run.later(61_000);
		expect(handovers(run).map((one) => one.id)).toEqual([raised[0]!.id]);
	});

	it("stands through its member's running turn, its age and the re-check, one number while the ask stands", () => {
		const { run } = setup();
		ask(run, WORKER, "CAPTCHA を解いてください", run.clock.now);
		run.later(1_000);
		const [raised] = handovers(run);
		expect(raised).toBeDefined();
		// The member's turn is the wait itself: running does not withdraw it.
		run.status(WORKER, "working");
		run.later(61_000);
		expect(handovers(run).map((one) => one.id)).toEqual([raised!.id]);
		// It stands for the ask: neither hours nor the re-check take it.
		run.later(3 * 60 * 60_000);
		run.later(61_000);
		expect(run.service.recheck().withdrawn).toEqual([]);
		expect(run.store.escalation(raised!.id)?.withdrawn).toBeUndefined();
		expect(handovers(run).map((one) => one.id)).toEqual([raised!.id]);
	});

	it("closes when the person hands the browser back, telling no one; the agent resumes from the browser", () => {
		const { run, task, declined } = setup();
		ask(run, WORKER, "2FA のコードを入れてください", run.clock.now);
		run.later(1_000);
		const [raised] = handovers(run);
		over(run, WORKER);
		run.later(1_000);
		expect(handovers(run)).toEqual([]);
		expect(run.store.escalation(raised!.id)?.withdrawn).toBeDefined();
		expect(declined).toEqual([]);
		// Nothing is said to the member or the leader about it.
		expect(
			run.to.filter((one) => one.text.includes(`!${String(raised!.id)}`)),
		).toEqual([]);
		expect(noticesOf(run, task.id).map((one) => one.kind)).toEqual([]);
	});

	it("declines the ask with the person's words on 「できない」, and only that ask", async () => {
		const { run, declined } = setup();
		const since = run.clock.now;
		ask(run, WORKER, "サインインしてください", since);
		run.later(1_000);
		const [raised] = handovers(run);
		await run.service.answer(
			raised!.id,
			"アカウントがないのでできない",
			BROWSER_DECLINE,
		);
		expect(declined).toEqual([
			{ agentId: WORKER, since, words: "アカウントがないのでできない" },
		]);
		expect(handovers(run)).toEqual([]);
		// The button alone carries no words of its own.
		const next = run.clock.now + 5_000;
		run.later(5_000);
		ask(run, WORKER, "もう一度サインインしてください", next);
		run.later(1_000);
		const [again] = handovers(run);
		expect(again!.id).not.toBe(raised!.id);
		await run.service.answer(again!.id, BROWSER_DECLINE, BROWSER_DECLINE);
		expect(declined[1]).toEqual({ agentId: WORKER, since: next, words: "" });
		// Pressed alone, DevHub's rule is all of it: no leader is told
		// (statiolake/project-items#376); with words, the answer goes.
		expect(run.logs.join("\n")).toContain(
			`!${String(again!.id)}: 「${BROWSER_DECLINE}」 alone, with no words: DevHub's rule is all of it, no leader is told`,
		);
		expect(run.logs.join("\n")).not.toContain(
			`!${String(raised!.id)}: 「${BROWSER_DECLINE}」 alone`,
		);
	});

	it("closes when the ask is withdrawn: the member interrupted, or stopped and gone", () => {
		const { run, declined } = setup();
		ask(run, WORKER, "サインインしてください", run.clock.now);
		run.later(1_000);
		const [first] = handovers(run);
		// Interrupted (the person's instruction): the browser withdraws the
		// ask with the command (\`BrowserDriver.ask\`), the turn ends.
		over(run, WORKER);
		run.status(WORKER, "idle");
		run.later(1_000);
		expect(handovers(run)).toEqual([]);
		expect(run.store.escalation(first!.id)?.withdrawn).toBeDefined();
		// Asked again, then the agent stopped and gone from the roster.
		ask(run, WORKER, "もう一度", run.clock.now);
		run.later(1_000);
		const [second] = handovers(run);
		expect(second!.id).not.toBe(first!.id);
		run.agents.splice(
			run.agents.findIndex((one) => one.id === WORKER),
			1,
		);
		run.later(1_000);
		expect(handovers(run)).toEqual([]);
		expect(run.store.escalation(second!.id)?.withdrawn?.note).toBe(
			CONDITION_GONE_NOTE,
		);
		expect(declined).toEqual([]);
	});

	it("leaves an agent on no task as it was: its browser shows its ask, nothing is raised", () => {
		const run = world({ managed: true });
		ask(run, WORKER, "サインインしてください", run.clock.now);
		run.later(61_000);
		expect(
			run.service
				.escalations()
				.filter((one) => one.kind === "browser_handover"),
		).toEqual([]);
	});
});

describe("guarded moves: a move on GitHub a guard forbids is the task's workflow_unmatched, the leader's first, never written back (docs/orchestrator.md, \"Guarded moves\")", () => {
	const lane = (name: string) =>
		[
			{ fact: "issue.state", equals: "open" },
			{ fact: "issue.lane", equals: name },
		] as const;
	const workflows: OrchestratorConfig["github"]["workflows"] = {
		"acme/7": [
			{
				name: "done",
				done: "auto",
				when: [{ fact: "issue.state", equals: "closed" }],
			},
			{
				name: "work",
				work: "active",
				primary_entry_point: true,
				entry: { lane: "Workbench" },
				when: [...lane("Workbench")],
			},
			{
				name: "merge",
				work: "active",
				approval: "merge",
				when: [...lane("Merge")],
			},
			{
				name: "review",
				work: "waiting",
				exit_approval: "leave-review",
				when: [...lane("Review")],
			},
			{
				name: "gone",
				work: "paused",
				drop: true,
				when: [...lane("Gone")],
			},
		],
	};
	const at = (name: string, state: "open" | "closed" = "open") =>
		issue({
			state,
			assignees: ["alice"],
			projects: [{ project: "acme/7", lane: name }],
		});

	/**
	 * A fake GitHub: the Issue's lane, read on every poll. Every write
	 * DevHub would make to it is recorded (`writes`): none is expected.
	 */
	const guarded = (first: string) => {
		const writes: unknown[] = [];
		const run = world({
			workflows,
			items: [at(first)],
			changeWorkflowPlacement: async (_url, _project, change) => {
				writes.push(change);
			},
		});
		const task = run.service.newTask({ title: "A", issue: ISSUE_URL });
		// Its member, idle: a task with none has its start_member first.
		run.service.bindTask(task.id, [WORKER], "primary");
		run.service.observe();
		/** Someone (an agent's `gh`, the person in GitHub's UI) moves the card. */
		const move = async (name: string, state: "open" | "closed" = "open") => {
			run.invariant.items = [at(name, state)];
			run.service.githubPolled();
			for (let i = 0; i < 5; i += 1) await tick();
		};
		const approve = (step: string) =>
			run.store.setLoopFields(task.id, () => ({
				approvals: { [step]: { escalation: 99, at: 1, premiseRev: 1 } },
			}));
		const state = () =>
			run.service.taskWire(run.service.task(task.id)!).workflow;
		/** The leader told of the move: its `workflow_unmatched`, as DevHub read it. */
		const told = () =>
			run.to
				.filter(
					(one) =>
						one.agent === ORCH && one.text.includes("[workflow_unmatched]"),
				)
				.map((one) => one.text);
		/** The move's row: the leader's, never the member's. */
		const guardRows = () =>
			taskStandings(run.store.standings(), task.id).filter(
				(one) =>
					one.kind === "workflow_unmatched" && one.marks.startsWith('["guard"'),
			);
		/**
		 * The leader's turn about the task (its `start_member`, the notice)
		 * over: the task is quiescent, and what stands is said
		 * (docs/orchestrator.md, "Active and quiescent").
		 */
		const quiet = async () => {
			run.routerDone();
			for (let i = 0; i < 5; i += 1) await tick();
		};
		return { run, task, writes, move, approve, state, told, guardRows, quiet };
	};

	it("writes nothing back for a move into a gated state without its approval: the leader is told the fact, once per move, once nobody works on the task; the member is told nothing", async () => {
		const { run, task, writes, move, state, told, guardRows, quiet } =
			guarded("Workbench");
		expect(run.service.task(task.id)?.placed).toMatchObject({
			project: "acme/7",
			state: "work",
			lane: "Workbench",
			assignees: ["alice"],
		});
		await move("Merge");
		expect(writes).toEqual([]);
		// Not in the step: the reading is no state, the state it was in
		// legitimately kept.
		expect(state()).toMatchObject({ status: "unmatched" });
		expect(run.service.task(task.id)?.placed).toMatchObject({
			state: "work",
			lane: "Workbench",
		});
		expect(
			run.service.task(task.id)?.approvals?.["deliverable"],
		).toBeUndefined();
		// The leader's turn about the task runs: nothing is said yet.
		expect(told()).toEqual([]);
		await quiet();
		expect(told()).toEqual([
			expect.stringMatching(
				/^\[task\.notice\] %1「A」 — \[workflow_unmatched\] Issue が承認なしで工程「merge」に移されています \(レーン Merge、アサイン alice、承認の工程 "merge"\)。前に正しく読んだ工程: 「work」\(レーン Workbench、アサイン alice\)。.*\n.*trouble new .*困りごと.*$/u,
			),
		]);
		// A fact, never what to do; nothing written back, nothing said undone.
		expect(told()[0]).not.toMatch(/戻しました|戻させ/u);
		expect(guardRows()).toHaveLength(1);
		expect(guardRows()[0]!.rungs?.map((one) => one.to)).toEqual(["leader"]);
		expect(
			run.to.filter(
				(one) => one.agent === WORKER && one.text.includes("承認なしで"),
			),
		).toEqual([]);
		// The same move standing: said once, never written, on every reading;
		// the leader's turn over and the move still there, the master's rung —
		// a blocking trouble raised by rule.
		const first = guardRows()[0]!;
		await move("Merge");
		await move("Merge");
		expect(writes).toEqual([]);
		expect(told()).toHaveLength(1);
		const trouble = troubleFor(run, first);
		expect(trouble).toBeDefined();
		expect(run.service.trouble(trouble!)).toMatchObject({ blocking: true });
		expect(troubleOpen(run.service.trouble(trouble!)!)).toBe(true);
		// Moved back by hand: read in its state again, the row gone; the
		// report stands until the master handles it.
		await move("Workbench");
		expect(state()).toMatchObject({ name: "work" });
		expect(guardRows()).toEqual([]);
		expect(told()).toHaveLength(1);
		expect(troubleOpen(run.service.trouble(trouble!)!)).toBe(true);
		run.service.handleTrouble(trouble!, "retry");
		// The same move again, after a legitimate reading: a new move, said
		// once the leader's turn about the task is over.
		await move("Merge");
		await quiet();
		expect(told()).toHaveLength(2);
		expect(writes).toEqual([]);
	});

	it("the member's turn-end check writes nothing back either, and leaves a guarded move to the leader", async () => {
		const { run, task, writes, move, told, quiet } = guarded("Workbench");
		run.status(WORKER, "working");
		await move("Merge");
		run.status(WORKER, "idle");
		for (let i = 0; i < 5; i += 1) await tick();
		await quiet();
		expect(writes).toEqual([]);
		expect(memberKeys(run, task.id)).toEqual([]);
		expect(
			run.to.filter(
				(one) => one.agent === WORKER && one.text.includes("承認なしで"),
			),
		).toEqual([]);
		expect(told()).toHaveLength(1);
	});

	it("while a proceed for the step is open, tells nobody (#175); once it is closed and nobody works on the task, the leader is told, once", async () => {
		const { run, task, writes, move, told, quiet } = guarded("Workbench");
		// The leader's, straight to the board (a member's goes through the
		// leader's screening turn first, its own event).
		const report = run.raiseDraft({
			origin: "leader",
			kind: "approval",
			step: "merge",
			recommendation: REC,
			taskId: task.id,
			title: "マージしてよいか",
			markdown: REVIEW_BODY,
		});
		await move("Merge");
		await quiet();
		expect(writes).toEqual([]);
		// An escalation is open on the task: it waits for the person.
		expect(told()).toEqual([]);
		await move("Merge");
		expect(told()).toEqual([]);
		run.service.withdraw(report.id, undefined);
		await quiet();
		await move("Merge");
		await quiet();
		expect(told()).toHaveLength(1);
		expect(memberKeys(run, task.id)).toEqual([]);
		// Once per move; nothing written.
		await move("Merge");
		expect(told()).toHaveLength(1);
		expect(writes).toEqual([]);
	});

	// Off pauses what DevHub does: saying the move is an act, so it waits
	// for the turn-on; the breach stands meanwhile, as GitHub shows it.
	it("says nothing of a guarded move while off, and says it once on the turn-on, writing nothing", async () => {
		const { run, task, writes, move, state, told, quiet } =
			guarded("Workbench");
		run.service.setMode("off");
		await move("Merge");
		await quiet();
		expect(writes).toEqual([]);
		expect(told()).toEqual([]);
		expect(state()).toMatchObject({ status: "unmatched" });
		expect(run.service.task(task.id)?.placed).toMatchObject({
			state: "work",
			lane: "Workbench",
		});
		run.service.setMode("full");
		await quiet();
		expect(writes).toEqual([]);
		expect(told()).toHaveLength(1);
	});

	it("says a pinned task's guarded move while off, as in full, writing nothing", async () => {
		const { run, task, writes, move, told, quiet } = guarded("Workbench");
		run.service.setMode("off");
		run.service.setPinned(task.id, true);
		await move("Merge");
		await quiet();
		expect(writes).toEqual([]);
		expect(told()).toHaveLength(1);
	});

	it("lets the move be once the step is proceeded, and records the new state", async () => {
		const { run, task, writes, move, approve, state, told, guardRows } =
			guarded("Workbench");
		approve("merge");
		await move("Merge");
		expect(writes).toEqual([]);
		expect(told()).toEqual([]);
		expect(guardRows()).toEqual([]);
		expect(state()).toMatchObject({ name: "merge" });
		expect(run.service.task(task.id)?.placed).toMatchObject({
			state: "merge",
			lane: "Merge",
		});
	});

	it("lets an unapproved move stand once the step is proceeded after it: the state is entered then", async () => {
		const { run, task, writes, move, approve, state, told, guardRows, quiet } =
			guarded("Workbench");
		await move("Merge");
		await quiet();
		expect(told()).toHaveLength(1);
		approve("merge");
		await move("Merge");
		expect(writes).toEqual([]);
		expect(told()).toHaveLength(1);
		expect(guardRows()).toEqual([]);
		expect(state()).toMatchObject({ name: "merge" });
		expect(run.service.task(task.id)?.placed).toMatchObject({
			state: "merge",
		});
	});

	it("writes nothing back for a move out of a state with exit_approval; it consumes no proceed, and leaving with the step proceeded consumes it", async () => {
		const { run, task, writes, move, approve, state, told, quiet } =
			guarded("Review");
		run.store.setLoopFields(task.id, () => ({
			approvals: { merge: { escalation: 98, at: 1, premiseRev: 1 } },
		}));
		await move("Workbench");
		await quiet();
		expect(writes).toEqual([]);
		expect(told()[0]).toMatch(
			/Issue が承認なしで工程「review」から工程「work」に移されています \(レーン Workbench、アサイン alice、承認の工程 "leave-review"\)。前に正しく読んだ工程: 「review」\(レーン Review、アサイン alice\)。誰が動かしたかを確かめ/u,
		);
		// The reading is not applied: the state left is still the one recorded,
		// and no proceed is taken by it.
		expect(run.service.task(task.id)?.placed).toMatchObject({
			state: "review",
		});
		expect(Object.keys(run.service.task(task.id)?.approvals ?? {})).toEqual([
			"merge",
		]);
		await move("Review");
		expect(state()).toMatchObject({ name: "review" });
		approve("leave-review");
		run.service.observe();
		await move("Workbench");
		expect(writes).toEqual([]);
		expect(told()).toHaveLength(1);
		expect(state()).toMatchObject({ name: "work" });
		expect(
			run.service.task(task.id)?.approvals?.["deliverable"],
		).toBeUndefined();
	});

	it("does not close a task by its workflow out of a state it may not leave: the closed Issue is said, not reopened", async () => {
		const { run, task, writes, move, told, quiet } = guarded("Review");
		await move("Review", "closed");
		await quiet();
		expect(run.service.taskFinished(task.id)).toBe(false);
		expect(writes).toEqual([]);
		expect(told()).toEqual([
			expect.stringContaining(
				"前に正しく読んだ工程: 「review」(レーン Review、アサイン alice)。Issue は閉じています",
			),
		]);
	});

	it("does not drop a task by its workflow out of a state it may not leave", async () => {
		const { run, task, writes, move, told, quiet } = guarded("Review");
		await move("Gone");
		await quiet();
		expect(run.service.task(task.id)?.done).toBeUndefined();
		expect(writes).toEqual([]);
		expect(told()).toHaveLength(1);
	});

	it("keeps the state it was last read in across a restart", async () => {
		const { run } = guarded("Review");
		expect(readBack(run).tasks()[0]?.placed).toMatchObject({
			state: "review",
			lane: "Review",
		});
	});
});

describe("quiescence: nothing is told while anyone works on the task (docs/orchestrator.md, 「Active and quiescent」, #173)", () => {
	const settle = () => new Promise((resolve) => setImmediate(resolve));
	const PR = "https://github.com/acme/app/pull/42";
	/** Task %1 on ISSUE1 with pull request #42, its member WORKER idle. */
	const setup = (options: Parameters<typeof world>[0] = {}) => {
		const run = world({ items: [], ...options });
		const task = withPulls(
			run,
			run.service.newTask({ title: "API整理", issue: ISSUE1 }),
			[PR],
		);
		const cards = (checks: "passing" | "failing") => {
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
						awaiting: 0,
						checks,
						head: "abc1234",
					},
				},
			];
		};
		const failing = () => {
			cards("failing");
		};
		cards("passing");
		run.service.bindTask(task.id, [WORKER], "primary");
		run.status(WORKER, "idle");
		// The main leader's first turn (its init) over.
		run.routerDone();
		const ci = () =>
			run.to.filter(
				(one) =>
					one.agent === WORKER && one.text.includes("CI が失敗しています"),
			);
		return { run, task, failing, ci };
	};

	it("a leader turn handling the task while its member is idle: a CI failure is not delivered until that turn is over", async () => {
		const { run, task, failing, ci } = setup();
		// The person's direct talk ends: the member's turn on the words it is
		// left with, then a leader turn about %1 — the event in flight first:
		// the member's no_progress, told it when it stopped, gone on up to the
		// leader's audit.
		run.service.setDirectTalk(WORKER, true);
		run.service.setDirectTalk(WORKER, false);
		await settle();
		run.status(WORKER, "working");
		run.status(WORKER, "idle");
		await settle();
		expect(
			run.sent.filter(
				(one) =>
					one.includes(`[task.notice] %${String(task.id)}`) &&
					one.includes("[member_ignored]"),
			),
		).toHaveLength(1);
		// The leader is at it, the member idle: CI fails.
		failing();
		for (let pass = 0; pass < 3; pass += 1) {
			run.later(61_000);
			await settle();
		}
		expect(ci()).toEqual([]);
		expect(memberKeys(run, task.id)).toEqual([
			expect.stringMatching(/^ci_failing /u),
		]);
		// The leader's turn ends: the next leader turn about the task is the
		// direct talk's catch-up (a one-off), and the CI waits for it too.
		run.routerDone();
		await settle();
		run.later(61_000);
		await settle();
		expect(
			run.sent.filter(
				(one) =>
					one.includes(`[task.notice] %${String(task.id)}`) &&
					one.includes("direct_talk"),
			),
		).toHaveLength(1);
		expect(ci()).toEqual([]);
		// That turn ends: nobody works on the task, and it goes.
		run.routerDone();
		await settle();
		run.later(61_000);
		await settle();
		expect(ci()).toHaveLength(1);
	});

	it("from the person's answer until the member's turn on it ends, nothing else is delivered and nothing raised again — no timer in it", async () => {
		const { run, task, failing, ci } = setup();
		await settle();
		const asked = run.service.raise({
			origin: "member",
			kind: "question",
			taskId: task.id,
			title: "トークンが要る",
			markdown: BODY,
			agentId: WORKER,
		});
		failing();
		run.later(61_000);
		await settle();
		expect(ci()).toEqual([]);
		await run.service.answer(asked.id, "トークンを置いた");
		// What is raised about the task (DevHub's own about its leader's
		// turns goes to a tracking task: not this).
		const raised = () =>
			run.service
				.escalations()
				.filter((one) => one.taskId === task.id)
				.map((one) => one.id);
		const next = raised();
		// The answer on its way to the leader: hours pass, nothing goes.
		run.later(3 * 60 * 60_000);
		await settle();
		expect(ci()).toEqual([]);
		// The leader's turn on it, then its words to the member, and the
		// member's turn on them: still nothing else.
		run.status(ORCH, "working");
		run.service.instructMember(task.id, "トークンを使って続けて");
		run.status(ORCH, "idle");
		await settle();
		run.status(WORKER, "working");
		run.later(2 * 60 * 60_000);
		await settle();
		expect(ci()).toEqual([]);
		expect(raised()).toEqual(next);
		// Over, nobody at work: the event goes, once.
		run.status(WORKER, "idle");
		run.later(61_000);
		await settle();
		expect(ci()).toHaveLength(1);
		expect(raised()).toEqual(next);
	});

	it("in direct talk: no permission prompt raised, nothing to the member or the leader; after it, once nobody works on the task, the prompt is raised", async () => {
		const { run, task, failing, ci } = setup();
		run.service.setDirectTalk(WORKER, true);
		const at = run.sent.length;
		failing();
		const agent = run.agents.find((one) => one.id === WORKER) as {
			permission?: unknown;
		};
		agent.permission = {
			request: "r1",
			what: "コマンド: rm -rf build",
			choices: [
				{ id: "allow", label: "Allow once", tone: "allow", takesText: false },
				{ id: "deny", label: "Deny", tone: "deny", takesText: true },
			],
		};
		run.status(WORKER, "waiting");
		const prompts = () =>
			run.service
				.board()
				.filter((one) => one.subject?.startsWith("permission ") === true);
		for (let pass = 0; pass < 3; pass += 1) {
			run.later(11 * 60_000);
			await settle();
		}
		expect(prompts()).toEqual([]);
		expect(ci()).toEqual([]);
		expect(
			run.sent
				.slice(at)
				.filter((one) => one.includes(`%${String(task.id)}`))
				.map((one) => one.slice(0, 200)),
		).toEqual([]);
		run.service.setDirectTalk(WORKER, false);
		await settle();
		// The leader's catch-up turn about the task (direct_talk) over.
		run.routerDone();
		run.later(61_000);
		await settle();
		expect(prompts()).toHaveLength(1);
	});

	it("off: the observation is recorded and told once the mode is on again", async () => {
		const { run, task, failing, ci } = setup({ mode: "off" });
		failing();
		for (let pass = 0; pass < 3; pass += 1) {
			run.later(61_000);
			await settle();
		}
		expect(memberKeys(run, task.id)).toEqual([
			expect.stringMatching(/^ci_failing /u),
		]);
		expect(ci()).toEqual([]);
		run.service.setMode("full");
		run.routerDone();
		run.later(61_000);
		await settle();
		run.routerDone();
		run.later(61_000);
		await settle();
		expect(ci()).toHaveLength(1);
	});
});

describe("a member stopped by a failure stands as DevHub's bug report (docs/orchestrator.md, 「Stopped members」)", () => {
	const CLAUDE_SAID =
		"claude の応答: “OAuth token has expired”。このエージェントのマシンのターミナルで `claude auth login` (claude の中なら `/login`) を実行してサインインし、もう一度試してください。";
	/** `id`'s Claude conversation stands stopped for want of a sign-in (`agentStop`). */
	const signOut = (run: ReturnType<typeof world>, id: string) => {
		const agent = run.agents.find((one) => one.id === id) as {
			kind?: string;
			stop?: LiveAgent["stop"];
		};
		agent.kind = "claude";
		agent.stop = { kind: "sign_in", detail: CLAUDE_SAID };
		run.status(id, "error");
	};
	/** `id`'s CLI started again, signed in: its stop gone, at work on the turn it goes on with. */
	const signedIn = (run: ReturnType<typeof world>, id: string) => {
		delete (run.agents.find((one) => one.id === id) as { stop?: unknown }).stop;
		run.status(id, "working");
	};
	/** The reports standing for `id`'s stop, open or not. */
	const stops = (run: ReturnType<typeof world>, id = WORKER) =>
		run.service.troubles().filter((one) => one.key === stopKey(id));
	const standing = (run: ReturnType<typeof world>, id = WORKER) =>
		stops(run, id).filter(troubleOpen);
	const setup = (ports: Partial<OrchestratorServicePorts> = {}) => {
		const starts: { task: number; start: StartCommand }[] = [];
		const restarted: string[] = [];
		const run = world({
			maxRunning: 1,
			timers: true,
			runStart: (task, start) => {
				starts.push({ task, start });
				return Promise.resolve("started");
			},
			ports: {
				retryAgent: (agentId) => {
					restarted.push(agentId);
					return Promise.resolve();
				},
				...ports,
			},
		});
		return { run, starts, restarted };
	};
	/** Task A, its start handed over, its agent come up and refused for want of a sign-in at once. */
	const stoppedAtStart = async (
		run: ReturnType<typeof world>,
		starts: readonly { task: number }[],
	) => {
		const a = run.service.newTask({ title: "サインインが切れる" });
		run.service.runBackground(a.id, { verb: "agent-new", command: {} });
		await tick();
		expect(starts.map((one) => one.task)).toEqual([a.id]);
		run.service.bindTask(a.id, [WORKER], "primary");
		signOut(run, WORKER);
		return { a };
	};

	it("is one blocking trouble on its task — the CLI, its words, how to sign in, the two buttons — no escalation, and the task holds no slot while it stands", async () => {
		const { run, starts } = setup();
		const b = run.service.newTask({ title: "次のタスク" });
		const { a } = await stoppedAtStart(run, starts);
		run.service.runBackground(b.id, { verb: "agent-new", command: {} });
		run.later(1_000);
		await tick();
		// The one slot is free: B starts while A waits on the person.
		expect(starts.map((one) => one.task)).toEqual([a.id, b.id]);
		const raised = standing(run);
		expect(raised).toHaveLength(1);
		expect(raised[0]).toMatchObject({
			taskId: a.id,
			agentId: WORKER,
			origin: "devhub",
			blocking: true,
		});
		expect(raised[0]!.markdown).toContain("claude のサインインが切れた");
		expect(raised[0]!.markdown).toContain("claude auth login");
		expect(raised[0]!.markdown).toContain("OAuth token has expired");
		expect(TROUBLE_ACTIONS).toEqual(["retry", "close"]);
		// No escalation of DevHub's stands for it: the stop is a trouble.
		expect(
			run.service.escalations().filter((one) => one.origin === "devhub"),
		).toEqual([]);
		// Nothing goes to the stopped member: it could take none.
		run.later(HANDOVER_MS);
		await tick();
		expect(run.to.filter((one) => one.agent === WORKER)).toEqual([]);
		expect(run.service.taskStates().get(a.id)).toMatchObject({
			kind: "answer",
		});
		// Read each pass, raised once while it stands.
		run.later(60_000);
		await tick();
		expect(stops(run)).toHaveLength(1);
	});

	it("「再試行」: the member's CLI is started again on its session, the report closes, and the member goes on in a slot", async () => {
		const restarted: string[] = [];
		const made: { run?: ReturnType<typeof world> } = {};
		const { run, starts } = setup({
			// The new CLI, signed in, goes on with the refused turn.
			retryAgent: (agentId) => {
				restarted.push(agentId);
				signedIn(made.run!, agentId);
				return Promise.resolve();
			},
		});
		made.run = run;
		const { a } = await stoppedAtStart(run, starts);
		run.later(1_000);
		await tick();
		const [stop] = standing(run);
		run.service.handleTrouble(stop!.id, "retry");
		await tick();
		expect(restarted).toEqual([WORKER]);
		run.routerDone();
		run.later(1_000);
		await tick();
		expect(standing(run)).toEqual([]);
		expect(stops(run).map((one) => one.handled?.how)).toEqual(["retry"]);
		expect(run.service.taskStates().get(a.id)).toMatchObject({
			kind: "processing",
		});
		// It holds the slot again: another start waits for it.
		const b = run.service.newTask({ title: "次のタスク" });
		run.service.runBackground(b.id, { verb: "agent-new", command: {} });
		await tick();
		expect(starts.map((one) => one.task)).toEqual([a.id]);
	});

	it("「再試行」 before the person signed in: the stop is read again and reported again, so the press is never swallowed", async () => {
		const { run, starts, restarted } = setup({
			retryAgent: (agentId) => {
				restarted.push(agentId);
				// Started again, refused again: still not signed in.
				return Promise.reject(
					new Error(
						"CLI が再び始まる前に会話が止まりました: codex is not signed in.",
					),
				);
			},
		});
		await stoppedAtStart(run, starts);
		run.later(1_000);
		await tick();
		const [first] = standing(run);
		run.service.handleTrouble(first!.id, "retry");
		await tick();
		run.routerDone();
		run.later(1_000);
		await tick();
		expect(restarted).toEqual([WORKER]);
		const again = standing(run);
		expect(again).toHaveLength(1);
		expect(again[0]!.id).not.toBe(first!.id);
		expect(again[0]!.agentId).toBe(WORKER);
	});

	it("「閉じる」 only closes it: nothing is restarted, and a stop still read is reported again by the next pass, the slot still free", async () => {
		const { run, starts, restarted } = setup();
		const { a } = await stoppedAtStart(run, starts);
		run.later(1_000);
		await tick();
		const [first] = standing(run);
		run.service.handleTrouble(first!.id, "close");
		run.later(1_000);
		await tick();
		expect(restarted).toEqual([]);
		const again = standing(run);
		expect(again).toHaveLength(1);
		expect(again[0]!.id).not.toBe(first!.id);
		const b = run.service.newTask({ title: "次のタスク" });
		run.service.runBackground(b.id, { verb: "agent-new", command: {} });
		await tick();
		expect(starts.map((one) => one.task)).toEqual([a.id, b.id]);
	});

	it("is closed by DevHub (over), telling no one, once the stop no longer reads: the CLI started again from the agent's own notice", async () => {
		const { run, starts, restarted } = setup();
		const { a } = await stoppedAtStart(run, starts);
		run.later(1_000);
		await tick();
		const [stop] = standing(run);
		expect(stop).toBeDefined();
		signedIn(run, WORKER);
		run.later(1_000);
		await tick();
		expect(standing(run)).toEqual([]);
		expect(stops(run).map((one) => one.handled?.how)).toEqual(["over"]);
		expect(restarted).toEqual([]);
		expect(run.service.taskStates().get(a.id)).toMatchObject({
			kind: "processing",
		});
	});

	it("holds what stood on its task (back to its draft): shown again once the stop is over with the member idle, withdrawn when it runs again", async () => {
		const { run, starts } = setup();
		const { a } = await stoppedAtStart(run, starts);
		// The leader's question shown on A before its member stopped.
		signedIn(run, WORKER);
		run.status(WORKER, "idle");
		run.later(1_000);
		await tick();
		const asked = run.raiseDraft({
			origin: "leader",
			kind: "question",
			taskId: a.id,
			title: "どちらの方式にするか",
			markdown: BODY,
		});
		// Shown once the leader's turn that raised it is over.
		run.routerDone();
		run.later(1_000);
		await tick();
		expect(isPending(run.service.escalation(asked.id)!)).toBe(true);
		signOut(run, WORKER);
		run.later(1_000);
		await tick();
		expect(standing(run)).toHaveLength(1);
		expect(isHeld(run.service.escalation(asked.id)!)).toBe(true);
		// The stop over with the member idle (signed in elsewhere, its CLI
		// not running yet): the held question is shown again, once the
		// report no longer stands.
		delete (run.agents.find((one) => one.id === WORKER) as { stop?: unknown })
			.stop;
		run.status(WORKER, "idle");
		run.later(1_000);
		await tick();
		expect(standing(run)).toEqual([]);
		run.later(1_000);
		await tick();
		expect(isPending(run.service.escalation(asked.id)!)).toBe(true);
		// Stopped again, then running again (「再試行」): what was held goes the
		// way of anything held when the member runs — withdrawn.
		signOut(run, WORKER);
		run.later(1_000);
		await tick();
		expect(isHeld(run.service.escalation(asked.id)!)).toBe(true);
		signedIn(run, WORKER);
		run.later(1_000);
		await tick();
		expect(standing(run)).toEqual([]);
		expect(run.service.escalation(asked.id)?.withdrawn?.note).toBe(
			RUNNING_NOTE,
		);
	});

	/** `id`'s conversation stopped by another failure: the provider's or the CLI's (`failed`), or DevHub's own (`devhub`). */
	const failOut = (
		run: ReturnType<typeof world>,
		id: string,
		kind: "failed" | "devhub",
		detail: string,
		sending = false,
	) => {
		const agent = run.agents.find((one) => one.id === id) as {
			kind?: string;
			stop?: LiveAgent["stop"];
			sending?: boolean;
		};
		agent.kind = "codex";
		agent.stop = { kind, detail };
		if (sending) agent.sending = true;
		run.status(id, "error");
	};

	it("any other failure is the same stop: one report in the provider's words, no slot held, words queued for it not counted as work, nothing sent to it", async () => {
		const { run, starts, restarted } = setup();
		const a = run.service.newTask({ title: "ターンが失敗する" });
		run.service.runBackground(a.id, { verb: "agent-new", command: {} });
		await tick();
		run.service.bindTask(a.id, [WORKER], "primary");
		// Words were queued for it as its turn failed: they cannot go.
		failOut(
			run,
			WORKER,
			"failed",
			"stream disconnected before completion",
			true,
		);
		run.later(1_000);
		await tick();
		const raised = standing(run);
		expect(raised).toHaveLength(1);
		expect(raised[0]).toMatchObject({
			taskId: a.id,
			agentId: WORKER,
			origin: "devhub",
			blocking: true,
		});
		expect(raised[0]!.markdown).toContain(
			"stream disconnected before completion",
		);
		expect(raised[0]!.markdown).not.toContain("login");
		expect(run.service.wire().plan.run?.running ?? []).not.toContain(a.id);
		// The slot is free: B starts while A waits on the person.
		const b = run.service.newTask({ title: "次のタスク" });
		run.service.runBackground(b.id, { verb: "agent-new", command: {} });
		await tick();
		expect(starts.map((one) => one.task)).toEqual([a.id, b.id]);
		// The person's words are held, never written where they would wait for ever.
		run.to.length = 0;
		run.service.instruct(a.id, "README も直して");
		run.later(HANDOVER_MS);
		await tick();
		expect(run.to.filter((one) => one.agent === WORKER)).toEqual([]);
		expect(run.service.taskStates().get(a.id)).toMatchObject({
			kind: "answer",
		});
		// 「再試行」: going again, the stop is over and the held words go.
		run.service.handleTrouble(raised[0]!.id, "retry");
		await tick();
		expect(restarted).toEqual([WORKER]);
		signedIn(run, WORKER);
		(
			run.agents.find((one) => one.id === WORKER) as { sending?: boolean }
		).sending = false;
		run.status(WORKER, "idle");
		run.later(1_000);
		await tick();
		expect(standing(run)).toEqual([]);
		expect(
			run.to
				.filter((one) => one.agent === WORKER)
				.map((one) => one.text)
				.join("\n"),
		).toContain("README も直して");
	});

	it("a failure that is DevHub's own (a line it could not read) is the same report, and stands again while it holds after 「閉じる」", async () => {
		const { run, starts } = setup();
		const a = run.service.newTask({ title: "DevHub が読めない" });
		run.service.runBackground(a.id, { verb: "agent-new", command: {} });
		await tick();
		expect(starts.map((one) => one.task)).toEqual([a.id]);
		run.service.bindTask(a.id, [WORKER], "primary");
		failOut(run, WORKER, "devhub", "item.content: expected an array");
		run.later(1_000);
		await tick();
		const reports = () =>
			run.service.troubles().filter((one) => one.taskId === a.id);
		expect(reports()).toHaveLength(1);
		expect(reports()[0]).toMatchObject({ blocking: true, agentId: WORKER });
		expect(reports()[0]!.markdown).toContain("item.content: expected an array");
		// The slot is free, as for every stop.
		expect(run.service.wire().plan.run?.running ?? []).not.toContain(a.id);
		// Closed while the failure holds: it stands again (level), once.
		run.service.handleTrouble(reports()[0]!.id, "close");
		run.later(60 * 60_000);
		await tick();
		run.later(1_000);
		await tick();
		expect(reports().map((one) => troubleOpen(one))).toEqual([false, true]);
	});

	it("is a report like any other: anyone revises its words, and it cannot be moved off the task it stops", async () => {
		const { run, starts } = setup();
		await stoppedAtStart(run, starts);
		run.later(1_000);
		await tick();
		const [stop] = standing(run);
		const revised = run.service.reviseTrouble(
			stop!.id,
			{ markdown: "サインインし直すまで待つ" },
			"leader",
		);
		expect(revised.markdown).toBe("サインインし直すまで待つ");
		expect(revised.revisions).toEqual([
			expect.objectContaining({ by: "leader", markdown: stop!.markdown }),
		]);
		expect(() =>
			run.service.separateTrouble(stop!.id, { by: "person" }),
		).toThrow();
	});
});

// The screener's reason travels with what it routes, one fact in one place
// (`Escalation.screener.reason`): to the leader in its screening message,
// to the master on the escalation, never written again on the release.
describe("the screener's reason, with every routed escalation", () => {
	const screened = async (reply: string) => {
		const run = world({ screener: () => Promise.resolve(reply) });
		const task = run.service.newTask({ title: "移行" });
		run.service.bindTask(task.id, [WORKER], "primary");
		const one = run.service.raise({
			origin: "member",
			kind: "question",
			recommendation: { ...REC, reversible: false },
			taskId: task.id,
			title: "本番の移行を実行してよいか",
			markdown: BODY,
			agentId: WORKER,
		});
		for (let pass = 0; pass < 3; pass += 1) {
			run.service.observe();
			await tick();
		}
		return { run, id: one.id };
	};

	it("to the master: kept on the screener's verdict alone, the release naming whose it was", async () => {
		const { run, id } = await screened(
			"master\n本番への作用で取り消せない\n要約:\n本番の移行を実行してよいか",
		);
		const wire = boardEscalations(run.service.wire()).find(
			(one) => one.id === id,
		);
		expect(wire?.screener).toMatchObject({
			verdict: "master",
			reason: "本番への作用で取り消せない",
		});
		const released = run.service.escalation(id);
		expect(released?.screened?.by).toBe("screener");
		expect(released?.screened?.reason).not.toContain(
			"本番への作用で取り消せない",
		);
		expect(
			run.logs.some(
				(line) =>
					line.includes(`[screener] !${String(id)}`) &&
					line.includes("本番への作用で取り消せない"),
			),
		).toBe(true);
	});

	it("sent back by the screener: withdrawn, its raiser told by DevHub what is missing and how to raise it again", async () => {
		const { run, id } = await screened(
			"return\n実行結果がない\n要約:\n本番の移行を実行してよいか",
		);
		expect(escalationState(run.service.escalation(id)!)).toBe("withdrawn");
		expect(run.service.escalation(id)?.withdrawn?.note).toContain(
			"スクリーナーが差し戻し: 実行結果がない",
		);
		run.later(61_000);
		await tick();
		const told = run.to
			.filter((sent) => sent.agent === WORKER)
			.map((sent) => sent.text)
			.join("\n");
		expect(told).toContain("システム: ");
		expect(told).toContain("実行結果がない");
		// Changed words are a new escalation, never a reraise.
		expect(told).toContain("escalation new で新しいエスカレーションとして");
		expect(told).not.toContain(`escalation reraise ${String(id)}`);
	});

	it("to the master with a pre-check's suspicion: released all the same — the suspicion went to the screener in its question, which decided", async () => {
		const asked: string[] = [];
		const run = world({
			screener: (prompt) => {
				asked.push(prompt);
				return Promise.resolve(
					"master\n本番への作用で取り消せない\n要約:\nPR のマージ",
				);
			},
		});
		const task = run.service.newTask({ title: "移行" });
		run.service.bindTask(task.id, [WORKER], "primary");
		const one = run.service.raise({
			origin: "member",
			kind: "question",
			taskId: task.id,
			title: "PR 123 をマージしてよいか",
			markdown: BODY,
			agentId: WORKER,
		});
		for (let pass = 0; pass < 3; pass += 1) {
			run.service.observe();
			await tick();
		}
		expect(asked[0]).toContain(
			"事前確認で以下の点がきになりました。他と合わせてこちらも確認してください。\n- 題に「PR 123」と番号があります",
		);
		const released = run.service.escalation(one.id);
		expect(released?.screened?.by).toBe("screener");
		expect(escalationState(released!)).toBe("open");
	});

	it("to the leader: its reason in the screening turn's message, so the leader knows why it was handed this", async () => {
		const { run, id } = await screened(
			"leader\n実装の選び方でリーダーが決められる\n要約:\n本番の移行の実装の選び方",
		);
		expect(
			run.sent.some(
				(text) =>
					text.includes(`!${String(id)}`) &&
					text.includes(
						"スクリーナー: リーダーへ: 実装の選び方でリーダーが決められる",
					),
			),
		).toBe(true);
	});
});

describe("the leader's memory (statiolake/project-items#329)", () => {
	const HEAD = "■ リーダーの記憶";
	const settle = () => new Promise((resolve) => setImmediate(resolve));
	const lesson = (text: string) => ({ text, at: 1, from: 1 });

	it("reads the master's answer with a quick_text step and keeps the one line it draws, read back after a restart", async () => {
		const asked: string[] = [];
		const run = world({
			ports: {
				memoryReading: (prompt) => {
					asked.push(prompt);
					return Promise.resolve(
						"ADD: 本番 DB に触る日取りはリーダーが決めず、マスターに聞く",
					);
				},
			},
		});
		const task = run.service.newTask({ title: "移行" });
		const one = run.service.raise({
			origin: "leader",
			kind: "question",
			recommendation: REC,
			taskId: task.id,
			title: "本番DB",
			markdown: BODY,
		});
		await run.service.answer(one.id, "月曜に");
		await settle();
		await settle();
		expect(asked).toHaveLength(1);
		expect(asked[0]).toContain("ツールは使わないでください");
		expect(asked[0]).toContain("■ マスターの答え: 「月曜に」");
		expect(asked[0]).toContain("リーダー自身がマスターに上げた");
		const kept = {
			text: "本番 DB に触る日取りはリーダーが決めず、マスターに聞く",
			from: one.id,
		};
		expect(run.store.lessons()).toEqual([expect.objectContaining(kept)]);
		const read = tasksFromJson(JSON.parse(JSON.stringify(run.store.file)));
		expect(read.lessons).toEqual([expect.objectContaining(kept)]);
		expect(run.logs.some((line) => line.includes("learned (added)"))).toBe(
			true,
		);
	});

	it("a reading that fails or does not read is logged and nothing is learned: no report", async () => {
		for (const reading of [
			() => Promise.reject(new Error("quick_text broke")),
			() => Promise.resolve("たぶん覚えておくとよいです"),
		]) {
			const run = world({ ports: { memoryReading: reading } });
			const task = run.service.newTask({ title: "移行" });
			const one = run.service.raise({
				origin: "leader",
				kind: "question",
				recommendation: REC,
				taskId: task.id,
				title: "本番DB",
				markdown: BODY,
			});
			await run.service.answer(one.id, "月曜に");
			await settle();
			await settle();
			expect(run.store.lessons()).toEqual([]);
			expect(run.service.troubles()).toEqual([]);
			expect(run.logs.some((line) => line.includes("nothing learned"))).toBe(
				true,
			);
			expect(run.service.memoryWire().failure).toEqual(
				expect.objectContaining({ from: one.id }),
			);
		}
	});

	it("a full list takes only a REPLACE: an ADD is a failure shown in the person's view, cleared by the next reading that reads", async () => {
		const replies = ["ADD: 新しい教訓", "REPLACE 3: まとめた教訓"];
		const run = world({
			ports: { memoryReading: () => Promise.resolve(replies.shift()) },
		});
		const full = Array.from({ length: MEMORY_LINES }, (_, at) =>
			lesson(`教訓 ${String(at)}`),
		);
		run.store.setLessons(full);
		// Each ask on a task of its own: once the first is answered, the
		// leader's turn on its task's start ask (確認中) would keep a second
		// draft there unshown.
		const ask = () =>
			run.service.raise({
				origin: "leader",
				kind: "question",
				recommendation: REC,
				taskId: run.service.newTask({ title: "移行" }).id,
				title: "本番DB",
				markdown: BODY,
			});
		const first = ask();
		await run.service.answer(first.id, "月曜に");
		await settle();
		await settle();
		expect(run.store.lessons()).toEqual(full);
		const failure = run.service.memoryWire().failure;
		expect(failure?.from).toBe(first.id);
		expect(failure?.reason).toMatch(/満杯/u);
		expect(run.service.troubles()).toEqual([]);
		const second = ask();
		await run.service.answer(second.id, "火曜に");
		await settle();
		await settle();
		expect(run.store.lessons()[2]?.text).toBe("まとめた教訓");
		expect(run.store.lessons()).toHaveLength(MEMORY_LINES);
		expect(run.service.memoryWire().failure).toBeUndefined();
	});

	it("gives the memory with DevHub's first message to a new main leader, and as a message of its own after a compaction or a change", async () => {
		const run = world({ context: "s1:0" });
		run.store.setLessons([lesson("本番に触る日はマスターが決める")]);
		const carrying = () => run.sent.filter((text) => text.includes(HEAD));
		const task = run.service.newTask({ title: "移行" });
		const one = run.service.raise({
			origin: "leader",
			kind: "question",
			recommendation: REC,
			taskId: task.id,
			title: "本番DB",
			markdown: BODY,
		});
		await run.service.answer(one.id, "月曜に");
		run.routerDone();
		expect(carrying()).toHaveLength(1);
		expect(carrying()[0]).toContain("- 本番に触る日はマスターが決める");
		// The same context: not again.
		run.service.observe();
		expect(carrying()).toHaveLength(1);
		// Compacted: a message of its own, at the next pass.
		const at = run.agents.findIndex((agent) => agent.id === ORCH);
		run.agents[at] = { ...run.agents[at]!, contextKey: "s1:1" };
		run.service.observe();
		expect(carrying()).toHaveLength(2);
		expect(carrying()[1]).toMatch(/^システム: 会話が要約されたので/u);
		// The person's edit: the new list, a message of its own (once the
		// last give is settled).
		await settle();
		const { digest } = run.service.memoryWire();
		run.service.editMemory("ログは 30 日残す\n", digest);
		expect(carrying()).toHaveLength(3);
		expect(carrying()[2]).toContain("- ログは 30 日残す");
		expect(carrying()[2]).not.toContain("本番に触る日");
		// An edit on a list that changed meanwhile is refused.
		expect(() => run.service.editMemory("x", digest)).toThrow(
			/開いている間にリーダーの記憶が変わりました/u,
		);
		// statiolake/project-items#351: the same context holds the list given
		// before, so a line added is told alone, not the list again.
		await settle();
		run.service.editMemory(
			"ログは 30 日残す\n本番は金曜に触らない\n",
			run.service.memoryWire().digest,
		);
		expect(carrying()).toHaveLength(4);
		expect(carrying()[3]).toMatch(/変わったところを渡します/u);
		expect(carrying()[3]).toContain("- 追加: 本番は金曜に触らない");
		expect(carrying()[3]).not.toContain("- ログは 30 日残す");
	});
});

describe("a report DevHub raised by itself is read by quick_text before the person is alerted (statiolake/project-items#342)", () => {
	const settle = () => new Promise((resolve) => setImmediate(resolve));
	/** A member silent on DevHub's words past its 10 minutes: DevHub's own report. */
	const silent = (
		reading: OrchestratorServicePorts["troubleReading"],
		options: { timers?: boolean } = {},
	) => {
		const alerts: number[] = [];
		const asked: string[] = [];
		const run = world({
			timers: options.timers ?? true,
			ports: {
				...(reading === undefined
					? {}
					: {
							troubleReading: (prompt: string) => {
								asked.push(prompt);
								return reading(prompt);
							},
						}),
				troubleRaised: (report) => {
					alerts.push(report.id);
				},
			},
		});
		const task = run.service.newTask({ title: "黙る" });
		run.service.bindTask(task.id, [WORKER], "primary");
		const agent = run.agents.find((one) => one.id === WORKER) as {
			silentSince?: number;
			sending?: boolean;
		};
		agent.silentSince = run.clock.now;
		agent.sending = true;
		run.status(WORKER, "working");
		run.later(11 * 60_000);
		const report = () =>
			run.service
				.troubles()
				.find(
					(one) =>
						troubleOpen(one) && one.key?.startsWith("words_untaken ") === true,
				);
		return { run, alerts, asked, report };
	};

	it("stands at once, alerts once the reading is added, marked the step's guess; the question carries the report, no secret", async () => {
		let answer: (reply: string | undefined) => void = () => undefined;
		const { run, alerts, asked, report } = silent(
			() =>
				new Promise((resolve) => {
					answer = resolve;
				}),
		);
		const raised = report();
		expect(raised).toBeDefined();
		await settle();
		// The report stands; the person is not alerted yet.
		expect(alerts).toEqual([]);
		expect(asked).toHaveLength(1);
		expect(asked[0]).toContain(raised!.title);
		expect(asked[0]).toContain("ツールは使わないでください");
		answer("メンバーの CLI が DevHub の書き込みを読めていないようです。");
		await settle();
		await settle();
		expect(alerts).toEqual([raised!.id]);
		const now = run.service.troubles().find((one) => one.id === raised!.id)!;
		expect(now.markdown).toContain(
			"なぜうまくいかなかったか (quick_text の見立て)",
		);
		expect(now.markdown).toContain("確かめた事実ではありません");
		expect(now.markdown).toContain(
			"> メンバーの CLI が DevHub の書き込みを読めていないようです。",
		);
		expect(run.logs.some((line) => line.includes("its reading added"))).toBe(
			true,
		);
	});

	it("a reading that fails is logged and the report alerted as raised: no new report, no second reading", async () => {
		const { run, alerts, asked, report } = silent(() =>
			Promise.reject(new Error("quick_text broke")),
		);
		const raised = report()!;
		const before = raised.markdown;
		await settle();
		await settle();
		expect(alerts).toEqual([raised.id]);
		expect(
			run.service.troubles().find((one) => one.id === raised.id)!.markdown,
		).toBe(before);
		expect(
			run.logs.some(
				(line) =>
					line.includes("its reading failed") &&
					line.includes("quick_text broke"),
			),
		).toBe(true);
		expect(run.service.troubles().filter(troubleOpen)).toHaveLength(1);
		run.later(61_000);
		await settle();
		expect(asked).toHaveLength(1);
	});

	it("no usable profile, or an empty answer: alerted as raised, said in the log", async () => {
		for (const reply of [undefined, "  "]) {
			const { run, alerts, report } = silent(() => Promise.resolve(reply));
			const raised = report()!;
			await settle();
			await settle();
			expect(alerts).toEqual([raised.id]);
			expect(
				run.service.troubles().find((one) => one.id === raised.id)!.markdown,
			).not.toContain("quick_text の見立て");
			expect(
				run.logs.some((line) =>
					line.includes(
						reply === undefined
							? "no usable quick_text profile"
							: "said nothing",
					),
				),
			).toBe(true);
		}
	});

	it("a reading that does not come in time: alerted as raised at its bound; a late answer is not added", async () => {
		let answer: (reply: string | undefined) => void = () => undefined;
		const { run, alerts, report } = silent(
			() =>
				new Promise((resolve) => {
					answer = resolve;
				}),
		);
		const raised = report()!;
		await settle();
		run.pass(TROUBLE_READING_MS - 1);
		expect(alerts).toEqual([]);
		run.pass(1);
		expect(alerts).toEqual([raised.id]);
		answer("遅い答え");
		await settle();
		await settle();
		expect(alerts).toEqual([raised.id]);
		expect(
			run.service.troubles().find((one) => one.id === raised.id)!.markdown,
		).not.toContain("遅い答え");
		expect(run.logs.some((line) => line.includes("came after its alert"))).toBe(
			true,
		);
	});

	it("handled before its reading settles: neither added nor alerted", async () => {
		let answer: (reply: string | undefined) => void = () => undefined;
		const { run, alerts, report } = silent(
			() =>
				new Promise((resolve) => {
					answer = resolve;
				}),
		);
		const raised = report()!;
		await settle();
		run.service.handleTrouble(raised.id, "close");
		answer("説明");
		await settle();
		await settle();
		expect(alerts).toEqual([]);
		expect(
			run.logs.some((line) => line.includes("handled before its alert")),
		).toBe(true);
	});

	it("no reading port: alerted at once, as raised", () => {
		const { alerts, report } = silent(undefined);
		expect(alerts).toEqual([report()!.id]);
	});

	it("an agent's own report is not read: its alert waits for the leader's review alone", async () => {
		const asked: string[] = [];
		const run = world({
			ports: {
				troubleReading: (prompt) => {
					asked.push(prompt);
					return Promise.resolve("x");
				},
			},
		});
		const task = run.service.newTask({ title: "t" });
		run.service.fileTrouble({
			taskId: task.id,
			blocking: false,
			title: "CLI が変",
			markdown: "body",
			agentId: WORKER,
		});
		await settle();
		expect(asked).toEqual([]);
	});
});

describe("an agent's report is checked by quick_text against the open ones before it is filed (statiolake/project-items#343)", () => {
	const raising = (same: OrchestratorServicePorts["troubleSame"]) => {
		const asked: string[] = [];
		const run = world({
			ports: {
				...(same === undefined
					? {}
					: {
							troubleSame: (prompt: string) => {
								asked.push(prompt);
								return same(prompt);
							},
						}),
			},
		});
		const report = (title: string) => ({
			taskId: 0,
			blocking: false,
			title,
			markdown: `${title} の本文`,
			agentId: WORKER,
		});
		return { run, asked, report };
	};

	it("with nothing open, files it without asking", async () => {
		const { run, asked, report } = raising(() => Promise.resolve("NONE"));
		const made = await run.service.raiseTrouble(report("一つめ"));
		expect(made.kind).toBe("raised");
		expect(asked).toEqual([]);
	});

	it("the same defect as an open one: not filed, that one returned", async () => {
		const { run, asked, report } = raising((prompt) =>
			Promise.resolve(/## (\d+):/u.exec(prompt)?.[1] ?? "NONE"),
		);
		const first = run.service.fileTrouble(report("--purpose を案内している"));
		const made = await run.service.raiseTrouble(report("--purpose がない"));
		expect(made).toEqual({
			kind: "same",
			report: expect.objectContaining({ id: first.id }),
		});
		expect(asked[0]).toContain("--purpose がない");
		expect(run.service.troubles().filter(troubleOpen)).toHaveLength(1);
	});

	it("NONE: filed", async () => {
		const { run, report } = raising(() => Promise.resolve("NONE"));
		run.service.fileTrouble(report("一つめ"));
		const made = await run.service.raiseTrouble(report("二つめ"));
		expect(made.kind).toBe("raised");
		expect(run.service.troubles().filter(troubleOpen)).toHaveLength(2);
	});

	it("a check that fails or answers nothing readable files it all the same, and DevHub says so once per cause", async () => {
		let reply: () => Promise<string | undefined> = () =>
			Promise.reject(new Error("boom"));
		const { run, report } = raising(() => reply());
		run.service.fileTrouble(report("一つめ"));
		expect((await run.service.raiseTrouble(report("二つめ"))).kind).toBe(
			"raised",
		);
		expect((await run.service.raiseTrouble(report("三つめ"))).kind).toBe(
			"raised",
		);
		reply = () => Promise.resolve("たぶん 1");
		expect((await run.service.raiseTrouble(report("四つめ"))).kind).toBe(
			"raised",
		);
		const checks = run.service
			.troubles()
			.filter((one) => one.key?.startsWith("trouble_same ") === true)
			.map((one) => one.key);
		expect(checks).toEqual(["trouble_same failed", "trouble_same unclear"]);
		expect(
			run.service
				.troubles()
				.filter((one) => one.origin === "agent")
				.map((one) => one.title),
		).toEqual(["一つめ", "二つめ", "三つめ", "四つめ"]);
	});
});
