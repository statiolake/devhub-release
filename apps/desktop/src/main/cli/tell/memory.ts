import type { AgentRoundReading } from "../../../model/agentReading.js";
import type { Agent } from "../../../model/agent.js";
import type { EntryId, RequestId } from "../../../model/conversation.js";
import { type AgentId } from "../../../model/ids.js";

/** What one caller has read of one Agent. */
export interface TellSeen {
	readonly cursor: EntryId | undefined;
	/** Those `agent read` or `agent requests` showed it. */
	readonly requests: ReadonlySet<RequestId>;
	readonly failure: string | undefined;
}

type ObservedAgent = Pick<Agent, "id" | "status"> &
	Pick<AgentRoundReading, "activity">;

interface StatusTimes {
	since: number;
	activityAt: number;
}

/**
 * What the app keeps between two `--tell` calls, in memory.
 *
 * An orchestrator loops `wait --any`, `read --since`, `answer` or `send`, `wait
 * --any`, and something can happen between any two of those calls. So `wait
 * --any` does not report a change of state, which could come and go between two
 * waits, but what the caller has not read yet, and goes on reporting it until
 * it is read: reading is the one acknowledgement.
 *
 * When an Agent's status or activity last changed is as DevHub saw it: the
 * app's clock, not the CLI's.
 */
export class TellMemory {
	readonly #seen = new Map<string, Map<AgentId, TellSeen>>();
	readonly #times = new Map<
		AgentId,
		StatusTimes & { last: Omit<ObservedAgent, "id"> }
	>();

	/** The Agents as the model has just left them, at `now`. */
	observe(agents: readonly ObservedAgent[], now: number): void {
		const live = new Set<AgentId>();
		for (const agent of agents) {
			live.add(agent.id);
			// Copied: an Agent handed over live goes on changing.
			const last = { status: agent.status, activity: agent.activity };
			const known = this.#times.get(agent.id);
			if (known === undefined) {
				this.#times.set(agent.id, {
					last,
					since: now,
					activityAt: now,
				});
				continue;
			}
			if (known.last.status !== last.status) {
				known.since = now;
				known.activityAt = now;
			}
			if (known.last.activity !== last.activity) known.activityAt = now;
			known.last = last;
		}
		for (const id of [...this.#times.keys()])
			if (!live.has(id)) this.#times.delete(id);
		for (const seen of this.#seen.values())
			for (const id of [...seen.keys()]) if (!live.has(id)) seen.delete(id);
	}

	times(agentId: AgentId): Readonly<StatusTimes> | undefined {
		return this.#times.get(agentId);
	}

	seen(caller: string, agentId: AgentId): TellSeen | undefined {
		return this.#seen.get(caller)?.get(agentId);
	}

	/** What is left out stays as it was. */
	mark(caller: string, agentId: AgentId, seen: Partial<TellSeen>): void {
		const byAgent = this.#seen.get(caller) ?? new Map<AgentId, TellSeen>();
		this.#seen.set(caller, byAgent);
		const before = byAgent.get(agentId);
		byAgent.set(agentId, {
			cursor: "cursor" in seen ? seen.cursor : before?.cursor,
			requests: seen.requests ?? before?.requests ?? new Set(),
			failure: "failure" in seen ? seen.failure : before?.failure,
		});
	}
}
