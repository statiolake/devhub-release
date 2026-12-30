/**
 * How a Claude CLI is started on the API key: docs/claude-billing.md, "Where
 * the key is".
 */

import {
	API_KEY_VARIABLE,
	AUTH_TOKEN_VARIABLE,
} from "../../../../model/apiKey.js";
import type { AgentSessionCommand } from "../../../terminal/ports.js";
import { withSecretReader } from "../../../secrets/secretLaunch.js";

/**
 * The other credentials a Claude Code takes from its environment: a start on
 * the key has none of them.
 */
const OTHER_CREDENTIALS = [AUTH_TOKEN_VARIABLE, "CLAUDE_CODE_OAUTH_TOKEN"];

/** One start of a CLI on the API key. */
export interface ApiKeyStart {
	/** On the Agent's machine (`placeSecret`); never the key. */
	readonly keyFile: string;
}

export function onApiKey(
	cli: AgentSessionCommand,
	start: ApiKeyStart,
): AgentSessionCommand {
	const [file, ...args] = withSecretReader(
		[cli.file, ...cli.args],
		{ [API_KEY_VARIABLE]: start.keyFile },
		OTHER_CREDENTIALS,
	);
	return { ...cli, file: file!, args };
}
