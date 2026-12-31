/**
 * The queue of leader turns and who carries each (`docs/orchestrator.md`,
 * "Forked turns"; docs/decisions/orchestrator.md has why DevHub forks at the
 * process level).
 *
 * This module is the policy: a delivery's words are `forkDelivery.ts`, the
 * router's own turn is read by `routerTurn.ts`, and the controller starts,
 * reads and closes the fork agents (`ForkPorts`).
 */

import { sameJson } from "../../model/jsonValue.js";
import { timeLength, limitLength } from "../../model/amounts.js";
import type { Clock } from "../../model/clock.js";
import { FORK_CAP } from "../../model/orchestratorModes.js";
import type {
	SkippedProfile,
	Purpose,
} from "../../model/orchestratorPurposes.js";
import type { AgentId, EscalationId, TaskId } from "../../model/ids.js";
import { isAmong, type Condition } from "../../model/condition.js";
import { promptCacheWrittenAt } from "../../model/usage.js";
import {
	forkKey,
	type FailedFork,
	type Fork,
	type ForkWait,
	type StartingFork,
	type WorkingFork,
	type ForkedDelivery,
} from "../../model/forkWait.js";
import { deliveryContext, type SessionContext } from "./sessionContext.js";
import { cliFacts } from "../../model/cliFacts.js";
import type { EntryId } from "../../model/conversation.js";
import {
	isPersonInput,
	eventPictures,
	conditionsOf,
	type OrchestratorEvent,
	answersEscalation,
	isInit,
	type TurnSubject,
} from "./events.js";
import type { WordsOutcome } from "../agent/conversation/heldRecord.js";
import type { RungTaker } from "../../model/row.js";
import {
	NOTE_NOT_TAKEN,
	wordsNote,
	wordsUnreadOf,
	type UnreadWords,
	type WordsUnread,
	wordsUncheckedLine,
	wordsToldLine,
	type RouterWordsPorts,
	ROUTER_ORIGINS,
} from "./leaderWords.js";
import {
	bothRead,
	type Reason,
	reasonIn,
	Refusal,
} from "../../model/refusal.js";
import { reasonOf, plainReason } from "../../model/failure.js";
import type { ForkTurn } from "./forkTurn.js";
import type { NetworkRead } from "../../model/memberState.js";
import { type RouterReceipt, routerTurnNow } from "./routerTurn.js";
import {
	type ForkDelivery,
	stateKey,
	forkSubject,
	forkSubjects,
	haveCommon,
	isFreshSession,
	isGateCheck,
	gateCheckMessage,
	forkMessage,
	tasksOf,
	summaryLine,
	eventTasks,
} from "./forkDelivery.js";
import { agentAtTurn, betweenTurns } from "../../model/agentStatus.js";
import type { Agent } from "../../model/agent.js";
import type { InjectionRequest } from "../shell/adapters.js";
import type { OrchestratorForksPorts } from "../shell/orchestratorForks.js";
import type { OrchestratorServicePorts } from "./orchestratorService.js";
import type { LeaderTurns } from "./leaderTurns.js";

/**
 * Whose words a message to the router is: DevHub's own account (`event`), or
 * the person's it carries (`person-words`). The main leader's pane labels it by
 * this, never by its words.
 */
export type RouterOrigin = (typeof ROUTER_ORIGINS)[number];

export interface AgentMessage
	extends Pick<InjectionRequest, "text" | "pictures"> {
	/** Absent: `event`. */
	readonly origin?: RouterOrigin | undefined;
}

export interface ForkStart extends Omit<AgentMessage, "origin"> {
	readonly orchestratorId: AgentId;
	readonly label: string;
	/** Absent: a fork on the router's own model. */
	readonly purpose?: Purpose;
	readonly context?: SessionContext;
}

export interface ForkPorts {
	readonly enabled: () => boolean;
	/**
	 * Read at once (a Codex orchestrator, one on another machine); undefined: it
	 * may be forked, and `start` finds out the rest.
	 */
	readonly problem: (agentId: AgentId) => string | undefined;
	/**
	 * DevHub's failure, kept by the caller. `started`: it ran before it failed;
	 * `routedAt`: when the router is given its delivery.
	 */
	readonly failed?: (failure: {
		readonly label: string;
		readonly reason: Reason;
		readonly events: readonly OrchestratorEvent[];
		readonly agentId?: AgentId;
		readonly started: boolean;
		readonly routedAt: number;
	}) => void;
	/** Absent: `FORK_CAP`. */
	readonly cap?: LeaderTurns["forkCap"];
	/** Starts past the cap, and counts toward it. Absent: none is. */
	readonly pinned?: LeaderTurns["pinnedEvents"];
	/**
	 * Whether a delivery that waited, queued at `queuedAt`, is to be dropped
	 * before it starts. Absent: never.
	 */
	readonly stale?: (
		events: readonly OrchestratorEvent[],
		queuedAt: number,
	) => boolean;
	/**
	 * Why a delivery may not start now, whatever the pool says. Undefined: it may.
	 * Absent: never held.
	 */
	readonly heldBack?: (
		events: readonly OrchestratorEvent[],
	) => ForkWait | undefined;
	readonly network: NetworkRead;
	/** The fork agent's id. Refused: the delivery goes to the router instead. */
	readonly start: (request: ForkStart) => Promise<AgentId>;
	/** Undefined: the router's own model. */
	readonly purposeFor?: (
		events: readonly OrchestratorEvent[],
	) => Purpose | undefined;
	/** The delivery is held (`PurposesExhausted`). */
	readonly exhausted?: (
		events: readonly OrchestratorEvent[],
		failure: PurposesExhausted,
	) => void;
	readonly started?: (view: Pick<Fork, "label" | "model">) => void;
	/**
	 * DevHub has the router make a session (`#awaitSession`). Absent: such a
	 * delivery goes to the router (as any fork that could not start).
	 */
	readonly needsSession?: (orchestratorId: AgentId) => void;
	/** Refused: it failed. */
	readonly finished: (forkId: AgentId) => Promise<ForkTurn>;
	/**
	 * A turn left the pool for good (`TurnEnd`). The one place what it carried is
	 * consumed: the rows of the ledger its events say, the person's answer, a
	 * request, a plan review. Told while it is still carried (`carrying`), so no
	 * reading in between finds them neither carried nor consumed. Never told for
	 * one put back (a restart of the orchestrator, no session, every profile
	 * exhausted), ended with its router before its words were taken, or let go
	 * with its orchestrator (`release`): what it carried is due again, and said as
	 * it stands then.
	 */
	readonly over?: (
		events: readonly OrchestratorEvent[],
		how: TurnEnd,
		/**
		 * The agent that carried it and, for a fork's turn read over, its last words
		 * ("" — none): a rung it took records them. Absent: carried by no agent
		 * (stale, dropped before it started).
		 */
		by?: RungTaker,
	) => void;
	/** Waiting deliveries let go with their orchestrator (`release`). */
	readonly letGo?: (events: readonly OrchestratorEvent[]) => void;
	readonly close: OrchestratorForksPorts["close"];
	/**
	 * Read before the turn's fork is closed; when they hold something, its turn
	 * goes on from `wordsNote`. Rejected: `unread`. Absent: not read.
	 */
	readonly readWords?: RouterWordsPorts["read"];
	readonly unread?: (unread: UnreadWords, taskId?: TaskId) => void;
	/** Absent: not said. */
	readonly activity?: (forkId: AgentId) => Promise<string | undefined>;
	/** To the router itself, or a fork at work. */
	readonly deliver: (
		agentId: AgentId,
		message: AgentMessage,
	) => WordsOutcome | Promise<WordsOutcome>;
	/**
	 * The agents as they stand now, read when a send's receipt comes back
	 * between two `observe`s. Absent: as `observe` last saw them.
	 */
	readonly agents?: OrchestratorServicePorts["agents"];
	/** The router assigned now: a turn carried by another one is over. Absent: the one it was sent to. */
	readonly router?: () => AgentId | undefined;
	/**
	 * The words never taken (`router_turn_lost`), or the router silent on them for
	 * `SILENT_TURN_MS` (`router_turn_unseen`): a DevHub bug, raised by the caller.
	 * Not told when the router went: that is logged.
	 */
	readonly routerFailed?: (
		kind: RouterTurnFault,
		events: readonly OrchestratorEvent[],
		what: Reason,
	) => void;
	readonly now?: () => number;
	readonly log?: (line: string) => void;
	readonly after?: Clock["after"];
	readonly changed?: () => void;
}

