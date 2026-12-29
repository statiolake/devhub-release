/** DevHub's tmux runtime, for tests: `given` in place of what the test is about. */

import { socketName, type SocketName } from "./ports.js";
import {
	AGENT_ID_OPTION,
	CONTEXT_OPTION,
	OWNER_OPTION,
	ROOT_OPTION,
	WORKSPACE_ID_OPTION,
} from "./tmuxSessions.js";
import {
	TmuxTerminalRuntime,
	type TmuxTerminalRuntimeOptions,
} from "./tmux.js";

/** The owner id a test's DevHub writes, and a second Mac's on the same host. */
export const OWNER = "0123456789abcdef0123456789abcdef";
export const OTHER_OWNER = "fedcba9876543210fedcba9876543210";

/**
 * The runtime on the server at `at.socket`, by the tmux at `at.tmux`. What it
 * writes stays under `at.home`, never in the OS's temporary directory.
 */
export function aTmuxRuntime(
	at: {
		readonly home: string;
		readonly socket: SocketName | string;
		readonly tmux: string;
	},
	given: Partial<TmuxTerminalRuntimeOptions> = {},
): TmuxTerminalRuntime {
	return new TmuxTerminalRuntime({
		owner: OWNER,
		historyLines: () => 2000,
		named: () => ({ workspaces: new Set(), agents: new Set() }),
		context: { home: at.home, environment: { ...process.env } },
		tmux: { kind: "resolved", path: at.tmux, environment: {} },
		shell: () => "",
		tmuxArgs: [],
		effectiveSocketName: socketName(at.socket),
		timeoutMs: 10_000,
		scratchDirectory: at.home,
		...given,
	});
}

/** What a session of DevHub's says it is, on its server (`tmuxSessions.ts`). */
export interface SessionMarks {
	readonly context: string;
	readonly workspaceId: string;
	readonly root: string;
	/** Absent: a build from before it was written. */
	readonly agentId?: string;
	/** Absent: a build from before owners. */
	readonly owner?: string | undefined;
}

/** The tmux command that marks `session` so. */
export const marking = (session: string, marks: SessionMarks): string[] =>
	(
		[
			[CONTEXT_OPTION, marks.context],
			[WORKSPACE_ID_OPTION, marks.workspaceId],
			[ROOT_OPTION, marks.root],
			[AGENT_ID_OPTION, marks.agentId],
			[OWNER_OPTION, marks.owner],
		] as const
	)
		.flatMap(([option, value]) =>
			value === undefined
				? []
				: [";", "set-option", "-t", `=${session}:`, option, value],
		)
		.slice(1);
