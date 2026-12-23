/**
 * Whether an event (`events.ts`) goes to the Orchestrator now, and the
 * delivery it goes as; what came of each is kept in a short log
 * (`orchestrator events`). The rules are at the head of `events.ts`.
 */

import { type AgentId } from "../../model/ids.js";
import { EVENT_LOG_SIZE } from "../../model/verbCards.js";
import type { OrchestratorMode } from "../../model/orchestratorModes.js";
import { eventAllowed } from "../../model/orchestratorEvents.js";
import { type OrchestratorEvent, isPersonInput } from "./events.js";
import { eventLine, eventsMessage, personDeliveries } from "./eventWords.js";

/** What came of an event, as `orchestrator events` lists it. */
export type EventFate =
	| "delivered"
	| "filtered"
	/** No longer needed attention when its turn would have run (`reason`). */
	| "dropped-stale"
	| "dropped";

export interface EventLogEntry {
	readonly seq: number;
	readonly at: number;
	readonly event: OrchestratorEvent;
	fate: EventFate;
	/** When it went out (delivered), or was dropped. */
	settledAt?: number;
	/** Why it was dropped-stale, or dropped (`off`: the timers are off). */
	reason?: string;
}

/**
 * Words taken into an agent (`deliver`): written into its conversation at
 * `written` (the receipt, `WriteReceipt`: its facts fold the words once
 * their `written` reaches it), or typed where nothing reads them back (a
 * terminal: no `written`).
 */
export interface TakenWords {
	readonly written?: number;
}

/**
 * A send to the router (`EventDelivery.deliver`): settled when its CLI took
 * the words (`TakenWords`) or never will: false, the agent ended first or they were
 * held back; `withdrawn`, somebody took them back while they waited — the
 * person, in the agent's conversation, is done with them: they are not said
 * again. Taken at once: no promise.
 */
export type RouterSend = TakenWords | Promise<TakenWords | "withdrawn" | false>;

export interface EventDelivery {
	/** The agent to tell, while one is assigned. */
	readonly orchestrator: () => AgentId | undefined;
	/** `[orchestrator]` as DevHub runs on it now. */
	readonly settings: () => {
		readonly event_prompt: string;
		readonly init_prompt?: string;
		readonly events: readonly string[];
		/** `[orchestrator] permissions`: the grant said in `devhub.init`. */
		readonly permissions?: readonly string[];
		/**
		 * `30m`, or `off` (absent: `off`): how long an action-required
		 * subject stands before its line is said again.
		 */
	};
	/**
	 * Hand one delivery — the message(s) for the orchestrator `agentId`, and
	 * the events they carry — to its turns (`forks.ts`): a fork of its
	 * session carries it, or the router itself.
	 */
	readonly forward: (
		agentId: AgentId,
		texts: readonly string[],
		events: readonly OrchestratorEvent[],
	) => void;
	/**
	 * Whether an event is about a pinned task (`Task.pinned`): it goes as in
	 * full whatever the mode (`modeOf`).
	 */
	readonly pinned: (event: OrchestratorEvent) => boolean;
	/**
	 * The mode, read where it is kept (`OrchestratorModeControl`): the
	 * dispatcher keeps no copy.
	 */
	readonly mode: () => OrchestratorMode;
	/** The mode, or what the log holds, changed. */
	readonly changed: () => void;
	readonly log: (line: string) => void;
	readonly now: () => number;
}

export class EventDispatcher {
	readonly #log: EventLogEntry[] = [];
	#seq = 0;

	constructor(private readonly delivery: EventDelivery) {}

