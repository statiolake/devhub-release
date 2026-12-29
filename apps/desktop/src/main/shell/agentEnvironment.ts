/**
 * What an Agent's processes run with beside their own environment: the shell
 * its CLI needs, its ssh, and what its session is for.
 */

import type { AgentProfile } from "../../model/agentProfile.js";
import type { Runtime } from "../runtime/runtime.js";
import type { AgentSessionCommand } from "../terminal/ports.js";

/**
 * What an Agent's process adds to its environment for its shell: Claude
 * Code's bash or zsh where the machine has neither (`Runtime.claudeShell`),
 * and nothing for any other kind of Agent, which asks for no particular shell.
 */
export function agentShellEnvironment(
	kind: AgentProfile["kind"],
	/** Asked for only for a Claude Agent. */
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

/** `command` with `env` over its own (an Agent's ssh variables); the same object for none. */
export function withEnvironment(
	command: AgentSessionCommand,
	env: Readonly<Record<string, string>> | undefined,
): AgentSessionCommand {
	return env === undefined || Object.keys(env).length === 0
		? command
		: { ...command, env: { ...command.env, ...env } };
}

/** What a session is told of its role and subject in (`orchestrator/sessionContext.ts`). */
export const CONTEXT_VARIABLE = "DEVHUB_CONTEXT";

/** `command` with `DEVHUB_CONTEXT` set to `context`, when there is one. */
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
