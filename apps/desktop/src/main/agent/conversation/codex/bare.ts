/**
 * A bare session (`../bare.ts`) of Codex's: what its thread is opened with,
 * and its one-shot mode.
 */

import type { SessionId } from "../../../../model/ids.js";
import {
	BARE_INSTRUCTIONS,
	sessionOf,
	type OneShotCli,
	type OneShotRead,
	type OneShotReply,
} from "../bare.js";
import type { JsonValue } from "./protocol/serde_json/JsonValue.js";
import type { AskForApproval } from "./protocol/v2/AskForApproval.js";
import type { SandboxMode } from "./protocol/v2/SandboxMode.js";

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

/**
 * `exec --json -`: its events as JSON lines, the question from stdin, outside
 * any repository (`--skip-git-repo-check`), without the person's
 * `config.toml` (`--ignore-user-config`), with the bare thread's sandbox,
 * approval policy and config overrides as `-c`, and `BARE_INSTRUCTIONS` as its
 * model instructions (Codex reads base instructions from a file only).
 */
export const CODEX_ONE_SHOT: OneShotCli = {
	args: (profileArgs, instructionsFile) => {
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
	},
	answer: 'the "turn.completed" event of `codex exec --json`',
	reply,
};

function reply(read: OneShotRead): OneShotReply {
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
