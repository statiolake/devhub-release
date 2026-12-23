/**
 * Conversations' facts, told as they change: a conversation is looked at once
 * the turn of the loop its events came in is over, and told of only when what
 * it says is not what it said last. A streaming answer changes none of it.
 * A page's states are told by the same principle, in `main/pageStates.ts`,
 * which is bound to Electron's pages and their listeners. This runs in the
 * engine's process, which has none, and has to tell at once too (`tell`),
 * before main is asked something that reads the facts.
 */

import type { AgentId } from "../../model/ids.js";
import type { ConversationFacts } from "../agent/conversation/reading.js";

export interface FactsToldPorts {
	/** The conversation's facts now; none for one not open. */
	readonly facts: (agentId: AgentId) => ConversationFacts | undefined;
	readonly tell: (agentId: AgentId, facts: ConversationFacts) => void;
	/** After this turn of the loop (`setImmediate`); tests pass their own. */
	readonly defer?: ((run: () => void) => void) | undefined;
}

export class FactsTold {
	readonly #ports: FactsToldPorts;
	readonly #due = new Set<AgentId>();
	/** The facts last told of each, as JSON. */
	readonly #told = new Map<AgentId, string>();

	constructor(ports: FactsToldPorts) {
		this.#ports = ports;
	}

	/** Something happened in `agentId`'s conversation. */
	look(agentId: AgentId): void {
		this.#due.add(agentId);
		if (this.#due.size > 1) return;
		(this.#ports.defer ?? setImmediate)(() => {
			const due = [...this.#due];
			this.#due.clear();
			for (const id of due) this.tell(id);
		});
	}

	/** Tell `agentId`'s facts now, if they are others than the last told: before something main reads with them. */
	tell(agentId: AgentId): void {
		const facts = this.#ports.facts(agentId);
		if (facts === undefined) return;
		const json = JSON.stringify(facts);
		if (json === this.#told.get(agentId)) return;
		this.#told.set(agentId, json);
		this.#ports.tell(agentId, facts);
	}

	/** Its conversation is over: one opened again is told of whole. */
	forget(agentId: AgentId): void {
		this.#told.delete(agentId);
	}
}
