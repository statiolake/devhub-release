/**
 * The Orchestrator row's main-process half: the tasks, their escalations,
 * the board, and the events the orchestrator agent is told.
 *
 * It owns no window and no agent. The controller hands it what it reads —
 * the agents as the Sidebar has them, the settings — and what it may do —
 * queue a message for an agent — and pushes the board to the pages whenever
 * it moves (`OrchestratorBoardWire`). The person's answer arrives from the
 * Agents page's bridge (`answer`), and that is the only door it has; the
 * `--tell` commands reach the tasks and `raise` / `withdraw`, never
 * `answer`.
 *
 * Everything the orchestrator is told is about a **task** (`model/tasks.ts`):
 * the invariant (`invariant.ts`) is read here on every projection, and
 * every delivery carries the subjects that need action then (`standing`).
 * **The plan** (`model/plan.ts`) is read here too: a task's 待機 is derived
 * from it, a gate is met when DevHub sees its condition hold (an item's
 * state, a command's exit, a time) and a task it frees is said
 * (`task.runnable`); its nudges — unplaced, behind, a scope conflict, the
 * deepest stalled gate — are changes (`plan.*`, `gate.stalled`), and one timer is
 * armed for the next moment any of it can change by time alone (a
 * deadline's crossing, a stall, a time gate). A deadline that passes is an
 * escalation to the person. When the person writes from an agent's
 * own composer (`personSent`) to an agent the orchestrator is responsible
 * for — a managed one, or one bound to an open task — the orchestrator is
 * told (`task.human_direct`, a burst gathered into one): it is the person's
 * decision, and the orchestrator tidies its bookkeeping around it; a
 * question it settles is closed with their words (`resolve`). Nothing ever
 * proceeds by a deadline: an open question waits for the person.
 *
 * A maintenance turn (`isMaintenanceTurn`: a `/compact`) is not work: every
 * reading here goes by the status the agent had before it (`workStatus`).
 */

import { agentAtWork } from "../../model/domain.js";
import type {
	AgentOrchestrationWire,
	EscalationWire,
	OrchestratorBoardWire,
	GateWire,
	OrchestratorNextDeliveryWire,
	PlanNodeWire,
	TaskAgentWire,
	TaskPlanWire,
	TaskIssueWire,
	TaskPullWire,
	TaskWire,
	UsageLimitsWire,
} from "../../ipc/contract.js";
import {
	escalationState,
	isOpen,
	isPending,
	type Escalation,
	type EscalationCause,
	type NewEscalation,
} from "../../model/escalations.js";
import {
	planOf,
	taskStatus,
	type LiveTaskAgent,
	type Task,
	pickTaskAgent,
	pickWords,
	type TaskAgent,
	type TaskAgentPick,
	type TaskEdit,
	type TaskStatus,
} from "../../model/tasks.js";
import {
	Plan,
	normalizeScope,
	type PlanTask,
	gateRef,
	isTaskRef,
	refId,
	refWords,
	taskRef,
	type Gate,
	type NodeRef,
	type PlanEdge,
} from "../../model/plan.js";
import {
	withdrawnMoved,
	type BranchHeads,
} from "../../model/escalationRules.js";
import type { PlanNeed } from "./invariant.js";
import type { NewGate, NewPlannedTask } from "./taskStore.js";
import type { OrchestratorConfig } from "../../model/orchestratorSettings.js";
import { workStatus } from "../../model/conversation.js";
import type { TaskStore } from "./taskStore.js";
import {
	customTypeProblem,
	EventDispatcher,
	breachWords,
	shortId,
	type EventEscalation,
	eventJson,
	type EventLogEntry,
	type OrchestratorEvent,
	clockAt,
	isState,
	isHumanInput,
	subjectOf,
} from "./events.js";
import {
	InvariantWatch,
	HANDLED_SETTLE_MS,
	STALL_GRACE_MS,
	itemsByKey,
	laneStanding,
	readInvariant,
	type AgentStanding,
	type InvariantAgent,
	type PullFacts,
	type ItemFacts,
	findItem,
	issueUrlKey,
	itemLinkKey,
	itemToken,
	type ItemStanding,
	type NeedsActionView,
} from "./invariant.js";
import { OrchestratorTimers } from "./timers.js";
import {
	autoOffDue,
	nextAutoOffAt,
	SAVING_MAX_RUNNING,
} from "../../model/orchestratorSettings.js";
import {
	LAUNCH_MODE,
	OrchestratorModeControl,
	usageOver,
	type ModeChange,
	type OrchestratorMode,
	type UsageOver,
} from "./mode.js";
import {
	staleReasons,
	staleWords,
	type StaleItem,
	type StaleReason,
} from "./staleness.js";
import { nextReviewAt, reviewIntervalMs } from "./planReview.js";
import {
	ForkPool,
	followUpMessage,
	forkSubjects,
	type ForkPorts,
	type ForkView,
} from "./forks.js";
import {
	CMD_TIMEOUT_MS,
	GateConditionError,
	conditionFull,
	conditionShort,
	conditionWords,
	itemConditionMet,
	itemRef,
	isPerson,
	satisfierWords,
	type GateCondition,
	type GateItemFacts,
	type Satisfier,
} from "../../model/gateConditions.js";

/** One agent as the service reads it off the projection. */
export interface LiveAgent {
	readonly id: string;
	readonly name: string;
	readonly workspaceId: string;
	readonly workspaceLabel: string;
	readonly status: string;
	readonly stopping: boolean;
	/** Its turn running is upkeep, not work (`isMaintenanceTurn`). */
	readonly maintenance?: boolean;
	/**
	 * Which context a message sent to it now lands in (`contextKey` in
	 * `model/conversation.ts`); absent when DevHub cannot tell (a terminal).
	 */
	readonly contextKey?: string;
}

export interface OrchestratorServicePorts {
	readonly store: TaskStore;
	readonly agents: () => readonly LiveAgent[];
	readonly settings: () => OrchestratorConfig;
	/** Why the window cannot start one now, in a sentence; undefined when it can. */
	readonly startProblem: () => string | undefined;
	/** Queue `text` as the person's message to `agentId`, held while it is mid-turn. */
	readonly deliver: (agentId: string, text: string) => void;
	/**
	 * Whether `agentId` cannot take a message now (mid-turn, on a question, or
	 * something still queued for it): events wait, and go out together.
	 */
	readonly busy?: (agentId: string) => boolean;
	/** The board moved: push it. */
	readonly publish: (board: OrchestratorBoardWire) => void;
	/**
	 * The pause moved: the sources that cost something follow it. A resume
	 * delivers at once; what their catch-up finds goes with the next delivery.
	 */
	readonly paused?: (paused: boolean) => void;
	/** How GitHub polling stands, for the board's header. */
	readonly github?: () => OrchestratorBoardWire["github"];
	/**
	 * What the invariant is read off (`invariant.ts`): the registered
	 * Projects' items and the ones tasks link (undefined while not known in
	 * full), and every agent. Absent: no invariant is held (tests).
	 */
	readonly invariant?: () => {
		readonly items: readonly ItemFacts[] | undefined;
		readonly agents: readonly InvariantAgent[];
	};
	/**
	 * The person's last message to `agentId`, read off its conversation: its
	 * cursor (`agent read --since`) and its text. Undefined when it has none.
	 */
	readonly personMessage?: (
		agentId: string,
	) => Promise<PersonMessage | undefined> | PersonMessage | undefined;
	/**
	 * The person's messages to `agentId`, in order, from the entry `from` on
	 * (it included): a burst, from the message that started it. Undefined,
	 * or `from` no longer there: the last one. Absent: `personMessage`'s.
	 */
	readonly personMessages?: (
		agentId: string,
		from: string,
	) =>
		| Promise<readonly PersonMessage[] | undefined>
		| readonly PersonMessage[]
		| undefined;
	/**
	 * The orchestrator `agentId` has been delivered escalation `id`'s answer
	 * in its event, whole: as read as if it had run `escalation show`
	 * (`agent wait --any` stops reporting it).
	 */
	readonly acknowledged?: (agentId: string, id: number) => void;
	/**
	 * Run a gate's `cmd:` condition once, on `machine` (`local`,
	 * `ssh:<host>`; absent: this one) in `folder`, at most `timeoutMs`: its
	 * exit code (null: it did not exit — timed out, killed, could not
	 * start). `cancel` stops it. Absent: `cmd:` conditions never run.
	 */
	readonly runWaitCommand?: (request: {
		readonly command: string;
		readonly machine?: string;
		readonly folder?: string;
		readonly timeoutMs: number;
	}) => { readonly exit: Promise<number | null>; cancel(): void };
	/** The mode it starts in (`mode.ts`). Absent: `LAUNCH_MODE`, off. */
	readonly mode?: OrchestratorMode;
	/** The mode moved: by the person, or by the usage readout. */
	readonly modeChanged?: (
		change: ModeChange,
		auto: UsageOver | undefined,
	) => void;
	/** The open Workspace at `folder` on `machine`, for a stopped agent's chip. */
	readonly workspaceAt?: (
		machine: string,
		folder: string,
	) => string | undefined;
	/**
	 * How DevHub forks the orchestrator's session for each delivery
	 * (`forks.ts`, `[orchestrator] fork_deliveries`): start, read and close
	 * a fork's agent. Absent: every delivery goes to the orchestrator itself.
	 */
	readonly forks?: Pick<
		ForkPorts,
		"problem" | "start" | "finished" | "close" | "activity"
	>;
	/**
	 * The heads of the branches escalations rest on (`--branch NAME@SHA`),
	 * read when "yes" arrives: by name, in the folder of task `taskId`'s
	 * agents. Absent: none can be read, and a "yes" resting on a branch is
	 * not carried out.
	 */
	readonly branchHeads?: (
		taskId: number,
		branches: readonly string[],
	) => Promise<Readonly<Record<string, string>>>;
	readonly now?: () => number;
	readonly setTimer?: (ms: number, run: () => void) => { cancel(): void };
	readonly log?: (line: string) => void;
}

/** The person's last message to an agent, as `task.human_direct` carries it. */
export interface PersonMessage {
	readonly since?: string;
	readonly text?: string;
}

/**
 * How long the person's messages to one agent are gathered into one
 * `task.human_direct`: told once this long passes with no more of them
 * (`DIRECT_QUIET_MS`), and never later than `DIRECT_BURST_MS` after the
 * first. Two quick messages ("あ、それと…") are one instruction; a few
 * seconds is nothing to an orchestrator that acts on it in minutes.
 */
export const DIRECT_QUIET_MS = 10_000;
/**
 * The most often the branch heads open questions rest on are read again
 * (git, DevHub's own read): a question whose branch moved is withdrawn
 * within this. A task's revision is seen at once.
 */
export const PREMISE_READ_MS = 60_000;

export const DIRECT_BURST_MS = 30_000;

/**
 * The escalations the person's words to the orchestrator itself name
 * explicitly: `esc=12`, `devhub:escalation/12`. Nothing else is taken as a
 * reference (a bare `#12` is as likely an Issue).
 */
export function escalationsNamed(text: string): number[] {
	const ids = new Set<number>();
	for (const match of text.matchAll(
		/(?:\besc=|devhub:escalation\/)(\d{1,9})(?!\d)/gu,
	))
		ids.add(Number(match[1]));
	return [...ids];
}

/** An item, as `status` gives it. */
export interface StatusItem {
	readonly kind: "issue" | "pr";
	/** `issue=acme/app#123`, `pr=acme/app#9`: as a line names it. */
	readonly ref: string;
	readonly url?: string;
	readonly title?: string;
	readonly state: "open" | "closed" | "merged";
	readonly assigned: boolean;
	/** Open, assigned to the viewer, on a registered Project. */
	readonly inPopulation: boolean;
	readonly projects: readonly {
		readonly project: string;
		readonly lane: string | null;
	}[];
	/** Its pull request (its own, or the one closing the Issue). */
	readonly pull?: PullFacts;
}

/** An agent, as `status` gives it. */
export interface StatusAgent {
	readonly id: string;
	readonly name: string;
	readonly ws: string;
	readonly workspaceId: string;
	/** working, background, waiting, idle, error, unknown, stopping. */
	readonly status: string;
	readonly managed: boolean;
	/** Its meta `issue=`: the item it was started on. */
	readonly issue?: string;
	/** The clause it (or its task) fails, when it does. */
	readonly needsAction?: string;
}

export interface StatusTaskRef {
	readonly id: number;
	readonly title: string;
	readonly status: TaskStatus;
}

export interface StatusNeedsAction {
	readonly clause: string;
	readonly line: string;
	readonly since: number;
}

/** One subject's whole state now: what `devhub --tell status` prints. */
export type SubjectStatus =
	| {
			readonly subject: "task";
			readonly task: TaskWire;
			readonly needsAction?: StatusNeedsAction;
			/** Its linked items, as DevHub read them. */
			readonly items: readonly StatusItem[];
			readonly agents: readonly StatusAgent[];
	  }
	| {
			readonly subject: "item";
			readonly item: StatusItem;
			readonly needsAction?: StatusNeedsAction;
			/** The open tasks that link it. */
			readonly tasks: readonly StatusTaskRef[];
	  }
	| {
			readonly subject: "agent";
			readonly agent: StatusAgent;
			readonly task?: StatusTaskRef;
			readonly needsAction?: StatusNeedsAction;
	  };

function statusItem(item: ItemStanding): StatusItem {
	const facts = item.facts;
	return {
		kind: facts.kind,
		ref: itemToken(facts.kind, facts.item),
		...(facts.item.url === undefined ? {} : { url: facts.item.url }),
		...(facts.item.title === undefined ? {} : { title: facts.item.title }),
		state: facts.state,
		assigned: facts.assignedToMe,
		inPopulation: item.inPopulation,
		projects: facts.projects,
		...(facts.pull === undefined ? {} : { pull: facts.pull }),
	};
}

function needsActionOf(view: NeedsActionView): StatusNeedsAction {
	return { clause: view.clause, line: view.line, since: view.since };
}

/** How many done tasks the board carries for its history. */
const DONE_SHOWN = 30;

/** One event in the log, as `orchestrator events` shows it. */
export interface EventLogView {
	readonly seq: number;
	readonly at: number;
	readonly type: string;
	readonly fate: string;
	readonly line: string;
	readonly into?: number;
	readonly event: Record<string, unknown>;
}

/** A task's escalation as the board carries it. */
export function escalationWire(one: Escalation): EscalationWire {
	return {
		id: one.id,
		taskId: one.taskId,
		title: one.title,
		state: escalationState(one),
		...(one.agentId === undefined ? {} : { agentId: one.agentId }),
		...(one.recommendation === undefined
			? {}
			: { recommendation: one.recommendation }),
		...(one.after === undefined ? {} : { after: one.after }),
		question: one.question,
		...(one.answer === undefined ? {} : { answer: one.answer }),
		...(one.withdrawn === undefined ? {} : { withdrawn: one.withdrawn }),
		links: one.links,
		...(one.linkLabels === undefined ? {} : { linkLabels: one.linkLabels }),
		...(one.gatesReleased === undefined
			? {}
			: { gatesReleased: one.gatesReleased }),
		...(one.cause === undefined ? {} : { cause: one.cause }),
		createdAt: one.createdAt,
	};
}

