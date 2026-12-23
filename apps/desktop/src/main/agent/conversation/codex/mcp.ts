/**
 * Codex's MCP servers in the MCP panel's vocabulary.
 */

import type { CodexMcpServer } from "./decode.js";
import type {
	McpAction,
	McpServer,
	McpServerStatus,
} from "../../../../model/conversation.js";

/**
 * A server as the panel draws it. Codex's connection state leads; one it has
 * none for that waits on a sign-in (`authStatus` `notLoggedIn`) needs one.
 * `sign-in` is offered wherever Codex says there is none, `reconnect` for
 * every server that is not disabled (Codex keeps that in its config, which
 * DevHub does not write).
 */
export function codexMcpServer(server: CodexMcpServer): McpServer {
	const status = codexMcpStatus(server);
	const signIn =
		status === "needs-sign-in" || server.authStatus === "notLoggedIn";
	const actions: McpAction[] = [];
	if (signIn && status !== "disabled") actions.push("sign-in");
	if (status !== "disabled") actions.push("reconnect");
	return {
		name: server.name,
		status,
		said: server.runtimeStatus ?? server.authStatus,
		error: server.toolsError ?? undefined,
		source:
			server.pluginId === null ? undefined : `プラグイン ${server.pluginId}`,
		actions,
	};
}

function codexMcpStatus(server: CodexMcpServer): McpServerStatus {
	switch (server.runtimeStatus) {
		case "connected":
			return "connected";
		case "starting":
		case "notStarted":
			return "connecting";
		case "authenticationRequired":
			return "needs-sign-in";
		case "failed":
		case "cancelled":
			return "failed";
		case "disabled":
			return "disabled";
		case null:
			return server.authStatus === "notLoggedIn" ? "needs-sign-in" : "unknown";
		default:
			return "unknown";
	}
}
