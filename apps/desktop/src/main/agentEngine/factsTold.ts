/**
 * Conversations' facts, told as they change: a conversation is looked at once
 * the turn of the loop its events came in is over.
 *
 * `main/pageStates.ts` tells pages their states by the same principle; it is
 * bound to Electron's pages, which this process has none of, and this has to
 * tell at once too (`tell`).
 */

import type { AgentId } from "../../model/ids.js";
import type { ConversationFacts } from "../agent/conversation/reading.js";

export interface FactsToldPorts {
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

	look(agentId: AgentId): void {
		this.#due.add(agentId);
		if (this.#due.size > 1) return;
		(this.#ports.defer ?? setImmediate)(() => {
			const due = [...this.#due];
			this.#due.clear();
			for (const id of due) this.tell(id);
		});
	}

	/** Now, not after this turn: before something main reads them with. */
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
