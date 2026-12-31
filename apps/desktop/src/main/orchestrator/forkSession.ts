import { CLAUDE_FLAGS } from "../../model/cliDefaults.js";
import type { SessionId } from "../../model/ids.js";
import { forkArgs } from "../agent/conversation/claude/sessionArgs.js";

/**
 * A fork continues the router's `session` as a new one, with `--effort` when
 * the router's own launch has one.
 */
export function deliveryArgs(
	sessionId: SessionId,
	effort: string | undefined,
): readonly string[] {
	return [
		...(effort === undefined ? [] : [CLAUDE_FLAGS.effort, effort]),
		...forkArgs(sessionId),
	];
}
