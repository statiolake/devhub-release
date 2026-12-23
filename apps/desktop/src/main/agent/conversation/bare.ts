/**
 * A bare GUI Agent (`[[agent_profiles]] bare = true`, `docs/agent-gui.md`,
 * "Bare profiles"): a session started with no tools and the least of a
 * system prompt, for a question that needs only words — the fastest and
 * cheapest a model answers. "Bare" only takes away: the model and effort
 * are the profile's own (its arguments, `[agents.<cli>]`).
 *
 * Every launch of such a profile takes away, through each CLI's public
 * surface only:
 *
 * - DevHub's own additions: the `/devhub` skill, the orchestrator's charter,
 *   the link instructions (`guiAgentInstructions`), the folder's trust
 *   (nothing of the project is loaded, so there is nothing to trust);
 * - Claude (`CLAUDE_BARE_FLAGS`, the CLI's documented flags, which the Agent
 *   SDK backend reads as its documented options, `sdkOptions.ts`): no
 *   built-in tools, no setting sources (no user, project or local settings,
 *   so no CLAUDE.md, no hooks or plugins from them), no MCP server, no
 *   skills or slash commands, and `BARE_INSTRUCTIONS` as the whole system
 *   prompt in place of Claude Code's;
 * - Codex (`codexBareThread`, `thread/start`'s own parameters): its base
 *   instructions replaced by `BARE_INSTRUCTIONS`, a read-only sandbox that
 *   never asks, and its tool-bearing features, instruction blocks, skills
 *   and project docs (AGENTS.md) turned off as thread config overrides.
 *
 * What neither can take away is said where it is documented: the
 * organisation's managed settings and policy, and for Codex its MCP servers
 * named in the person's own config. *
 * DevHub's own short text steps (`quick_text`, the screener) on a bare
 * profile are no session at all but its CLI's one-shot mode, with the same
 * taking-away (`oneShotArgs`, `oneShotReply`):
 * Claude's `-p`, Codex's `exec`.
 */

import { endedAs, type ProgramEnded } from "../../../model/endedWords.js";
import { isJsonObject } from "../../../model/jsonValue.js";
import { programSaid } from "../../../model/programSaid.js";
import { isSessionId, type SessionId } from "../../../model/ids.js";
import type { KindTaking } from "../../../model/configTables/agentProfiles.js";
import type { JsonValue } from "./codex/protocol/serde_json/JsonValue.js";
import type { AskForApproval } from "./codex/protocol/v2/AskForApproval.js";
import type { SandboxMode } from "./codex/protocol/v2/SandboxMode.js";
import { CLI_WORDS } from "../../../model/cliDefaults.js";
import { scrubSecrets } from "../../../model/secretShapes.js";
import { Refusal } from "../../../model/refusal.js";

