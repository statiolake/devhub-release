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
 * - **Reaped when nobody holds it** (statiolake/project-items#358). A
 *   session is held by the call that started it from its row's creation
 *   until that call closes it (`OwnSessionPorts.hold`/`close`). A row marked
 *   as DevHub's own that no call holds is closed: at startup (no call
 *   survives a restart, so every such row the state file brings back) and
 *   at each reaping pass after (`OWN_SESSION_REAP_MS`), so a close that
 *   failed — its row left "stop failed", 後片付けの処理が完了しませんでした —
 *   is tried again until it goes, never left open in silence
 *   (`ownSessionsToClose`). One rule for every role and every cause.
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

/** How often rows of DevHub's own that no call holds are closed again. */
export const OWN_SESSION_REAP_MS = 60_000;

/**
 * The rows that are DevHub's own and that no call holds (`held`: the ids of
 * the sessions whose calls are running): each to be closed. One whose stop
 * is under way is left to it. At startup nothing is held: every such row
 * the state brought back.
 */
export function ownSessionsToClose<
	T extends {
		readonly id: string;
		readonly meta?: Readonly<Record<string, string>> | undefined;
		readonly controlState: { readonly kind: string };
	},
>(agents: readonly T[], held: ReadonlySet<string>): readonly T[] {
	return agents.filter(
		(agent) =>
			isOwnSession(agent.meta) &&
			!held.has(String(agent.id)) &&
			agent.controlState.kind !== "stopping",
	);
}

/** How one of DevHub's own sessions is started and closed. */
export interface OwnSessionPorts {
	/** Make its row: its id. Nothing to close when this throws. */
	readonly create: () => Promise<string>;
	/**
	 * Its row is held by the call starting it, from now until it is closed
	 * (`close` lets go of it): no reaping pass closes it meanwhile.
	 */
	readonly hold: (id: string) => void;
	/** Mark it as DevHub's own, with its role (`OWN_SESSION_KEY`). */
	readonly mark: (id: string) => Promise<void>;
	/** Everything else it needs before it runs: its name, its first message. */
	readonly setup: (id: string) => Promise<void>;
	/**
	 * Close it: no call holds it any more, and its row goes. Reports its own
	 * failure; a row left behind is reaped (`ownSessionsToClose`).
	 */
	readonly close: (id: string) => void;
}

/**
 * Start one of DevHub's own sessions: its id once it is marked and set up.
 * A failure after its row exists closes it, then rejects with that failure.
 */
export async function startOwnSession(ports: OwnSessionPorts): Promise<string> {
	const id = await ports.create();
	ports.hold(id);
	try {
		await ports.mark(id);
		await ports.setup(id);
		return id;
	} catch (error) {
		ports.close(id);
		throw error;
	}
}
