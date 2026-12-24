/** How Cursor is started for a GUI Agent. */

import type { AgentSessionCommand } from "../../../terminal/ports.js";

/**
 * `cursor-agent [root options] acp`: the profile's arguments are the root
 * command's (`-e`), so they come before `acp`. A key is not one of them: it is
 * `CURSOR_API_KEY` from the profile's `secret_env`, read by the launch script,
 * never an argument. A restart starts a new session: DevHub resumes none of
 * Cursor's.
 */
export function cursorAcpCommand(
	cli: AgentSessionCommand,
): AgentSessionCommand {
	return { ...cli, args: [...cli.args, "acp"] };
}
