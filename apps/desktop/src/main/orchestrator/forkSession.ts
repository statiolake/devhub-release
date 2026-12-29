/**
 * The arguments that fork a session of the Orchestrator's rather than resume
 * it, for each CLI, and how a launch's are told to be such.
 */

import { CLAUDE_FLAGS } from "../../model/cliDefaults.js";
import type { SessionId } from "../../model/ids.js";
import {
	forkArgs,
	forksClaudeSession,
} from "../agent/conversation/claude/sessionArgs.js";
import {
	codexForkArgs,
	forkedCodexThread,
} from "../agent/conversation/codex/sessionArgs.js";

/**
 * A fork's extra arguments: it continues the router's `session` as a new
 * one — Claude's `--resume <session> --fork-session`
 * (`forkArgs`), Codex's `fork <thread>` (`codexForkArgs`, `thread/fork` in
 * the handshake). `--effort` (Claude's) when the router's own launch has
 * one.
 */
export function deliveryArgs(
	session: SessionId,
	effort: string | undefined,
	kind: "claude" | "codex" = "claude",
): readonly string[] {
	if (kind === "codex") return codexForkArgs(session);
	return [
		...(effort === undefined ? [] : [CLAUDE_FLAGS.effort, effort]),
		...forkArgs(session),
	];
}

/** Whether `args` fork a session (and so never resume the original in place). */
export function forksSession(args: readonly string[]): boolean {
	return forkedCodexThread(args) !== undefined || forksClaudeSession(args);
}