export class OrchestratorService {
	readonly events: EventDispatcher;
	/** `[[orchestrator.timers]]`, and `orchestrator timer` for this session. */
	readonly timers: OrchestratorTimers;
	/**
	 * The agents the person has just written to from their composer, until
	 * they are seen to take it up: `armed` once seen not working (a message
	 * held mid-turn starts the turn after the one running).
	 */
	readonly #direct = new Map<string, { armed: boolean }>();
	/**
	 * A burst of the person's messages to one agent, being gathered into one
	 * `task.human_direct` (`DIRECT_QUIET_MS`, `DIRECT_BURST_MS`).
	 */
	readonly #bursts = new Map<
		string,
		{
			readonly firstAt: number;
			/** The message that started it, as read when it did. */
			readonly first: Promise<string | undefined>;
			timer: { cancel(): void } | undefined;
		}
	>();
	/** The last of the person's messages told, per agent (its entry id). */
	readonly #toldUpTo = new Map<string, string>();
	/** Each agent's status at the last projection: what moved to working. */
	readonly #status = new Map<string, string>();
	#revision = 0;
	#timer: { cancel(): void } | undefined;
	/** The plan's nudges as last read (`#planNeeds`). */
	#planNeeds: readonly PlanNeed[] = [];
	/** The branch heads open questions rest on, as last read by git. */
	readonly #heads = new Map<string, string>();
	/** When they were last read (`PREMISE_READ_MS`). */
	#headsReadAt = Number.NEGATIVE_INFINITY;
	/** Answers to questions DevHub had just withdrawn, told already. */
	readonly #answeredLate = new Set<number>();
	/** The invariant's subjects and their time. */
	readonly #invariant: InvariantWatch;
	/** The agents the invariant was last read with. */
	#invariantAgents: readonly InvariantAgent[] = [];
	/** Full, saving or off, and why saving when it was automatic. */
	readonly #mode: OrchestratorModeControl;
	/** The usage readout as last seen, for the automatic switch. */
	#usage: UsageLimitsWire = { clis: [] };
	/** A look at the readout when the window that made saving resets. */
	#resetTimer: { cancel(): void } | undefined;
	/** The items as last read (`ports.invariant`): a task's PR rows read them. */
	#items: readonly ItemFacts[] | undefined;
	/**
	 * Each task an answer is being handled for, or was last (`#settling`):
	 * when it was last seen in hand, and whether a fork handled it.
	 */
	readonly #relayed = new Map<number, { at: number; fork: boolean }>();
	#settleTimer: { cancel(): void } | undefined;
	/** `task id + URL` DevHub linked once (`#autoLinkPulls`). */
	readonly #autoLinked = new Set<string>();
	/** The nightly switch's next hour (`[orchestrator.auto_off]`). */
	#autoOffTimer: { cancel(): void } | undefined;
	/** The hour whose switch was made (or was current at launch): once each. */
	#autoOffSlot: number | undefined;
	/** When the nightly switch last turned it off, until the person chooses. */
	#autoOffAt: number | undefined;
	/** The nightly switches, for `orchestrator events` (never delivered). */
	readonly #modeNotes: EventLogView[] = [];
	/** The requests handed to the dispatcher this run (held or delivered). */
	readonly #queuedRequests = new Set<number>();
	/**
	 * When the orchestrator was started this run (its `init` reads the
	 * board): the next review counts from it, or from the last review.
	 */
	#startedAt: number | undefined;
	/** The open tasks that may be stale, since when, and why. */
	#stale = new Map<
		number,
		{
			readonly since: number;
			readonly reasons: readonly StaleReason[];
			/** Every item it links is closed or merged: `task.maybe_done`. */
			readonly allDone: boolean;
		}
	>();
	/** Each deadline's risk as last read: the graph's flags, the review's lines. */
	#behind = new Map<number, "behind" | "late" | "overdue">();
	#behindWords = new Map<number, string>();
	/** When the plan review was last asked for (dispatched): asked once. */
	#reviewAskedAt: number | undefined;
	/** What the plan was at the last review: unchanged, the next is skipped. */
	/** The plan as the last review saw it (`reviewChanges`). */
	#reviewed: ReviewedState | undefined;
	/** The person's acts so far: one since the last review is a change. */
	#personActs = 0;
	/**
	 * The gates' `cmd:` conditions running, by `gateId␀command␀every`: the
	 * timer to its next run, and the run under way. Brought in line with the
	 * open gates on every projection (`#syncCommands`), stopped with
	 * `dispose`.
	 */
	readonly #commands = new Map<
		string,
		{
			timer: { cancel(): void } | undefined;
			run: { cancel(): void } | undefined;
		}
	>();

	/** The forks of the orchestrator's session, one per delivery (`forks.ts`). */
	readonly #forks: ForkPool | undefined;

