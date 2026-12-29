/**
 * DevHub's own sessions: the GUI Agents DevHub starts for itself, not for a
 * person or a leader — a `quick_text` step or the screener (`quickAsk.ts`),
 * a gate check, a delivery's fork of the orchestrator (`forks.ts`). Each
 * lives exactly as long as the call that started it, and this is the one
 * lifecycle all of them go through, so none is left open:
 *
 * - **Marked from the first.** It is made with `purpose=<role>` among its
 *   pairs (`model/ownSessions.ts`): the one fact that says it is DevHub's
 *   own, read back after a restart.
 * - **Closed on every exit.** A failure after the Agent exists (the rename,
 *   the first message) closes it before the start rejects
 *   (`startOwnSession`); the call that got its id closes it when it ends,
 *   answered, failed or timed out (`quickAsk`'s `finally`, `forks.ts`'s
 *   close).
 * - **Reaped when nobody holds it**. A
 *   session is held by the call that started it from its row's creation
 *   until that call closes it (`OwnSessions.hold`/`close`). A row marked
 *   as DevHub's own that no call holds is closed: at startup (no call
 *   survives a restart, so every such row the state file brings back) and
 *   at each reaping pass after (`OWN_SESSION_REAP_MS`), so a close that
 *   failed — its row left "stop failed", 後片付けの処理が完了しませんでした —
 *   is tried again until it goes, never left open in silence
 *   (`ownSessionsToClose`). One rule for every role and every cause.
 */

import type { OwnSessions } from "../shell/ownSessions.js";
import type { AskedAgent } from "../shell/askedAgent.js";
import type { Agent } from "../../model/agent.js";
import type { Close } from "../../model/close.js";
import { isOwnSession } from "../../model/ownSessions.js";
import { isClosing } from "../../model/close.js";
import { type AgentId } from "../../model/ids.js";
import type { UserIntent } from "../../model/intents.js";
import type { AgentAdapter, InjectionRequest } from "../shell/adapters.js";

/** How often rows of DevHub's own that no call holds are closed again. */
export const OWN_SESSION_REAP_MS = 60_000;

/**
 * The rows that are DevHub's own and that no call holds (`held`: the ids of
 * the sessions whose calls are running): each to be closed. One whose close
 * is running is left to it. At startup nothing is held: every such row
 * the state brought back.
 */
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

/** How one of DevHub's own sessions is started and closed. */
export interface OwnSessionPorts {
	/**
	 * Make the Agent, marked as DevHub's own (`ownSessionMeta`): its id, and
	 * its launch's end. Nothing to close when this throws; a launch that fails
	 * afterwards (`started`) closes it.
	 */
	readonly create: () => Promise<AskedAgent>;
	/** What holds its row while the call starting it runs, and closes it. */
	readonly ownSessions: Pick<OwnSessions, "hold" | "close">;
	readonly dispatch: (intent: UserIntent) => Promise<unknown>;
	readonly queueInjection: AgentAdapter["queueInjection"];
}

/** What it is called, and the first message, which may name it. */
interface OwnSessionBegins {
	readonly name: string;
	readonly first: (id: AgentId) => Omit<InjectionRequest, "agentId">;
}

/**
 * Start one of DevHub's own sessions: its id once it is set up and running.
 * A failure after the Agent exists closes it, then rejects with that failure.
 */
export async function startOwnSession(
	ports: OwnSessionPorts,
	{ name, first }: OwnSessionBegins,
): Promise<AgentId> {
	const { id, started } = await ports.create();
	ports.ownSessions.hold(id);
	try {
		await ports.dispatch({ type: "rename_agent", agentId: id, name });
		ports.queueInjection({ ...first(id), agentId: id });
		await started;
		return id;
	} catch (error) {
		ports.ownSessions.close(id);
		throw error;
	}
}
