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
 * deepest stalled node — are `needs_action` subjects, and one timer is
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

import type {
	AgentOrchestrationWire,
	EscalationWire,
	OrchestratorBoardWire,
	GateWire,
	OrchestratorNextDeliveryWire,
	PlanNodeWire,
	TaskAgentWire,
	TaskPlanWire,
	TaskWire,
	UsageLimitsWire,
} from "../../ipc/contract.js";
import {
	escalationState,
	isOpen,
	isPending,
	type Escalation,
	type NewEscalation,
} from "../../model/escalations.js";
import {
	planOf,
	taskStatus,
	type LiveTaskAgent,
	type Task,
	type TaskAgent,
	type TaskEdit,
	type TaskStatus,
} from "../../model/tasks.js";
import {
	Plan,
	gateRef,
	isTaskRef,
	refId,
	refWords,
	taskRef,
	type Gate,
	type NodeRef,
	type PlanEdge,
	type TaskActivity,
} from "../../model/plan.js";
import type { BranchHeads } from "../../model/escalationRules.js";
import type { PlanNeed } from "./invariant.js";
import type { NewGate, NewPlannedTask } from "./taskStore.js";
import type { OrchestratorConfig } from "../../model/orchestratorSettings.js";
import { workStatus } from "../../model/conversation.js";
import { agentAtWork } from "../../model/domain.js";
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
	type TriageTask,
} from "./events.js";
import {
	InvariantWatch,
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
import { nextReviewAt, reviewIntervalMs } from "./triage.js";
import { ForkPool, type ForkPorts, type ForkView } from "./forks.js";
import {
	CMD_TIMEOUT_MS,
	conditionShort,
	conditionWords,
	itemConditionMet,
	isPerson,
	satisfierWords,
	type GateCondition,
	type GateItemFacts,
	type Satisfier,
} from "../../model/gateConditions.js";
import {
	usageThresholdRelevant,
	type UsageWindowNow,
} from "./usageThresholds.js";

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
	 * A plan window as the usage readout has it now, for a pending
	 * `usage.threshold` (`usageThresholds.ts`). Absent: not checked.
	 */
	readonly usageWindow?: (
		cli: string,
		window: string,
	) => UsageWindowNow | undefined;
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
		...(one.recommendation === undefined
			? {}
			: { recommendation: one.recommendation }),
		...(one.after === undefined ? {} : { after: one.after }),
		question: one.question,
		...(one.answer === undefined ? {} : { answer: one.answer }),
		...(one.withdrawn === undefined ? {} : { withdrawn: one.withdrawn }),
		links: one.links,
		...(one.linkLabels === undefined ? {} : { linkLabels: one.linkLabels }),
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
	/** The open tasks waiting in the plan at the last look (undefined: none yet). */
	#waitingSeen: Set<number> | undefined;
	/** When an agent of each open task was last seen at work. */
	readonly #lastWork = new Map<number, number>();
	/** The plan's nudges as last read (`#planNeeds`). */
	#planNeeds: readonly PlanNeed[] = [];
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
	/** The requests handed to the dispatcher this run (held or delivered). */
	readonly #queuedRequests = new Set<number>();
	/**
	 * When the orchestrator was started this run (its `init` reads the
	 * board): the next review counts from it, or from the last review.
	 */
	#startedAt: number | undefined;
	/** When the review was last asked for (dispatched): asked once. */
	#reviewAskedAt: number | undefined;
	/** The open tasks that may be stale, since when, and why. */
	#stale = new Map<
		number,
		{ readonly since: number; readonly reasons: readonly StaleReason[] }
	>();
	/**
	 * The items each open task links that DevHub has seen open, by URL key:
	 * one seen closing (closed, merged) is a `task.obsolete`, once.
	 */
	readonly #seenOpen = new Map<number, Set<string>>();
	/**
	 * The closed items each open task links that its `task.obsolete` has
	 * said, as `<URL key> <closed|merged>`: each closing is said once — one
	 * closed when first read too (`firstRead`) — and one that opens again is
	 * forgotten, so its next closing is said. Kept in the tasks file
	 * (`obsoleteTold`), so a restart does not say it again; read from it on
	 * the first look.
	 */
	#obsoleteTold: Map<number, Set<string>> | undefined;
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
		this.#invariant = new InvariantWatch({
			dispatch: (event) => {
				this.events.dispatch(event);
			},
			now: () => this.#now(),
		});
		// A task linked, bound, parked or done changes what the invariant
		// reads: read it again, not on the next tick.
		ports.store.onChange(() => {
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

	/** The last `last` events, oldest first, with what came of each. */
	eventLog(last: number): readonly EventLogView[] {
		return this.events.recent(last).map((entry) => this.#view(entry));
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
	 * just before it goes: a task no longer 待機, a window reset — these need
	 * nothing any more.
	 */
	#relevant(event: OrchestratorEvent): boolean {
		switch (event.type) {
			case "task.runnable": {
				const task = this.#store().task(event.task.id);
				return (
					task !== undefined &&
					task.done === undefined &&
					this.plan().taskState(task.id) === "runnable"
				);
			}
			case "task.obsolete": {
				const task = this.#store().task(event.task.id);
				return task !== undefined && task.done === undefined;
			}
			case "usage.threshold":
				return usageThresholdRelevant(
					event,
					this.ports.usageWindow?.(event.cli, event.window),
					this.#now(),
				);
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
		const changes = this.#mode.choose(mode, this.#over());
		return this.#apply(changes);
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
		const gate = this.#store().createGate(request, this.#now());
		// A condition already true is met at once.
		this.observe();
		return this.#store().gate(gate.id) ?? gate;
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

	removeGate(id: number): void {
		this.#stopCommands(id);
		this.#store().removeGate(id, this.#now());
	}

	/**
	 * A merge conflict between tasks `a` and `b`, reported: an integration
	 * task, owned by `owner` (by full id; else the live agent of the open
	 * one), so the person never resolves merges (`TaskStore.integrate`).
	 */
	integrate(request: {
		readonly a: number;
		readonly b: number;
		readonly scopes: readonly string[];
		readonly owner?: string;
		readonly note?: string;
	}): Task {
		const names = new Map(this.ports.agents().map((one) => [one.id, one.name]));
		const open = [request.b, request.a]
			.map((id) => this.#store().requireTask(id))
			.filter((one) => one.done === undefined);
		const owner =
			request.owner ??
			open
				.flatMap((one) => [...one.agents].reverse())
				.find((agent) => names.has(agent.agentId))?.agentId;
		const made = this.#store().integrate(
			{
				a: request.a,
				b: request.b,
				scopes: request.scopes,
				...(owner === undefined
					? {}
					: {
							owner: {
								agentId: owner,
								name: names.get(owner) ?? owner.slice(0, 8),
							},
						}),
				...(request.note === undefined ? {} : { note: request.note }),
			},
			this.#now(),
		);
		const titled = (id: number) => ({
			id,
			title: this.#store().task(id)?.title ?? "",
		});
		this.events.dispatch({
			type: "task.integration",
			task: { id: made.id, title: made.title },
			between: [titled(request.a), titled(request.b)],
			...(owner === undefined
				? {}
				: {
						owner: { id: owner, name: names.get(owner) ?? owner.slice(0, 8) },
					}),
			scopes: made.scope ?? [],
		});
		return made;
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
			const agent = task.agents.at(-1);
			if (agent === undefined)
				throw new Error(
					`no agent has worked on task #${String(task.id)}: start one (agent new --task ${String(task.id)} / issue assign --task ${String(task.id)}).`,
				);
			return answer(task, agent);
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
			if (change.from === "off") this.#announceTriage(this.#now());
			delivered += this.events.setMode(change.to);
			this.ports.log?.(
				`[devhub] orchestrator mode ${change.from} → ${change.to} (${change.by === "person" ? "chosen" : change.to === "saving" ? "usage over saving_threshold" : "usage back under"})`,
			);
		}
		this.#armReset();
		// A review due while off goes now that it is on.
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

	// --- the review (triage) -------------------------------------------------------

	/** When the last review went to the orchestrator (kept across launches). */
	get triagedAt(): number | undefined {
		return this.#store().reviewedAt;
	}

	/**
	 * When the next review is due (`triage.ts`): `review_interval` after the
	 * last review, the orchestrator's start or the last ask, whichever is
	 * latest. Undefined while off, with the review off, or with no
	 * orchestrator.
	 */
	get nextTriageAt(): number | undefined {
		if (this.orchestratorAgentId === undefined) return undefined;
		const anchors = [
			this.#store().reviewedAt,
			this.#startedAt,
			this.#reviewAskedAt,
		].filter((at): at is number => at !== undefined);
		return nextReviewAt(
			this.#mode.mode,
			anchors.length === 0 ? undefined : Math.max(...anchors),
			reviewIntervalMs(this.ports.settings().review_interval),
			this.#now(),
		);
	}

	/** Its time came: ask the orchestrator to look at every open task again. */
	#announceTriage(now: number): void {
		const due = this.nextTriageAt;
		if (due === undefined || due > now) return;
		this.#reviewAskedAt = now;
		this.#observeStale();
		const previous = this.#store().reviewedAt;
		const tasks: TriageTask[] = this.#store()
			.tasks()
			.filter((one) => one.done === undefined)
			.map((one) => {
				const stale = this.#stale.get(one.id);
				return {
					id: one.id,
					title: one.title,
					status: this.statusOf(one) as TriageTask["status"],
					...(stale === undefined
						? {}
						: {
								stale: stale.reasons.map(staleWords),
								...(previous !== undefined && stale.since <= previous
									? { overdue: true }
									: {}),
							}),
				};
			});
		this.events.dispatch({
			type: "triage",
			...(tasks.length === 0 ? {} : { tasks }),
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

	raise(request: NewEscalation): Escalation {
		return this.#store().raise(request, this.#now());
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
	 * premise moved, withdrawn and said (`escalation_withdrawn`); words are
	 * the orchestrator's to act on. An answer to one already closed changes
	 * nothing and tells nothing (`escalationRules.ts`).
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
		if (outcome.kind === "unchanged") return answered;
		const task = this.#store().task(answered.taskId);
		if (outcome.kind === "stale") {
			this.events.dispatch({
				type: "escalation_withdrawn",
				task: {
					id: answered.taskId,
					...(task === undefined ? {} : { title: task.title }),
				},
				escalationId: answered.id,
				title: answered.title,
				reasons: outcome.reasons,
			});
			this.observe();
			return answered;
		}
		const names = new Map(this.ports.agents().map((one) => [one.id, one.name]));
		this.events.dispatch({
			type: "escalation_answered",
			task: {
				id: answered.taskId,
				...(task === undefined ? {} : { title: task.title }),
			},
			escalationId: answered.id,
			title: answered.title,
			// Named as the person sees them, with the id to address them by.
			agents: (task?.agents ?? [])
				.filter((one) => names.has(one.agentId))
				.map((one) => ({ id: one.agentId, name: names.get(one.agentId)! })),
			answers: [
				{
					text: answered.answer?.markdown ?? markdown,
					...(answered.answer?.option === undefined
						? {}
						: { option: answered.answer.option }),
				},
			],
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
		if (task !== undefined) this.#lastWork.set(task.id, now);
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
		this.#announceTriage(now);
		this.#watchDeadlines(now);
		// An orchestrator restored with DevHub picks up the requests kept.
		this.#releaseRequests();
		this.#watchInvariant();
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
	 * reading of it; a request's, its being sent; a triage's, its time.
	 */
	#deliveredRead(events: readonly OrchestratorEvent[]): void {
		const orchestrator = this.orchestratorAgentId;
		for (const event of events) {
			if (event.type === "request") {
				this.#store().requestSent(event.task.id, this.#now());
				continue;
			}
			if (event.type === "triage") {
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
		for (const agent of this.#invariantAgents) {
			if (agent.stopping || !agentAtWorkStatus(agent.status)) continue;
			const task = this.#store().taskOfAgent(agent.id);
			if (task !== undefined) this.#lastWork.set(task.id, now);
		}
		this.#planNeeds = this.#readPlan(now);
		const reading = readInvariant({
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
				})),
		});
		this.#invariant.observe(reading);
		this.#observeStale();
		this.#watchRunnable();
	}

	/** What a task's stall is read by (`TaskActivity`). */
	#activity(id: number): TaskActivity | undefined {
		const task = this.#store().task(id);
		if (task === undefined || task.done !== undefined) return undefined;
		const live = new Set(
			this.#invariantAgents
				.filter((one) => !one.stopping && agentAtWorkStatus(one.status))
				.map((one) => one.id),
		);
		return {
			active: task.agents.some((one) => live.has(one.agentId)),
			answering: this.#store()
				.escalationsOf(id)
				.some((one) => isOpen(one)),
			lastProgressAt: Math.max(
				task.createdAt,
				task.updatedAt,
				this.#lastWork.get(id) ?? 0,
				...task.agents.map((one) => one.stoppedAt ?? 0),
			),
		};
	}

	/**
	 * The plan's nudges now (`model/plan.ts`): each a `needs_action`
	 * subject of its own, said on its edge and reminded once.
	 */
	#readPlan(now: number): PlanNeed[] {
		const plan = this.plan();
		const needs: PlanNeed[] = [];
		const titled = (id: number) => this.#store().task(id)?.title ?? "";
		const when = (at: number) => new Date(at).toISOString().slice(0, 16);
		for (const id of plan.unplaced())
			needs.push({
				key: `t${String(id)} unplaced`,
				node: `t${String(id)}`,
				title: titled(id),
				breach: {
					clause: "unplaced",
					detail: `期限がなく、期限のあるタスクの前にもない。ゴールの前に置く (task before ${String(id)} <ゴール>) か、これがゴールなら期限を付ける (task deadline ${String(id)} <日時>)`,
				},
			});
		for (const root of plan.deadlineRoots()) {
			const urgency = plan.urgency(root.id, now);
			if (urgency === undefined) continue;
			const share = `残りの作業 ${String(Math.round(urgency.workShare * 100))}% に対し残り時間 ${String(Math.round(urgency.timeShare * 100))}%`;
			const clause = urgency.overdue
				? "overdue"
				: urgency.infeasible !== undefined
					? "late"
					: urgency.behind
						? "behind"
						: undefined;
			if (clause === undefined) continue;
			needs.push({
				key: `t${String(root.id)} deadline`,
				node: `t${String(root.id)}`,
				title: root.title,
				breach: {
					clause,
					detail:
						clause === "overdue"
							? `期限 ${when(urgency.deadline.at)} を過ぎた (人への escalation を DevHub が出した)`
							: clause === "late"
								? `${refWords(urgency.infeasible!)} が開くのが最遅完了より後: このままでは期限 ${when(urgency.deadline.at)} に間に合わない。順序を変える・分ける、または推奨付きの escalation で期限を相談する`
								: `期限 ${when(urgency.deadline.at)} に遅れそう (${share})。止まっている前段を進める・並行にする・分ける。それでも無理なら推奨付きの escalation で期限を相談する`,
				},
			});
		}
		for (const conflict of plan.scopeConflicts())
			needs.push({
				key: `t${String(conflict.a)}~t${String(conflict.b)} scope_conflict`,
				node: `t${String(conflict.b)}`,
				title: titled(conflict.b),
				breach: {
					clause: "scope_conflict",
					detail: `task=${String(conflict.a)} と並行しうるのに同じ範囲 (${conflict.scopes.join(", ")}) を変える。順序を付ける (task after ${String(conflict.b)} ${String(conflict.a)}) か、統合タスクを置く (task new --title … --integrates ${String(conflict.a)},${String(conflict.b)})`,
				},
			});
		for (const root of plan.stalledRoots(now, (id) => this.#activity(id))) {
			const blocks = root.blocks.map((id) => `task=${String(id)}`).join(",");
			const gate = isTaskRef(root.ref) ? undefined : plan.gate(refId(root.ref));
			needs.push({
				key: `${root.ref} stalled`,
				node: root.ref,
				...(isTaskRef(root.ref) ? { title: titled(refId(root.ref)) } : {}),
				breach: {
					clause: "stalled",
					detail:
						gate === undefined
							? `${blocks} がこれを待っている (${root.why})。担当を付けて進める (agent new --task ${String(refId(root.ref))} / agent resume task=${String(refId(root.ref))})。待っている側には何もしない`
							: `${blocks} がこの gate を待っている (${gate.conditions.map(conditionShort).join(" / ")}; by ${satisfierWords(gate.by)}; ${root.why})。${satisfierNudge(gate.by, gate.id)}`,
				},
			});
		}
		return needs;
	}

	/**
	 * Each task that was waiting in the plan and is runnable now is said,
	 * once per crossing (`task.runnable`), with what its predecessors are.
	 */
	#watchRunnable(): void {
		const plan = this.plan();
		const waiting = new Set(
			this.#store()
				.tasks()
				.filter((one) => one.done === undefined)
				.filter((one) => plan.taskState(one.id) === "waiting")
				.map((one) => one.id),
		);
		const before = this.#waitingSeen;
		this.#waitingSeen = waiting;
		if (before === undefined) return;
		for (const id of before) {
			if (waiting.has(id) || plan.taskState(id) !== "runnable") continue;
			const task = this.#store().task(id)!;
			this.events.dispatch({
				type: "task.runnable",
				task: { id, title: task.title },
				via: plan.preds(taskRef(id)).map((ref) => {
					if (isTaskRef(ref)) return `task=${String(refId(ref))} 完了`;
					const gate = plan.gate(refId(ref));
					return `gate=${String(refId(ref))} met${gate?.satisfied === undefined ? "" : ` (${gate.satisfied.how})`}`;
				}),
			});
		}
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
			{ readonly since: number; readonly reasons: readonly StaleReason[] }
		>();
		const open = new Set<number>();
		const facts = this.#waitFacts();
		const kept = this.#store().obsoleteTold;
		const told = (this.#obsoleteTold ??= new Map(
			Object.entries(kept).map(([id, entries]) => [
				Number(id),
				new Set(entries),
			]),
		));
		for (const task of this.#store().tasks()) {
			if (task.done !== undefined) continue;
			open.add(task.id);
			this.#watchObsolete(task, items);
			const reasons = staleReasons(task.links, (key) => items.get(key));
			if (reasons.length === 0) continue;
			next.set(task.id, {
				since: this.#stale.get(task.id)?.since ?? now,
				reasons,
			});
		}
		this.#stale = next;
		this.#watchGates(facts, now);
		for (const id of [...this.#seenOpen.keys()])
			if (!open.has(id)) this.#seenOpen.delete(id);
		for (const id of [...told.keys()]) if (!open.has(id)) told.delete(id);
		const record = Object.fromEntries(
			[...told]
				.filter(([, entries]) => entries.size > 0)
				.map(([id, entries]) => [String(id), [...entries].sort()]),
		);
		// Written only when it moved (a write re-reads the invariant).
		if (JSON.stringify(record) !== JSON.stringify(kept))
			this.#store().setObsoleteTold(record);
	}

	/**
	 * `task` may no longer be needed: an item it links is closed or merged
	 * now (`task.obsolete`, once per item closing). Seen open before, it is
	 * said at once in every mode; closed already when first read (a new
	 * link, its first reading; never again after a restart: `obsoleteTold`) it is said once too, as `firstRead`, with the next batch —
	 * DevHub's may-be-stale mark becomes one event, not a line in every
	 * triage.
	 */
	#watchObsolete(task: Task, items: ReadonlyMap<string, StaleItem>): void {
		const seen = this.#seenOpen.get(task.id) ?? new Set<string>();
		this.#seenOpen.set(task.id, seen);
		const all = this.#obsoleteTold!;
		const told = all.get(task.id) ?? new Set<string>();
		all.set(task.id, told);
		const forget = (key: string) => {
			for (const entry of [...told])
				if (entry.startsWith(`${key} `)) told.delete(entry);
		};
		let firstRead = true;
		const closed: StaleItem[] = [];
		let known = 0;
		let stillOpen = 0;
		const keys = new Set<string>();
		for (const link of task.links) {
			const key = itemLinkKey(link);
			if (key === undefined || keys.has(key)) continue;
			keys.add(key);
			const item = items.get(key);
			if (item === undefined) continue;
			known += 1;
			if (item.state === "open") {
				stillOpen += 1;
				seen.add(key);
				forget(key);
			} else if (!told.has(`${key} ${item.state}`)) {
				forget(key);
				told.add(`${key} ${item.state}`);
				if (seen.delete(key)) firstRead = false;
				closed.push(item);
			}
		}
		for (const key of [...seen]) if (!keys.has(key)) seen.delete(key);
		for (const entry of [...told])
			if (!keys.has(entry.slice(0, entry.lastIndexOf(" ")))) told.delete(entry);
		if (closed.length === 0) return;
		const escalations = this.#store()
			.escalationsOf(task.id)
			.filter(isOpen)
			.map((one) => ({ id: one.id, title: one.title }));
		this.events.dispatch({
			type: "task.obsolete",
			task: { id: task.id, title: task.title },
			reasons: closed.map((item) => ({
				kind:
					item.kind === "issue"
						? "issue_closed"
						: item.state === "merged"
							? "pr_merged"
							: "pr_closed",
				ref: item.ref,
			})),
			allDone: stillOpen === 0 && known === keys.size,
			...(firstRead ? { firstRead: true } : {}),
			...(escalations.length === 0 ? {} : { escalations }),
		});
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
		for (const gate of this.#store().gates()) {
			if (plan.gateState(gate.id) !== "open") continue;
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
		if (by.kind === "task") return this.#store().task(by.task)?.agents.at(-1);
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
		const stall = plan.nextStallAt(now, (id) => this.#activity(id));
		if (stall !== undefined) times.push(stall);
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
			...(this.nextTriageAt === undefined ? [] : [this.nextTriageAt]),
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
			status: this.statusOf(task),
			plan: this.#taskPlanWire(task),
			links: task.links,
			...(task.linkLabels === undefined ? {} : { linkLabels: task.linkLabels }),
			agents,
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
		};
	}

	/** A task's place in the plan, as the board and `task show` carry it. */
	#taskPlanWire(task: Task): TaskPlanWire {
		const plan = this.#planCache ?? this.plan();
		const ref = taskRef(task.id);
		const now = this.#now();
		const latest = (this.#latestCache ??= plan.latestFinish()).get(ref);
		const risks = new Set<string>();
		for (const need of this.#planNeeds) {
			if (
				need.node !== ref &&
				!need.key.split(" ")[0]!.split("~").includes(ref)
			)
				continue;
			const clause = need.breach.clause;
			if (
				clause === "behind" ||
				clause === "overdue" ||
				clause === "late" ||
				clause === "stalled" ||
				clause === "scope_conflict" ||
				clause === "unplaced"
			)
				risks.add(clause);
		}
		if (
			task.done === undefined &&
			latest !== undefined &&
			latest.at < now &&
			!risks.has("overdue")
		)
			risks.add("overdue");
		const risk = (
			["overdue", "late", "behind", "stalled", "scope_conflict"] as const
		).find((one) => risks.has(one));
		return {
			state: plan.taskState(task.id),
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
			...(task.integrates === undefined ? {} : { integrates: task.integrates }),
			...(task.owner === undefined ? {} : { owner: task.owner }),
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
			state: plan.gateState(gate.id),
			conditions: gate.conditions.map((one) => ({
				words: conditionWords(one),
				short: conditionShort(one),
			})),
			by: satisfierWords(gate.by),
			...(isPerson(gate.by) ? { byPerson: true } : {}),
			...(gate.note === undefined ? {} : { note: gate.note }),
			...(expectAt === undefined ? {} : { expectAt }),
			...(gate.satisfied === undefined ? {} : { satisfied: gate.satisfied }),
			after: plan.preds(ref).map((one) => one as string),
			before: plan.succs(ref).map((one) => one as string),
			...(this.#planNeeds.some((need) => need.key === `${ref} stalled`)
				? { stalled: true }
				: {}),
			...(gate.migrated === true ? { migrated: true } : {}),
		};
	}

	/** Read once per board: the plan, and its latest finishes. */
	#planCache: Plan | undefined;
	#latestCache: ReturnType<Plan["latestFinish"]> | undefined;

	wire(): OrchestratorBoardWire {
		this.#planCache = this.plan();
		this.#latestCache = undefined;
		try {
			return this.#wire();
		} finally {
			this.#planCache = undefined;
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
			inProgressTasks: inProgress.length,
			held: this.events.held().length,
			nextDelivery: this.#nextDelivery(),
			github: this.ports.github?.() ?? { state: "idle" },
			needsAction: this.#invariant.needsAction(),
			triage: {
				...(this.triagedAt === undefined ? {} : { lastAt: this.triagedAt }),
				...(this.nextTriageAt === undefined
					? {}
					: { nextAt: this.nextTriageAt }),
			},
			agentStates: this.#agentStates(),
			...(this.#forks === undefined ? {} : { forks: this.#forks.list() }),
			answer: answer.map(wire),
			inProgress: inProgress.map(wire),
			waiting: waiting.map(wire),
			done: done.map(wire),
			plan: {
				gates: this.#store()
					.gates()
					.filter(
						(gate) =>
							gate.satisfied === undefined ||
							this.#planCache!.succs(gateRef(gate.id)).some(
								(one) => !this.#planCache!.satisfied(one),
							),
					)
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
		this.events.dispose();
		this.#forks?.dispose();
		this.timers.stop();
	}
}

function commandKey(
	gateId: number,
	condition: GateCondition & { kind: "cmd" },
): string {
	return `${String(gateId)}\0${condition.command}\0${String(condition.everyMs)}`;
}

/** At work, by the one rule (`agentAtWork`). */
function agentAtWorkStatus(status: string): boolean {
	return agentAtWork(status);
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
	if (condition.kind === "cmd" || condition.kind === "external") return false;
	const key = issueUrlKey(condition.item);
	if (itemConditionMet(condition.kind, facts.get(key))) return true;
	return condition.kind === "issue-closed" && doneLinking(key) !== undefined;
}

/** What a stalled gate's nudge asks, by who satisfies it. */
function satisfierNudge(by: Satisfier, gate: number): string {
	const pass = `来ていれば task gate pass ${String(gate)}`;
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
