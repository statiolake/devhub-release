/**
 * How a Claude CLI is started on the API key (`docs/claude-billing.md`): the
 * same CLI, with the key as `ANTHROPIC_API_KEY`, on whichever machine the
 * Agent runs.
 *
 * The host starts whatever argv it is given, at launch and at each restart
 * (`hostScript.ts`), and its own secret reader is fixed when it starts. So the
 * key rides in this start's argv as a file of DevHub's delivery directory on
 * the Agent's machine (`placeSecret`), read into the variable and deleted
 * just before the CLI by the reader a profile's `secret_env` is read with in
 * front of any program (`withSecretReader`). A switch either way is the same
 * restart a rewind or Restart session is: same session, same journal.
 */

import type { AgentSessionCommand } from "../../../terminal/ports.js";
import { withSecretReader } from "../../../secrets/secretLaunch.js";

/** The variable Claude Code bills its requests to the key of. */
export const API_KEY_VARIABLE = "ANTHROPIC_API_KEY";

/** One start of a CLI on the API key. */
export interface ApiKeyStart {
	/**
	 * The file main placed the key in for this start, on the Agent's machine
	 * (`placeSecret`); never the key.
	 */
	readonly keyFile: string;
}

/** `cli` started on the key `start` placed: read, deleted, exported, then the CLI. */
export function onApiKey(
	cli: AgentSessionCommand,
	start: ApiKeyStart,
): AgentSessionCommand {
	const [file, ...args] = withSecretReader([cli.file, ...cli.args], {
		[API_KEY_VARIABLE]: start.keyFile,
	});
	return { ...cli, file: file!, args };
}