/** The whole system prompt of a bare session: the question says the form. */
export const BARE_INSTRUCTIONS =
	"Answer the user's message directly, in exactly the form it asks for, and nothing else. You have no tools.";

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
 * Codex's features that each bring the model a tool, turned off by name
 * (Codex 0.175.0's `config.schema.json`, `features`).
 */
const CODEX_TOOL_FEATURES = [
	"shell_tool",
	"unified_exec",
	"view_image",
	"sleep_tool",
	"multi_agent",
	"apps",
	"plugins",
	"hooks",
	"image_generation",
	"goals",
	"browser_use",
	"computer_use",
	"tool_suggest",
] as const;

/** What a bare thread is opened with, on top of what every thread is. */
export interface CodexBareThread {
	readonly baseInstructions: string;
	readonly approvalPolicy: AskForApproval;
	readonly sandbox: SandboxMode;
	readonly config: { readonly [key: string]: JsonValue };
}

/**
 * `thread/start` (and `thread/resume`, `thread/fork`) parameters of a bare
 * Codex thread. The config's keys are dotted paths, as Codex's own `-c`
 * overrides are.
 */
export function codexBareThread(): CodexBareThread {
	const config: Record<string, JsonValue> = {
		web_search: "disabled",
		"tools.experimental_request_user_input.enabled": false,
		"tools.update_plan.enabled": false,
		include_permissions_instructions: false,
		include_environment_context: false,
		include_apps_instructions: false,
		include_collaboration_mode_instructions: false,
		"skills.include_instructions": false,
		"skills.bundled.enabled": false,
		project_doc_max_bytes: 0,
	};
	for (const feature of CODEX_TOOL_FEATURES)
		config[`features.${feature}`] = false;
	return {
		baseInstructions: BARE_INSTRUCTIONS,
		approvalPolicy: "never",
		sandbox: "read-only",
		config,
	};
}

// ---------------------------------------------------------------------------
// One-shot runs.

/**
 * The CLIs a bare profile is (`configTables/agentProfiles.ts` refuses `bare` on any other kind),
 * each with a one-shot mode DevHub runs a bare question in.
 */
export type OneShotKind = KindTaking<"bare">;

/**
 * The argv after the program of a bare profile's one-shot run:
 * the profile's own arguments (its model and
 * effort), the same taking-away as its GUI session's (`CLAUDE_BARE_FLAGS`,
 * `codexBareThread`), and the CLI's one-shot mode, the question read from
 * stdin (never argv: it is a report's words, and argv is seen by `ps`).
 *
 * - Claude: `-p --output-format json` — its result message on stdout
 *   (`claudeOneShotReply`), its session kept (the Token Manager and
 *   `session list` read it by its `session-meta.json` record).
 * - Codex: `exec --json -` — its events as JSON lines, the question from
 *   stdin, outside any repository (`--skip-git-repo-check`), without the
 *   person's `config.toml` (`--ignore-user-config`), with the bare
 *   thread's sandbox, approval policy and config overrides as `-c`, and
 *   `BARE_INSTRUCTIONS` as its model instructions (`instructionsFile`, a
 *   file holding them: Codex reads base instructions from a file only).
 */
export function oneShotArgs(
	kind: OneShotKind,
	profileArgs: readonly string[],
	instructionsFile: string,
): readonly string[] {
	switch (kind) {
		case "claude":
			return [
				...profileArgs,
				...CLAUDE_BARE_FLAGS,
				"-p",
				"--output-format",
				"json",
			];
		case "codex": {
			const bare = codexBareThread();
			const override = (key: string, value: JsonValue) => [
				"-c",
				`${key}=${JSON.stringify(value)}`,
			];
			return [
				...profileArgs,
				"exec",
				"--skip-git-repo-check",
				// No `$CODEX_HOME/config.toml` (its MCP servers, hooks,
				// profiles, instructions): the sign-in is still CODEX_HOME's.
				"--ignore-user-config",
				"--json",
				"--sandbox",
				bare.sandbox,
				...override("approval_policy", bare.approvalPolicy as JsonValue),
				...override("model_instructions_file", instructionsFile),
				...Object.entries(bare.config).flatMap(([key, value]) =>
					override(key, value),
				),
				"-",
			];
		}
	}
}

/** What a one-shot run left: its output and how it ended. */
export interface OneShotExit extends ProgramEnded {
	readonly stdout: string;
	/** Its last words on stderr (a tail). */
	readonly stderr: string;
}

/** A one-shot run's answer: its final text (trimmed), and the session it kept. */
export interface OneShotReply {
	readonly text: string;
	readonly session: SessionId | undefined;
}

/**
 * The answer of a one-shot run of `kind`, from its output; refuses — with the
 * CLI's own words — when it failed: a non-zero exit, an error result, or no
 * answer among what it wrote (`unanswered`).
 */
export function oneShotReply(
	kind: OneShotKind,
	exit: OneShotExit,
): OneShotReply {
	const messages = messagesOf(exit.stdout);
	const ended = endedAs(exit);
	const stderr = programSaid(exit.stderr);
	const said = (why: string) =>
		`${kind} ${programSaid(why)} (${ended})${stderr === "" ? "" : `: ${stderr}`}`;
	const read: OneShotRead = {
		messages,
		failed: exit.code !== 0,
		fail: (why) => {
			throw new Refusal(
				said(why),
				`${CLI_WORDS[kind]} がエラーを返しました。サインインしているか、利用上限に達していないかを確かめてください。`,
			);
		},
		unanswered: (why) => {
			throw new Refusal(
				`${said(why)}. ${writtenInstead(kind, exit.stdout, messages)}`,
				`${CLI_WORDS[kind]} の出力に答えが見つかりませんでした。プロファイルのコマンドが ${CLI_WORDS[kind]} をそのまま起動しているかを確かめ、${CLI_WORDS[kind]} を更新してください。`,
			);
		},
	};
	switch (kind) {
		case "claude":
			return claudeOneShotReply(read);
		case "codex":
			return codexOneShotReply(read);
	}
}

/** One message a CLI wrote: an object, known by its `type`. */
export type WrittenMessage = Readonly<Record<string, unknown>>;

/** A run's output as its CLI's reader is given it. */
interface OneShotRead {
	readonly messages: readonly WrittenMessage[];
	/** It did not exit with 0. */
	readonly failed: boolean;
	/** The CLI said why there is no answer. */
	readonly fail: (why: string) => never;
	/** There is no answer among what it wrote, and nothing it wrote says why. */
	readonly unanswered: (why: string) => never;
}

function isMessage(value: unknown): value is WrittenMessage {
	return isJsonObject(value);
}

function jsonOf(text: string): unknown {
	try {
		return JSON.parse(text) as unknown;
	} catch {
		return undefined;
	}
}

/**
 * The messages on a run's stdout, in order, in every form a CLI writes them:
 * one object, one array of them, or one per line. A line that is not JSON is
 * a note of the CLI's (or of a wrapper around it) beside them.
 */
export function messagesOf(stdout: string): readonly WrittenMessage[] {
	const whole = jsonOf(stdout);
	const written =
		whole === undefined ? stdout.split("\n").map(jsonOf) : [whole];
	return written.flat().filter(isMessage);
}

/** How much of the output a refusal quotes. */
const QUOTED_OUTPUT = 200;

/** Which message each CLI's answer is read from. */
const ANSWER_MESSAGE: Readonly<Record<OneShotKind, string>> = {
	claude: 'the "result" message of `claude -p --output-format json`',
	codex: 'the "turn.completed" event of `codex exec --json`',
};

/**
 * The rest of a refusal whose run left no answer: what it wrote instead (each
 * message's type, and how it starts, without secrets), why that may be, and
 * what to do.
 */
function writtenInstead(
	kind: OneShotKind,
	stdout: string,
	messages: readonly WrittenMessage[],
): string {
	const types = messages.map(({ type, subtype }) =>
		[typeof type === "string" ? type : "no type", subtype]
			.filter((part) => typeof part === "string")
			.join("/"),
	);
	// Before it is cut: half a key would not be known for one.
	const text = scrubSecrets(stdout.trim());
	const why = `DevHub reads the answer from ${ANSWER_MESSAGE[kind]}. Without one, the run was cut short, the profile's command is a wrapper that writes something else, or this version of the CLI writes a form DevHub does not know. Ask again; if it stays, check the profile's command and args, update the CLI, or choose another profile for the step in [orchestrator.purposes], and report this message as a DevHub bug.`;
	if (text === "") return `It wrote nothing on stdout. ${why}`;
	const wrote =
		types.length === 0
			? "It wrote no JSON message."
			: `It wrote these messages: ${[...new Set(types)].join(", ")}.`;
	return `${wrote} ${why} Its output starts: ${text.slice(0, QUOTED_OUTPUT)}${text.length > QUOTED_OUTPUT ? "…" : ""}`;
}

/**
 * Claude's answer is its message of type `result`, wherever it is: `json`
 * writes that message alone, or, where the CLI's verbose output is on, the
 * array of every message of the run (`system`, `assistant`,
 * `rate_limit_event`, …). Verbose is on by a `--verbose` among the profile's
 * arguments, or by a `verbose` in the CLI's own `.claude.json`, which
 * `--setting-sources ""` does not leave out. The last one counts: a run that
 * goes on after a result ends with another.
 */
function claudeOneShotReply(read: OneShotRead): OneShotReply {
	const result = read.messages
		.filter((message) => message["type"] === "result")
		.at(-1);
	if (result === undefined)
		return read.unanswered(
			read.failed ? "failed before writing a result" : "wrote no result",
		);
	const text = typeof result["result"] === "string" ? result["result"] : "";
	if (result["is_error"] === true || read.failed) {
		// `result` holds an API error's words, `errors` those of a run the
		// CLI itself ended.
		const errors: unknown[] = Array.isArray(result["errors"])
			? result["errors"]
			: [];
		const words = [text, ...errors].filter(
			(one) => typeof one === "string" && one !== "",
		);
		return read.fail(
			`answered with an error (${typeof result["subtype"] === "string" ? result["subtype"] : "no subtype"}${words.length === 0 ? "" : `: ${words.join("; ")}`})`,
		);
	}
	return {
		text: text.trim(),
		session: sessionOf(result["session_id"]),
	};
}

/** The session a run says it ran in; undefined: it names none that can be gone on with. */
function sessionOf(id: unknown): SessionId | undefined {
	return typeof id === "string" && isSessionId(id) ? id : undefined;
}

function codexOneShotReply(read: OneShotRead): OneShotReply {
	let session: SessionId | undefined;
	let text: string | undefined;
	let completed = false;
	const failed: string[] = [];
	// Codex says passing trouble as `error` events (a reconnect it then
	// gets past): only the reason of a run that did not complete.
	let lastError: string | undefined;
	for (const event of read.messages) {
		const message = (value: unknown) =>
			typeof value === "object" &&
			value !== null &&
			typeof (value as Record<string, unknown>)["message"] === "string"
				? ((value as Record<string, unknown>)["message"] as string)
				: undefined;
		switch (event["type"]) {
			case "thread.started":
				session = sessionOf(event["thread_id"]) ?? session;
				break;
			case "item.completed": {
				const item = event["item"];
				if (
					typeof item === "object" &&
					item !== null &&
					(item as Record<string, unknown>)["type"] === "agent_message" &&
					typeof (item as Record<string, unknown>)["text"] === "string"
				)
					text = (item as Record<string, unknown>)["text"] as string;
				break;
			}
			case "turn.completed":
				completed = true;
				break;
			case "turn.failed":
				failed.push(message(event["error"]) ?? "its turn failed");
				break;
			case "error":
				lastError = message(event) ?? lastError;
				break;
		}
	}
	if (failed.length > 0) return read.fail(`failed: ${failed.join("; ")}`);
	if (!completed)
		return lastError === undefined
			? read.unanswered("ended without completing its turn")
			: read.fail(
					`ended without completing its turn (last said: ${lastError})`,
				);
	if (read.failed) return read.fail("failed after completing its turn");
	return { text: (text ?? "").trim(), session };
}
