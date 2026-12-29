/**
 * Whether an event (`events.ts`) goes to the Orchestrator now, and the
 * delivery it goes as; what came of each is kept in a short log
 * (`orchestrator events`). The rules are at the head of `events.ts`.
 */

import type { OrchestratorConfig } from "../../model/configTables/orchestrator.js";
import { type AgentId } from "../../model/ids.js";
import { EVENT_LOG_SIZE } from "../../model/verbCards.js";
import type { OrchestratorMode } from "../../model/orchestratorModes.js";
import { eventAllowed } from "../../model/orchestratorEvents.js";
import { type OrchestratorEvent, isDevhubs, isPersonInput } from "./events.js";
import { eventLine, eventsMessage, personMessages } from "./eventWords.js";
import type { LeaderTurns } from "./leaderTurns.js";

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
	/** Why it was dropped-stale, or dropped (`off`: the timers are off; `no orchestrator`: none is assigned). */
	reason?: string;
}

export interface EventDelivery {
	/** The agent to tell, while one is assigned. */
	readonly orchestrator: () => AgentId | undefined;
	/** `[orchestrator]` as DevHub runs on it now. */
	readonly settings: () => Pick<
		OrchestratorConfig,
		"event_prompt" | "init_prompt" | "events" | "permissions"
	>;
	/**
	 * Hand one delivery — the message(s) for the orchestrator `agentId`, and
	 * the events they carry — to its turns (`forks.ts`): a fork of its
	 * session carries it, or the router itself.
	 */
	readonly forward: LeaderTurns["forward"];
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
		return eventLine(event);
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
		return this.#refused(event) === undefined;
	}

	/** What comes of `event` when it does not go now (`takes`); undefined: it goes. */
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
		// What the person did goes in every mode. The rest nothing holds while
		// off: a row of the ledger stays due and is said by the pass once the
		// mode turns on; a timer is off with the mode.
		if (!isPersonInput(event) && this.#modeOf(event) === "off")
			return { fate: "dropped", reason: "off" };
		return undefined;
	}

	/** `event` logged as `fate`: what came of it, decided before it is. */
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
		const orchestrator = this.delivery.orchestrator();
		if (orchestrator === undefined)
			this.delivery.log(
				`[devhub] orchestrator event ${event.type} dropped: no orchestrator is assigned`,
			);
		const refused = this.#refused(event);
		const entry = this.#entry(event, refused ?? { fate: "delivered" });
		if (refused === undefined && orchestrator !== undefined)
			this.#send(orchestrator, entry);
		this.delivery.changed();
		return entry;
	}

	/**
	 * One event, now, as a delivery of its own, to the orchestrator's turns
	 * (`forward`: a fork knows nothing of the other lines, and the pool
	 * runs them at most `FORK_CAP` at once, one at a time per subject; the
	 * router carrying it, still as its own message): what the person said or
	 * did as messages of their own, anything else as its line.
	 */
	#send(agentId: AgentId, { event }: EventLogEntry): void {
		const texts = isPersonInput(event)
			? personMessages(event)
			: [eventsMessage([event], this.delivery.settings())];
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
		this.#send(orchestrator, this.#entry(event, { fate: "delivered" }));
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
