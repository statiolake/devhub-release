/**
 * What a conversation asks of its Claude Code by a control request: the one
 * list of them and of their fields, as the CLI takes them (the usage reader's
 * are of a CLI of its own, `usageSource.ts`). The adapter writes them, and
 * reads them back from `in.log`; the SDK bridge carries each out.
 */

import type { JsonObject } from "../../../../model/jsonValue.js";
import type { Fields } from "./fields.js";

export type ClaudeControl =
	| { readonly subtype: "initialize" }
	| { readonly subtype: "interrupt" }
	| { readonly subtype: "set_model"; readonly model: string }
	| { readonly subtype: "set_permission_mode"; readonly mode: string }
	| { readonly subtype: "stop_task"; readonly task_id: string }
	/** With a call, the one task it started; without, every foreground task, as Ctrl+B in the terminal. */
	| {
			readonly subtype: "background_tasks";
			readonly tool_use_id?: string | undefined;
	  }
	| McpControl;

/** The requests about MCP servers. */
export type McpControl =
	| { readonly subtype: "mcp_status" }
	| { readonly subtype: "mcp_reconnect"; readonly serverName: string }
	| {
			readonly subtype: "mcp_toggle";
			readonly serverName: string;
			readonly enabled: boolean;
	  };

/** The control `request` is, its fields read by `f`; undefined for one DevHub does not write. */
export function readControl(
	request: JsonObject,
	f: Fields,
): ClaudeControl | undefined {
	const at = "control_request.request";
	const text = (key: string) => f.string(request[key], `${at}.${key}`);
	const subtype = text("subtype") as ClaudeControl["subtype"];
	switch (subtype) {
		case "initialize":
		case "interrupt":
		case "mcp_status":
			return { subtype };
		case "set_model":
			return { subtype, model: text("model") };
		case "set_permission_mode":
			return { subtype, mode: text("mode") };
		case "stop_task":
			return { subtype, task_id: text("task_id") };
		case "background_tasks":
			return {
				subtype,
				tool_use_id: f.optionalString(request.tool_use_id, `${at}.tool_use_id`),
			};
		case "mcp_reconnect":
			return { subtype, serverName: text("serverName") };
		case "mcp_toggle":
			return {
				subtype,
				serverName: text("serverName"),
				enabled: f.boolean(request.enabled, `${at}.enabled`),
			};
		default:
			subtype satisfies never;
			return undefined;
	}
}
