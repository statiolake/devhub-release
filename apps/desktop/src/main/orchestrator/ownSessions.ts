/**
 * DevHub's own sessions: the GUI Agents DevHub starts for itself, not for a
 * person or a leader — a `quick_text` step or the screener (`quickAsk.ts`),
 * a gate check, a delivery's fork of the orchestrator (`forks.ts`). Each
 * lives exactly as long as the call that started it, and this is the one
 * lifecycle all of them go through, so none is left open
 * (statiolake/project-items#311):
 *
 * - **Marked first.** Right after its row exists, before anything else is
 *   asked of it, it carries `purpose=<role>` (`OWN_SESSION_KEY`): the one
 *   fact that says it is DevHub's own, read back after a restart.
 * - **Closed on every exit.** A failure after the row exists (the mark,
 *   the rename, the first message) closes it before the start rejects
 *   (`startOwnSession`); the call that got its id closes it when it ends,
 *   answered, failed or timed out (`quickAsk`'s `finally`, `forks.ts`'s
 *   close).
 * - **Swept at startup.** No call survives DevHub's restart, so every row
 *   the state file brings back marked as DevHub's own is an orphan, and is
 *   closed once the agents are wired (`orphanedOwnSessions`).
 */

/** The meta key that marks a session as DevHub's own, with its role. */
export const OWN_SESSION_KEY = "purpose";

/** What DevHub starts sessions of its own for. */
export const OWN_SESSION_ROLES = [
	"quick_text",
	"screener",
	"gate_checker",
	"delivery",
] as const;
export type OwnSessionRole = (typeof OWN_SESSION_ROLES)[number];

/** Whether an Agent's meta marks it as one of DevHub's own sessions. */
export function isOwnSession(
	meta: Readonly<Record<string, string>> | undefined,
): boolean {
	const role = meta?.[OWN_SESSION_KEY];
	return (
		role !== undefined &&
		(OWN_SESSION_ROLES as readonly string[]).includes(role)
	);
}

/** The rows a restart brought back that are DevHub's own: every one an orphan. */
export function orphanedOwnSessions<
	T extends { readonly meta?: Readonly<Record<string, string>> | undefined },
>(agents: readonly T[]): readonly T[] {
	return agents.filter((agent) => isOwnSession(agent.meta));
}

/** How one of DevHub's own sessions is started and closed. */
export interface OwnSessionPorts {
	/** Make its row: its id. Nothing to close when this throws. */
	readonly create: () => Promise<string>;
	/** Mark it as DevHub's own, with its role (`OWN_SESSION_KEY`). */
	readonly mark: (id: string) => Promise<void>;
	/** Everything else it needs before it runs: its name, its first message. */
	readonly setup: (id: string) => Promise<void>;
	/** Close it: its row goes. Reports its own failure. */
	readonly close: (id: string) => void;
}

/**
 * Start one of DevHub's own sessions: its id once it is marked and set up.
 * A failure after its row exists closes it, then rejects with that failure.
 */
export async function startOwnSession(ports: OwnSessionPorts): Promise<string> {
	const id = await ports.create();
	try {
		await ports.mark(id);
		await ports.setup(id);
		return id;
	} catch (error) {
		ports.close(id);
		throw error;
	}
}
