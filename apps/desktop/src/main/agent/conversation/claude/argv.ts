/** Messages in and out as JSON, one a line, with no terminal: `--verbose` is what `claude` asks beside the output format. */
const STREAM_JSON: readonly string[] = [
	"-p",
	"--input-format",
	"stream-json",
	"--output-format",
	"stream-json",
	"--verbose",
];

/**
 * The command line that puts `claude` into its structured mode
 * (docs/agent-gui.md, "What runs").
 *
 * A profile's own `--append-system-prompt` is taken out and its text put first
 * in DevHub's, since Claude keeps only the last it is given.
 */

import { SCHEDULE_TOOLS } from "./tools.js";
import {
	APPEND_SYSTEM_PROMPT,
	CLAUDE_SETTINGS,
	withoutFlag,
} from "../../../../model/cliDefaults.js";
import type { AgentSessionCommand } from "../../../terminal/ports.js";
import { CLAUDE_BARE_FLAGS } from "./bare.js";
import { guiAgentInstructions } from "../linkInstructions.js";

export const CLAUDE_STRUCTURED_FLAGS: readonly string[] = [
	...STREAM_JSON,
	"--include-partial-messages",
	"--forward-subagent-text",
	"--replay-user-messages",
	"--permission-prompt-tool",
	"stdio",
];

/**
 * Has Claude Code print `session_state_changed`, which it does only when asked:
 * the one word it gives that nothing more follows a turn or the end of a
 * background task (docs/agent-gui.md, "Background tasks").
 */
export const SESSION_STATE_VARIABLE = "CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS";

/** Turns Claude Code's own schedules off: docs/agent-gui.md, "A loop". */
export const NO_SCHEDULES_VARIABLE = "CLAUDE_CODE_DISABLE_CRON";

export function claudeStructuredCommand(
	cli: AgentSessionCommand,
	/** A bare profile's session (`../bare.ts`). */
	bare = false,
	/** The `/devhub` launcher on the Agent's machine (`DevhubSkill.cli`). */
	devhubCli?: string,
): AgentSessionCommand {
	const env = {
		...cli.env,
		[SESSION_STATE_VARIABLE]: "1",
		[NO_SCHEDULES_VARIABLE]: "1",
	};
	if (bare)
		return {
			...cli,
			env,
			args: [...cli.args, ...CLAUDE_BARE_FLAGS, ...CLAUDE_STRUCTURED_FLAGS],
		};
	const { args, value: appended } = withoutFlag(cli.args, APPEND_SYSTEM_PROMPT);
	return {
		...cli,
		env,
		args: [
			...args,
			...CLAUDE_STRUCTURED_FLAGS,
			"--disallowedTools",
			...SCHEDULE_TOOLS,
			APPEND_SYSTEM_PROMPT,
			`${appended ? `${appended}\n\n` : ""}${guiAgentInstructions(devhubCli)}`,
		],
	};
}

/**
 * Arguments of the background usage reader's `claude`
 * (`main/shell/usageReaders.ts`): structured input and output, and nothing that
 * could make it a conversation. It is sent control requests only, never a
 * message, so it never starts a turn; `--no-session-persistence` keeps it from
 * writing a session, and `disableAllHooks` keeps the owner's hooks —
 * `SessionStart` among them — from running for a process that is not a session
 * anybody opened. `--strict-mcp-config` with no `--mcp-config` starts none of
 * the owner's MCP servers: without it a `.mcp.json` in its folder or the user's
 * servers would be connected for each reading (seen with claude 2.1.336).
 */
export const CLAUDE_USAGE_FLAGS: readonly string[] = [
	...STREAM_JSON,
	"--no-session-persistence",
	"--strict-mcp-config",
	CLAUDE_SETTINGS,
	JSON.stringify({ disableAllHooks: true }),
];