	constructor(private readonly ports: OrchestratorServicePorts) {
		this.#mode = new OrchestratorModeControl(ports.mode ?? LAUNCH_MODE);
		const forks = ports.forks;
		this.#forks =
			forks === undefined
				? undefined
				: new ForkPool({
						...forks,
						enabled: () => this.ports.settings().fork_deliveries,
						busy: (agentId) => this.ports.busy?.(agentId) ?? false,
						stale: (events) => this.#staleForFork(events),
						fingerprint: (events) => this.#forkFingerprint(events),
						followUp: (events) => this.#forkFollowUp(events),
						send: (forkId, text) => {
							this.ports.deliver(forkId, text);
						},
						followedUp: (label, phase, words) => {
							this.#note({
								type: "fork.follow_up",
								line:
									phase === "sent"
										? `[fork.follow_up] ${label}: 状態がまだ続いているので、同じ fork に追跡を 1 回送った`
										: `[fork.follow_up] ${label}: 答え「${words}」`,
								event: { type: "fork.follow_up", label, phase, words },
							});
						},
						dropped: (events) => {
							this.events.droppedStale(events);
						},
						// No session to fork: init goes to the router first.
						needsSession: () => {
							this.events.initRouter();
						},
						droppedByPerson: (events) => {
							this.events.droppedByPerson(events);
						},
						deliver: (agentId, text) => {
							this.ports.deliver(agentId, text);
						},
						now: () => this.#now(),
						...(ports.log === undefined ? {} : { log: ports.log }),
						...(ports.setTimer === undefined
							? {}
							: { setTimer: ports.setTimer }),
						changed: () => {
							this.publish();
						},
					});
		this.events = new EventDispatcher({
			mode: this.#mode.mode,
			edgeKey: (event) => this.#invariant.edge(event),
			orchestrator: () => this.orchestratorAgentId,
			settings: () => this.ports.settings(),
			context: (agentId) =>
				this.ports.agents().find((agent) => agent.id === agentId)?.contextKey,
			deliver: (agentId, text) => {
				this.ports.deliver(agentId, text);
			},
			forward: (agentId, texts, events) =>
				this.#forks?.offer(agentId, { texts, events }) ?? false,
			// The router has these: what it raises now was raised in them.
			routed: (events) => {
				this.#routerEvents = events;
			},
			...(ports.busy === undefined ? {} : { busy: ports.busy }),
			relevant: (event) => this.#relevant(event),
			standing: () => this.#invariant.due(),
			delivered: (events) => {
				this.#deliveredRead(events);
			},
			...(ports.paused === undefined ? {} : { paused: ports.paused }),
			changed: () => {
				this.publish();
			},
			now: () => this.#now(),
			...(ports.log === undefined ? {} : { log: ports.log }),
			...(ports.setTimer === undefined ? {} : { setTimer: ports.setTimer }),
		});
		this.timers = new OrchestratorTimers({
			defaults: () => this.ports.settings().timers,
			dispatch: (event) => {
				this.events.dispatch(event);
			},
			now: () => this.#now(),
			// Without a clock (tests) a timer is listed and never fires.
			setTimer: ports.setTimer ?? (() => ({ cancel: () => undefined })),
		});
		this.timers.sync();
		// The hour it launches in counts as switched: a launch is off anyway,
		// and turning it on at 21:30 is the person's until 22:00.
		this.#autoOffSlot = autoOffDue(ports.settings().auto_off, this.#now());
		this.#armAutoOff();
		this.#invariant = new InvariantWatch({
			dispatch: (event) => {
				this.events.dispatch(event);
			},
			now: () => this.#now(),
		});
		// A task linked, bound, parked or done changes what the invariant
		// reads: read it again, not on the next tick.
		ports.store.onChange(() => {
			// A task moved: a question resting on it is withdrawn at once.
			this.#watchPremises(this.#now());
			this.#watchInvariant();
			// The graph moved: the plan's next moment is armed again.
			this.#schedule(this.#now());
			this.publish();
		});
	}

	#store(): TaskStore {
		return this.ports.store;
	}

	// --- events ---------------------------------------------------------------

	/** The forks: waiting, running, and the last few that ended. */
	forkList(): readonly ForkView[] {
		return this.#forks?.list() ?? [];
	}

	/**
	 * The person drops a waiting delivery, or a failed one held (取り消し,
	 * `orchestrator forks drop`). Their own words only with `words`.
	 */
	dropFork(key: string, words = false): void {
		const forks = this.#forks;
		const outcome = forks?.dropWaiting(key, { words }) ?? "unknown";
		if (outcome === "unknown")
			throw new Error(
				`${key} is not a waiting delivery or a failed one held (orchestrator forks lists them).`,
			);
		if (outcome === "person")
			throw new Error(
				`${key} is the person's own words: dropped only when said so (--words).`,
			);
	}

	/** Every waiting delivery but the person's own words: dropped. */
	dropWaitingForks(): readonly string[] {
		return this.#forks?.dropAllWaiting() ?? [];
	}

	/** The last `last` events, oldest first, with what came of each. */
	eventLog(last: number): readonly EventLogView[] {
		const all = [
			...this.events.recent(last).map((entry) => this.#view(entry)),
			...this.#modeNotes,
		].sort((a, b) => a.at - b.at);
		return all.slice(Math.max(0, all.length - last));
	}

	/** `orchestrator emit`: a `custom.*` event, like any source's. */
	emit(type: string, text: string): EventLogView {
		if (customTypeProblem(type))
			throw new Error(
				`--type is custom.NAME (lower-case letters, digits, - and _), not ${JSON.stringify(type)}.`,
			);
		return this.#view(
			this.events.dispatch({ type: type as `custom.${string}`, text }),
		);
	}

	#view(entry: EventLogEntry): EventLogView {
		return {
			seq: entry.seq,
			at: entry.at,
			type: entry.event.type,
			fate: entry.fate,
			line: this.events.line(entry.event),
			...(entry.into === undefined ? {} : { into: entry.into }),
			event: eventJson(entry.event),
		};
	}

	#now(): number {
		return (this.ports.now ?? Date.now)();
	}

	/**
	 * Whether a pending event still needs the orchestrator, by live state,
	 * just before it goes: an agent handed over and taken back while it
	 * waited needs nothing any more.
	 */
	#relevant(event: OrchestratorEvent): boolean {
		switch (event.type) {
			// Handed over, or taken back, and still so (it waited while off).
			case "agent_managed":
			case "agent_unmanaged": {
				const agent = this.ports
					.invariant?.()
					.agents.find((one) => one.id === event.agent.id);
				return (
					agent === undefined ||
					agent.managed === (event.type === "agent_managed")
				);
			}
			default:
				return true;
		}
	}

	/**
	 * Whether a delivery a fork waited to take has gone stale before it
	 * started: every line of it no longer so — a change whose subject is no
	 * longer in that state (it settled, or its reason moved on), or a line
	 * `relevant` would drop. The person's words never are.
	 */
	/**
	 * What a fork's subjects stand as, as one string: each task's whole
	 * record (an edit, an agent bound, a memo all move it), the gates (a
	 * `task gate wait` moves its `checked`), an agent's task and whether it
	 * is managed, the tasks linking an item. Equal at the start and the end
	 * of the fork's turn: nothing moved them.
	 */
	#forkFingerprint(events: readonly OrchestratorEvent[]): string {
		const store = this.#store();
		const parts = [...forkSubjects(events)].sort().map((subject) => {
			// A gate.check is about every gate it names: their checks.
			if (subject === "gate checks") return [subject, store.gates()];
			const [kind, ...rest] = subject.split(" ");
			const id = rest.join(" ");
			switch (kind) {
				case "task":
					return [subject, store.task(Number(id))];
				case "gate":
					return [subject, store.gate(Number(id))];
				case "agent":
					return [
						subject,
						store.taskOfAgent(id)?.id,
						this.#invariantAgents.find((one) => one.id === id)?.managed,
					];
				case "item":
					return [
						subject,
						store
							.tasks()
							.filter((one) =>
								one.links.some((link) => itemLinkKey(link) === id),
							)
							.map((one) => one.id),
					];
				default:
					return [subject];
			}
		});
		return JSON.stringify(parts);
	}

	/**
	 * The follow-up for a fork whose state still holds when its turn ended
	 * (`followUpMessage`): only a state (`isState`) that still stands; none
	 * while off. In saving too: it is the same fork, its cache warm.
	 */
	#forkFollowUp(events: readonly OrchestratorEvent[]): string | undefined {
		if (this.#mode.mode === "off") return undefined;
		const due = this.#invariant.due();
		const holding = events.filter(
			(event) =>
				isState(event) &&
				due.some(
					(one) =>
						one.type === event.type && subjectOf(one) === subjectOf(event),
				),
		);
		if (holding.length === 0) return undefined;
		return followUpMessage(
			holding.map((event) => ({
				subject: subjectOf(event),
				state: event.type,
			})),
		);
	}

	/** A line of DevHub's own in `orchestrator events`, beside the events. */
	#note(note: {
		type: string;
		line: string;
		event: Record<string, unknown>;
	}): void {
		this.#modeNotes.push({
			seq: 0,
			at: this.#now(),
			type: note.type,
			fate: "noted",
			line: note.line,
			event: note.event,
		});
		if (this.#modeNotes.length > 20) this.#modeNotes.shift();
	}

	#staleForFork(events: readonly OrchestratorEvent[]): boolean {
		if (events.length === 0) return false;
		return events.every((event) => {
			if (isHumanInput(event)) return false;
			if (isState(event))
				return !this.#invariant
					.due()
					.some(
						(one) =>
							one.type === event.type && subjectOf(one) === subjectOf(event),
					);
			return !this.#relevant(event);
		});
	}

	/**
	 * The person handed `agentId` over to the orchestrator from DevHub's
	 * window (`managed`: the row menu's Manage with Orchestrator, `Cmd+Q
	 * Shift+M`), or took it back (Stop Managing): the orchestrator is told,
	 * as a message of its own (`agent_managed`, `agent_unmanaged`), with
	 * what it needs to adopt the agent — its name, Workspace and `branch`,
	 * its status, the task it is bound to, the person's last message to it —
	 * or to let go of it. Not for `agent manage` (the orchestrator's own
	 * word) and never about the orchestrator itself. Called once the flag
	 * has moved.
	 */
	async handedOver(
		agentId: string,
		managed: boolean,
		branch?: string,
	): Promise<void> {
		if (agentId === this.#store().orchestratorAgentId) return;
		const agent = this.ports
			.invariant?.()
			.agents.find((one) => one.id === agentId);
		const live = this.ports.agents().find((one) => one.id === agentId);
		if (agent === undefined && live === undefined) return;
		const task = this.#store().taskOfAgent(agentId);
		const message = await Promise.resolve(
			this.ports.personMessage?.(agentId),
		).catch(() => undefined);
		const request = message?.text?.trim();
		const status = agent ?? live!;
		this.#personActs += 1;
		this.events.dispatch({
			type: managed ? "agent_managed" : "agent_unmanaged",
			agent: { id: agentId, name: agent?.name ?? live!.name },
			ws: agent?.ws ?? live!.workspaceLabel,
			...(branch === undefined ? {} : { branch }),
			status: status.stopping ? "stopping" : status.status,
			...(task === undefined
				? {}
				: { task: { id: task.id, title: task.title } }),
			...(request === undefined || request.length === 0 ? {} : { request }),
		});
	}

	get orchestratorAgentId(): string | undefined {
		const id = this.#store().orchestratorAgentId;
		return id !== undefined && this.ports.agents().some((one) => one.id === id)
			? id
			: undefined;
	}

	// --- the mode: full, saving, off --------------------------------------------

	get mode(): OrchestratorMode {
		return this.#mode.mode;
	}

	/** Why saving is in force, when the usage readout switched it on. */
	get autoSaving(): UsageOver | undefined {
		return this.#mode.auto;
	}

	/**
	 * The person chose `mode` (the board, the palette, `orchestrator mode`).
	 * How many held lines went out, turning it on.
	 */
	setMode(mode: OrchestratorMode): number {
		this.#autoOffAt = undefined;
		const changes = this.#mode.choose(mode, this.#over());
		const delivered = this.#apply(changes);
		// The note goes with the person's choice, whatever it changed.
		if (changes.length === 0) this.publish();
		return delivered;
	}

	/**
	 * The machine woke: a nightly switch whose hour passed in its sleep is
	 * made now, if the window still holds.
	 */
	wake(): void {
		this.#checkAutoOff();
	}

	/** When the nightly switch turned it off (still off), and the next. */
	get autoOff(): { readonly at?: number; readonly nextAt?: number } {
		const next =
			this.#mode.mode === "off"
				? undefined
				: nextAutoOffAt(this.ports.settings().auto_off, this.#now());
		return {
			...(this.#autoOffAt === undefined || this.#mode.mode !== "off"
				? {}
				: { at: this.#autoOffAt }),
			...(next === undefined ? {} : { nextAt: next }),
		};
	}

	/**
	 * The nightly switch (`[orchestrator.auto_off]`): at an hour on the hour
	 * in the window, a mode that is not off goes off, by the same path as
	 * the person choosing off. Each hour once: turned on again after it, it
	 * stays on until the next hour. Never on.
	 */
	#checkAutoOff(): void {
		const now = this.#now();
		const slot = autoOffDue(this.ports.settings().auto_off, now);
		if (slot !== undefined && slot !== this.#autoOffSlot) {
			this.#autoOffSlot = slot;
			const change = this.#mode.switchOff(slot);
			if (change !== undefined) {
				this.#autoOffAt = slot;
				const from = change.from;
				this.#apply([change]);
				const window = this.ports.settings().auto_off;
				this.#modeNotes.push({
					seq: 0,
					at: now,
					type: "mode.auto_off",
					fate: "noted",
					line: `[mode.auto_off] ${clockAt(slot, now)} に夜間の自動 Off (auto_off ${window.from}–${window.until}): ${from} → off。次に入れるのは人`,
					event: { type: "mode.auto_off", from, at: slot },
				});
				if (this.#modeNotes.length > 20) this.#modeNotes.shift();
			}
		}
		this.#armAutoOff();
	}

	#armAutoOff(): void {
		this.#autoOffTimer?.cancel();
		this.#autoOffTimer = undefined;
		const setTimer = this.ports.setTimer;
		const next = nextAutoOffAt(this.ports.settings().auto_off, this.#now());
		if (setTimer === undefined || next === undefined) return;
		// A timer late from a sleep is caught at the wake (`wake`), or here.
		this.#autoOffTimer = setTimer(Math.max(1_000, next - this.#now()), () => {
			this.#autoOffTimer = undefined;
			this.#checkAutoOff();
		});
	}

	// --- tasks ---------------------------------------------------------------------

	/** The plan as the file holds it now (`model/plan.ts`). */
	plan(): Plan {
		return planOf(this.#store().file);
	}

	/** A task's status as the board files it: 回答待ち and 待機 derived. */
	statusOf(task: Task): TaskStatus {
		return taskStatus(
			task,
			this.#store().escalationsOf(task.id),
			task.done === undefined && this.plan().taskState(task.id) === "waiting",
		);
	}

	tasks(): readonly Task[] {
		return this.#store().tasks();
	}

	task(id: number): Task | undefined {
		return this.#store().task(id);
	}

	requireTask(id: number): Task {
		return this.#store().requireTask(id);
	}

	/** The open task an agent is bound to. */
	taskOfAgent(agentId: string): Task | undefined {
		return this.#store().taskOfAgent(agentId);
	}

	/**
	 * The run queue (`docs/orchestrator.md`, "The run queue"), like a
	 * kernel's: the open tasks that can be worked on now — runnable, no open
	 * question — split into **running** (an agent of it at work: it holds a
	 * slot), **idle** (its agents open but none at work: a child that ended
	 * its turn waits for its next instruction, so it holds no slot; it is
	 * `task.stalled`, the orchestrator's cue) and **queued** (no agent open
	 * on it), the queue in the order the orchestrator set (`task order`) and
	 * then oldest first. At most `limit` run at once — `max_running` in
	 * full, at most `SAVING_MAX_RUNNING` in saving and off — so the head of
	 * the queue, as many as there are free slots, is **scheduled**: due to
	 * start, and only a scheduled task is given a new agent. Work that goes
	 * on with an agent the task already has (the next instruction, an
	 * answer, a gate met) and the person's own starts are never refused, and
	 * count: the count may go over the limit, and then nothing is scheduled
	 * until it is back under. A task waiting for the person's answer is
	 * blocked on I/O and takes no slot, and is in no queue.
	 */
	runQueue(): {
		readonly running: readonly number[];
		/** Runnable, its agents open but none at work: no slot. */
		readonly idle: readonly number[];
		readonly queue: readonly number[];
		readonly limit: number;
		readonly scheduled: ReadonlySet<number>;
		/** Every open task in the plan order, waiting for an answer or not. */
		readonly order: readonly number[];
	} {
		const agents = this.ports.agents();
		const live = new Set(agents.map((one) => one.id));
		// At work: working (or with work of its own in the background), not
		// on its way out, and not upkeep (`/compact`, the past replayed).
		const working = new Set(
			agents
				.filter(
					(one) =>
						agentAtWork(one.status) &&
						!one.stopping &&
						one.maintenance !== true,
				)
				.map((one) => one.id),
		);
		const ready = this.#store()
			.tasks()
			.filter((one) => one.done === undefined)
			.filter((one) => this.statusOf(one) === "in_progress");
		const running = ready
			.filter((one) => one.agents.some((agent) => working.has(agent.agentId)))
			.map((one) => one.id);
		const idle = ready
			.filter(
				(one) =>
					!running.includes(one.id) &&
					one.agents.some((agent) => live.has(agent.agentId)),
			)
			.map((one) => one.id);
		const order = this.#store().queue;
		const rank = (id: number) => {
			const at = order.indexOf(id);
			return at < 0 ? order.length + id : at;
		};
		const queue = ready
			.map((one) => one.id)
			.filter((id) => !running.includes(id) && !idle.includes(id))
			.sort((a, b) => rank(a) - rank(b) || a - b);
		const full = this.#mode.mode === "full";
		const max = this.ports.settings().max_running;
		const limit = full ? max : Math.min(SAVING_MAX_RUNNING, max);
		// Questions open to the person hold nothing back: a task awaiting an
		// answer takes no slot, and what does not need them goes on.
		const free = Math.max(0, limit - running.length);
		const ids = new Set(
			this.#store()
				.tasks()
				.filter((one) => one.done === undefined)
				.map((one) => one.id),
		);
		return {
			running,
			idle,
			queue,
			limit,
			scheduled: new Set(queue.slice(0, free)),
			order: [...ids].sort((a, b) => rank(a) - rank(b) || a - b),
		};
	}

	/** `task order T1 T2 …`: these to the front of the run queue, in order. */
	orderQueue(ids: readonly number[]): readonly number[] {
		this.#store().orderQueue(ids);
		this.observe();
		return this.runQueue().queue;
	}

	/**
	 * The orchestrator dispatches only runnable tasks: refused, naming what
	 * it waits for, when task `id` is waiting in the plan.
	 */
	requireRunnable(id: number): Task {
		const task = this.#store().requireTask(id);
		const plan = this.plan();
		if (task.done !== undefined || plan.taskState(id) !== "waiting")
			return task;
		const pending = plan
			.pending(taskRef(id))
			.map((ref) => this.#nodeWords(plan, ref));
		throw new Error(
			`task #${String(id)} is waiting in the plan, on ${pending.join(", ")}: only a runnable task is dispatched. Drive what it waits on (devhub --tell task plan), or change the plan (task after ${String(id)} … --remove).`,
		);
	}

	/** `task=7「…」`, `gate=3 (#123 が閉じたら, by upstream maintainer)`. */
	#nodeWords(plan: Plan, ref: NodeRef): string {
		if (isTaskRef(ref))
			return `task=${String(refId(ref))}「${plan.title(ref)}」`;
		const gate = plan.gate(refId(ref));
		return gate === undefined
			? refWords(ref)
			: `gate=${String(gate.id)} (${gate.conditions.map(conditionShort).join(" / ")}, by ${satisfierWords(gate.by)})`;
	}

	/**
	 * Why a task, as `task new` would make it (or `task edit --scope` would
	 * leave it), has no place in the plan, if it has none: no deadline of its
	 * own nor a task after it that has one (unplaced), or a scope two tasks
	 * that may run at once both change (an unordered overlap). The command
	 * line refuses it with this; DevHub's own (the person's request) is
	 * placed by the orchestrator afterwards.
	 */
	placementProblem(request: {
		readonly id?: number;
		readonly title?: string;
		readonly scope?: readonly string[];
		readonly after?: readonly NodeRef[];
		readonly before?: readonly NodeRef[];
		readonly deadline?: number;
	}): string | undefined {
		const file = this.#store().file;
		const now = this.#now();
		const id = request.id ?? file.nextTask;
		const scope = request.scope?.map(normalizeScope);
		const tasks: readonly PlanTask[] =
			request.id === undefined
				? [
						...file.tasks,
						{
							id,
							title: request.title ?? "",
							createdAt: now,
							...(scope === undefined || scope.length === 0 ? {} : { scope }),
							...(request.deadline === undefined
								? {}
								: {
										deadline: { at: request.deadline, setAt: now, weight0: 1 },
									}),
						},
					]
				: file.tasks.map((one): PlanTask => {
						if (one.id !== id || scope === undefined) return one;
						const { scope: _old, ...rest } = one;
						return scope.length === 0 ? rest : { ...rest, scope };
					});
		const self = taskRef(id);
		const plan = new Plan({
			tasks,
			gates: file.gates,
			edges: [
				...file.edges,
				...(request.after ?? []).map((from) => ({ from, to: self })),
				...(request.before ?? []).map((to) => ({ from: self, to })),
			],
		});
		if (request.id === undefined && plan.unplaced().includes(id))
			return `it has no place in the plan: no deadline of its own (--deadline <datetime>) and no task after it that has one (--before <task>, a goal or a task before one). Every task is placed when it is made`;
		const conflict = plan
			.scopeConflicts()
			.find((one) => one.a === id || one.b === id);
		if (conflict !== undefined) {
			const other = conflict.a === id ? conflict.b : conflict.a;
			return `its scope (${conflict.scopes.join(", ")}) overlaps task=${String(other)}'s, and nothing orders the two: they could run at once on the same paths. Put it after or before that task (--after ${String(other)} / --before ${String(other)}), or change the scope`;
		}
		return undefined;
	}

	newTask(request: NewPlannedTask): Task {
		return this.#store().createTask(request, this.#now());
	}

	editTask(id: number, edit: TaskEdit): Task {
		return this.#store().edit(id, edit, this.#now());
	}

	/** Its own deadline set now (its denominators frozen), or taken away. */
	setDeadline(id: number, at: number | undefined): Task {
		return this.#store().setDeadline(id, at, this.#now());
	}

	/** Edges added: `to` after `from`. */
	addEdges(edges: readonly PlanEdge[]): void {
		this.#store().addEdges(edges, this.#now());
	}

	removeEdges(edges: readonly PlanEdge[]): void {
		this.#store().removeEdges(edges, this.#now());
	}

	gates(): readonly Gate[] {
		return this.#store().gates();
	}

	newGate(request: NewGate): Gate {
		const gate = this.#store().createGate(
			this.#laneChecked(request),
			this.#now(),
		);
		// A condition already true is met at once.
		this.observe();
		return this.#store().gate(gate.id) ?? gate;
	}

	/**
	 * A lane gate's items checked against the quiet lanes as last read: one
	 * read as on no registered Project, closed, or in no quiet lane is
	 * refused (the person decides the lane, on the board); one not read yet
	 * slips through, and is met on the next read if it is not in one. Each
	 * condition names the item by the URL read (an Issue or a pull request)
	 * and the lane it is in.
	 */
	#laneChecked(request: NewGate): NewGate {
		if (!request.conditions.some((one) => one.kind === "lane-left"))
			return request;
		const lanes = this.ports.settings().github.quiet_lanes;
		if (lanes.length === 0)
			throw new GateConditionError(
				"lane-left: waits on a card leaving a quiet lane, and there is none: [orchestrator.github] quiet_lanes is empty. The person chooses the quiet lanes (Settings → Orchestrator); a task is parked only where they put it. Nothing was changed.",
			);
		const byKey = itemsByKey(this.#items);
		return {
			...request,
			conditions: request.conditions.map((condition) => {
				if (condition.kind !== "lane-left") return condition;
				const key = issueUrlKey(condition.item);
				const pull = key.replace(/\/issues\/(\d+)$/u, "/pull/$1");
				const item = byKey.get(key) ?? byKey.get(pull);
				const standing = laneStanding(item, lanes);
				const ref = itemRef(condition.item);
				if (standing.kind === "none")
					throw new GateConditionError(
						`lane-left:${ref} is on no registered Project: a lane gate waits on a card the person put in a quiet lane on the board, and this one is on no board. Nothing was changed.`,
					);
				if (standing.kind === "out")
					throw new GateConditionError(
						`lane-left:${ref} is not in a quiet lane (${standing.why}; the quiet lanes: ${lanes.map((one) => `${one.project} ${one.status}`).join(", ")}). The person decides the lane, on the board: a task is parked only when its card is where they put it. Leave the task to be driven, or ask the person. Nothing was changed.`,
					);
				return {
					kind: "lane-left" as const,
					item: item?.item.url ?? condition.item,
					...(standing.kind === "quiet" ? { lane: standing.lane } : {}),
				};
			}),
		};
	}

	/** `task gate pass`: the orchestrator says the gate's condition came. */
	passGate(id: number, note: string | undefined): Gate {
		const how = `passed by the orchestrator${note === undefined || note.trim() === "" ? "" : `: ${note.trim().slice(0, 300)}`}`;
		const met = this.#store().gateMet(id, how, this.#now());
		this.#stopCommands(id);
		return met;
	}

	editGate(id: number, edit: Parameters<TaskStore["editGate"]>[1]): Gate {
		return this.#store().editGate(id, edit);
	}

	/**
	 * `task gate wait`: a gate DevHub cannot check, checked by the
	 * orchestrator and not met yet — the check recorded with what was
	 * checked; the next is its interval from now (`Plan.checkDueAt`).
	 */
	waitGate(id: number, note: string): Gate {
		return this.#store().gateChecked(id, note, this.#now());
	}

	removeGate(id: number): void {
		this.#stopCommands(id);
		this.#store().removeGate(id, this.#now());
	}

	linkTask(
		id: number,
		links: readonly string[],
		labels?: Readonly<Record<string, string>>,
	): Task {
		return this.#store().link(id, links, labels, this.#now());
	}

	unlinkTask(id: number, links: readonly string[]): Task {
		return this.#store().unlink(id, links, this.#now());
	}

	/** Bind agents (by full id) to a task: each leaves the open task it was on. */
	bindTask(id: number, agentIds: readonly string[]): Task {
		const names = new Map(this.ports.agents().map((one) => [one.id, one.name]));
		const bound = this.#store().bind(
			id,
			agentIds.map((agentId) => ({
				agentId,
				name: names.get(agentId) ?? agentId.slice(0, 8),
			})),
			this.#now(),
		);
		return bound;
	}

	unbindTask(id: number, agentId: string): Task {
		return this.#store().unbind(id, agentId, this.#now());
	}

	completeTask(id: number, note: string | undefined): Task {
		const done = this.#store().complete(id, note, this.#now());
		// What waits on it may be runnable now.
		this.observe();
		return done;
	}

	/**
	 * The agent `agent resume <task|agent>` brings back: the latest of the
	 * task's bound agents (`text` a task: `task=12`, `#12`, `12`), or the
	 * bound agent `text` names (its id, a 4+ prefix, or its name), newest
	 * task first. Undefined: `text` names neither (it may be a session id).
	 * `live` is the agent running that conversation now, when one is.
	 */
	resumeTarget(text: string):
		| {
				readonly task: Task;
				readonly agent: TaskAgent;
				readonly live?: string;
				/** Why this one, for `task=T` (`pickTaskAgent`), and the others. */
				readonly pick?: TaskAgentPick;
		  }
		| undefined {
		const liveIds = new Set(this.ports.agents().map((one) => one.id));
		const answer = (task: Task, agent: TaskAgent) => ({
			task,
			agent,
			...(liveIds.has(agent.agentId) ? { live: agent.agentId } : {}),
		});
		const typed = /^(?:task=|#|T)(\d{1,9})$/u.exec(text.trim());
		if (typed !== null) {
			const task = this.#store().requireTask(Number(typed[1]));
			const pick = this.#store().pickAgent(task.id);
			if (pick === undefined)
				throw new Error(
					`no agent has worked on task #${String(task.id)}: start one (agent new --task ${String(task.id)} / issue assign --task ${String(task.id)}).`,
				);
			return { ...answer(task, pick.agent), pick };
		}
		const id = text.trim();
		const matches: { task: Task; agent: TaskAgent }[] = [];
		for (const task of [...this.#store().tasks()].reverse())
			for (const agent of task.agents)
				if (
					agent.agentId === id ||
					(id.length >= 4 && agent.agentId.startsWith(id)) ||
					agent.name === id
				)
					matches.push({ task, agent });
		if (matches.length === 0) return undefined;
		if (new Set(matches.map((one) => one.agent.agentId)).size > 1)
			throw new Error(
				`${JSON.stringify(id)} names more than one agent of a task: ${[...new Set(matches.map((one) => `${one.agent.agentId} (${one.agent.name})`))].join(", ")}.`,
			);
		return answer(matches[0]!.task, matches[0]!.agent);
	}

	/**
	 * The agent task `taskId` names (`pickTaskAgent`); `liveOnly`: among
	 * those open now (to send to or read). Undefined: none.
	 */
	pickAgent(taskId: number, liveOnly = false): TaskAgentPick | undefined {
		const live = new Set(this.ports.agents().map((one) => one.id));
		return this.#store().pickAgent(
			taskId,
			liveOnly ? (agent) => live.has(agent.agentId) : undefined,
		);
	}

	/**
	 * The managed agents open now (every save of the state): each bound
	 * agent's entry brought up to date, one continuing a recorded session
	 * taking its place.
	 */
	observeWork(live: readonly LiveTaskAgent[]): void {
		this.#store().observe(live, this.#now());
	}

	// --- the person's requests ---------------------------------------------------

	/**
	 * The person's request, from the board's +: a task made with their
	 * words (its title their first line), and the words delivered at once as
	 * theirs — held while off, or until an orchestrator runs.
	 */
	request(text: string): Task {
		const trimmed = text.trim();
		const title =
			trimmed
				.split("\n")[0]!
				.replace(/^#+\s*/u, "")
				.trim()
				.slice(0, 120) || "依頼";
		const made = this.#store().createTask(
			{ title, request: trimmed },
			this.#now(),
		);
		this.#dispatchRequest(made);
		this.publish();
		return made;
	}

	#dispatchRequest(task: Task): void {
		if (task.request === undefined) return;
		const entry = this.events.dispatch({
			type: "request",
			task: { id: task.id, title: task.title },
			text: task.request.text,
		});
		if (entry.fate !== "dropped") this.#queuedRequests.add(task.id);
	}

	/**
	 * The requests waiting for an orchestrator (sent with none running, or
	 * kept from before a restart): to the dispatcher, now there is one.
	 */
	#releaseRequests(): void {
		if (this.orchestratorAgentId === undefined) return;
		for (const one of this.#store().tasks())
			if (
				one.request !== undefined &&
				one.request.sentAt === undefined &&
				one.done === undefined &&
				!this.#queuedRequests.has(one.id)
			)
				this.#dispatchRequest(one);
	}

	/** The usage readout moved: the automatic switch follows it. */
	observeUsage(limits: UsageLimitsWire): void {
		this.#usage = limits;
		this.#observeMode();
	}

	#over(): UsageOver | undefined {
		return usageOver(
			this.#usage,
			this.ports.settings().saving_threshold,
			this.#now(),
		);
	}

	#observeMode(): void {
		const change = this.#mode.observe(this.#over());
		this.#apply(change === undefined ? [] : [change]);
	}

	#apply(changes: readonly ModeChange[]): number {
		let delivered = 0;
		for (const change of changes) {
			// A review that came due while off goes with the turn-on's delivery.
			if (change.from === "off") this.#announceReview(this.#now());
			// The slots follow the mode: the states read again before they go.
			this.#runCache = undefined;
			this.#watchInvariant();
			delivered += this.events.setMode(change.to);
			this.ports.log?.(
				`[devhub] orchestrator mode ${change.from} → ${change.to} (${change.by === "person" ? "chosen" : change.by === "clock" ? "auto_off: the nightly switch" : change.to === "saving" ? "usage over saving_threshold" : "usage back under"})`,
			);
		}
		this.#armReset();
		// The plan's next moment, the review's among it, armed again.
		if (changes.length > 0) this.#schedule(this.#now());
		if (changes.length > 0) {
			const last = changes.at(-1)!;
			this.ports.modeChanged?.(last, this.#mode.auto);
			this.publish();
		}
		return delivered;
	}

	/**
	 * Saving entered automatically comes back to full when its window resets;
	 * the readers will say so, and in case they are slow, a look at the reset.
	 */
	#armReset(): void {
		this.#resetTimer?.cancel();
		this.#resetTimer = undefined;
		const at = this.#mode.auto?.resetsAt;
		const setTimer = this.ports.setTimer;
		if (at === undefined || setTimer === undefined) return;
		this.#resetTimer = setTimer(
			Math.max(1_000, at - this.#now() + 1_000),
			() => {
				this.#resetTimer = undefined;
				this.#observeMode();
			},
		);
	}

	// --- the plan review ------------------------------------------------------------

	/** When the last review went to the orchestrator (kept across launches). */
	get lastReviewAt(): number | undefined {
		return this.#store().reviewedAt;
	}

	/**
	 * When the next review is due (`planReview.ts`): `state_resend` after the
	 * last review, the orchestrator's start or the last ask, whichever is
	 * latest. Undefined while off, with the review off, or with no
	 * orchestrator.
	 */
	get nextReviewAt(): number | undefined {
		if (this.orchestratorAgentId === undefined) return undefined;
		const anchors = [
			this.#store().reviewedAt,
			this.#startedAt,
			this.#reviewAskedAt,
		].filter((at): at is number => at !== undefined);
		return nextReviewAt(
			this.#mode.mode,
			anchors.length === 0 ? undefined : Math.max(...anchors),
			reviewIntervalMs(this.ports.settings().state_resend),
			this.#now(),
		);
	}

	/**
	 * Its time came: while any task is open, the plan review
	 * (`plan.review`), an event — re-check the order and the deadlines,
	 * restructure, say what changed. No open task: nothing goes.
	 */
	#announceReview(now: number): void {
		const due = this.nextReviewAt;
		if (due === undefined || due > now) return;
		this.#reviewAskedAt = now;
		const open = this.#store()
			.tasks()
			.filter((one) => one.done === undefined).length;
		if (open === 0) return;
		this.#watchBehind(now);
		// Nothing moved since the last review: no task, edge, gate, risk or
		// order changed, nobody finished, the person did nothing — a review
		// would find what the last did (a night waiting on the person).
		const state: ReviewedState = {
			tasks: new Map(
				this.#store()
					.tasks()
					.map((one) => [
						one.id,
						{
							rev: one.rev,
							open: one.done === undefined,
							agents: one.agents.length,
						},
					]),
			),
			edges: JSON.stringify(this.#store().file.edges),
			// Met gates are deleted: their records on the tasks.
			met: new Set(
				this.#store()
					.tasks()
					.flatMap((one) =>
						(one.history ?? [])
							.filter((met) => met.emptied !== true)
							.map((met) => met.gate),
					),
			),
			gates: this.#store().gates().length,
			risks: new Map(this.#behindWords),
			order: JSON.stringify(this.#store().queue),
			person: this.#personActs,
		};
		const changed = reviewChanges(this.#reviewed, state);
		if (changed !== undefined && changed.length === 0) {
			this.ports.log?.(
				"[devhub] orchestrator plan review skipped: nothing changed since the last one",
			);
			return;
		}
		this.#reviewed = state;
		// What changed, in a line; the plan itself is read when the fork runs
		// (`task plan`), so nothing in the line goes stale while it waits.
		this.events.dispatch({
			type: "plan.review",
			open,
			changed: changed ?? ["前回の見直しがない (起動後の最初)"],
		});
	}

	// --- the orchestrator ----------------------------------------------------

	/** Assign the orchestrator agent, and tell it it has started. */
	assign(agentId: string, initPrompt?: string): void {
		this.#store().setOrchestrator(agentId);
		// `init` reads the board: the first review is an interval away.
		this.#startedAt = this.#now();
		if (initPrompt !== undefined) this.ports.deliver(agentId, initPrompt);
		else this.events.dispatch({ type: "init" });
		// Requests sent while none ran: after init, each as the person's words.
		this.#releaseRequests();
	}

	release(): void {
		this.#store().setOrchestrator(undefined);
		this.#forks?.release();
	}

	/**
	 * The person's "deliver to the router instead" on fork `key` that failed:
	 * the orchestrator itself is sent its delivery now.
	 */
	routeFork(key: string): void {
		if (this.#forks?.routeFailed(key) !== true)
			throw new Error(
				`fork ${key} is not one that failed with its delivery still held`,
			);
	}

	/** Whether `agentId` is a fork DevHub made of the orchestrator's session. */
	isFork(agentId: string): boolean {
		return this.#forks?.isFork(agentId) ?? false;
	}

	/** The forks running and waiting, and the summaries the router has not had. */
	forks(): {
		readonly forks: readonly ForkView[];
		readonly pending: readonly string[];
	} {
		return {
			forks: this.#forks?.list() ?? [],
			pending: this.#forks?.pending ?? [],
		};
	}

	// --- escalations ---------------------------------------------------------

	/**
	 * A question to the person. On a task with agents it names its contact
	 * agent, one of them (`--agent`): the agent it is from, whose pill it
	 * shows, and whom the answer is for. DevHub's own takes the one the task
	 * names (`pickTaskAgent`).
	 */
	raise(
		request: NewEscalation & {
			/** The agent that ran `escalation new`: a fork, the router, another. */
			readonly raisedBy?: string;
		},
	): Escalation {
		const { raisedBy, ...asked } = request;
		request = { ...asked, cause: this.#causeOf(raisedBy, asked.byDevhub) };
		const agentId =
			request.agentId ??
			(request.byDevhub === true && this.#store().task(request.taskId)
				? this.#store().pickAgent(request.taskId)?.agent.agentId
				: undefined);
		this.#checkContact(request.taskId, agentId);
		return this.#store().raise(
			{ ...request, ...(agentId === undefined ? {} : { agentId }) },
			this.#now(),
		);
	}

	/**
	 * What an escalation raised by `raisedBy` was raised in: the delivery
	 * the fork was handling (and whether in its follow-up); for the router,
	 * what was last delivered to it, else its conversation with the person;
	 * DevHub's own (a deadline); else unknown — never a guess.
	 */
	#causeOf(
		raisedBy: string | undefined,
		byDevhub: true | undefined,
	): EscalationCause {
		if (byDevhub === true)
			return { kinds: ["devhub"], words: "DevHub (期限が過ぎた)" };
		const fork =
			raisedBy === undefined ? undefined : this.#forks?.deliveryOf(raisedBy);
		if (fork !== undefined)
			return {
				...deliveryCause(fork.events, this.#store()),
				fork: fork.key,
				...(fork.followUp ? { followUp: true as const } : {}),
			};
		if (raisedBy !== undefined && raisedBy === this.orchestratorAgentId)
			return this.#routerEvents === undefined
				? { kinds: ["router"], words: "ルーター (人との会話)" }
				: {
						...deliveryCause(this.#routerEvents, this.#store()),
						words: `ルーター: ${deliveryCause(this.#routerEvents, this.#store()).words}`,
					};
		return { kinds: ["unknown"], words: "unknown" };
	}

	/** What was last delivered to the router itself (not forked). */
	#routerEvents: readonly OrchestratorEvent[] | undefined;

	/** `escalation edit ID --agent A`: another of the task's agents to contact. */
	editEscalation(id: number, change: { readonly agentId: string }): Escalation {
		const one = this.#store().requireEscalation(id);
		if (!isPending(one))
			throw new Error(
				`#${String(id)} is closed: only an open question's contact agent can change.`,
			);
		this.#checkContact(one.taskId, change.agentId);
		const edited = this.#store().setEscalationAgent(id, change.agentId);
		this.publish();
		return edited;
	}

	#checkContact(taskId: number, agentId: string | undefined): void {
		const agents = this.#store().task(taskId)?.agents ?? [];
		if (agents.length === 0) {
			if (agentId !== undefined)
				throw new Error(
					`task=${String(taskId)} has no agent: --agent names one of the task's (bind or start one first, or leave --agent out).`,
				);
			return;
		}
		const names = agents
			.map((one) => `${one.agentId} (${one.name})`)
			.join(", ");
		if (agentId === undefined)
			throw new Error(
				`--agent is required: the agent this question is from and the answer is for, one of task=${String(taskId)}'s: ${names}. The one the task names (${pickWords(this.#store().pickAgent(taskId)!)}): ${this.#store().pickAgent(taskId)!.agent.agentId}.`,
			);
		if (!agents.some((one) => one.agentId === agentId))
			throw new Error(
				`${agentId} is not an agent of task=${String(taskId)}: --agent is one of ${names}.`,
			);
	}

	withdraw(id: number, note: string | undefined): Escalation {
		return this.#store().withdraw(id, note, this.#now());
	}

	escalation(id: number): Escalation | undefined {
		return this.#store().escalation(id);
	}

	escalations(): readonly Escalation[] {
		return this.#store().escalations();
	}

	/** The id `raise` will give the next one: its pictures' folder is named for it. */
	nextEscalationId(): number {
		return this.#store().nextEscalationId;
	}

	/**
	 * The person's answer, from the window. "Yes" is checked against its
	 * premise — the branch heads read now — and carried out, or, the
	 * premise moved (an answer in the race with DevHub's withdrawal),
	 * nothing is carried out and it is withdrawn; words are the
	 * orchestrator's to act on. Either way the orchestrator is told as
	 * `escalation_answered`, with what moved when it had. An answer to one
	 * already closed changes nothing and tells nothing
	 * (`escalationRules.ts`).
	 */
	async answer(id: number, markdown: string): Promise<Escalation> {
		const asked = this.#store().requireEscalation(id);
		const branches = Object.keys(asked.premise?.branches ?? {});
		const heads: Readonly<Record<string, string>> =
			branches.length === 0 || this.ports.branchHeads === undefined
				? {}
				: await this.ports
						.branchHeads(asked.taskId, branches)
						.catch(() => ({}));
		const read: BranchHeads = (name) => heads[name];
		const { escalation: answered, outcome } = this.#store().answer(
			id,
			markdown,
			this.#now(),
			read,
		);
		// DevHub withdrew it a moment before (the window had not caught up):
		// the person's words still go, once, with what moved.
		const late =
			outcome.kind === "unchanged" &&
			withdrawnMoved(answered) &&
			!this.#answeredLate.has(id);
		if (outcome.kind === "unchanged" && !late) return answered;
		if (late) this.#answeredLate.add(id);
		const task = this.#store().task(answered.taskId);
		const moved =
			outcome.kind === "stale"
				? outcome.reasons
				: outcome.kind === "answered"
					? outcome.moved
					: late
						? answered.withdrawn?.stale
						: undefined;
		const names = new Map(this.ports.agents().map((one) => [one.id, one.name]));
		this.#personActs += 1;
		// Unfrozen: the orchestrator's first chance comes with this delivery
		// (`#settling`); a fork that takes it up extends it to its end.
		this.#relayed.set(answered.taskId, { at: this.#now(), fork: false });
		this.events.dispatch({
			type: "escalation_answered",
			task: {
				id: answered.taskId,
				...(task === undefined ? {} : { title: task.title }),
			},
			escalationId: answered.id,
			title: answered.title,
			// Named as the person sees them, with the id to address them by:
			// the contact agent alone when it runs, else the task's that run.
			agents: (task?.agents ?? [])
				.filter((one) => names.has(one.agentId))
				.filter(
					(one) =>
						answered.agentId === undefined ||
						!names.has(answered.agentId) ||
						one.agentId === answered.agentId,
				)
				.map((one) => ({ id: one.agentId, name: names.get(one.agentId)! })),
			...(answered.agentId === undefined ? {} : { contact: answered.agentId }),
			answers: [
				{
					text: answered.answer?.markdown ?? markdown,
					...(answered.answer?.option === undefined
						? {}
						: { option: answered.answer.option }),
				},
			],
			...(moved === undefined || moved.length === 0
				? {}
				: { premiseMoved: moved }),
			...(answered.gatesReleased === undefined
				? {}
				: { gatesReleased: answered.gatesReleased }),
			...(outcome.kind === "accepted" && answered.recommendation !== undefined
				? {
						accepted: {
							recommendation: answered.recommendation.text,
							...(outcome.executed === undefined
								? {}
								: { executed: outcome.executed }),
						},
					}
				: {}),
		});
		this.observe();
		return answered;
	}

	/**
	 * The person sent `agentId` a message from its own composer in the window
	 * — the conversation IPC's submit, and nothing else (`agent send`, the
	 * orchestrator's events and templates never come here). Told once the
	 * agent is seen to start working on it (`observe`).
	 */
	personSent(agentId: string): void {
		const live = this.ports.agents().find((one) => one.id === agentId);
		if (live === undefined) return;
		this.#direct.set(agentId, { armed: live.status !== "working" });
	}

	/**
	 * Every agent that went from waiting (idle, or stopped on a question) to
	 * working since the last projection: when the person's own composer set
	 * it going and its task has an open question, the orchestrator is told
	 * (`task.human_direct`).
	 */
	#watchWorking(agents: readonly LiveAgent[], now: number): void {
		const before = new Map(this.#status);
		this.#status.clear();
		for (const agent of agents) {
			this.#status.set(agent.id, agent.status);
			// A turn of work started or ended: who did the work last
			// (`pickTaskAgent`). Upkeep is not work.
			const previous = before.get(agent.id);
			if (
				previous !== undefined &&
				(previous === "working") !== (agent.status === "working") &&
				agent.maintenance !== true
			)
				this.#store().worked(agent.id, now);
			const mark = this.#direct.get(agent.id);
			// The person's `/compact`: upkeep they asked for, not their words.
			if (agent.maintenance === true && mark?.armed === true)
				this.#direct.delete(agent.id);
			if (agent.status !== "working") {
				if (mark !== undefined) mark.armed = true;
				continue;
			}
			const was = before.get(agent.id);
			if (was !== "idle" && was !== "waiting") continue;
			const byPerson = mark?.armed === true;
			if (byPerson) this.#direct.delete(agent.id);
			this.#startedWorking(agent, byPerson, now);
		}
		for (const id of [...this.#direct.keys()])
			if (!this.#status.has(id)) this.#direct.delete(id);
	}

	#startedWorking(agent: LiveAgent, byPerson: boolean, now: number): void {
		// The person's words to the orchestrator: only the questions they
		// name are closed (`escalationsNamed`); nothing is told.
		if (agent.id === this.#store().orchestratorAgentId) {
			if (byPerson) this.#gatherDirect(agent.id, now);
			return;
		}
		const task = this.#store().taskOfAgent(agent.id);
		// The orchestrator's own: bound to an open task, or managed.
		if (!byPerson || (task === undefined && !this.#managed(agent.id))) return;
		this.#gatherDirect(agent.id, now);
	}

	/** Whether the person handed `agentId` to the orchestrator (`--managed`). */
	#managed(agentId: string): boolean {
		const agents =
			this.#invariantAgents.length > 0
				? this.#invariantAgents
				: (this.ports.invariant?.().agents ?? []);
		return agents.some((one) => one.id === agentId && one.managed);
	}

	/**
	 * The person set `agentId` going from its composer: gathered with any
	 * more of their messages to it (`DIRECT_QUIET_MS`, at most
	 * `DIRECT_BURST_MS`), then told as one `task.human_direct`. With no
	 * clock (tests), told at once.
	 */
	#gatherDirect(agentId: string, now: number): void {
		const setTimer = this.ports.setTimer;
		if (setTimer === undefined) {
			void this.#tellDirect(agentId, now, undefined);
			return;
		}
		const burst = this.#bursts.get(agentId) ?? {
			firstAt: now,
			first: Promise.resolve(this.ports.personMessage?.(agentId))
				.then((one) => one?.since)
				.catch(() => undefined),
			timer: undefined,
		};
		this.#bursts.set(agentId, burst);
		burst.timer?.cancel();
		const wait = Math.max(
			0,
			Math.min(DIRECT_QUIET_MS, burst.firstAt + DIRECT_BURST_MS - now),
		);
		burst.timer = setTimer(wait, () => {
			if (this.#bursts.get(agentId) !== burst) return;
			this.#bursts.delete(agentId);
			void this.#tellDirect(agentId, burst.firstAt, burst.first);
		});
	}

	/**
	 * Tell the orchestrator what the person wrote to `agentId` since it was
	 * last told: their words in order, the task it is on (as it is now) with
	 * its open questions and other agents — what it tidies up.
	 */
	async #tellDirect(
		agentId: string,
		sentAt: number,
		first: Promise<string | undefined> | undefined,
	): Promise<void> {
		const from = await first;
		const read = await Promise.resolve(
			this.ports.personMessages !== undefined && from !== undefined
				? this.ports.personMessages(agentId, from)
				: Promise.resolve(this.ports.personMessage?.(agentId)).then((one) =>
						one === undefined ? [] : [one],
					),
		).catch(() => undefined);
		// Each told once: a burst begun on a message told already goes on after it.
		const told = this.#toldUpTo.get(agentId);
		const at = (read ?? []).findIndex((one) => one.since === told);
		const messages =
			told === undefined || at < 0 ? (read ?? []) : (read ?? []).slice(at + 1);
		const last = messages.findLast((one) => one.since !== undefined)?.since;
		if (last !== undefined) this.#toldUpTo.set(agentId, last);
		const texts = messages
			.map((one) => one.text ?? "")
			.filter((text) => text.trim().length > 0);
		const since = messages.find((one) => one.since !== undefined)?.since;
		if (agentId === this.#store().orchestratorAgentId) {
			const named = new Set(texts.flatMap(escalationsNamed));
			const ids = this.#store()
				.escalations()
				.filter((one) => named.has(one.id) && isOpen(one))
				.map((one) => one.id);
			this.#closeDirectly(ids, agentId, sentAt, texts, since);
			return;
		}
		const live = this.ports.agents().find((one) => one.id === agentId);
		const task = this.#store().taskOfAgent(agentId);
		if (task === undefined && !this.#managed(agentId)) return;
		const names = new Map(this.ports.agents().map((one) => [one.id, one.name]));
		// The person talked past them: the task's open questions are stale.
		const closed =
			task === undefined
				? []
				: this.#closeDirectly(
						this.#store()
							.escalations()
							.filter((one) => one.taskId === task.id && isPending(one))
							.map((one) => one.id),
						agentId,
						sentAt,
						texts,
						since,
					);
		const others =
			task === undefined
				? []
				: task.agents
						.filter((one) => one.agentId !== agentId && names.has(one.agentId))
						.map((one) => ({ id: one.agentId, name: names.get(one.agentId)! }));
		this.#personActs += 1;
		this.events.dispatch({
			type: "task.human_direct",
			...(task === undefined
				? {}
				: { task: { id: task.id, title: task.title } }),
			agent: {
				id: agentId,
				...(live === undefined ? {} : { name: live.name }),
			},
			...(since === undefined ? {} : { since }),
			...(texts.length === 0
				? {}
				: { messages: texts.map((text) => ({ text })) }),
			...(closed.length === 0 ? {} : { closed }),
			...(others.length === 0 ? {} : { others }),
		});
	}

	/**
	 * Close escalations `ids` as settled by the person directly
	 * (`resolveEscalation`: answered, with their words to `agentId`, never
	 * withdrawn); each's task goes 処理中, as an answer leaves it. Their
	 * words unread, the answer says where to read them. The ones closed.
	 */
	#closeDirectly(
		ids: readonly number[],
		agentId: string,
		sentAt: number,
		texts: readonly string[],
		since: string | undefined,
	): EventEscalation[] {
		const agent = shortId(agentId);
		const words =
			texts.length > 0
				? texts.join("\n\n")
				: `(人が agent=${agent} に直接話しかけました。言葉は devhub --tell agent read ${agent}${since === undefined ? "" : ` --since ${since}`} で読む)`;
		const closed: EventEscalation[] = [];
		for (const id of ids) {
			try {
				const one = this.#store().resolve(
					id,
					{
						words,
						agentId,
						sentAt,
						note: "人の直接の会話で閉じた (古くなった前提)",
					},
					this.#now(),
				);
				closed.push({ id: one.id, title: one.title });
			} catch {
				// Closed meanwhile (answered in the window, withdrawn): as it is.
			}
		}
		if (closed.length > 0) {
			const orchestrator = this.orchestratorAgentId;
			// Told in the message itself: not owed to `agent wait --any`.
			if (orchestrator !== undefined)
				for (const one of closed)
					this.ports.acknowledged?.(orchestrator, one.id);
			this.publish();
		}
		return closed;
	}

	// --- live state ------------------------------------------------------------

	/** A new projection: called on every snapshot; cheap, and idempotent. */
	observe(): void {
		const now = this.#now();
		const agents = this.#agents();
		this.#watchWorking(agents, now);
		this.#forks?.observe(agents);
		this.#watchDeadlines(now);
		this.#watchPremises(now);
		// An orchestrator restored with DevHub picks up the requests kept.
		this.#releaseRequests();
		this.#watchInvariant();
		this.#watchBehind(now);
		this.#announceReview(now);
		this.#syncCommands();
		this.#schedule(now);
		// The orchestrator's status may have moved: what waits for it may go.
		this.events.flush();
		this.publish();
	}

	/**
	 * Every agent at the status work goes by: one on a maintenance turn keeps
	 * the status it was last seen with (`workStatus`).
	 */
	#agents(): readonly LiveAgent[] {
		return this.ports.agents().map((agent) =>
			agent.maintenance === true
				? {
						...agent,
						status: workStatus(agent, this.#status.get(agent.id) ?? "unknown"),
					}
				: agent,
		);
	}

	/** The orchestrator has read escalation `id` (`escalation show`). */
	acknowledge(id: number): void {
		const orchestrator = this.orchestratorAgentId;
		if (orchestrator !== undefined) this.ports.acknowledged?.(orchestrator, id);
	}

	/**
	 * Events just delivered: an answer's delivery is the orchestrator's
	 * reading of it; a request's, its being sent; a plan review's, its time.
	 */
	#deliveredRead(events: readonly OrchestratorEvent[]): void {
		const orchestrator = this.orchestratorAgentId;
		for (const event of events) {
			if (event.type === "request") {
				this.#store().requestSent(event.task.id, this.#now());
				continue;
			}
			if (event.type === "plan.review") {
				this.#store().setReviewedAt(this.#now());
				continue;
			}
			if (event.type === "escalation_answered" && orchestrator !== undefined)
				this.ports.acknowledged?.(orchestrator, event.escalationId);
		}
	}

	// --- the plan's deadlines ------------------------------------------------------

	/**
	 * Each deadline that has passed with its task open is an escalation to
	 * the person, once per deadline: DevHub's own, its recommendation to
	 * move the deadline to now plus the work left at the pace it was set
	 * with (reversible: it can be moved again), waiting after any pending
	 * escalation it overlaps.
	 */
	#watchDeadlines(now: number): void {
		const plan = this.plan();
		for (const task of plan.deadlineRoots()) {
			const deadline = task.deadline!;
			if (deadline.at > now || deadline.escalated !== undefined) continue;
			const remaining = plan.remaining(taskRef(task.id), now);
			const pace = Math.max(1, Plan.pace(deadline));
			const next = now + Math.max(3_600_000, Math.ceil(remaining * pace));
			const when = (at: number) => new Date(at).toISOString();
			try {
				const made = this.#store().raise(
					{
						taskId: task.id,
						title: `期限を過ぎた: ${task.title}`.slice(0, 200),
						markdown: [
							"## 背景",
							`task=${String(task.id)}「${task.title}」の期限 ${when(deadline.at)} を過ぎました。残りの作業は見積もりで約 ${String(Math.round(remaining / 3_600_000))} 時間分です。`,
							"",
							"## 決めてほしいこと",
							`期限を ${when(next)} に延ばしてよいか。`,
							"",
							"## 人に聞く理由",
							"期限はあなたが決めたものです。延ばすか、範囲を減らすかはあなたの判断です。",
							"",
							"## 推奨",
							`期限を ${when(next)} にする (同じペースで残りを終える見込み)。あとでまた変えられます。範囲を減らすなら、その指示を書いてください。`,
						].join("\n"),
						options: ["延ばす", "範囲を減らす"],
						links: [],
						recommendation: {
							text: `task=${String(task.id)} の期限を ${when(next)} に延ばす`,
							option: "延ばす",
							reversible: true,
							undo: "task deadline でいつでも戻せる",
							action: { kind: "deadline", task: task.id, at: next },
						},
						byDevhub: true,
					},
					now,
					{ autoAfter: true },
				);
				this.#store().markDeadlineEscalated(task.id, made.id);
			} catch (error: unknown) {
				this.ports.log?.(
					`[devhub] deadline of task=${String(task.id)} passed; could not ask: ${error instanceof Error ? error.message : String(error)}`,
				);
				this.#store().markDeadlineEscalated(task.id, 0);
			}
		}
	}

	/** The settings moved: what is read and delivered follows them now. */
	settingsChanged(): void {
		// `saving_threshold` may have moved.
		this.#observeMode();
		// And the nightly window: its next hour, not the one it is in now.
		this.#autoOffSlot = autoOffDue(this.ports.settings().auto_off, this.#now());
		this.#armAutoOff();
		this.observe();
	}

	// --- the invariant -----------------------------------------------------------

	/** Read the invariant now, and say what has come of it. */
	#watchInvariant(): void {
		const source = this.ports.invariant?.();
		if (source === undefined) return;
		const orchestrator = this.#store().orchestratorAgentId;
		// A maintenance turn is not work: the status before it (`#agents`).
		const statuses = new Map(this.#agents().map((one) => [one.id, one.status]));
		this.#invariantAgents = source.agents
			.filter((one) => one.id !== orchestrator)
			.map((one) => ({
				...one,
				status: statuses.get(one.id) ?? one.status,
			}));
		const now = this.#now();
		const plan = this.plan();
		this.#planNeeds = this.#readPlan(now);
		const run = this.runQueue();
		const settling = this.#settling(run, now);
		const reading = readInvariant({
			scheduled: run.scheduled,
			slots: { running: run.running.length, limit: run.limit },
			quietLanes: this.ports.settings().github.quiet_lanes,
			items: source.items,
			agents: this.#invariantAgents,
			plan: this.#planNeeds,
			tasks: this.#store()
				.tasks()
				.filter((one) => one.done === undefined)
				.map((one) => ({
					id: one.id,
					title: one.title,
					status: this.statusOf(one) as Exclude<TaskStatus, "done">,
					links: one.links,
					agents: one.agents.map((agent) => agent.agentId),
					escalations: this.#store()
						.escalationsOf(one.id)
						.filter(isOpen)
						.map((escalation) => escalation.id),
					// What freed it: the tasks before it done, and the gates met
					// (deleted: their record on it), the latest few.
					freedBy: [
						...plan
							.preds(taskRef(one.id))
							.filter(isTaskRef)
							.map((ref) => `task=${String(refId(ref))} 完了`),
						...(one.history ?? [])
							.filter((met) => met.emptied !== true)
							.slice(-3)
							.map(
								(met) =>
									`gate=${String(met.gate)} ${met.words} が満たされて削除 (${met.how})`,
							),
					],
					...(settling.has(one.id) ? { settling: true } : {}),
					...(() => {
						const voidGates = plan
							.preds(taskRef(one.id))
							.filter((ref) => !isTaskRef(ref))
							.map(refId)
							.filter((id) => plan.selfHeld(id) !== undefined);
						return voidGates.length === 0 ? {} : { voidGates };
					})(),
				})),
		});
		this.#invariant.observe(reading);
		this.#items = source.items;
		this.#autoLinkPulls(source);
		this.#observeStale();
	}

	/**
	 * The tasks just unfrozen by an answer (`InvariantTask.settling`): their
	 * idle agents are not a stall yet, because the orchestrator has not had
	 * its first chance to move them. A child that ended its turn waits for
	 * its next instruction, so otherwise a runnable task whose agents are
	 * all idle is `task.stalled` at once — that is the cue to read the
	 * result and decide. The window is tied to the answer's handling, not
	 * to a clock: it holds while `escalation_answered` for the task is still
	 * held or a fork is on the task, and then for `HANDLED_SETTLE_MS` (the
	 * agent the fork told to go on is seen to start). Delivered with no fork
	 * (Codex, `fork_deliveries = false`), DevHub cannot see the handling
	 * end: `STALL_GRACE_MS` from its delivery is the cap. An agent of the
	 * task at work ends it. One timer wakes the watch when the first ends.
	 */
	#settling(
		run: ReturnType<OrchestratorService["runQueue"]>,
		now: number,
	): ReadonlySet<number> {
		const on = this.#mode.mode !== "off";
		const held = this.events.held();
		const out = new Set<number>();
		let next: number | undefined;
		const open = new Set<number>();
		for (const task of this.#store().tasks()) {
			if (task.done !== undefined) continue;
			open.add(task.id);
			const canMove =
				on &&
				this.statusOf(task) === "in_progress" &&
				!run.running.includes(task.id);
			if (!canMove) {
				this.#relayed.delete(task.id);
				continue;
			}
			const forked = this.#forks?.busyWith(`task ${String(task.id)}`) === true;
			const holding = held.some(
				(event) =>
					event.type === "escalation_answered" && event.task.id === task.id,
			);
			const was = this.#relayed.get(task.id);
			if (holding || forked) {
				this.#relayed.set(task.id, {
					at: now,
					fork: forked || was?.fork === true,
				});
				out.add(task.id);
				continue;
			}
			if (was === undefined) continue;
			const end = was.at + (was.fork ? HANDLED_SETTLE_MS : STALL_GRACE_MS);
			if (now >= end) {
				this.#relayed.delete(task.id);
				continue;
			}
			out.add(task.id);
			if (next === undefined || end < next) next = end;
		}
		for (const id of [...this.#relayed.keys()])
			if (!open.has(id)) this.#relayed.delete(id);
		this.#settleTimer?.cancel();
		this.#settleTimer = undefined;
		const setTimer = this.ports.setTimer;
		if (next !== undefined && setTimer !== undefined)
			this.#settleTimer = setTimer(Math.max(1_000, next - now + 1), () => {
				this.#settleTimer = undefined;
				this.observe();
			});
		return out;
	}

	/**
	 * Why a pull request was missing from a question: nothing put it on the
	 * task. The orchestrator links what it is told about (`task link`), and
	 * an agent that opened a pull request said so in its report or not at
	 * all; the view shows the task's links only. So DevHub links, itself,
	 * what is plainly the task's: the pull request out of the branch of one
	 * of its agents (its Workspace's, as the Sidebar reads it), and the one
	 * that closes an Issue it links. Once each (an unlink stands until the
	 * next launch); no rev, so no open question is withdrawn for it.
	 */
	#autoLinkPulls(source: {
		readonly items: readonly ItemFacts[] | undefined;
		readonly agents: readonly InvariantAgent[];
	}): void {
		const pullOf = new Map(
			source.agents.flatMap((one) =>
				one.pull?.url === undefined ? [] : [[one.id, one.pull.url] as const],
			),
		);
		const closing = new Map(
			(source.items ?? []).flatMap((one) =>
				one.kind === "issue" &&
				one.item.url !== undefined &&
				one.pull?.url !== undefined
					? [[one.item.url, one.pull.url] as const]
					: [],
			),
		);
		for (const task of this.#store().tasks()) {
			if (task.done !== undefined) continue;
			const found = [
				...task.agents.flatMap((agent) => {
					const url = pullOf.get(agent.agentId);
					return url === undefined ? [] : [url];
				}),
				...task.links.flatMap((link) => {
					const url = closing.get(link);
					return url === undefined ? [] : [url];
				}),
			].filter((url) => {
				const key = `${String(task.id)} ${url}`;
				if (task.links.includes(url) || this.#autoLinked.has(key)) return false;
				this.#autoLinked.add(key);
				return true;
			});
			if (found.length === 0) continue;
			this.#store().autoLink(task.id, [...new Set(found)]);
			this.ports.log?.(
				`[devhub] orchestrator: linked task=${String(task.id)} to ${found.join(", ")} (its agents' pull request, or the one closing its Issue)`,
			);
		}
	}

	/**
	 * The states the plan holds now (`model/plan.ts`), and DevHub's own:
	 * a gate past its time (`gate.stalled`), the external gates due
	 * (`gate.check`), a task whose links are all closed
	 * (`task.maybe_done`).
	 * Each line whole: what it is, why it matters, the facts, what to do,
	 * what settles it.
	 */
	#readPlan(now: number): PlanNeed[] {
		const plan = this.plan();
		const needs: PlanNeed[] = [];
		const stalledRoots = plan.stalledRoots(now);
		for (const root of stalledRoots) {
			const blocks = root.blocks.map((id) => `task=${String(id)}`).join(",");
			const gate = plan.gate(refId(root.ref))!;
			const id = String(gate.id);
			needs.push({
				key: `${root.ref} stalled`,
				node: root.ref,
				breach: {
					clause: "stalled",
					detail: `このゲート (${gate.conditions.map(conditionShort).join(" / ")}; 満たすのは ${satisfierWords(gate.by)}) が予定を過ぎても満たされていない (${root.why})。${blocks} がこれを待って止まっている: 待っている側ではなくここを動かす。${satisfierNudge(gate.by, gate.id, plan.checkEvery(gate.id) !== undefined)}。予定の見積もりが違っていたなら task gate edit ${id} --expect <期間>。解決: ゲートが満たされるか、予定が延びるか、計画から外れる (task gate remove ${id})`,
				},
			});
		}
		// The gates DevHub cannot check whose check is due, as one state: one
		// look (a Slack search, a mailbox) often answers several. A gate past
		// its expected time is asked by its gate.stalled line instead.
		const stalled = new Set(stalledRoots.map((one) => one.ref));
		const due = this.#store()
			.gates()
			.filter((gate) => {
				const at = plan.checkDueAt(gate.id);
				return at !== undefined && at <= now && !stalled.has(gateRef(gate.id));
			});
		if (due.length > 0) {
			const clock = (at: number) => clockAt(at, now);
			needs.push({
				key: "gate checks",
				node: gateRef(due[0]!.id),
				breach: {
					clause: "check_due",
					detail: `外のこと (DevHub からは見えないもの) を待つゲート ${String(due.length)} 件の確認の時期: 満たされていますか？ 満たされたのに誰も言わないと、後ろの仕事が待ち続ける。下の各ゲートを確かめる (同じ所を探せば答えが揃うことが多いので、まとめて確かめてよい)。ゲートごとに、満たされていれば task gate pass G --note "<確かめたこと>"、まだなら task gate wait G --note "<何を確かめ、何が分かったか>"。解決: 答えたゲートはここから外れ (wait したものは次の確認時刻にまた並ぶ)、答えなかったものは次にもまた並ぶ`,
				},
				lines: due.map((gate) => {
					const id = String(gate.id);
					const waiting = plan
						.succs(gateRef(gate.id))
						.filter((one) => !plan.satisfied(one))
						.map(refWords)
						.join(", ");
					return `gate=${id} ${gate.conditions.map(conditionShort).join(" / ")} by ${satisfierWords(gate.by)} — 待っているもの: ${waiting === "" ? "なし" : waiting}。前回の確認: ${gate.checked === undefined ? "まだ一度もない" : `${clock(gate.checked.at)}「${gate.checked.note}」`}。${String(Math.round(plan.checkEvery(gate.id)! / 60_000))}分ごとに聞く。task gate pass ${id} / task gate wait ${id} --note "…"`;
				}),
				resendMs: Math.min(...due.map((gate) => plan.checkEvery(gate.id)!)),
			});
		}
		for (const [taskId, stale] of this.#stale) {
			if (!stale.allDone) continue;
			const task = this.#store().task(taskId);
			if (task === undefined || task.done !== undefined) continue;
			const id = String(taskId);
			const questions = this.#store().escalationsOf(taskId).filter(isOpen);
			needs.push({
				key: `t${id} maybe_done`,
				node: `t${id}`,
				title: task.title,
				breach: {
					clause: "maybe_done",
					onset: `${stale.reasons.map(staleWords).join("、")}: このタスクがリンクしたものがこれですべて閉じた`,
					detail: `このタスクがリンクした Issue / PR はすべて閉じた (${stale.reasons.map(staleWords).join("、")}) のに、タスクは開いたまま。終わった仕事を開けたままにすると、計画と配信がそのぶん無駄に動く。task show ${id} で確かめ、終わっていれば task done ${id} --note "<結果>" (開いた質問${questions.length === 0 ? "" : ` ${questions.map((q) => `esc=${String(q.id)}`).join(" ")}`}も一緒に取り下げられる)、対象が変わったなら task link / task unlink、まだ続きの作業があるならそれを Issue に起票して (gh issue create)、このタスクに task link ${id} <Issue の URL> する: 長いタスクは追う先がないと見落とされる。解決: 完了するか、開いた Issue / PR がリンクされる`,
				},
			});
		}
		return needs;
	}

	/**
	 * Each deadline at risk now — behind, late (a time gate makes it
	 * impossible) or overdue — with its numbers: the graph's red flags, and
	 * a line each in the plan review, where the re-plan acts on it. Not an
	 * event of its own: a fraction moving a little each hour is the plan's
	 * standing, read as a whole.
	 */
	#watchBehind(now: number): void {
		const plan = this.plan();
		const when = (at: number) => new Date(at).toISOString().slice(0, 16);
		const seen = new Map<number, "behind" | "late" | "overdue">();
		const words = new Map<number, string>();
		for (const root of plan.deadlineRoots()) {
			const urgency = plan.urgency(root.id, now);
			if (urgency === undefined) continue;
			const clause = urgency.overdue
				? "overdue"
				: urgency.infeasible !== undefined
					? "late"
					: urgency.behind
						? "behind"
						: undefined;
			if (clause === undefined) continue;
			seen.set(root.id, clause);
			words.set(
				root.id,
				`task=${String(root.id)}「${root.title}」 ${clause}: 期限 ${when(urgency.deadline.at)}、${
					clause === "overdue"
						? "過ぎた (人への期限の相談を DevHub が出してある)"
						: clause === "late"
							? `${refWords(urgency.infeasible!)} (時刻のゲート) が開くのが最遅完了より後`
							: `残りの作業 ${String(Math.round(urgency.workShare * 100))}%、残り時間 ${String(Math.round(urgency.timeShare * 100))}%`
				}`,
			);
		}
		this.#behind = seen;
		this.#behindWords = words;
	}

	/** Each question DevHub just withdrew, said once (`escalation.withdrawn`). */
	#saidWithdrawn(withdrawn: readonly Escalation[]): void {
		for (const one of withdrawn)
			this.events.dispatch({
				type: "escalation.withdrawn",
				task: {
					id: one.taskId,
					title: this.#store().task(one.taskId)?.title ?? "",
				},
				escalationId: one.id,
				title: one.title,
				reasons: one.withdrawn?.stale ?? [],
				...(one.gatesReleased === undefined
					? {}
					: { gatesReleased: one.gatesReleased }),
			});
	}

	/**
	 * Every open question whose premise moved, withdrawn before the person
	 * answers it (`withdrawMoved`): the tasks' revisions at once, the branch
	 * heads as last read — read again, at most every `PREMISE_READ_MS`, by
	 * git (DevHub's own read, no tokens). What it withdraws is said on its
	 * edge (`escalation.stale`).
	 */
	#watchPremises(now: number): void {
		const heads = this.#heads;
		const withdrawn = this.#store().withdrawMoved(
			(name) => heads.get(name),
			now,
		);
		this.#saidWithdrawn(withdrawn);
		if (withdrawn.length > 0) this.publish();
		const read = this.ports.branchHeads;
		if (read === undefined || now - this.#headsReadAt < PREMISE_READ_MS) return;
		const wanted = new Map<number, string[]>();
		for (const one of this.#store().escalations()) {
			if (!isOpen(one)) continue;
			const branches = Object.keys(one.premise?.branches ?? {});
			if (branches.length > 0)
				wanted.set(one.taskId, [
					...(wanted.get(one.taskId) ?? []),
					...branches,
				]);
		}
		if (wanted.size === 0) return;
		this.#headsReadAt = now;
		void Promise.all(
			[...wanted].map(([taskId, branches]) =>
				read(taskId, branches).catch(() => ({})),
			),
		).then((all) => {
			for (const one of all)
				for (const [name, head] of Object.entries(one))
					this.#heads.set(name, head);
			const moved = this.#store().withdrawMoved(
				(name) => this.#heads.get(name),
				this.#now(),
			);
			this.#saidWithdrawn(moved);
			if (moved.length > 0) this.publish();
		});
	}

	// --- may be stale ---------------------------------------------------------------

	/**
	 * Mark the open tasks whose linked pull request merged or closed, or
	 * whose linked Issue closed (`staleness.ts`), from what DevHub already
	 * reads: the items of the last GitHub reading and the agents' Workspace
	 * pull requests. Keeps since when each has been marked.
	 */
	#observeStale(): void {
		const reading = this.#invariant.reading;
		const items = new Map<string, StaleItem>();
		for (const agent of this.#invariantAgents) {
			const pull = agent.pull;
			if (pull?.url === undefined) continue;
			const repo = /github\.com\/([^/]+\/[^/]+)\/pull\//u.exec(pull.url)?.[1];
			items.set(issueUrlKey(pull.url), {
				kind: "pr",
				state:
					pull.state === "merged" || pull.state === "closed"
						? pull.state
						: "open",
				ref: `${repo ?? ""}#${String(pull.number)}`,
			});
		}
		for (const [key, one] of reading.items)
			items.set(key, {
				kind: one.facts.kind,
				state: one.facts.state,
				ref: `${one.facts.item.repo}#${String(one.facts.item.number)}`,
			});
		const now = this.#now();
		const next = new Map<
			number,
			{
				readonly since: number;
				readonly reasons: readonly StaleReason[];
				readonly allDone: boolean;
			}
		>();
		const facts = this.#waitFacts();
		for (const task of this.#store().tasks()) {
			if (task.done !== undefined) continue;
			const reasons = staleReasons(task.links, (key) => items.get(key));
			if (reasons.length === 0) continue;
			const linked = new Set(
				task.links.flatMap((link) => {
					const key = itemLinkKey(link);
					return key === undefined ? [] : [key];
				}),
			);
			next.set(task.id, {
				since: this.#stale.get(task.id)?.since ?? now,
				reasons,
				// Every item it links read, and none open: `task.maybe_done`.
				allDone: reasons.length === linked.size,
			});
		}
		this.#stale = next;
		this.#watchGates(facts, now);
	}

	/**
	 * What the gates' item conditions read: every item DevHub has read —
	 * the GitHub poll's (its pull request's review and checks with it) and
	 * the agents' Workspace pull requests — by URL key.
	 */
	#waitFacts(): Map<string, GateItemFacts> {
		const facts = new Map<string, GateItemFacts>();
		const pullFacts = (pull: PullFacts): GateItemFacts => ({
			state:
				pull.state === "merged" || pull.state === "closed"
					? pull.state
					: "open",
			review: pull.review,
			checks: pull.checks,
		});
		for (const agent of this.#invariantAgents)
			if (agent.pull?.url !== undefined)
				facts.set(issueUrlKey(agent.pull.url), pullFacts(agent.pull));
		for (const [key, one] of this.#invariant.reading.items)
			facts.set(
				key,
				one.facts.kind === "pr" && one.facts.pull !== undefined
					? { ...pullFacts(one.facts.pull), state: one.facts.state }
					: { state: one.facts.state },
			);
		return facts;
	}

	/**
	 * The open gates' conditions, read: an item's state (an Issue closed
	 * also when a done task links it: its work is done), a time come. The
	 * first met satisfies the gate, once (latched); a command is
	 * `#syncCommands`', a party's word `task gate pass`.
	 */
	#watchGates(facts: ReadonlyMap<string, GateItemFacts>, now: number): void {
		const plan = this.plan();
		const lanes = this.ports.settings().github.quiet_lanes;
		const byKey =
			this.#items === undefined ? undefined : itemsByKey(this.#items);
		for (const gate of this.#store().gates()) {
			if (plan.gateState(gate.id) !== "open") continue;
			// A card not in a quiet lane as read: it left, or never was.
			const left = gate.conditions.flatMap((condition) => {
				if (condition.kind !== "lane-left" || byKey === undefined) return [];
				const standing = laneStanding(
					byKey.get(issueUrlKey(condition.item)),
					lanes,
				);
				return standing.kind === "out" || standing.kind === "none"
					? [
							`${conditionWords(condition)}: ${standing.kind === "none" ? "どの登録 Project にも載っていない" : standing.why}`,
						]
					: [];
			})[0];
			if (left !== undefined) {
				this.#gateMet(gate.id, left);
				continue;
			}
			const met = gate.conditions.find((condition) =>
				conditionHolds(condition, facts, now, (key) =>
					this.#store()
						.tasks()
						.find(
							(one) =>
								one.done !== undefined &&
								one.links.some((link) => itemLinkKey(link) === key),
						),
				),
			);
			if (met === undefined) continue;
			this.#gateMet(gate.id, conditionWords(met));
		}
	}

	/** Gate `id` met by `words`: latched, its commands stopped. */
	#gateMet(id: number, words: string): void {
		this.#stopCommands(id);
		this.#store().gateMet(id, words, this.#now());
	}

	/**
	 * The `cmd:` conditions of the open gates, each run every `every` while
	 * an orchestrator is assigned — on the machine and in the folder of the
	 * gate's satisfier (an agent, or a task's last agent), else here — met
	 * on exit 0. One that no longer stands (the gate met, removed, no longer
	 * open) is stopped: its timer cancelled, a run under way killed.
	 */
	#syncCommands(): void {
		const run = this.ports.runWaitCommand;
		const setTimer = this.ports.setTimer;
		const wanted = new Map<
			string,
			{ gate: Gate; condition: GateCondition & { kind: "cmd" } }
		>();
		if (
			run !== undefined &&
			setTimer !== undefined &&
			this.orchestratorAgentId !== undefined
		) {
			const plan = this.plan();
			for (const gate of this.#store().gates()) {
				if (plan.gateState(gate.id) !== "open") continue;
				for (const condition of gate.conditions)
					if (condition.kind === "cmd")
						wanted.set(commandKey(gate.id, condition), { gate, condition });
			}
		}
		for (const [key, entry] of [...this.#commands])
			if (!wanted.has(key)) {
				entry.timer?.cancel();
				entry.run?.cancel();
				this.#commands.delete(key);
			}
		for (const [key, { gate, condition }] of wanted) {
			if (this.#commands.has(key)) continue;
			const entry: {
				timer: { cancel(): void } | undefined;
				run: { cancel(): void } | undefined;
			} = { timer: undefined, run: undefined };
			this.#commands.set(key, entry);
			const arm = () => {
				entry.timer = setTimer!(condition.everyMs, () => {
					entry.timer = undefined;
					if (this.#commands.get(key) !== entry) return;
					const agent = this.#satisfierAgent(gate.by);
					const started = run!({
						command: condition.command,
						...(agent?.machine === undefined ? {} : { machine: agent.machine }),
						...(agent?.folder === undefined ? {} : { folder: agent.folder }),
						timeoutMs: CMD_TIMEOUT_MS,
					});
					entry.run = started;
					void started.exit
						.catch(() => null)
						.then((code) => {
							entry.run = undefined;
							if (this.#commands.get(key) !== entry) return;
							const now = this.#store().gate(gate.id);
							if (
								code === 0 &&
								now !== undefined &&
								now.satisfied === undefined
							) {
								this.#gateMet(gate.id, conditionWords(condition));
								this.publish();
								return;
							}
							arm();
						});
				});
			};
			arm();
		}
	}

	/** Where a gate's satisfier works: its agent, or its task's last agent. */
	#satisfierAgent(by: Satisfier): TaskAgent | undefined {
		if (by.kind === "task")
			return this.#store().task(by.task) === undefined
				? undefined
				: this.#store().pickAgent(by.task)?.agent;
		if (by.kind !== "agent") return undefined;
		for (const task of [...this.#store().tasks()].reverse()) {
			const agent = task.agents.find((one) => one.agentId === by.agentId);
			if (agent !== undefined) return agent;
		}
		return undefined;
	}

	/** Stop the `cmd:` conditions of gate `id`. */
	#stopCommands(id: number): void {
		for (const [key, entry] of [...this.#commands])
			if (key.startsWith(`${String(id)}\0`)) {
				entry.timer?.cancel();
				entry.run?.cancel();
				this.#commands.delete(key);
			}
	}

	/** How many `cmd:` conditions are running (timers or runs): for tests. */
	get commandsRunning(): number {
		return this.#commands.size;
	}

	/**
	 * The item URLs the open tasks link (Issues and pull requests on
	 * GitHub): read by URL beside the population, so a merged or closed one
	 * is seen and a gate waiting on it is met.
	 */
	taskItemLinks(): readonly string[] {
		const open = this.#store()
			.tasks()
			.filter((one) => one.done === undefined);
		const links = open.flatMap((one) =>
			one.links.flatMap((link) => {
				const item =
					/^https:\/\/github\.com\/[^/]+\/[^/]+\/(?:issues|pull)\/\d+/u.exec(
						link.trim(),
					);
				return item === null ? [] : [item[0]];
			}),
		);
		// What an unmet gate is about is read the same way, linked or not.
		const watched = this.#store()
			.gates()
			.filter((one) => one.satisfied === undefined)
			.flatMap((one) =>
				one.conditions.flatMap((condition) =>
					"item" in condition ? [condition.item] : [],
				),
			);
		return [...new Set([...links, ...watched])];
	}

	/** How an agent stands against the invariant. */
	standing(agentId: string): AgentStanding | undefined {
		return this.#invariant.standing(agentId);
	}

	/** Every subject that needs action now. */
	needsAction(): readonly NeedsActionView[] {
		return this.#invariant.needsAction();
	}

	/**
	 * `devhub --tell status`: the whole state of one subject now — a task, an
	 * item (its URL, or `owner/repo#N`) or an agent — as far as DevHub knows
	 * it. Undefined when DevHub has read no such item (or has no such agent
	 * or task).
	 */
	status(
		target:
			| { readonly task: number }
			| { readonly item: string }
			| { readonly agentId: string },
	): SubjectStatus | undefined {
		this.observe();
		const reading = this.#invariant.reading;
		if ("task" in target) {
			const task = this.#store().task(target.task);
			if (task === undefined) return undefined;
			const view = this.#invariant.view(`task ${String(task.id)}`);
			return {
				subject: "task",
				task: this.taskWire(task),
				...(view === undefined ? {} : { needsAction: needsActionOf(view) }),
				items: task.links.flatMap((link) => {
					const key = itemLinkKey(link);
					const item = key === undefined ? undefined : reading.items.get(key);
					return item === undefined ? [] : [statusItem(item)];
				}),
				agents: task.agents.flatMap((one) => {
					const agent = this.#statusAgent(one.agentId);
					return agent === undefined ? [] : [agent];
				}),
			};
		}
		if ("item" in target) {
			const item = findItem(reading, target.item);
			if (item === undefined) return undefined;
			const view = this.#invariant.view(`item ${item.key}`);
			return {
				subject: "item",
				item: statusItem(item),
				...(view === undefined ? {} : { needsAction: needsActionOf(view) }),
				tasks: item.tasks.flatMap((id) => {
					const task = this.#store().task(id);
					return task === undefined ? [] : [this.#taskRef(task)];
				}),
			};
		}
		const agent = this.#statusAgent(target.agentId);
		if (agent === undefined) return undefined;
		const task = this.#store().taskOfAgent(target.agentId);
		const view = this.#invariant.view(
			task === undefined
				? `agent ${target.agentId}`
				: `task ${String(task.id)}`,
		);
		return {
			subject: "agent",
			agent,
			...(task === undefined ? {} : { task: this.#taskRef(task) }),
			...(view === undefined ? {} : { needsAction: needsActionOf(view) }),
		};
	}

	#taskRef(task: Task): StatusTaskRef {
		return { id: task.id, title: task.title, status: this.statusOf(task) };
	}

	#statusAgent(id: string): StatusAgent | undefined {
		const agent = this.#invariantAgents.find((one) => one.id === id);
		if (agent === undefined) return undefined;
		const standing = this.#invariant.standing(id);
		const breach = standing?.breach ?? standing?.taskBreach;
		return {
			id: agent.id,
			name: agent.name,
			ws: agent.ws,
			workspaceId: agent.workspaceId,
			status: agent.stopping ? "stopping" : agent.status,
			managed: agent.managed,
			...(agent.issue === undefined ? {} : { issue: agent.issue }),
			...(breach === undefined ? {} : { needsAction: breachWords(breach) }),
		};
	}

	/**
	 * The next moment the plan can change by time alone — a deadline's
	 * crossing into behind (`Urgency.at`) or its passing, a node becoming
	 * stalled, a time gate opening — computed, never polled for.
	 */
	planNextAt(now: number): number | undefined {
		const plan = this.plan();
		const times: number[] = [];
		for (const root of plan.deadlineRoots()) {
			const urgency = plan.urgency(root.id, now);
			if (urgency?.at !== undefined) times.push(urgency.at);
			if (root.deadline!.at > now) times.push(root.deadline!.at);
		}
		const stall = plan.nextStallAt(now);
		if (stall !== undefined) times.push(stall);
		const check = plan.nextCheckAt(now);
		if (check !== undefined) times.push(check);
		const gate = plan.nextGateTime(now);
		if (gate !== undefined) times.push(gate);
		const later = times.filter((at) => at > now);
		return later.length === 0 ? undefined : Math.min(...later);
	}

	/**
	 * One timer: for the plan's next moment or the review, whichever comes
	 * first. Armed again on every projection, so a change to the graph
	 * re-arms it.
	 */
	#schedule(now: number): void {
		this.#timer?.cancel();
		this.#timer = undefined;
		const setTimer = this.ports.setTimer;
		if (setTimer === undefined) return;
		const plan = this.planNextAt(now);
		const due = [
			...(plan === undefined ? [] : [plan]),
			...(this.nextReviewAt === undefined ? [] : [this.nextReviewAt]),
		]
			.map((at) => at - now)
			.filter((ms) => ms > 0);
		if (due.length === 0) return;
		// A timer waits at most ~24 days (setTimeout's limit): a later moment
		// is armed for again from there.
		this.#timer = setTimer(Math.min(...due, 2_000_000_000) + 50, () => {
			this.#timer = undefined;
			this.observe();
		});
	}

	// --- the board -------------------------------------------------------------

	/** One task as the board and `--tell` carry it. */
	taskWire(task: Task): TaskWire {
		const live = new Map(this.ports.agents().map((agent) => [agent.id, agent]));
		const breach = this.#invariant.reading.tasks.get(task.id);
		const stale = this.#stale.get(task.id);
		const picked = pickTaskAgent(task, this.#store().escalations());
		const agents: TaskAgentWire[] = task.agents.map((agent) => {
			const now = live.get(agent.agentId);
			const workspaceId =
				now?.workspaceId ??
				(agent.machine === undefined || agent.folder === undefined
					? undefined
					: this.ports.workspaceAt?.(agent.machine, agent.folder));
			const session = agent.sessions.at(-1);
			return {
				agentId: agent.agentId,
				name: now?.name ?? agent.name,
				live: now !== undefined,
				...(now === undefined ? {} : { status: now.status }),
				...(workspaceId === undefined ? {} : { workspaceId }),
				...(now === undefined ? {} : { workspaceLabel: now.workspaceLabel }),
				resumable:
					now === undefined &&
					session !== undefined &&
					(agent.kind === "claude" || agent.kind === "codex"),
				...(agent.stoppedAt === undefined || now !== undefined
					? {}
					: { stoppedAt: agent.stoppedAt }),
				...(agent.profileId === undefined
					? {}
					: { profileId: agent.profileId }),
				...(agent.kind === undefined ? {} : { kind: agent.kind }),
				...(agent.model === undefined ? {} : { model: agent.model }),
				...(agent.machine === undefined ? {} : { machine: agent.machine }),
				...(agent.folder === undefined ? {} : { folder: agent.folder }),
				...(agent.branch === undefined ? {} : { branch: agent.branch }),
				...(session === undefined ? {} : { session }),
			};
		});
		return {
			id: task.id,
			title: task.title,
			rev: task.rev,
			status: this.statusOf(task),

			plan: this.#taskPlanWire(task),
			links: task.links,
			...(task.linkLabels === undefined ? {} : { linkLabels: task.linkLabels }),
			agents,
			...(picked === undefined ? {} : { pickedAgentId: picked.agent.agentId }),
			...(task.history === undefined ? {} : { metGates: task.history }),
			...(task.memo === undefined ? {} : { memo: task.memo }),
			...(task.request === undefined ? {} : { request: task.request }),
			createdAt: task.createdAt,
			updatedAt: task.updatedAt,
			...(task.done === undefined ? {} : { done: task.done }),
			...(breach === undefined || task.done !== undefined
				? {}
				: { needsAction: breachWords(breach) }),
			...(stale === undefined || task.done !== undefined
				? {}
				: {
						mayBeStale: {
							since: stale.since,
							reasons: stale.reasons.map(staleWords),
						},
					}),
			escalations: this.#store().escalationsOf(task.id).map(escalationWire),
			...(() => {
				const pulls = this.#pullsOf(task);
				return pulls.length === 0 ? {} : { pulls };
			})(),
			...(() => {
				const issues = this.#issuesOf(task);
				return issues.length === 0 ? {} : { issues };
			})(),
		};
	}

	/** A task's links that are Issues, with what was last read of each. */
	#issuesOf(task: Task): TaskIssueWire[] {
		const read = itemsByKey(this.#items);
		return task.links.flatMap((url) => {
			const match =
				/^https:\/\/github\.com\/([^/]+\/[^/]+)\/issues\/(\d+)/u.exec(url);
			if (match === null) return [];
			const item = read.get(issueUrlKey(match[0]));
			const facts = item?.kind === "issue" ? item : undefined;
			return [
				{
					url,
					repo: match[1]!,
					number: Number(match[2]),
					...(facts?.item.title === undefined
						? {}
						: { title: facts.item.title }),
					...(facts === undefined
						? {}
						: { state: facts.state === "open" ? "open" : "closed" }),
					...(facts?.stateReason === undefined || facts.state === "open"
						? {}
						: { reason: facts.stateReason }),
					...(facts?.assignees === undefined || facts.assignees.length === 0
						? {}
						: { assignees: facts.assignees }),
					...(facts === undefined || facts.projects.length === 0
						? {}
						: {
								lanes: facts.projects.map((one) => one.lane ?? "Status 未設定"),
							}),
				},
			];
		});
	}

	/** A task's links that are pull requests, with what was last read of each. */
	#pullsOf(task: Task): TaskPullWire[] {
		const facts = new Map<string, PullFacts & { readonly title?: string }>();
		for (const one of this.#invariantAgents)
			if (one.pull?.url !== undefined) facts.set(one.pull.url, one.pull);
		for (const one of this.#items ?? [])
			if (
				one.kind === "pr" &&
				one.item.url !== undefined &&
				one.pull !== undefined
			)
				facts.set(one.item.url, {
					...one.pull,
					...(one.item.title === undefined ? {} : { title: one.item.title }),
				});
		return task.links.flatMap((url) => {
			const match = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)/u.exec(
				url,
			);
			if (match === null) return [];
			const read = facts.get(url);
			return [
				{
					url,
					repo: match[1]!,
					number: Number(match[2]),
					...(read?.title === undefined ? {} : { title: read.title }),
					...(read === undefined ? {} : { state: read.state }),
					...(read === undefined || read.checks === "none"
						? {}
						: { checks: read.checks }),
					...(read?.additions === undefined
						? {}
						: { additions: read.additions }),
					...(read?.deletions === undefined
						? {}
						: { deletions: read.deletions }),
				},
			];
		});
	}

	/** A task's place in the plan, as the board and `task show` carry it. */
	#taskPlanWire(task: Task): TaskPlanWire {
		const plan = this.#planCache ?? this.plan();
		const ref = taskRef(task.id);
		const now = this.#now();
		const latest = (this.#latestCache ??= plan.latestFinish()).get(ref);
		const risks = new Set<string>();
		const behind = this.#behind.get(task.id);
		if (behind !== undefined) risks.add(behind);
		if (plan.unplaced().includes(task.id)) risks.add("unplaced");
		if (
			plan
				.scopeConflicts()
				.some((one) => one.a === task.id || one.b === task.id)
		)
			risks.add("scope_conflict");
		if (
			task.done === undefined &&
			latest !== undefined &&
			latest.at < now &&
			!risks.has("overdue")
		)
			risks.add("overdue");
		// Nobody moving it: the invariant's (`task.stalled`).
		if (this.#invariant.reading.tasks.get(task.id)?.clause === "stalled")
			risks.add("stalled");
		const risk = (
			["overdue", "late", "behind", "stalled", "scope_conflict"] as const
		).find((one) => risks.has(one));
		const run = this.#runCache ?? this.runQueue();
		const position = run.queue.indexOf(task.id);
		const place: TaskPlanWire["place"] = run.running.includes(task.id)
			? { kind: "running" }
			: position < 0
				? undefined
				: run.scheduled.has(task.id)
					? { kind: "starting" }
					: { kind: "queued", order: position + 1 - run.scheduled.size };
		return {
			state: plan.taskState(task.id),
			...(place === undefined ? {} : { place }),
			...(position < 0
				? {}
				: {
						queue: {
							position: position + 1,
							scheduled: run.scheduled.has(task.id),
						},
					}),
			after: plan.preds(ref).map((one) => this.#nodeWire(plan, one)),
			before: plan.succs(ref).map((one) => one as string),
			...(task.estimate === undefined ? {} : { estimate: task.estimate }),
			...(task.scope === undefined ? {} : { scope: task.scope }),
			...(task.deadline === undefined ? {} : { deadline: task.deadline }),
			...(latest === undefined
				? {}
				: { latestFinish: { at: latest.at, from: latest.from } }),
			...(risk === undefined ? {} : { risk }),
			...(risks.has("unplaced") ? { unplaced: true } : {}),
			...(() => {
				const voidGates = plan
					.preds(ref)
					.filter((one) => !isTaskRef(one))
					.map(refId)
					.filter((id) => plan.selfHeld(id) !== undefined);
				return voidGates.length === 0 ? {} : { voidGates };
			})(),
		};
	}

	#nodeWire(plan: Plan, ref: NodeRef): PlanNodeWire {
		if (isTaskRef(ref)) {
			const task = plan.task(refId(ref));
			return {
				ref,
				kind: "task",
				satisfied: plan.satisfied(ref),
				short: `#${String(refId(ref))} の後`,
				words: `task=${String(refId(ref))}`,
				...(task === undefined ? {} : { title: task.title }),
			};
		}
		const gate = plan.gate(refId(ref));
		return {
			ref,
			kind: "gate",
			satisfied: plan.satisfied(ref),
			short: (gate?.conditions ?? []).map(conditionShort).join(" / "),
			words: `gate=${String(refId(ref))} ${(gate?.conditions ?? []).map(conditionWords).join("; ")}`,
			...(gate === undefined ? {} : { by: satisfierWords(gate.by) }),
		};
	}

	/** Every gate, as `task plan` and the board carry it. */
	gateWire(gate: Gate): GateWire {
		const plan = this.#planCache ?? this.plan();
		const ref = gateRef(gate.id);
		const expectAt = plan.expectAt(gate.id);
		return {
			id: gate.id,
			ref,
			state: plan.gateState(gate.id) === "waiting" ? "waiting" : "open",
			conditions: gate.conditions.map((one) => ({
				words: conditionWords(one),
				short: conditionShort(one),
				full: conditionFull(one),
			})),
			by: satisfierWords(gate.by),
			...(isPerson(gate.by) ? { byPerson: true } : {}),
			...(gate.note === undefined ? {} : { note: gate.note }),
			...(expectAt === undefined ? {} : { expectAt }),
			after: plan.preds(ref).map((one) => one as string),
			before: plan.succs(ref).map((one) => one as string),
			...(this.#planNeeds.some((need) => need.key === `${ref} stalled`)
				? { stalled: true }
				: {}),
			...(gate.migrated === true ? { migrated: true } : {}),
			...(() => {
				const everyMs = plan.checkEvery(gate.id);
				if (everyMs === undefined) return {};
				const nextAt = plan.checkDueAt(gate.id);
				return {
					check: {
						everyMs,
						...(gate.checked === undefined
							? {}
							: { lastAt: gate.checked.at, lastNote: gate.checked.note }),
						...(nextAt === undefined ? {} : { nextAt }),
					},
				};
			})(),
		};
	}

	/** Read once per board: the plan, and its latest finishes. */
	#planCache: Plan | undefined;
	#runCache: ReturnType<OrchestratorService["runQueue"]> | undefined;
	#latestCache: ReturnType<Plan["latestFinish"]> | undefined;

	wire(): OrchestratorBoardWire {
		this.#planCache = this.plan();
		this.#latestCache = undefined;
		this.#runCache = this.runQueue();
		try {
			return this.#wire();
		} finally {
			this.#planCache = undefined;
			this.#runCache = undefined;
			this.#latestCache = undefined;
		}
	}

	#wire(): OrchestratorBoardWire {
		const settings = this.ports.settings();
		const problem = this.ports.startProblem();
		const orchestrator = this.orchestratorAgentId;
		const byStatus = new Map<TaskStatus, Task[]>();
		for (const task of this.#store().tasks()) {
			const status = this.statusOf(task);
			byStatus.set(status, [...(byStatus.get(status) ?? []), task]);
		}
		const firstOpen = (task: Task) =>
			Math.min(
				...this.#store()
					.escalationsOf(task.id)
					.filter(isOpen)
					.map((one) => one.question.at),
			);
		const answer = (byStatus.get("answer") ?? []).sort(
			(a, b) => firstOpen(a) - firstOpen(b) || a.id - b.id,
		);
		const inProgress = (byStatus.get("in_progress") ?? []).sort(
			(a, b) => a.updatedAt - b.updatedAt || a.id - b.id,
		);
		// 待機: the soonest latest finish first (none after), then the oldest.
		const latest = (this.#latestCache ??= this.#planCache!.latestFinish());
		const finish = (task: Task) => latest.get(taskRef(task.id))?.at ?? Infinity;
		const waiting = (byStatus.get("waiting") ?? []).sort(
			(a, b) =>
				finish(a) - finish(b) || a.updatedAt - b.updatedAt || a.id - b.id,
		);
		const done = (byStatus.get("done") ?? [])
			.sort((a, b) => (b.done?.at ?? 0) - (a.done?.at ?? 0) || b.id - a.id)
			.slice(0, DONE_SHOWN);
		const wire = (task: Task) => this.taskWire(task);
		return {
			revision: this.#revision,
			...(orchestrator === undefined
				? {}
				: { orchestratorAgentId: orchestrator }),
			start: {
				root: settings.root,
				...(settings.profile === undefined
					? {}
					: { profile: settings.profile }),
				...(settings.presentation === undefined
					? {}
					: { presentation: settings.presentation }),
				...(problem === undefined ? {} : { problem }),
			},
			paused: this.events.paused,
			mode: this.#mode.mode,
			...(this.#mode.auto === undefined ? {} : { autoSaving: this.#mode.auto }),
			autoOff: this.autoOff,
			inProgressTasks: inProgress.length,
			held: this.events.held().length,
			nextDelivery: this.#nextDelivery(),
			github: this.ports.github?.() ?? { state: "idle" },
			needsAction: this.#invariant.needsAction(),
			planReview: {
				...(this.lastReviewAt === undefined
					? {}
					: { lastAt: this.lastReviewAt }),
				...(this.nextReviewAt === undefined
					? {}
					: { nextAt: this.nextReviewAt }),
			},
			agentStates: this.#agentStates(),
			...(this.#forks === undefined ? {} : { forks: this.#forks.list() }),
			answer: answer.map(wire),
			inProgress: inProgress.map(wire),
			waiting: waiting.map(wire),
			done: done.map(wire),
			plan: {
				run: (() => {
					const run = this.runQueue();
					return {
						running: run.running,
						// Nobody moving it (`task.stalled`): why nothing runs.
						stalled: run.idle.filter(
							(id) =>
								this.#invariant.reading.tasks.get(id)?.clause === "stalled",
						),
						queue: run.queue,
						limit: run.limit,
						order: run.order,
					};
				})(),
				gates: this.#store()
					.gates()
					.map((gate) => this.gateWire(gate)),
				...(() => {
					const next = this.planNextAt(this.#now());
					return next === undefined ? {} : { nextAt: next };
				})(),
			},
		};
	}

	/** The mode control's hover card: what the next delivery would send. */
	#nextDelivery(): OrchestratorNextDeliveryWire {
		const preview = this.events.preview();
		return {
			human: preview.human,
			...(preview.batch === undefined ? {} : { batch: preview.batch }),
			lines: preview.events.length,
			more: preview.more,
			...(preview.when === undefined ? {} : { when: preview.when }),
		};
	}

	/** What each agent's row shows of the orchestration: its task, its flag. */
	#agentStates(): Record<string, AgentOrchestrationWire> {
		const out: Record<string, AgentOrchestrationWire> = {};
		for (const agent of this.ports.agents()) {
			const task = this.#store().taskOfAgent(agent.id);
			const standing = this.#invariant.standing(agent.id);
			const breach = standing?.breach ?? standing?.taskBreach;
			const state: AgentOrchestrationWire = {
				...(task === undefined
					? {}
					: {
							task: {
								id: task.id,
								title: task.title,
								status: this.statusOf(task),
							},
						}),
				...(breach === undefined ? {} : { needsAction: breachWords(breach) }),
			};
			if (Object.keys(state).length > 0) out[agent.id] = state;
		}
		return out;
	}

	#last: string | undefined;

	publish(): void {
		const next = this.wire();
		// Pushed only when something on it moved: `observe` runs on every
		// snapshot, and most of them move nothing here.
		const text = JSON.stringify({ ...next, revision: 0 });
		if (text === this.#last) return;
		this.#last = text;
		this.#revision += 1;
		this.ports.publish({ ...next, revision: this.#revision });
	}

	dispose(): void {
		for (const entry of this.#commands.values()) {
			entry.timer?.cancel();
			entry.run?.cancel();
		}
		this.#commands.clear();
		for (const burst of this.#bursts.values()) burst.timer?.cancel();
		this.#bursts.clear();
		this.#timer?.cancel();
		this.#resetTimer?.cancel();
		this.#autoOffTimer?.cancel();
		this.#settleTimer?.cancel();
		this.events.dispose();
		this.#forks?.dispose();
		this.timers.stop();
	}
}

/** The plan as a review saw it: what the next says changed since. */
interface ReviewedState {
	readonly tasks: ReadonlyMap<
		number,
		{ readonly rev: number; readonly open: boolean; readonly agents: number }
	>;
	readonly edges: string;
	readonly met: ReadonlySet<number>;
	readonly gates: number;
	readonly risks: ReadonlyMap<number, string>;
	readonly order: string;
	readonly person: number;
}

/**
 * What moved between two reviews, a few words each (at most 6, then a
 * count): `task=7 完了`, `task=9 追加`, `gate=3 満たされた`, `期限の危うさ
 * task=21`, `人の行い 2 件`. Undefined: no review before this one.
 */
export function reviewChanges(
	before: ReviewedState | undefined,
	now: ReviewedState,
): readonly string[] | undefined {
	if (before === undefined) return undefined;
	const out: string[] = [];
	for (const [id, task] of now.tasks) {
		const was = before.tasks.get(id);
		if (was === undefined) out.push(`task=${String(id)} 追加`);
		else if (was.open && !task.open) out.push(`task=${String(id)} 完了`);
		else if (task.open && was.rev !== task.rev)
			out.push(`task=${String(id)} 変更`);
		else if (task.open && was.agents !== task.agents)
			out.push(`task=${String(id)} の担当`);
	}
	for (const id of now.met)
		if (!before.met.has(id)) out.push(`gate=${String(id)} 満たされた`);
	if (now.gates > before.gates) out.push("ゲート追加");
	if (now.edges !== before.edges) out.push("依存の変更");
	const risky = [...now.risks.keys()].filter(
		(id) => before.risks.get(id) !== now.risks.get(id),
	);
	if (risky.length > 0)
		out.push(
			`期限の危うさ ${risky.map((id) => `task=${String(id)}`).join(" ")}`,
		);
	if (now.order !== before.order) out.push("順番の変更");
	if (now.person > before.person)
		out.push(`人の行い ${String(now.person - before.person)} 件`);
	return out.length <= 6
		? out
		: [...out.slice(0, 6), `ほか ${String(out.length - 6)} 件`];
}

/**
 * A delivery as an escalation's cause: its event or state types, and each
 * with its subject in words — `gate.check (gate 5 「Bob の承認」)`,
 * `task.stalled task=7`, `escalation_answered esc=3`, the person's words.
 */
export function deliveryCause(
	events: readonly OrchestratorEvent[],
	store: TaskStore,
): { readonly kinds: readonly string[]; readonly words: string } {
	const gate = (id: number) => {
		const one = store.gate(id);
		return `gate ${String(id)}${one === undefined ? "" : ` ${one.conditions.map(conditionShort).join(" / ")}`}`;
	};
	const words = events.map((event): string => {
		if (event.type === "gate.check") {
			const ids = [
				...new Set(
					(event.lines ?? []).flatMap((line) => {
						const id = /^gate=(\d+)/u.exec(line)?.[1];
						return id === undefined ? [] : [Number(id)];
					}),
				),
			];
			return `gate.check (${ids.length === 0 ? "gate" : ids.map(gate).join("、")})`;
		}
		if (event.type === "escalation_answered")
			return `escalation_answered esc=${String(event.escalationId)}`;
		if (isHumanInput(event))
			return `人の言葉 (${event.type} ${subjectOf(event).replace(" ", "=")})`;
		if (isState(event) && event.subject.kind === "plan") {
			const node = event.subject.node;
			return node.startsWith("g")
				? `${event.type} (${gate(Number(node.slice(1)))})`
				: `${event.type} task=${node.slice(1)}`;
		}
		const subject = subjectOf(event);
		return subject === event.type || subject === "plan review"
			? event.type
			: `${event.type} ${subject.replace(" ", "=")}`;
	});
	return {
		kinds: [...new Set(events.map((event) => event.type))],
		words: words.length === 0 ? "unknown" : words.join("、"),
	};
}

function commandKey(
	gateId: number,
	condition: GateCondition & { kind: "cmd" },
): string {
	return `${String(gateId)}\0${condition.command}\0${String(condition.everyMs)}`;
}

/**
 * Whether one of a gate's conditions holds now: an item's state as read
 * (an Issue closed also when a done task links it), a time come. A command
 * and a party's word are not read here.
 */
function conditionHolds(
	condition: GateCondition,
	facts: ReadonlyMap<string, GateItemFacts>,
	now: number,
	doneLinking: (key: string) => Task | undefined,
): boolean {
	if (condition.kind === "time") return condition.at <= now;
	if (
		condition.kind === "cmd" ||
		condition.kind === "external" ||
		condition.kind === "lane-left"
	)
		return false;
	const key = issueUrlKey(condition.item);
	if (itemConditionMet(condition.kind, facts.get(key))) return true;
	return condition.kind === "issue-closed" && doneLinking(key) !== undefined;
}

/** What a stalled gate's nudge asks, by who satisfies it. */
function satisfierNudge(by: Satisfier, gate: number, checked: boolean): string {
	const pass = checked
		? `確かめて、満たされていれば task gate pass ${String(gate)}、まだなら確かめたことを添えて task gate wait ${String(gate)} --note "…"`
		: `来ていれば task gate pass ${String(gate)}`;
	switch (by.kind) {
		case "task":
			return `満たすのは task=${String(by.task)}: そちらを進める (待っている側ではなく)。${pass}`;
		case "agent":
			return `満たすのは agent=${by.agentId.slice(0, 8)}: そのエージェントに確かめる。${pass}`;
		case "clock":
			return "時刻のゲート: 時計が止まっていないか確かめる";
		case "party":
			return isPerson(by)
				? `満たすのは人 (${by.name}): 「はい」で答えられる推奨付きの escalation で聞く。${pass}`
				: `満たすのは外の人 (${by.name}): 催促するか、計画を変える (別の道を task after で)。${pass}`;
	}
}
