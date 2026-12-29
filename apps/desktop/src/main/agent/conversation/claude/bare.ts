/**
 * A bare session (`../bare.ts`) of Claude Code's: what takes everything away,
 * and its one-shot mode.
 */

import { asSessionId } from "../../../../model/ids.js";
import {
	BARE_INSTRUCTIONS,
	type OneShotCli,
	type OneShotRead,
	type OneShotReply,
} from "../bare.js";
import { resultOf } from "./decode.js";

/**
 * Claude Code's flags for a bare session, after the profile's own arguments
 * and before DevHub's structured ones (`claudeStructuredCommand`).
 */
export const CLAUDE_BARE_FLAGS: readonly string[] = [
	// No built-in tool (`tools: []`).
	"--tools",
	"",
	// No user, project or local settings (`settingSources: []`): no
	// CLAUDE.md, and no hooks, plugins or permissions from them.
	"--setting-sources",
	"",
	// Only the servers of an `--mcp-config`, and none is given
	// (`strictMcpConfig: true`).
	"--strict-mcp-config",
	// No skills and no slash commands.
	"--disable-slash-commands",
	// The whole system prompt, in place of Claude Code's (`systemPrompt`).
	"--system-prompt",
	BARE_INSTRUCTIONS,
];

/**
 * `-p --output-format json`: its result message on stdout, its session kept
 * (the Token Manager and `session list` read it by its `session-meta.json`
 * record).
 */
export const CLAUDE_ONE_SHOT: OneShotCli = {
	args: (profileArgs) => [
		...profileArgs,
		...CLAUDE_BARE_FLAGS,
		"-p",
		"--output-format",
		"json",
	],
	answer: 'the "result" message of `claude -p --output-format json`',
	reply,
};

function reply(read: OneShotRead): OneShotReply {
	const result = resultOf(read.messages);
	if (result === undefined)
		return read.unanswered(
			read.failed ? "failed before writing a result" : "wrote no result",
		);
	if (result.isError || read.failed)
		return read.fail(
			`answered with an error (${[result.subtype, ...(result.words.length === 0 ? [] : [result.words.join("; ")])].join(": ")})`,
		);
	return { text: result.text, session: asSessionId(result.raw["session_id"]) };
}
