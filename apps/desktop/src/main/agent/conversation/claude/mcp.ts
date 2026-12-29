/**
 * Claude Code's MCP servers, and the control requests about them, in the MCP
 * panel's vocabulary.
 */

import { MCP_LIST, MCP_RECONNECT } from "../../../../model/conversation.js";
import type { ClaudeControl, McpControl } from "./control.js";
import type { McpServerState } from "./decode.js";
import type {
	McpAction,
	McpServer,
	McpServerStatus,
	McpState,
} from "../../../../model/conversation.js";

/** Claude's word for an MCP server's status, in the conversation's vocabulary. */
function mcpStatus(said: string): McpServerStatus {
	switch (said) {
		case "connected":
			return "connected";
		case "needs-auth":
			return "needs-sign-in";
		case "failed":
			return "failed";
		case "pending":
			return "connecting";
		case "disabled":
			return "disabled";
		default:
			return "unknown";
	}
}

/**
 * What the panel offers for a server that stands so: each a documented
 * control request (`mcp_reconnect`, `mcp_toggle`) or the documented
 * `claude mcp login`. A server still connecting is left to finish. Which
 * they are is each CLI's own: Codex can turn no server off, and reconnects one
 * still connecting (`codex/mcp.ts`).
 */
function mcpActions(status: McpServerStatus): readonly McpAction[] {
	switch (status) {
		case "connected":
		case "failed":
		case "unknown":
			return ["reconnect", "disable"];
		case "needs-sign-in":
			return ["sign-in", "reconnect", "disable"];
		case "connecting":
			return ["disable"];
		case "disabled":
			return ["enable"];
	}
}

/**
 * Where a server is configured, from Claude's `scope`, in the person's words.
 * A word a later CLI adds is shown as it is.
 */
function mcpSource(scope: string | undefined): string | undefined {
	switch (scope) {
		case "user":
			return "自分の設定";
		case "local":
			return "自分の設定（このプロジェクトだけ）";
		case "project":
			return "このプロジェクト";
		case "claudeai":
			return "claude.ai のコネクタ";
		case "plugin":
			return "プラグイン";
		case "managed":
		case "enterprise":
			return "組織の設定";
		case "dynamic":
			return "起動時の引数";
		default:
			return scope;
	}
}

/** A server as the panel draws it. */
export function mcpServer(server: McpServerState): McpServer {
	const status = mcpStatus(server.status);
	return {
		name: server.name,
		status,
		said: server.status,
		error: server.error,
		source: mcpSource(server.scope),
		actions: mcpActions(status),
	};
}

/** The person's MCP request a control request of DevHub's is, if it is one. */
export function mcpWorking(request: ClaudeControl): McpState["working"] {
	if (request.subtype === "mcp_reconnect")
		return [{ server: request.serverName, action: "reconnect" }];
	if (request.subtype === "mcp_toggle")
		return [
			{
				server: request.serverName,
				action: request.enabled ? "enable" : "disable",
			},
		];
	return [];
}

/** How a refused MCP request reads in the panel. */
export const MCP_ACTION_NAMES: Readonly<Record<McpControl["subtype"], string>> =
	{
		mcp_status: MCP_LIST,
		mcp_reconnect: MCP_RECONNECT,
		mcp_toggle: "有効化・無効化",
	};

export const isMcpControl = (request: ClaudeControl): request is McpControl =>
	Object.hasOwn(MCP_ACTION_NAMES, request.subtype);
