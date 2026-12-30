import type { AgentSessionCommand } from "../../../terminal/ports.js";

/**
 * `cursor-agent [root options] acp`: the profile's arguments come before `acp`
 * (`docs/agent-gui.md`, "What runs").
 */
export function cursorAcpCommand(
	cli: AgentSessionCommand,
): AgentSessionCommand {
	return { ...cli, args: [...cli.args, "acp"] };
}
