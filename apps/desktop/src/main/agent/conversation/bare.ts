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
 *   the link instructions (`GUI_AGENT_INSTRUCTIONS`), the folder's trust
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
 * taking-away (`oneShotArgs`, `oneShotReply`, statiolake/project-items#361):
 * Claude's `-p`, Codex's `exec`.
 */

import type { JsonValue } from "./codex/protocol/serde_json/JsonValue.js";
import type { AskForApproval } from "./codex/protocol/v2/AskForApproval.js";
import type { SandboxMode } from "./codex/protocol/v2/SandboxMode.js";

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
 * The CLIs a bare profile is (`config.ts` refuses `bare` on any other kind),
 * each with a one-shot mode DevHub runs a bare question in.
 */
export type OneShotKind = "claude" | "codex";

/**
 * Whether `kind` has a one-shot mode DevHub runs: the kinds a profile may be
 * bare. OpenCode, Cursor and other ACP agents have none DevHub runs, and a
 * bare profile of theirs is refused on load.
 */
export function isOneShotKind(kind: string): kind is OneShotKind {
	return kind === "claude" || kind === "codex";
}

/**
 * The argv after the program of a bare profile's one-shot run
 * (statiolake/project-items#361): the profile's own arguments (its model and
 * effort), the same taking-away as its GUI session's (`CLAUDE_BARE_FLAGS`,
 * `codexBareThread`), and the CLI's one-shot mode, the question read from
 * stdin (never argv: it is a report's words, and argv is seen by `ps`).
 *
 * - Claude: `-p --output-format json` — the one result object on stdout,
 *   its session kept (the Token Manager and `session list` read it by its
 *   `session-meta.json` record).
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
export interface OneShotExit {
	readonly stdout: string;
	/** Its last words on stderr (a tail). */
	readonly stderr: string;
	readonly code: number | null;
	readonly signal: string | null;
}

/** A one-shot run's answer: its final text (trimmed), and the session it kept. */
export interface OneShotReply {
	readonly text: string;
	readonly session: string | undefined;
}

/**
 * The answer of a one-shot run of `kind`, from its output; rejects — with the
 * CLI's own words — when it failed: a non-zero exit, an error result, or
 * output that is not the mode's.
 */
export function oneShotReply(
	kind: OneShotKind,
	exit: OneShotExit,
): OneShotReply {
	const ended =
		exit.signal !== null
			? `stopped by ${exit.signal}`
			: `exit code ${String(exit.code)}`;
	const stderr = exit.stderr.trim();
	const fail = (why: string): never => {
		throw new Error(
			`${kind} ${why} (${ended})${stderr === "" ? "" : `: ${stderr}`}`,
		);
	};
	switch (kind) {
		case "claude":
			return claudeOneShotReply(exit, fail);
		case "codex":
			return codexOneShotReply(exit, fail);
	}
}

function claudeOneShotReply(
	exit: OneShotExit,
	fail: (why: string) => never,
): OneShotReply {
	let result: unknown;
	try {
		result = JSON.parse(exit.stdout);
	} catch {
		return fail(
			exit.code === 0
				? "wrote no result object on stdout"
				: "failed before writing a result",
		);
	}
	if (typeof result !== "object" || result === null)
		return fail("wrote a result that is not an object");
	const record = result as Record<string, unknown>;
	const text = typeof record["result"] === "string" ? record["result"] : "";
	const session =
		typeof record["session_id"] === "string" ? record["session_id"] : undefined;
	if (record["is_error"] === true || exit.code !== 0)
		return fail(
			`answered with an error (${typeof record["subtype"] === "string" ? record["subtype"] : "no subtype"}${text === "" ? "" : `: ${text}`})`,
		);
	if (record["type"] !== "result")
		return fail("wrote an object that is not its result");
	return { text: text.trim(), session };
}

function codexOneShotReply(
	exit: OneShotExit,
	fail: (why: string) => never,
): OneShotReply {
	let session: string | undefined;
	let text: string | undefined;
	let completed = false;
	const failed: string[] = [];
	// Codex says passing trouble as `error` events (a reconnect it then
	// gets past): only the reason of a run that did not complete.
	let lastError: string | undefined;
	for (const line of exit.stdout.split("\n")) {
		if (line.trim() === "") continue;
		let event: Record<string, unknown>;
		try {
			const parsed: unknown = JSON.parse(line);
			if (typeof parsed !== "object" || parsed === null) continue;
			event = parsed as Record<string, unknown>;
		} catch {
			// Codex writes its own notes beside the events; only events count.
			continue;
		}
		const message = (value: unknown) =>
			typeof value === "object" &&
			value !== null &&
			typeof (value as Record<string, unknown>)["message"] === "string"
				? ((value as Record<string, unknown>)["message"] as string)
				: undefined;
		switch (event["type"]) {
			case "thread.started":
				if (typeof event["thread_id"] === "string")
					session = event["thread_id"];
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
	if (failed.length > 0) return fail(`failed: ${failed.join("; ")}`);
	if (!completed)
		return fail(
			`ended without completing its turn${lastError === undefined ? "" : ` (last said: ${lastError})`}`,
		);
	if (exit.code !== 0) return fail("failed after completing its turn");
	return { text: (text ?? "").trim(), session };
}