	/** The mode as `OrchestratorModeControl` has it now. */
	get #mode(): OrchestratorMode {
		return this.delivery.mode();
	}

	#now(): number {
		return this.delivery.now();
	}

	/** Off: nothing goes but the person's acts and a pinned task's lines. */
	get paused(): boolean {
		return this.#mode === "off";
	}

	get mode(): OrchestratorMode {
		return this.#mode;
	}

	/**
	 * The mode `event` goes in: a pinned task's goes as in full whatever the
	 * mode is (`docs/orchestrator.md`, "Pinned tasks"); the rest in the mode.
	 */
	#modeOf(event: OrchestratorEvent): OrchestratorMode {
		return this.delivery.pinned(event) ? "full" : this.#mode;
	}

	/** The last `last` events, oldest first, whatever came of them. */
	recent(last: number): readonly EventLogEntry[] {
		return this.#log.slice(Math.max(0, this.#log.length - last));
	}

	/** What `{EVENT}` would hold for `event` now. */
	line(event: OrchestratorEvent): string {
		return eventLine(event, this.#now());
	}

	/**
	 * Whether a dispatch of `event` now would go: someone to tell it to,
	 * the person's `[orchestrator] events` patterns let it through, and the
	 * mode is not off for it (the person's acts go in every mode). Read
	 * only. A rule of DevHub's that says a row of the ledger asks first, so
	 * a line it cannot say is not dispatched (and logged as dropped) again
	 * on every pass; the row stays due, and is said once it can be.
	 */
	takes(event: OrchestratorEvent): boolean {
		return (
			this.delivery.orchestrator() !== undefined &&
			eventAllowed(event.type, this.delivery.settings().events) &&
			(isPersonInput(event) || this.#modeOf(event) !== "off")
		);
	}

	/** `event` logged as `fate`: what came of it, decided before it is. */
	#entry(event: OrchestratorEvent, fate: EventFate): EventLogEntry {
		const entry: EventLogEntry = {
			seq: ++this.#seq,
			at: this.#now(),
			event,
			fate,
		};
		this.#log.push(entry);
		if (this.#log.length > EVENT_LOG_SIZE)
			this.#log.splice(0, this.#log.length - EVENT_LOG_SIZE);
		return entry;
	}

	/** `event` sent now, or not at all: nothing here waits. */
	dispatch(event: OrchestratorEvent): EventLogEntry {
		const orchestrator = this.delivery.orchestrator();
		if (orchestrator === undefined) {
			this.delivery.log(
				`[devhub] orchestrator event ${event.type} dropped: no orchestrator is assigned`,
			);
			return this.#entry(event, "dropped");
		}
		if (!eventAllowed(event.type, this.delivery.settings().events))
			return this.#entry(event, "filtered");
		const entry = this.#entry(event, "delivered");
		// What the person did: at once, in every mode.
		if (isPersonInput(event)) {
			this.#sendPerson(orchestrator, entry);
			this.delivery.changed();
			return entry;
		}
		// Off: nothing goes later. A row of the ledger stays due and is said
		// by the pass once the mode turns on; a timer is off with the mode.
		if (this.#modeOf(event) === "off") {
			entry.fate = "dropped";
			entry.reason = "off";
			entry.settledAt = entry.at;
			this.delivery.changed();
			return entry;
		}
		this.#send(orchestrator, entry);
		this.delivery.changed();
		return entry;
	}

	/**
	 * One line, now, as a delivery of its own, to the orchestrator's turns
	 * (`forward`: a fork knows nothing of the other lines, and the pool
	 * runs them at most `FORK_CAP` at once, one at a time per subject; the
	 * router carrying it, still as its own message).
	 */
	#send(agentId: AgentId, entry: EventLogEntry): void {
		const event = entry.event;
		const text = eventsMessage([event], this.delivery.settings(), entry.at);
		entry.fate = "delivered";
		entry.settledAt = entry.at;
		this.delivery.forward(agentId, [text], [event]);
	}

	/** The person's words, now, as messages of their own. */
	#sendPerson(agentId: AgentId, entry: EventLogEntry): void {
		const event = entry.event;
		if (!isPersonInput(event)) return;
		const texts = personDeliveries(event).map((one) => one.text);
		entry.fate = "delivered";
		entry.settledAt = this.#now();
		this.delivery.forward(agentId, texts, [event]);
	}

	/**
	 * The mode moved (`OrchestratorModeControl`). Nothing was held, so
	 * nothing is released: the pass the change runs says what is due.
	 */
	modeChanged(from: OrchestratorMode): void {
		if (from === this.#mode) return;
		this.delivery.changed();
	}

	/**
	 * A leader turn the loop asks for (`OrchestratorService.#pass`: the
	 * person's answer, screening, the start ask): sent now as a delivery of
	 * its own, whatever the mode and the `[orchestrator] events` patterns —
	 * the loop decided it, mode included. Logged as any event. Whether it
	 * went: with no orchestrator running it did not, and the loop asks
	 * again on its next pass.
	 */
	turn(event: OrchestratorEvent): boolean {
		const orchestrator = this.delivery.orchestrator();
		if (orchestrator === undefined) return false;
		const entry = this.#entry(event, "delivered");
		if (isPersonInput(event)) this.#sendPerson(orchestrator, entry);
		else this.#send(orchestrator, entry);
		this.delivery.changed();
		return true;
	}

	/**
	 * Lines a leader turn was to take, dropped (`ForkPool`): by the person
	 * (取り消し, `orchestrator forks drop`: `dropped`, reason `person`),
	 * stale before it started (`dropped-stale`), or let go with their
	 * orchestrator (`dropped`, said again to the next). Logged so.
	 */
	dropped(
		events: readonly OrchestratorEvent[],
		why: "person" | "stale" | "released",
	): void {
		const now = this.#now();
		for (const entry of this.#log)
			if (events.includes(entry.event)) {
				entry.fate = why === "stale" ? "dropped-stale" : "dropped";
				entry.reason =
					why === "person"
						? "person"
						: why === "stale"
							? "no longer needs attention"
							: "its orchestrator went: said again to the next";
				entry.settledAt = now;
			}
		this.delivery.changed();
	}
}