export type RouterTurnFault = "router_turn_lost" | "router_turn_unseen";

/**
 * How a turn left the pool: `done` — it ran (its rows said); `stale` — dropped
 * before it ran (its rows not said: they no longer stand); `dropped` — by the
 * person or the reviewer (its rows said: they chose); `failed` — its router's
 * fault (`RouterTurnFault`): its rows said (the DevHub bug says them), but what
 * the person gave — an answer, a request — and the plan review stay due, as
 * when the router goes with words not taken.
 */
export type TurnEnd = "done" | "stale" | "dropped" | "failed";

/** A fork, as the log names it. */
const forkNamed = (one: Running): string =>
	`orchestrator fork${one.id === undefined ? "" : ` ${one.id}`} (${one.label})`;

const initOf = (orchestratorId: AgentId) => (one: Waiting) =>
	one.orchestratorId === orchestratorId && isInit(one.delivery.events);

/**
 * `start`'s refusal when the router has no session yet (a launch: the CLI names
 * its session only once it is sent something) or its session is gone. Not a
 * failure of the delivery: it waits for the router's `init` to make one.
 */
export class NoRouterSession extends Refusal {
	override readonly name = "NoRouterSession";
}

/**
 * `start`'s refusal when no profile of the delivery's purpose, nor of the
 * purposes it falls back to, is usable now. `until`: the earliest known reset.
 */
export class PurposesExhausted extends Refusal {
	override readonly name = "PurposesExhausted";
	constructor(
		message: string,
		readonly until: number | undefined,
		readonly skipped: readonly SkippedProfile[] = [],
	) {
		super(message);
	}
}

/** When no reset time is known. */
const EXHAUSTED_RETRY_MS = 5 * 60_000;

/** In a row. */
export const SESSION_INIT_TRIES = 2;

/**
 * How long a fork may sit idle with nothing queued and no turn over in its
 * conversation before it is taken as broken.
 */
export const FORK_TURN_WAIT_MS = 5 * 60_000;
const FORK_TURN_EVERY_MS = 2_000;

/** For the person, before the router gets it. */
export const FAILED_HOLD_MS = 5 * 60_000;
/**
 * The first response takes seconds; one that takes longer (compacting first,
 * the API slow) would hold every other for a saving of one cache write.
 */
export const WARMING_MS = 30_000;
const RECENT_FORKS = 10;
const ACTIVITY_EVERY_MS = 2_000;

/** A fork (or the gate checker), or the router itself. */
type DeliveryCarrier = "fork" | "router";

interface Waiting extends Pick<ForkedDelivery, "key" | "label" | "queuedAt"> {
	readonly seq: number;
	delivery: ForkDelivery;
	readonly orchestratorId: AgentId;
	readonly subjects: readonly TurnSubject[];
	/** What its summary line names: `!12`. */
	readonly subject: string;
	/** Ahead of the rest in the queue. */
	readonly person: boolean;
	readonly purpose?: Purpose;
	readonly carrier: DeliveryCarrier;
	/** Refused for want of the router's session (`#awaitSession`). */
	readonly sessionless?: true;
	/** A fork of it failed already: the next failure goes to the router (`#fail`). */
	readonly again?: true;
}

/** What `one` was as DevHub took it, whoever carries it: its place in the queue. */
function taken(
	one: Waiting,
): Omit<Waiting, "purpose" | "carrier" | "sessionless" | "again"> {
	return {
		seq: one.seq,
		key: one.key,
		delivery: one.delivery,
		orchestratorId: one.orchestratorId,
		subjects: one.subjects,
		subject: one.subject,
		label: one.label,
		queuedAt: one.queuedAt,
		person: one.person,
	};
}

interface Running extends Waiting, Pick<WorkingFork, "startedAt"> {
	/** Its agent's id, once started. */
	id: AgentId | undefined;
	/** Seen at work: an idle after this is its turn over. */
	worked: boolean;
	/** A response of its own has written the prompt cache (`#warming`). */
	cached?: true;
	reading: boolean;
	/** Idle with nothing queued and no turn over since its message. */
	idle?: { readonly since: number; readAt: number };
	activity: WorkingFork["activity"];
	activityAt: number | undefined;
	/**
	 * Its last words were read for the master: what it said first, and — told they
	 * did not reach the master (`wordsNote`) — the message that turn was on, and
	 * whether the note was not taken.
	 */
	words?: {
		readonly first: string | undefined;
		readonly noted?: EntryId;
		lost?: true;
	};
	/** Added to its delivery while it was starting: sent once it has. */
	later?: string[];
	/** Carried by the router: its sends, and whether the router was listed during it. */
	sends?: RouterReceipt[];
	listed?: boolean;
}

interface Ended extends Waiting, Pick<FailedFork, "startedAt" | "endedAt"> {
	readonly id: AgentId | undefined;
	readonly outcome:
		| { readonly kind: "done"; readonly summary: string }
		| {
				readonly kind: "failed";
				readonly reason: Reason;
				/** It went at once, by the person, or after the hold. */
				routed: boolean;
				hold: (() => void) | undefined;
				dropped?: boolean;
		  };
}

function takesSlot(one: Pick<Waiting, "carrier" | "purpose">): boolean {
	return one.carrier === "fork" && !isFreshSession(one.purpose);
}

export class ForkPool {
	readonly #queue: Waiting[] = [];
	/**
	 * Per router, the forks refused for want of a session after an init turn of it
	 * was over (`#awaitSession`). A fork that starts clears it.
	 */
	readonly #initTries = new Map<AgentId, number>();
	readonly #running: Running[] = [];
	/** Newest last (a failed one held stays). */
	readonly #ended: Ended[] = [];
	/** DevHub is quitting (`dispose`): a fork's ending is DevHub going, not a failure. */
	#disposed = false;
	#seq = 0;

	/** The agents as `observe` last saw them. */
	#seen: ReadonlyMap<AgentId, Agent> = new Map();

	/** Nothing starts before this (`#holdExhausted`). */
	#heldUntil: number | undefined;
	/**
	 * Said (`held`) until a fork gets past the profiles again (it starts, or fails
	 * for another reason), or nothing waits. A next try leaves it said until it
	 * has told.
	 */
	#heldBy: PurposesExhausted | undefined;
	/** What `profileFound` reads. Undefined: a leader's own. */
	readonly #found = new Set<string | undefined>();

