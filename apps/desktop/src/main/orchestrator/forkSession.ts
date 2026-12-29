/**
 * The arguments that fork the Orchestrator's session rather than resume it.
 */

import { CLAUDE_FLAGS } from "../../model/cliDefaults.js";
import type { SessionId } from "../../model/ids.js";
import { forkArgs } from "../agent/conversation/claude/sessionArgs.js";

/**
 * A fork's extra arguments: it continues the router's `session` as a new
 * one (`forkArgs`; only Claude's can be forked,
 * `OrchestratorForks.forService`), with `--effort` when the router's own
 * launch has one.
 */
export function deliveryArgs(
	session: SessionId,
	effort: string | undefined,
): readonly string[] {
	return [
		...(effort === undefined ? [] : [CLAUDE_FLAGS.effort, effort]),
		...forkArgs(session),
	];
}
