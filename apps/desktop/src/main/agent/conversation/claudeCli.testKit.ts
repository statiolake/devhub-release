/**
 * What Claude Code prints, as the kits' CLIs print it: each line's shape is
 * here once, and a CLI of a test says which of them it prints and when.
 * `test/harness/claudeWire.mjs` is the one of a whole program, which streams.
 */

/** The session every one of them is on. */
const SESSION = { session_id: "s-1" } as const;

/** What it says of itself as a turn begins. */
export const claudeInit = (version = "2.1.282") => ({
	type: "system",
	subtype: "init",
	...SESSION,
	cwd: "/home/user/project",
	model: "claude-sonnet-5",
	permissionMode: "default",
	slash_commands: [],
	claude_code_version: version,
});

/** A message it took, given back: under its own `uuid`, or (`replayed`) the one it was written with. */
export const claudeEcho = (
	content: unknown,
	uuid: string | undefined,
	replayed = false,
) => ({
	type: "user",
	message: { role: "user", content },
	parent_tool_use_id: null,
	...SESSION,
	uuid,
	...(replayed ? { isReplay: true } : {}),
});

/** The message `id` it writes, whole; `parent` is the call whose subagent wrote it. */
export const claudeMessage = (
	id: string,
	content: readonly unknown[],
	{ usage, parent = null }: { usage?: unknown; parent?: string | null } = {},
) => ({
	type: "assistant",
	message: {
		id,
		role: "assistant",
		content,
		...(usage === undefined ? {} : { usage }),
	},
	parent_tool_use_id: parent,
	...SESSION,
});

/** What it says, the `n`th time. */
export const claudeSays = (
	n: number,
	content: readonly object[],
	usage?: unknown,
) => ({
	...claudeMessage(`msg_${String(n)}`, content, { usage }),
	uuid: `a${String(n)}`,
});

/** The end of a turn: done, or the provider failed it. */
export const claudeResult = (failed?: string) => ({
	type: "result",
	num_turns: 1,
	subtype: failed === undefined ? "success" : "error_during_execution",
	is_error: failed !== undefined,
	duration_ms: 100,
	result: failed ?? "done",
	...SESSION,
});

/** A line DevHub writes it, as far as a CLI here reads one. */
export interface WrittenToClaude {
	readonly type: string;
	readonly uuid?: string;
	readonly request_id?: string;
	readonly message?: { readonly content: string };
}

/** Its answer to a `control_request` of DevHub's: it has no commands, models or MCP servers. */
export const claudeAnswer = ({ request_id }: WrittenToClaude) => ({
	type: "control_response",
	response: {
		subtype: "success",
		request_id,
		response: { commands: [], models: [], mcpServers: [] },
	},
});
