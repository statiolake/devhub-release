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
 * The command line that puts `claude` into its structured mode.
 *
 * The profile's own command and arguments come first and are left as they
 * are — a `--permission-mode` or `--model` the owner put there is theirs to
 * keep — and the flags that make the conversation readable follow them.
 * `--bare` is never added: it reads an API key only, and a GUI Agent runs on
 * the owner's own sign-in exactly as the TUI does.
 *
 * Last comes DevHub's `--append-system-prompt` (`guiAgentInstructions`,
 * naming the `/devhub` launcher on the Agent's machine, `devhubCli`).
 * Claude keeps only the last `--append-system-prompt` it is given, so one the
 * profile already passes is taken out and its text put first in DevHub's: the
 * person's words are kept, and DevHub's follow them. An
 * `--append-system-prompt-file` adds to either and is left alone.
 */

import { withoutFlag } from "../../../../model/cliDefaults.js";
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
 * Has Claude Code print `session_state_changed`, which it does only when
 * asked: whether it has anything left to do. It is the one word it gives that
 * nothing more follows a turn or the end of a background task; between that
 * end and the first word of the turn it starts on it, its stream says nothing
 * (half a second measured with claude 2.1.354, longer the longer the model
 * takes to answer).
 */
export const SESSION_STATE_VARIABLE = "CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS";

/**
 * Turns Claude Code's own schedules off (`CronCreate` and what `/loop` makes
 * of it): they fire only while its process runs, and DevHub stops an idle
 * one. DevHub has its own for every Agent (`model/agentLoop.ts`), which
 * `guiAgentInstructions` tells the Agent of.
 */
export const NO_SCHEDULES_VARIABLE = "CLAUDE_CODE_DISABLE_CRON";

/** The tools of those schedules: the second is offered with the variable set too, so it is refused by name. */
export const SCHEDULE_TOOLS = ["CronCreate", "ScheduleWakeup"] as const;

export function claudeStructuredCommand(
	cli: AgentSessionCommand,
	/**
	 * A bare profile's session (`../bare.ts`): no tools, no settings, no
	 * MCP, no skills, `BARE_INSTRUCTIONS` as its whole system prompt — and
	 * none of DevHub's instructions. An `--append-system-prompt` the profile
	 * passes is the person's own and is kept.
	 */
	bare = false,
	/** The `/devhub` launcher on the Agent's machine (`DevhubSkill.cli`), if one is written there. */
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
	// The last is the one Claude would have read, so DevHub's goes after it.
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

const APPEND_SYSTEM_PROMPT = "--append-system-prompt";

/**
 * The command line of the background usage reader's `claude`
 * (`main/shell/usageReaders.ts`): structured input and output, and nothing
 * that could make it a conversation. It is sent control requests only, never
 * a message, so it never starts a turn; `--no-session-persistence` keeps it
 * from writing a session, and `disableAllHooks` keeps the owner's hooks —
 * `SessionStart` among them — from running for a process that is not a
 * session anybody opened. `--strict-mcp-config` with no `--mcp-config`
 * starts none of the owner's MCP servers: the reader is kept between
 * readings, and without it a `.mcp.json` in its folder or the user's servers
 * would stay connected for as long (seen with claude 2.1.336).
 */
export const CLAUDE_USAGE_FLAGS: readonly string[] = [
	...STREAM_JSON,
	"--no-session-persistence",
	"--strict-mcp-config",
	"--settings",
	JSON.stringify({ disableAllHooks: true }),
];
