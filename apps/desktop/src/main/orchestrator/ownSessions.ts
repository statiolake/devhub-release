/**
 * The one lifecycle of DevHub's own sessions (docs/orchestrator.md;
 * `model/ownSessions.ts`): each lives exactly as long as the call that started
 * it, so none is left open.
 */

import type { OwnSessions } from "../shell/ownSessions.js";
import type { AskedAgent } from "../shell/askedAgent.js";
import type { Agent } from "../../model/agent.js";
import { type Close, isClosing } from "../../model/close.js";
import { isOwnSession } from "../../model/ownSessions.js";
import { type AgentId } from "../../model/ids.js";
import type { UserIntent } from "../../model/intents.js";
import type { AgentAdapter, InjectionRequest } from "../shell/adapters.js";

export const OWN_SESSION_REAP_MS = 60_000;

/** `held`: the ids of the sessions whose calls are running. */
export function ownSessionsToClose<
	T extends Pick<Agent, "id" | "meta"> & {
		readonly close: Pick<Close, "kind">;
	},
>(agents: readonly T[], held: ReadonlySet<AgentId>): readonly T[] {
	return agents.filter(
		(agent) =>
			isOwnSession(agent.meta) && !held.has(agent.id) && !isClosing(agent),
	);
}

export interface OwnSessionPorts {
	/**
	 * Nothing to close when this throws; a launch that fails afterwards
	 * (`started`) closes it.
	 */
	readonly create: () => Promise<AskedAgent>;
	readonly ownSessions: Pick<OwnSessions, "hold" | "close">;
	readonly dispatch: (intent: UserIntent) => Promise<unknown>;
	readonly queueInjection: AgentAdapter["queueInjection"];
}

/** The first message may name it. */
interface OwnSessionBegins {
	readonly name: string;
	readonly first: (id: AgentId) => Omit<InjectionRequest, "agentId">;
}

/** Its id once it is set up and running. */
export async function startOwnSession(
	ports: OwnSessionPorts,
	{ name, first }: OwnSessionBegins,
): Promise<AgentId> {
	const { id, started } = await ports.create();
	ports.ownSessions.hold(id);
	try {
		await ports.dispatch({ kind: "rename_agent", agentId: id, name });
		ports.queueInjection({ ...first(id), agentId: id });
		await started;
		return id;
	} catch (error) {
		ports.ownSessions.close(id);
		throw error;
	}
}
