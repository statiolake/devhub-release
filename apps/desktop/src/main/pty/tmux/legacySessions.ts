/**
 * The names of the tmux sessions a build from before the PTY server made:
 * a Workspace's terminal (`ws-<digest>`), an Agent (`ag-<id>`), an Agent's
 * own terminal (`tm-<id>`) and the server's anchor (`scratch`). DevHub makes
 * none of them any more. They are read only to bring such a session's
 * programs into the PTY session (`terminal/olderSessions.ts`) and to sweep what is
 * left (`sessionSweep.ts`); this file goes once no server a previous build
 * started can still be running (`docs/terminal-mode.md`).
 */

import { sha256Hex } from "../../../model/sha256.js";
import { type AgentId, CANONICAL_UUID } from "../../../model/ids.js";

export const SCRATCH_SESSION = "scratch";

export function agentSessionName(agentId: AgentId): string {
	return `ag-${agentId}`;
}

const TERMINAL_SESSION = new RegExp(`^tm-(${CANONICAL_UUID})$`, "u");

export const terminalSessionName = (terminalId: string): string =>
	`tm-${terminalId}`;

export function terminalIdOfSession(name: string): string | undefined {
	return TERMINAL_SESSION.exec(name)?.[1];
}

export function workspaceDigest(root: string): string {
	return sha256Hex(root);
}

export function isWorkspaceSessionName(name: string, root: string): boolean {
	const digest = workspaceDigest(root);
	return (
		name === `ws-${digest.slice(0, 20)}` || name === `ws-${digest.slice(0, 32)}`
	);
}
