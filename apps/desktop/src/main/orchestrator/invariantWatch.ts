/**
 * The invariant (`invariant.ts`) as last read: how each Agent and subject
 * stood then, for who asks between two readings, and the events of the
 * subjects that need the leader.
 */

import { type AgentId } from "../../model/ids.js";
import type { StateEvent } from "./events.js";
import type { AgentInTasks, InvariantReading } from "./invariant.js";

export interface InvariantWatchPorts {
	readonly now: () => number;
	/** Since when `state` has held (its rows of the ledger); undefined: from now. */
	readonly since?: (state: StateEvent) => number | undefined;
}

/** Before the first reading. */
const UNREAD: InvariantReading = {
	needsAction: [],
	agents: new Map(),
	items: new Map(),
	leader: new Map(),
	observations: new Map(),
	known: false,
};

/**
 * The invariant's last reading, for the board and `status`. What is said
 * of it, and when, is the ledger's (`LeaderLines.sayStates`).
 */
export class InvariantWatch {
	#reading: InvariantReading = UNREAD;

	constructor(private readonly ports: InvariantWatchPorts) {}

	get reading(): InvariantReading {
		return this.#reading;
	}

	/** Whether it has been read at all: before that nothing is known to need action, or not to. */
	get read(): boolean {
		return this.#reading !== UNREAD;
	}

	observe(reading: InvariantReading): void {
		this.#reading = reading;
	}

	/** Agent `agentId`, as of the last reading. */
	agent(agentId: AgentId): AgentInTasks | undefined {
		return this.#reading.agents.get(agentId);
	}

	/** Since when `state` has needed action. */
	sinceOf(state: StateEvent): number {
		return state.since ?? this.ports.since?.(state) ?? this.ports.now();
	}
}
