/**
 * What the app keeps from one `devhub --tell` to the next.
 */

import type { RequestId } from "../../../model/conversation.js";
import { type AgentId } from "../../../model/ids.js";
import type { EscalationId } from "../../../model/orchestrationIds.js";

/** What one caller has read of one Agent: the acknowledgement `wait --any` reads. */
export interface TellSeen {
	/** The last entry `agent read` showed it. */
	readonly cursor: string | undefined;
	/** The open requests it has been shown (`agent read`, `agent requests`). */
	readonly requests: ReadonlySet<RequestId>;
	/** The failure it was shown, as `failureKey` words it. */
	readonly failure: string | undefined;
}

/**
 * What the app keeps between two `--tell` calls; one per app, in memory.
 *
 * - **What each caller has read of each Agent** (`TellSeen`). An orchestrator
 *   loops `wait --any` → `read --since` → `answer`/`send` → `wait --any`, and
 *   something can happen between any two of those calls. So `wait --any` does
 *   not report a change of state, which could come and go between two waits;
 *   it reports what the caller has *not read yet* — output after the last
 *   entry its `agent read` showed it, a request it has not been shown, a
 *   failure it has not been shown — and that stays reported until it is read.
 *   Reading is the one acknowledgement. A caller is its Agent, or the
 *   terminal it runs in.
 * - **Since when each Agent has been in its status**, and when its status or
 *   its activity last changed, as DevHub saw it: the app observes every
 *   snapshot (`observe`), so these are the app's clock, not the CLI's.
 */
export class TellMemory {
	readonly #seen = new Map<string, Map<AgentId, TellSeen>>();
	readonly #times = new Map<
		AgentId,
		{
			status: string;
			since: number;
			activity: string | undefined;
			activityAt: number;
		}
	>();

	observe(
		agents: readonly {
			readonly id: AgentId;
			readonly status: string;
			readonly activity: string | undefined;
		}[],
		now: number,
	): void {
		const live = new Set<AgentId>();
		for (const agent of agents) {
			live.add(agent.id);
			const known = this.#times.get(agent.id);
			if (known === undefined) {
				this.#times.set(agent.id, {
					status: agent.status,
					since: now,
					activity: agent.activity,
					activityAt: now,
				});
				continue;
			}
			if (known.status !== agent.status) {
				known.status = agent.status;
				known.since = now;
				known.activityAt = now;
			}
			if (known.activity !== agent.activity) {
				known.activity = agent.activity;
				known.activityAt = now;
			}
		}
		for (const id of [...this.#times.keys()])
			if (!live.has(id)) this.#times.delete(id);
		for (const seen of this.#seen.values())
			for (const id of [...seen.keys()]) if (!live.has(id)) seen.delete(id);
	}

	/** Since when `agentId` has been in its status, and its last change. */
	times(
		agentId: AgentId,
	): { readonly since: number; readonly activityAt: number } | undefined {
		return this.#times.get(agentId);
	}

	readonly #answers = new Map<string, Set<EscalationId>>();

	/** Whether the caller has been shown escalation `id`'s answer. */
	answerSeen(caller: string, id: EscalationId): boolean {
		return this.#answers.get(caller)?.has(id) === true;
	}

	/** The caller has been shown escalation `id` (its answer, if it had one). */
	markAnswerSeen(caller: string, id: EscalationId): void {
		const ids = this.#answers.get(caller) ?? new Set<EscalationId>();
		this.#answers.set(caller, ids);
		ids.add(id);
	}

	seen(caller: string, agentId: AgentId): TellSeen | undefined {
		return this.#seen.get(caller)?.get(agentId);
	}

	/** `caller` has been shown this of `agentId`; what is left out stays as it was. */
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
