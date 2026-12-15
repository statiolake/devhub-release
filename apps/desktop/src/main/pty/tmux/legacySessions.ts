/**
 * The names of the tmux sessions a build from before the PTY server made:
 * a Workspace's terminal (`ws-<digest>`), an Agent (`ag-<id>`), an Agent's
 * own terminal (`tm-<id>`) and the server's anchor (`scratch`). DevHub makes
 * none of them any more. They are read only to bring such a session's
 * programs into the PTY session (`ptyAdoptSessions`) and to sweep what is
 * left (`sessionSweep.ts`); this file goes once no server a previous build
 * started can still be running (`docs/decisions/layout.md`, Step 3).
 */

import { createHash } from "node:crypto";

/** The server's anchor an older bootstrap made. */
export const SCRATCH_SESSION = "scratch";

/** An Agent's session from before the PTY session. */
export function agentSessionName(agentId: string): string {
	return `ag-${agentId}`;
}

/** An Agent's own terminal's session from before (`tm-<id>`). */
export const terminalSessionName = (terminalId: string): string =>
	`tm-${terminalId}`;

function isUuid(value: string): boolean {
	return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u.test(
		value,
	);
}

/** The terminal id a `tm-` session name carries, if it is one. */
export function terminalIdOfSession(name: string): string | undefined {
	if (!name.startsWith("tm-")) return undefined;
	const id = name.slice(3);
	return isUuid(id) ? id : undefined;
}

export function workspaceDigest(root: string): string {
	return createHash("sha256").update(root, "utf8").digest("hex");
}

/** Whether `name` is the `ws-` session a Workspace at `root` had. */
export function isWorkspaceSessionName(name: string, root: string): boolean {
	const digest = workspaceDigest(root);
	return (
		name === `ws-${digest.slice(0, 20)}` || name === `ws-${digest.slice(0, 32)}`
	);
}
