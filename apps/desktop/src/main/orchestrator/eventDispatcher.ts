/**
 * Whether an event (`events.ts`) goes to the Orchestrator now, and the delivery
 * it goes as; what came of each is kept in a short log (`orchestrator events`).
 */

import type { OrchestratorConfig } from "../../model/configTables/orchestrator.js";
import { type AgentId } from "../../model/ids.js";
import { EVENT_LOG_SIZE } from "../../model/verbCards.js";
import type { OrchestratorMode } from "../../model/orchestratorModes.js";
import { eventAllowed } from "../../model/orchestratorEvents.js";
import { type OrchestratorEvent, isDevhubs, isPersonInput } from "./events.js";
import { eventLine, eventsMessage, personMessages } from "./eventWords.js";
import type { LeaderTurns } from "./leaderTurns.js";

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
	settledAt?: number;
	/** `off`: the timers are off; `no orchestrator`: none is assigned. */
	reason?: string;
}

export interface EventDelivery {
	/** While one is assigned. */
	readonly orchestrator: () => AgentId | undefined;
	readonly settings: () => Pick<
		OrchestratorConfig,
		"event_prompt" | "init_prompt" | "events" | "permissions"
	>;
	readonly forward: LeaderTurns["forward"];
	readonly pinned: (event: OrchestratorEvent) => boolean;
	/** Read where it is kept: the dispatcher keeps no copy. */
	readonly mode: () => OrchestratorMode;
	readonly changed: () => void;
	readonly log: (line: string) => void;
	readonly now: () => number;
}

export class EventDispatcher {
	readonly #log: EventLogEntry[] = [];
	#seq = 0;

	constructor(private readonly delivery: EventDelivery) {}

	get #mode(): OrchestratorMode {
		return this.delivery.mode();
	}

	#now(): number {
		return this.delivery.now();
	}

	/** A pinned task's goes as in full whatever the mode is. */
	#modeOf(event: OrchestratorEvent): OrchestratorMode {
		return this.delivery.pinned(event) ? "full" : this.#mode;
	}

	/** Oldest first, whatever came of them. */
	recent(last: number): readonly EventLogEntry[] {
		return this.#log.slice(Math.max(0, this.#log.length - last));
	}

	line(event: OrchestratorEvent): string {
		return eventLine(event);
	}

	/**
	 * Whether a dispatch of `event` now would go. A rule of DevHub's that says a
	 * row of the ledger asks first, so a line it cannot say is not dispatched (and
	 * logged as dropped) again on every pass; the row stays due, and is said once
	 * it can be.
	 */
	takes(event: OrchestratorEvent): boolean {
		return this.#refused(event) === undefined;
	}

	/** Undefined: it goes. */
	#refused(
		event: OrchestratorEvent,
	): Pick<EventLogEntry, "fate" | "reason"> | undefined {
		if (this.delivery.orchestrator() === undefined)
			return { fate: "dropped", reason: "no orchestrator" };
		if (
			!isDevhubs(event) &&
			!eventAllowed(event.type, this.delivery.settings().events)
		)
			return { fate: "filtered" };
		// The rest nothing holds while off.
		if (!isPersonInput(event) && this.#modeOf(event) === "off")
			return { fate: "dropped", reason: "off" };
		return undefined;
	}

	#entry(
		event: OrchestratorEvent,
		came: Pick<EventLogEntry, "fate" | "reason">,
	): EventLogEntry {
		const at = this.#now();
		const entry: EventLogEntry = {
			seq: ++this.#seq,
			at,
			event,
			...came,
			settledAt: at,
		};
		this.#log.push(entry);
		if (this.#log.length > EVENT_LOG_SIZE)
			this.#log.splice(0, this.#log.length - EVENT_LOG_SIZE);
		return entry;
	}

	/** `event` sent now, or not at all: nothing here waits. */
	dispatch(event: OrchestratorEvent): EventLogEntry {
		const orchestratorId = this.delivery.orchestrator();
		if (orchestratorId === undefined)
			this.delivery.log(
				`[devhub] orchestrator event ${event.type} dropped: no orchestrator is assigned`,
			);
		const refused = this.#refused(event);
		const entry = this.#entry(event, refused ?? { fate: "delivered" });
		if (refused === undefined && orchestratorId !== undefined)
			this.#send(orchestratorId, entry);
		this.delivery.changed();
		return entry;
	}

	/**
	 * One event, a delivery of its own (a fork knows nothing of the other lines):
	 * what the person said or did as messages of their own, anything else as its
	 * line — never inside it, so it reads as the person's own input.
	 */
	#send(agentId: AgentId, { event }: EventLogEntry): void {
		const texts = isPersonInput(event)
			? personMessages(event)
			: [eventsMessage([event], this.delivery.settings())];
		this.delivery.forward(agentId, texts, [event]);
	}

	/**
	 * Nothing was held, so nothing is released: the pass the change runs says what
	 * is due.
	 */
	modeChanged(from: OrchestratorMode): void {
		if (from === this.#mode) return;
		this.delivery.changed();
	}

	/**
	 * A leader turn the loop asks for: sent now, whatever the mode and the
	 * `[orchestrator] events` patterns — the loop decided it, mode included.
	 * Whether it went: with no orchestrator running it did not, and the loop asks
	 * again on its next pass.
	 */
	turn(event: OrchestratorEvent): boolean {
		const orchestratorId = this.delivery.orchestrator();
		if (orchestratorId === undefined) return false;
		this.#send(orchestratorId, this.#entry(event, { fate: "delivered" }));
		this.delivery.changed();
		return true;
	}

	/**
	 * Lines a leader turn was to take, dropped (`ForkPool`) and logged so. One let
	 * go with its orchestrator is said again to the next.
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
