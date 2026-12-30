/**
 * What an Agent's processes run with beside their own environment: the shell
 * its CLI needs, its ssh, and what its session is for.
 */

import type { AgentProfile } from "../../model/agentProfile.js";
import type { Runtime } from "../runtime/runtime.js";
import type { AgentSessionCommand } from "../terminal/ports.js";

/**
 * Only Claude Code asks for a shell of its own choosing
 * (`Runtime.claudeShell`).
 */
export function agentShellEnvironment(
	kind: AgentProfile["kind"],
	runtime: () => Pick<Runtime, "claudeShell">,
): Promise<Readonly<Record<string, string>>> {
	return kind === "claude" ? runtime().claudeShell() : Promise.resolve({});
}

/**
 * `cli` with `shell`'s variables under its own: a profile that states
 * `SHELL` or `CLAUDE_CODE_SHELL` itself has said which it wants, and keeps it.
 */
export function underShell(
	cli: AgentSessionCommand,
	shell: Readonly<Record<string, string>>,
): AgentSessionCommand {
	return { ...cli, env: { ...shell, ...cli.env } };
}

export function withEnvironment(
	command: AgentSessionCommand,
	env: Readonly<Record<string, string>> | undefined,
): AgentSessionCommand {
	return env === undefined || Object.keys(env).length === 0
		? command
		: { ...command, env: { ...command.env, ...env } };
}

export const CONTEXT_VARIABLE = "DEVHUB_CONTEXT";

export function withContext(
	command: AgentSessionCommand,
	context: string | undefined,
): AgentSessionCommand {
	return context === undefined
		? command
		: {
				...command,
				env: { ...command.env, [CONTEXT_VARIABLE]: context },
			};
}
