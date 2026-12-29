/**
 * What waits for an Agent waits here: an Agent moves when what its
 * conversation reads as changes (`ConversationFacts`), when its status does,
 * and when it is gone. Whoever waits looks, and looks again once one of its
 * Agents has moved since; nothing is read by the clock.
 */

import type { AgentId } from "../../model/ids.js";
import type { Agent } from "../../model/agent.js";

/** As a waiter is handed it. */
export interface AgentMovesPort {
	/** Now: taken before looking, so a move during the look is not missed. */
	mark(): number;
	/** Settles once one of `agentIds` has moved since `mark`, or `ms` from now. */
	after(mark: number, agentIds: readonly AgentId[], ms: number): Promise<void>;
}

export class AgentMoves implements AgentMovesPort {
	#count = 0;
	/** The count at each Agent's last move. */
	readonly #last = new Map<AgentId, number>();
	#statuses: ReadonlyMap<AgentId, string> = new Map();
	readonly #waiting = new Set<() => void>();

	/** What `agentId`'s conversation reads as changed. */
	moved(agentId: AgentId): void {
		this.#count += 1;
		this.#last.set(agentId, this.#count);
		for (const look of [...this.#waiting]) look();
	}

	/** Every Agent there is, as it is now: one whose status changed has moved, and so has one that is gone. */
	observe(agents: readonly Pick<Agent, "id" | "status">[]): void {
		const before = this.#statuses;
		const now = new Map(agents.map((agent) => [agent.id, agent.status]));
		this.#statuses = now;
		for (const id of new Set([...before.keys(), ...now.keys()]))
			if (before.get(id) !== now.get(id)) this.moved(id);
	}

	mark(): number {
		return this.#count;
	}

	after(mark: number, agentIds: readonly AgentId[], ms: number): Promise<void> {
		return new Promise((resolve) => {
			const settle = (): void => {
				clearTimeout(timer);
				this.#waiting.delete(look);
				resolve();
			};
			const look = (): void => {
				if (agentIds.some((id) => (this.#last.get(id) ?? 0) > mark)) settle();
			};
			const timer = setTimeout(settle, ms);
			this.#waiting.add(look);
			look();
		});
	}
}