	constructor(private readonly ports: ForkPorts) {}

	#now(): number {
		return (this.ports.now ?? Date.now)();
	}

	/** Starting ones included once known. */
	isFork(agentId: AgentId): boolean {
		return this.#running.some((one) => one.id === agentId);
	}

	contextOf(agentId: AgentId): SessionContext | undefined {
		const running = this.#running.find((one) => one.id === agentId);
		return running === undefined
			? undefined
			: deliveryContext(running.key, running.delivery.events);
	}

	#next(): Pick<Waiting, "seq" | "key"> {
		this.#seq += 1;
		return { seq: this.#seq, key: forkKey(this.#seq) };
	}

	/**
	 * In the order their deliveries came: waiting, running, and failed ones not
	 * yet routed or dropped.
	 */
	list(): readonly Fork[] {
		const holds = this.#holds();
		const views: { readonly seq: number; readonly view: Fork }[] = [
			// An ended fork leaves the list as a background task does. A failed one
			// stays until it went to the router or was dropped: the person may act on
			// it.
			...this.#ended
				.filter(isHeld)
				.map((one) => ({ seq: one.seq, view: heldView(one) })),
			...this.#running.map((one) => ({ seq: one.seq, view: runningView(one) })),
			...this.#queue.map((one) => ({
				seq: one.seq,
				view: {
					...baseView(one),
					kind: "queued" as const,
					held: holds.get(one.key) ?? { kind: "starting" as const },
				},
			})),
		];
		return views.sort((a, b) => a.seq - b.seq).map((one) => one.view);
	}

	/**
	 * Who `offer` would have carry `delivery` now. Asked before the delivery is
	 * made, when what it says depends on who reads it (`answered_next`, for the
	 * main leader only).
	 */
	carrier(orchestratorId: AgentId, delivery: ForkDelivery): DeliveryCarrier {
		return this.#cannot(orchestratorId, delivery) === undefined
			? "fork"
			: "router";
	}

	/**
	 * Take `delivery` as a turn of orchestrator `orchestratorId`'s. Who carries
	 * it.
	 */
	offer(orchestratorId: AgentId, delivery: ForkDelivery): DeliveryCarrier {
		const why = this.#cannot(orchestratorId, delivery);
		const carrier = this.carrier(orchestratorId, delivery);
		if (why !== undefined)
			this.ports.log?.(
				`[devhub] orchestrator delivery not forked: ${why}: the main leader carries it`,
			);
		if (isInit(delivery.events)) {
			this.#offerInit(orchestratorId, delivery);
			return "router";
		}
		// The same delivery already waiting for its turn is that fork's: it
		// handles the event once, and a second copy would handle it again.
		// Words the person gave twice are two things they said.
		if (
			!delivery.events.some((one) => one.type === "person.instructed") &&
			this.#queue.some(
				(one) =>
					one.orchestratorId === orchestratorId &&
					sameJson(one.delivery.texts, delivery.texts),
			)
		) {
			this.ports.log?.(
				"[devhub] orchestrator delivery not queued again: the same one is waiting",
			);
			return carrier;
		}
		// A newer line of a state still waiting (its subject held, or behind
		// another leader turn) takes the older one's place: the state is said
		// once, as it stands when its leader turn starts.
		const state = stateKey(delivery.events);
		const older =
			state === undefined
				? -1
				: this.#queue.findIndex(
						(one) =>
							one.orchestratorId === orchestratorId &&
							stateKey(one.delivery.events) === state,
					);
		if (older >= 0) {
			const was = this.#queue[older]!;
			this.#queue[older] = { ...was, delivery, queuedAt: this.#now(), carrier };
			this.ports.log?.(
				`[devhub] orchestrator delivery ${was.key} (${was.label}) waiting: its state's newer line takes its place`,
			);
			this.ports.changed?.();
			return carrier;
		}
		const { key, label } = forkSubject(delivery.events);
		const person = delivery.events.some(isPersonInput);
		const purpose = this.ports.purposeFor?.(delivery.events);
		const waiting: Waiting = {
			...(purpose === undefined ? {} : { purpose }),
			...this.#next(),
			delivery,
			orchestratorId,
			subjects: forkSubjects(delivery.events),
			subject: key,
			label,
			queuedAt: this.#now(),
			person,
			carrier,
		};
		// The person's words go ahead of what waits that is not theirs (a
		// router's init still first).
		const at = person
			? this.#queue.findIndex(
					(one) => !one.person && !isInit(one.delivery.events),
				)
			: -1;
		if (at < 0) this.#queue.push(waiting);
		else this.#queue.splice(at, 0, waiting);
		this.pump();
		this.ports.changed?.();
		return carrier;
	}

	/**
	 * One for the router at most. One running already makes the session: not
	 * queued again. One waiting takes the newer words (`--prompt`, the upgrade).
	 */
	#offerInit(orchestratorId: AgentId, delivery: ForkDelivery): void {
		const mine = initOf(orchestratorId);
		if (this.#running.some(mine)) {
			this.ports.log?.(
				"[devhub] orchestrator init not queued again: its init turn is running",
			);
			this.ports.over?.(delivery.events, "stale");
			return;
		}
		const at = this.#queue.findIndex(mine);
		if (at >= 0) {
			const was = this.#queue[at]!;
			this.ports.log?.(
				`[devhub] orchestrator init ${was.key} waiting: the newer init takes its place`,
			);
			this.ports.over?.(was.delivery.events, "stale");
			this.#queue.splice(at, 1);
		}
		const { key, label } = forkSubject(delivery.events);
		this.#queue.unshift({
			...this.#next(),
			delivery,
			orchestratorId,
			// Its router's own: another router's init (one that went) holds
			// nothing of it.
			subjects: [{ kind: "alone", words: `init ${orchestratorId}` }],
			subject: key,
			label,
			queuedAt: this.#now(),
			person: false,
			carrier: "router",
		});
		this.pump();
		this.ports.changed?.();
	}

	#initTurn(orchestratorId: AgentId): boolean {
		const mine = initOf(orchestratorId);
		return this.#queue.some(mine) || this.#running.some(mine);
	}

	#cannot(orchestratorId: AgentId, delivery: ForkDelivery): string | undefined {
		if (!this.ports.enabled()) return "[orchestrator] fork_deliveries is off";
		// The router's own start: there is no conversation to fork yet.
		if (isInit(delivery.events)) return "init goes to the orchestrator itself";
		if (delivery.texts.length === 0) return "nothing to deliver";
		return this.ports.problem(orchestratorId);
	}

	/**
	 * Start what may start now, oldest first. A pinned task's go first; one held
	 * by anything but the cap — its subject, the mode, no session — holds no
	 * place, so it never keeps the rest from a free leader turn. The router in a
	 * turn holds nothing back: a fork reads its conversation as far as it is
	 * recorded.
	 */
	pump(): void {
		this.#pumpPass(true);
		this.#pumpPass(false);
	}

	/** The walk of the queue adds what it holds. */
	#runningSubjects(): (readonly TurnSubject[])[] {
		return this.#running.map((one) => one.subjects);
	}

	#pumpPass(pinnedOnly: boolean): void {
		const blocked = this.#runningSubjects();
		for (let at = 0; at < this.#queue.length; ) {
			const next = this.#queue[at]!;
			if (
				(pinnedOnly && !this.#pinned(next)) ||
				this.#holdOf(next, blocked) !== undefined
			) {
				// Held: nothing after it about the same subject may pass it.
				blocked.push(next.subjects);
				at += 1;
				continue;
			}
			if (this.ports.stale?.(next.delivery.events, next.queuedAt) === true) {
				// Consumed while still carried, then out of the queue.
				this.ports.over?.(next.delivery.events, "stale");
				this.#queue.splice(at, 1);
				this.ports.log?.(
					`[devhub] orchestrator delivery dropped before its fork started: ${next.label} is no longer so`,
				);
				this.ports.changed?.();
				continue;
			}
			this.#queue.splice(at, 1);
			blocked.push(next.subjects);
			if (next.carrier === "router") this.#startRouter(next);
			else this.#start(next);
		}
	}

	#pinned(one: Waiting): boolean {
		return this.ports.pinned?.(one.delivery.events) === true;
	}

	/**
	 * `blocked`: the subjects of what runs and of the older waiting ones. The one
	 * test the pump and the list read.
	 */
	#holdOf(
		next: Waiting,
		blocked: readonly (readonly TurnSubject[])[],
	): ForkWait | undefined {
		const now = this.#now();
		const fork = next.carrier === "fork";
		if (fork && this.#heldUntil !== undefined && now < this.#heldUntil)
			return { kind: "no_profile", until: this.#heldUntil };
		const back = this.ports.heldBack?.(next.delivery.events);
		if (back !== undefined) return back;
		if (takesSlot(next) && !this.#pinned(next)) {
			const running = this.#running.filter(takesSlot).length;
			const cap = this.ports.cap?.(next.delivery.events) ?? FORK_CAP;
			if (running >= cap) return { kind: "slots_taken", running, cap };
		}
		if (blocked.some((subjects) => haveCommon(subjects, next.subjects)))
			return { kind: "same_subject" };
		if (fork && this.#warming(next)) return { kind: "prompt_cache" };
		if (
			fork &&
			next.sessionless === true &&
			this.#initTurn(next.orchestratorId)
		)
			return { kind: "leader_init" };
		return undefined;
	}

	/**
	 * Whether `next` would write the same prompt cache as a fork already running,
	 * in parallel. A fork whose CLI reports no cache facts
	 * (`CliFacts.saysPromptCache`) holds nothing: no fact would ever let the
	 * others go, and they would run one after another for no saving.
	 */
	#warming(next: Waiting): boolean {
		if (isFreshSession(next.purpose)) return false;
		const same = this.#running.filter(
			(one) =>
				one.carrier === "fork" &&
				one.orchestratorId === next.orchestratorId &&
				one.purpose === next.purpose &&
				(one.cached === true || this.#now() - one.startedAt < WARMING_MS) &&
				this.#mayReportCache(one),
		);
		return (
			same.some((one) => one.cached !== true) &&
			!same.some((one) => one.cached === true)
		);
	}

	/** Its CLI not known yet (not started, not seen) may. */
	#mayReportCache(one: Running): boolean {
		const kind =
			one.id === undefined ? undefined : this.#seen.get(one.id)?.profile.kind;
		return kind === undefined || cliFacts(kind).saysPromptCache;
	}

	#holds(): ReadonlyMap<string, ForkWait> {
		const blocked = this.#runningSubjects();
		const out = new Map<string, ForkWait>();
		for (const one of this.#queue) {
			out.set(one.key, this.#holdOf(one, blocked) ?? { kind: "starting" });
			blocked.push(one.subjects);
		}
		return out;
	}

	#begun(waiting: Waiting) {
		return {
			...waiting,
			id: undefined,
			startedAt: this.#now(),
			worked: false,
			reading: false,
			activity: undefined,
			activityAt: undefined,
		};
	}

	#start(waiting: Waiting): void {
		const running: Running = this.#begun(waiting);
		this.#running.push(running);
		const text = isGateCheck(waiting.purpose)
			? gateCheckMessage(waiting.delivery)
			: forkMessage(waiting.delivery, waiting.orchestratorId);
		this.ports
			.start({
				orchestratorId: waiting.orchestratorId,
				label: waiting.label,
				text,
				pictures: isGateCheck(waiting.purpose)
					? []
					: eventPictures(waiting.delivery.events),
				...(waiting.purpose === undefined ? {} : { purpose: waiting.purpose }),
				context: deliveryContext(waiting.key, waiting.delivery.events),
			})
			.then(
				(id) => {
					this.#found.add(running.purpose);
					if (!this.#carried(running)) {
						// Put back while it was starting: its delivery waits again.
						this.ports.close(id);
						return;
					}
					running.id = id;
					this.#heldBy = undefined;
					for (const text of running.later ?? [])
						this.ports.deliver(id, { text });
					this.ports.started?.(baseView(running));
					// A session there: the next missing one starts counting again.
					this.#initTries.delete(waiting.orchestratorId);
					this.ports.log?.(
						`[devhub] orchestrator fork ${id} started: ${waiting.label}`,
					);
					this.ports.changed?.();
				},
				(failure: unknown) => {
					if (!this.#carried(running)) return;
					if (failure instanceof NoRouterSession && this.#awaitSession(running))
						return;
					if (failure instanceof PurposesExhausted) {
						this.#holdExhausted(running, failure);
						return;
					}
					// Nothing ran: the router has it at once, as before forks.
					this.#found.add(running.purpose);
					this.#heldBy = undefined;
					this.#fail(
						running,
						reasonIn(
							reasonOf(failure),
							(why) => `it could not start: ${why}`,
							(why) => why,
						),
						true,
					);
				},
			);
	}

	/**
	 * In the pool before anything is sent, so no pass in between reads its
	 * subjects free. The person's pictures go with the first message.
	 */
	#startRouter(waiting: Waiting): void {
		const running = this.#openRouter(waiting);
		const pictures = eventPictures(waiting.delivery.events);
		for (const [index, text] of waiting.delivery.texts.entries())
			this.#sendRouter(running, {
				text,
				pictures: index === 0 ? pictures : [],
				...(index < (waiting.delivery.words ?? 0)
					? { origin: "person-words" }
					: {}),
			});
		this.ports.log?.(
			`[devhub] the main leader itself carries ${waiting.key} (${waiting.label})`,
		);
		this.ports.changed?.();
	}

	#openRouter(waiting: Waiting): Running {
		const running: Running = {
			...this.#begun(waiting),
			carrier: "router",
			sends: [],
			listed: this.#seen.has(waiting.orchestratorId),
		};
		this.#running.push(running);
		return running;
	}

	#sendRouter(running: Running, message: AgentMessage): void {
		const receipt: RouterReceipt = { at: this.#now() };
		running.sends?.push(receipt);
		const sent = this.ports.deliver(running.orchestratorId, message);
		if (!(sent instanceof Promise)) {
			receipt.outcome = sent;
			return;
		}
		// The receipt came: the turn read again on the agents now, so words
		// never taken are said when they are known.
		const settled = () => {
			if (!this.#carried(running)) return;
			const agents = this.ports.agents?.();
			this.#watchRouter(
				running,
				agents === undefined
					? this.#seen
					: new Map(agents.map((one) => [one.id, one])),
				this.#now(),
			);
		};
		sent.then(
			(outcome) => {
				receipt.outcome = outcome;
				if (outcome.kind === "failed")
					receipt.reason = {
						message: "its CLI never took them",
						shown: "CLI が受け取りませんでした",
					};
				settled();
			},
			(error: unknown) => {
				receipt.outcome = { kind: "failed" };
				receipt.reason = reasonOf(error);
				settled();
			},
		);
	}

	#watchRouter(
		running: Running,
		agents: ReadonlyMap<AgentId, Agent>,
		now: number,
	): void {
		const router = running.orchestratorId;
		const agent = agents.get(router);
		if (agent !== undefined) running.listed = true;
		const stands = routerTurnNow(
			{
				sends: running.sends ?? [],
				listed: running.listed === true,
				startedAt: running.startedAt,
			},
			agent,
			this.ports.router !== undefined && this.ports.router() !== router,
			this.ports.network,
			now,
		);
		switch (stands?.how) {
			case undefined:
				return;
			case "gone":
				// Its words taken, the turn ran: over, its rows said. Not all
				// taken: nobody read them — put back uncounted, said again as they
				// stand then (as after a restart).
				this.ports.log?.(
					`[devhub] the main leader's turn on ${running.key} (${running.label}) closed: its session is gone${stands.taken ? "" : ", with words not taken: not counted, said again"}`,
				);
				this.#endRouter(running, stands.taken ? "done" : undefined);
				return;
			case "done":
				this.#endRouter(running, "done");
				return;
			case "lost":
				this.#endRouter(running, "failed");
				this.ports.routerFailed?.(
					"router_turn_lost",
					running.delivery.events,
					reasonIn(
						stands.reason ?? bothRead(plainReason(undefined)),
						(why) => `メインリーダーに渡した語が届かなかった (${why})`,
					),
				);
				return;
			case "silent":
				this.#endRouter(running, "failed");
				this.ports.routerFailed?.(
					"router_turn_unseen",
					running.delivery.events,
					bothRead(
						`メインリーダーが ${timeLength(stands.ms)}のあいだ、渡した語に手を付けていない`,
					),
				);
		}
	}

	/** `how` undefined: not told (words nobody took, the router gone). */
	#endRouter(running: Running, how: TurnEnd | undefined): void {
		if (how !== undefined)
			this.ports.over?.(running.delivery.events, how, {
				agentId: running.orchestratorId,
			});
		this.#drop(running);
		this.pump();
		this.ports.changed?.();
	}

	/**
	 * What router `orchestratorId` raises is raised in these, and its session's
	 * context is theirs.
	 */
	routerEvents(orchestratorId: AgentId): readonly OrchestratorEvent[] {
		return this.#routerTurns(orchestratorId).flatMap(
			(one) => one.delivery.events,
		);
	}

	#routerTurns(orchestratorId: AgentId) {
		return this.#running.filter(
			(one) =>
				one.carrier === "router" && one.orchestratorId === orchestratorId,
		);
	}

	/**
	 * The turn router `orchestratorId` is in now: one it carries, or — at
	 * something of its own, the person's talk with it — a turn opened for that,
	 * with nothing sent, over once it is not at work.
	 */
	routerTurnKey(orchestratorId: AgentId): string {
		const [open] = this.#routerTurns(orchestratorId);
		if (open !== undefined) return open.key;
		return this.#openRouter({
			...this.#next(),
			delivery: { texts: [], events: [] },
			orchestratorId,
			subjects: [],
			subject: "router",
			label: "メインリーダー自身のターン",
			queuedAt: this.#now(),
			person: false,
			carrier: "router",
		}).key;
	}

	/**
	 * Back to the head of the queue, held while an init turn of the router waits
	 * or runs — none: the router is asked for one (`needsSession`, which offers it
	 * here). False: inits were asked `SESSION_INIT_TRIES` times in a row and none
	 * made a session — it fails as any fork that could not start, and the router
	 * has it.
	 */
	#awaitSession(running: Running): boolean {
		this.#drop(running);
		const id = running.orchestratorId;
		if (this.#initTurn(id))
			this.ports.log?.(
				`[devhub] the orchestrator has no session to fork yet: its init turn is on its way, and ${running.label} waits for it`,
			);
		else {
			const tries = (this.#initTries.get(id) ?? 0) + 1;
			if (tries > SESSION_INIT_TRIES || this.ports.needsSession === undefined)
				return false;
			this.#initTries.set(id, tries);
			this.ports.log?.(
				`[devhub] the orchestrator has no session to fork yet: init goes to it first, and ${running.label} waits for it`,
			);
		}
		this.#putBack(running, { sessionless: true });
		if (!this.#initTurn(id)) this.ports.needsSession?.(id);
		this.ports.changed?.();
		return true;
	}

	/**
	 * The delivery goes back to the head of the queue and nothing starts until the
	 * earliest reset, or `EXHAUSTED_RETRY_MS`.
	 */
	#holdExhausted(running: Running, failure: PurposesExhausted): void {
		this.#drop(running);
		this.#putBack(running);
		const now = this.#now();
		const until = Math.max(
			now + 1_000,
			failure.until ?? now + EXHAUSTED_RETRY_MS,
		);
		this.#heldUntil = until;
		this.#heldBy = failure;
		this.#found.clear();
		this.ports.exhausted?.(running.delivery.events, failure);
		this.ports.log?.(
			`[devhub] orchestrator delivery held: ${failure.message}; ${running.label} waits until ${new Date(until).toISOString()}`,
		);
		this.ports.after?.(until - now, () => {
			if (this.#heldUntil !== until) return;
			this.#heldUntil = undefined;
			this.pump();
			this.ports.changed?.();
		});
		this.ports.changed?.();
	}

	/** Undefined: nothing holds the pool. */
	held(): PurposesExhausted | undefined {
		if (this.#queue.length === 0 && this.#running.length === 0)
			return undefined;
		return this.#heldBy;
	}

	/** Each delivery's events. */
	heldEvents(): readonly (readonly OrchestratorEvent[])[] {
		if (this.held() === undefined) return [];
		return [
			// One being started again is held until its start says otherwise.
			...this.#running.filter((one) => one.id === undefined),
			...this.#queue,
		].flatMap((one) => (one.carrier === "fork" ? [one.delivery.events] : []));
	}

	/**
	 * Whether a start showed that a leader turn about task `id` finds a profile:
	 * since one last could not, one got past them for the purpose of each that
	 * waits or runs (none does: of a leader's own turns). Before any start, not.
	 */
	profileFound(id: TaskId): boolean {
		const about = [...this.#running, ...this.#queue].filter(
			(one) => one.carrier === "fork" && tasksOf(one.subjects).includes(id),
		);
		return about.length === 0
			? this.#found.has(undefined)
			: about.every((one) => this.#found.has(one.purpose));
	}

	/**
	 * On the person's word: what waits is held again once a start finds every
	 * purpose still exhausted.
	 */
	retryHeld(): void {
		this.#heldUntil = undefined;
		this.pump();
		this.ports.changed?.();
	}

	#putBack(
		running: Running,
		how: Pick<Waiting, "sessionless" | "again"> = {},
	): void {
		this.#queue.unshift({
			...(running.again === true ? { again: true as const } : {}),
			...how,
			...taken(running),
			carrier: running.carrier,
			...(running.purpose === undefined ? {} : { purpose: running.purpose }),
		});
		// Back in its place: a router's init first, the person's words
		// next, then as they came.
		this.#queue.sort(
			(a, b) =>
				Number(isInit(b.delivery.events)) - Number(isInit(a.delivery.events)) ||
				Number(b.person) - Number(a.person) ||
				a.seq - b.seq,
		);
	}

	/**
	 * The orchestrator is restarted: every leader turn at work is closed and its
	 * delivery goes back to its place in the queue — not a failure, nothing sent
	 * to the router. One whose summary is being read has finished, and is left to.
	 * How many went back.
	 */
	requeueRunning(): number {
		const back = this.#running.filter((one) => !one.reading);
		for (const running of back) {
			this.#drop(running);
			if (running.id !== undefined) this.ports.close(running.id);
			this.#putBack(running);
			this.ports.log?.(
				`[devhub] ${forkNamed(running)} stopped for the orchestrator's restart: its delivery waits again`,
			);
		}
		if (back.length > 0) this.ports.changed?.();
		return back.length;
	}

	/** After `release({ keep: true })`: what waits is the new orchestrator's. */
	retarget(orchestratorId: AgentId): void {
		for (const [at, one] of this.#queue.entries())
			this.#queue[at] = { ...one, orchestratorId };
		// Not tried yet: its init is offered first (`assign`), then the pump.
		this.ports.changed?.();
	}

	/**
	 * The person's own words only when `words` says so. What it dropped, or why
	 * not.
	 */
	dropWaiting(
		key: string,
		options: { readonly words?: boolean } = {},
	): "dropped" | "unknown" | "person" {
		const at = this.#queue.findIndex((one) => one.key === key);
		const ended = this.#ended.find((one) => one.key === key && isHeld(one));
		const target = at >= 0 ? this.#queue[at]! : ended;
		if (target === undefined) return "unknown";
		if (target.person && options.words !== true) return "person";
		// The person's 取り消し is the turn's end: what it carried is consumed.
		this.#letDrop(target, "dropped");
		this.ports.log?.(
			`[devhub] orchestrator delivery dropped by the person: ${target.label}`,
		);
		this.ports.changed?.();
		this.pump();
		return "dropped";
	}

	/**
	 * Task `id` has left the plan: what waits about it alone, or is held after its
	 * fork failed, goes with it, at once rather than at its turn (`stale`). The
	 * person's own words stay, as everywhere, and a turn that runs is not stopped.
	 */
	taskLeft(id: TaskId): void {
		const gone = [...this.#queue, ...this.#ended.filter(isHeld)].filter(
			(one) =>
				!one.person &&
				one.subjects.length === 1 &&
				tasksOf(one.subjects).includes(id),
		);
		if (gone.length === 0) return;
		for (const one of gone) {
			this.#letDrop(one, "stale");
			this.ports.log?.(
				`[devhub] orchestrator delivery dropped with its task: ${one.label}`,
			);
		}
		this.ports.changed?.();
		this.pump();
	}

	/** Told while it is still carried, then gone. */
	#letDrop(
		one: Waiting | Ended,
		how: Extract<TurnEnd, "dropped" | "stale">,
	): void {
		this.ports.over?.(one.delivery.events, how);
		const at = this.#queue.findIndex((each) => each.key === one.key);
		if (at >= 0) this.#queue.splice(at, 1);
		const ended = this.#ended.find((each) => each.key === one.key);
		if (ended?.outcome.kind !== "failed") return;
		ended.outcome.hold?.();
		ended.outcome.hold = undefined;
		ended.outcome.routed = true;
		ended.outcome.dropped = true;
	}

	/**
	 * `text` more for the leader turn of the answer to escalation `escalationId`.
	 * False: no leader turn has it any more, so the caller sends it elsewhere.
	 */
	followUp(escalationId: EscalationId, text: string): boolean {
		const about = (one: Waiting) =>
			one.delivery.events.some((event) =>
				answersEscalation(event, escalationId),
			);
		const added = (one: Waiting): ForkDelivery => ({
			...one.delivery,
			texts: [...one.delivery.texts, text],
		});
		const at = this.#queue.findIndex(about);
		if (at >= 0) {
			const waiting = this.#queue[at]!;
			this.#queue[at] = { ...waiting, delivery: added(waiting) };
			return true;
		}
		const running = this.#running.find((one) => about(one) && !one.reading);
		if (running === undefined) return false;
		// Kept on the delivery too: put back or routed, it goes with it.
		running.delivery = added(running);
		if (running.carrier === "router") this.#sendRouter(running, { text });
		else if (running.id === undefined) (running.later ??= []).push(text);
		else this.ports.deliver(running.id, { text });
		return true;
	}

	deliveryOf(forkId: AgentId):
		| {
				readonly key: string;
				readonly events: readonly OrchestratorEvent[];
		  }
		| undefined {
		const running = this.#running.find((one) => one.id === forkId);
		return running === undefined
			? undefined
			: {
					key: running.key,
					events: running.delivery.events,
				};
	}

	/** In the order they start. */
	deliveries(): {
		readonly running: readonly (readonly OrchestratorEvent[])[];
		readonly waiting: readonly (readonly OrchestratorEvent[])[];
		readonly held: readonly (readonly OrchestratorEvent[])[];
	} {
		return {
			running: this.#running.map((one) => one.delivery.events),
			waiting: this.#queue.map((one) => one.delivery.events),
			held: this.#ended.flatMap((one) =>
				isHeld(one) ? [one.delivery.events] : [],
			),
		};
	}

	handling(key: string): boolean {
		return this.#running.some((one) => one.key === key);
	}

	/**
	 * Whether a turn in the pool carries `row`'s condition. Such a row is not due:
	 * it is said, and counted, when that turn is over (`over`).
	 */
	carries(row: Condition): boolean {
		return this.carrying((event) => isAmong(conditionsOf(event), row));
	}

	/**
	 * Waiting, carried now, or failed and held for the person. What it carries is
	 * not due: it is consumed when that turn is over (`over`).
	 */
	carrying(test: (event: OrchestratorEvent) => boolean): boolean {
		const says = (one: Waiting) => one.delivery.events.some(test);
		return (
			this.#queue.some(says) ||
			this.#running.some(says) ||
			this.#ended.some((one) => isHeld(one) && says(one))
		);
	}

	/** The person's own words stay. */
	dropAllWaiting(): readonly string[] {
		const keys = this.#queue.filter((one) => !one.person).map((one) => one.key);
		for (const key of keys) this.dropWaiting(key);
		return keys;
	}

	/**
	 * One seen at work and now idle has ended its turn; one gone, or in error,
	 * before that has failed.
	 */
	observe(agents: readonly Agent[]): void {
		const byId = new Map<AgentId, Agent>(
			agents.map((agent) => [agent.id, agent]),
		);
		const now = this.#now();
		this.#seen = byId;
		for (const running of [...this.#running]) {
			if (running.carrier === "router") {
				this.#watchRouter(running, byId, now);
				continue;
			}
			const id = agentAtWorkOn(running);
			if (id === undefined) continue;
			const agent = byId.get(id);
			if (agent === undefined) {
				this.#fail(
					running,
					{
						message: "its agent went before it summarised",
						shown: "まとめを書く前に、そのエージェントがいなくなりました",
					},
					false,
				);
				continue;
			}
			if (agent.workStatus === "error") {
				this.#fail(
					running,
					{
						message: "its agent failed",
						shown: "そのエージェントが失敗しました",
					},
					false,
				);
				continue;
			}
			// Its program ended before its turn did (the machine restarted, the
			// CLI was killed): nothing wakes a fork, which lives for one delivery.
			if (
				agent.reading.asleep === true &&
				agent.reading.lastTurn?.outcome !== "completed"
			) {
				this.#fail(
					running,
					{
						message: "its agent's program ended before it summarised",
						shown:
							"まとめを書く前に、そのエージェントのプログラムが終了しました",
					},
					false,
				);
				continue;
			}
			// The forks of its conversation waiting for it start (the pump below). The
			// fork's copy of the router's past was written before it started.
			const written = promptCacheWrittenAt(agent.reading.promptCache);
			if (
				running.cached !== true &&
				written !== undefined &&
				written >= running.startedAt
			) {
				running.cached = true;
				this.ports.changed?.();
			}
			if (agentAtTurn(agent.workStatus)) {
				running.worked = true;
				delete running.idle;
				this.#readActivity(running);
				continue;
			}
			// Idle alone is not a turn's end: its message may not have started one yet,
			// nor DevHub's words to a turn it stopped (`LeaderWaits`).
			if (
				betweenTurns(agent) &&
				(running.idle === undefined ||
					now - running.idle.readAt >= FORK_TURN_EVERY_MS)
			)
				this.#finish(running);
		}
		this.pump();
	}

	#readActivity(running: Running): void {
		const read = this.ports.activity;
		const id = running.id;
		if (read === undefined || id === undefined) return;
		const now = this.#now();
		if (
			running.activityAt !== undefined &&
			now - running.activityAt < ACTIVITY_EVERY_MS
		)
			return;
		running.activityAt = now;
		read(id).then(
			(activity) => {
				if (activity === running.activity) return;
				running.activity = activity;
				this.ports.changed?.();
			},
			() => undefined,
		);
	}

	/** Closed once its turn is over — or now, `force`d (`endStalled`). */
	#finish(running: Running, force = false): void {
		const id = running.id!;
		running.reading = true;
		this.ports.finished(id).then(
			(turn) => {
				if (!this.#carried(running)) return;
				// Told its words did not reach the master: its conversation
				// still ends on the turn before the note until the note is in it.
				const before =
					turn.asked !== undefined && turn.asked === notedWords(running)?.noted;
				if ((!turn.over || before) && !force) {
					running.reading = false;
					const now = this.#now();
					running.idle ??= { since: now, readAt: now };
					running.idle.readAt = now;
					if (now - running.idle.since >= FORK_TURN_WAIT_MS)
						this.#fail(
							running,
							{
								message: `idle for ${limitLength(FORK_TURN_WAIT_MS, "en")} with nothing queued, and no turn on its delivery ended in its conversation`,
								shown: `${limitLength(FORK_TURN_WAIT_MS)}たっても、渡した内容についてのターンが会話に見つかりませんでした`,
							},
							false,
						);
					return;
				}
				if (!force && this.#readWords(running, turn)) return;
				this.#close(running, turn);
			},
			(failure: unknown) => {
				if (!this.#carried(running)) return;
				this.#fail(
					running,
					reasonIn(
						reasonOf(failure),
						(why) => `its summary could not be read: ${why}`,
						(why) => `まとめを読めませんでした: ${why}`,
					),
					false,
				);
			},
		);
	}

	/**
	 * Once per turn, a gate check's never. True while the reading runs; its fork
	 * is then told, or closed.
	 */
	#readWords(running: Running, turn: ForkTurn): boolean {
		const read = this.ports.readWords;
		const text = turn.text?.trim() ?? "";
		if (
			read === undefined ||
			running.words !== undefined ||
			running.purpose !== undefined ||
			text === ""
		)
			return false;
		running.words = { first: turn.text };
		const id = running.id!;
		const closeNow = (): void => {
			if (this.#carried(running)) this.#close(running, turn);
		};
		const who = forkNamed(running);
		// About one task: its trouble names it.
		const taskIds = tasksOf(running.subjects);
		const unread = (failure: WordsUnread): void => {
			this.ports.log?.(wordsUncheckedLine(who, failure, text));
			this.ports.unread?.(
				{
					failure,
					who: `リーダーのフォーク ${running.key} (${running.label})`,
					text,
				},
				taskIds.length === 1 ? taskIds[0] : undefined,
			);
		};
		read(text).then(
			(verdict) => {
				if (!this.#carried(running) || this.#disposed) return;
				if (verdict === "record") {
					closeNow();
					return;
				}
				running.words = {
					first: turn.text,
					...(turn.asked === undefined ? {} : { noted: turn.asked }),
				};
				running.worked = false;
				running.reading = false;
				delete running.idle;
				this.ports.log?.(wordsToldLine(who, text));
				const kept = running.words;
				void Promise.resolve(
					this.ports.deliver(id, { text: wordsNote(text) }),
				).then(({ kind }) => {
					if (kind !== "failed") return;
					kept.lost = true;
					unread(NOTE_NOT_TAKEN);
				});
				this.ports.changed?.();
			},
			(failure: unknown) => {
				if (!this.#disposed) unread(wordsUnreadOf(failure));
				closeNow();
			},
		);
		return true;
	}

	#close(running: Running, turn: ForkTurn): void {
		const id = running.id!;
		// Told its words did not reach the master: the first words and the
		// reply to the note are both its turn's.
		const first = notedWords(running)?.first;
		const text =
			first === undefined
				? turn.text
				: [first, `(システムの指摘への返事) ${turn.text ?? ""}`].join("\n");
		this.ports.over?.(running.delivery.events, "done", {
			agentId: id,
			...(turn.over ? { said: text ?? "" } : {}),
			// Its account is kept whether or not its turn ended (forced):
			// its conversation closes here either way.
			...(turn.did === undefined ? {} : { did: turn.did }),
		});
		this.#drop(running);
		this.ports.close(id);
		const line = summaryLine(running.subject, text);
		this.ports.log?.(`[devhub] orchestrator fork ${id} done: ${line}`);
		this.#remember({
			...running,
			endedAt: this.#now(),
			outcome: { kind: "done", summary: line },
		});
		this.pump();
		this.ports.changed?.();
	}

	/**
	 * A fork that did not get to summarise. The first time, its delivery goes to
	 * another fork at once: carried by the router it would queue behind the
	 * router's own talk and hold its subject meanwhile. That one failing too: one
	 * that never started, the router has the delivery at once; one that ran is
	 * held for the person, and goes there by itself after `FAILED_HOLD_MS`, so
	 * nothing waits on them.
	 */
	#fail(running: Running, reason: Reason, now: boolean): void {
		this.#drop(running);
		// Quitting ends every fork's start and turn (its agent's engine
		// fails what it holds): nothing failed, nothing to route or hold.
		if (this.#disposed) return;
		this.ports.log?.(
			`[devhub] ${forkNamed(running)} did not finish: ${reason.message}${running.again === true ? "" : ": another fork takes it"}`,
		);
		if (running.again !== true) {
			if (running.id !== undefined) this.ports.close(running.id);
			this.#putBack(running, { again: true });
			this.pump();
			this.ports.changed?.();
			return;
		}
		const ended: Ended = {
			...running,
			endedAt: this.#now(),
			outcome: { kind: "failed", reason, routed: false, hold: undefined },
		};
		this.#remember(ended);
		this.ports.failed?.({
			label: running.label,
			reason,
			events: running.delivery.events,
			...(running.id === undefined ? {} : { agentId: running.id }),
			started: running.id !== undefined,
			routedAt: this.#now() + (now ? 0 : FAILED_HOLD_MS),
		});
		if (now) this.#route(ended);
		else if (ended.outcome.kind === "failed")
			ended.outcome.hold = this.ports.after?.(FAILED_HOLD_MS, () => {
				this.#route(ended);
			});
		this.pump();
		this.ports.changed?.();
	}

	/** False: no such fork, or it went already. */
	routeFailed(key: string): boolean {
		const ended = this.#ended.find((one) => one.key === key);
		if (ended === undefined || ended.outcome.kind !== "failed") return false;
		if (ended.outcome.routed) return false;
		this.#route(ended);
		return true;
	}

	/** About task `id`, or everything. */
	routeHeld(id?: TaskId): void {
		for (const ended of [...this.#ended])
			if (id === undefined || eventTasks(ended.delivery.events).includes(id))
				this.#route(ended);
	}

	#route(ended: Ended): void {
		if (!isHeld(ended)) return;
		const { outcome } = ended;

		outcome.hold?.();
		outcome.hold = undefined;
		// Gone stale while it was held: consumed while still held, then routed
		// nowhere.
		const stale =
			this.ports.stale?.(ended.delivery.events, Number.POSITIVE_INFINITY) ===
			true;
		if (stale) this.ports.over?.(ended.delivery.events, "stale");
		outcome.routed = true;
		if (stale) {
			this.ports.log?.(
				`[devhub] fork ${ended.key} (${ended.label}) held: no longer needs attention, not sent to the orchestrator`,
			);
			this.ports.changed?.();
			return;
		}
		this.ports.log?.(
			`[devhub] the orchestrator itself is sent what fork ${ended.key} (${ended.label}) did not finish`,
		);
		this.#startRouter({
			...taken(ended),
			// Its own leader may have been restarted since.
			orchestratorId: this.ports.router?.() ?? ended.orchestratorId,
			carrier: "router",
		});
	}

	#remember(ended: Ended): void {
		this.#ended.push(ended);
		// The oldest go first; one failed and still held stays until it went.
		while (this.#ended.length > RECENT_FORKS) {
			const at = this.#ended.findIndex(
				(one) => one.outcome.kind === "done" || one.outcome.routed,
			);
			if (at < 0) break;
			this.#ended.splice(at, 1);
		}
	}

	/** Their turn not yet read. */
	leaderTurnIds(): readonly AgentId[] {
		return this.#running.flatMap((one) => agentAtWorkOn(one) ?? []);
	}

	/**
	 * DevHub ends a leader turn whose background work it could not stop, as if its
	 * turn had ended. Whether one was running.
	 */
	endStalled(agentId: AgentId): boolean {
		const running = this.#running.find((one) => one.id === agentId);
		if (running === undefined || running.reading) return false;
		this.ports.log?.(
			`[devhub] ${forkNamed(running)} has background work DevHub could not stop: its pass is ended`,
		);
		this.#finish(running, true);
		return true;
	}

	/**
	 * The reviewer's `orchestrator forks stop`: what it did stands until reverted.
	 * Whether one was running.
	 */
	stop(key: string): boolean {
		const running = this.#running.find((one) => one.key === key);
		if (running === undefined) return false;
		this.ports.over?.(running.delivery.events, "dropped");
		this.#drop(running);
		if (running.id !== undefined) this.ports.close(running.id);
		this.#remember({
			...running,
			endedAt: this.#now(),
			outcome: {
				kind: "failed",
				reason: {
					message: "stopped by the reviewer",
					shown: "レビュー担当が止めました",
				},
				routed: true,
				hold: undefined,
				dropped: true,
			},
		});
		this.ports.log?.(
			`[devhub] orchestrator fork ${key} stopped by the reviewer`,
		);
		this.pump();
		this.ports.changed?.();
		return true;
	}

	/**
	 * Whether the pool carries `running` still. What was asked for it (its start,
	 * its turn's reading, its last words') answers later: by then it may be
	 * stopped or back in the queue, and the answer is nobody's.
	 */
	#carried(running: Running): boolean {
		return this.#running.includes(running);
	}

	#drop(running: Running): void {
		const at = this.#running.indexOf(running);
		if (at >= 0) this.#running.splice(at, 1);
	}

	/**
	 * The orchestrator went (released, or another assigned): what waits, and what
	 * a failed fork holds for it, goes nowhere. Nothing it carried is consumed, so
	 * the store keeps it due and the next orchestrator is told it as it stands
	 * then. Running forks finish on their own. `keep`: a clean restart, whose new
	 * orchestrator takes what waits (`retarget`).
	 */
	release(options: { readonly keep?: boolean } = {}): void {
		if (options.keep === true) return;
		const held = this.#ended.filter(isHeld);
		for (const one of held) {
			if (one.outcome.kind === "failed") one.outcome.hold?.();
			this.#ended.splice(this.#ended.indexOf(one), 1);
		}
		const gone = [...this.#queue.splice(0), ...held];
		for (const one of gone)
			this.ports.log?.(
				`[devhub] orchestrator delivery ${one.key} (${one.label}) let go with its orchestrator: what it carried stays due`,
			);
		if (gone.length > 0) {
			this.ports.letGo?.(gone.flatMap((one) => one.delivery.events));
			this.ports.changed?.();
		}
	}

	dispose(): void {
		this.#disposed = true;
		this.release();
		for (const one of this.#ended)
			if (one.outcome.kind === "failed") one.outcome.hold?.();
	}
}

function baseView(
	one: Waiting,
): Pick<Fork, "key" | "label" | "taskIds" | "queuedAt" | "person" | "model"> {
	return {
		key: one.key,
		label: one.label,
		taskIds: tasksOf(one.subjects),
		queuedAt: one.queuedAt,
		...(one.person ? { person: true } : {}),
		...(one.purpose === undefined ? {} : { model: one.purpose }),
	};
}

function runningView(one: Running): StartingFork | WorkingFork {
	const agentId = one.carrier === "router" ? one.orchestratorId : one.id;
	const view = { ...baseView(one), startedAt: one.startedAt };
	return agentId === undefined
		? { ...view, kind: "starting" }
		: {
				...view,
				kind: "working",
				agentId,
				...(one.activity === undefined ? {} : { activity: one.activity }),
			};
}

type Failed = Ended & {
	readonly outcome: Extract<Ended["outcome"], { readonly kind: "failed" }>;
};

/** Undefined: it has not started, or its summary is being read. */
function agentAtWorkOn(
	one: Pick<Running, "id" | "reading">,
): AgentId | undefined {
	return one.reading ? undefined : one.id;
}

/** Whether a turn that ended failed and has not gone to the router. */
function isHeld(one: Ended): one is Failed {
	return one.outcome.kind === "failed" && !one.outcome.routed;
}

function heldView(one: Failed): FailedFork {
	return {
		...baseView(one),
		// A fork that broke may still have its row: its transcript says why.
		...(one.id === undefined ? {} : { agentId: one.id }),
		kind: "failed",
		startedAt: one.startedAt,
		endedAt: one.endedAt,
		failure: one.outcome.reason,
	};
}

/** Undefined too where something lost the note since. */
function notedWords({ words }: Running): Running["words"] {
	return words?.noted === undefined || words.lost === true ? undefined : words;
}
