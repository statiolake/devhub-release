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
 * named in the person's own config.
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
