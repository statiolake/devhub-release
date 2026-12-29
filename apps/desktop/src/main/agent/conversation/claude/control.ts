/**
 * What a conversation asks of its Claude Code by a control request: the one
 * list of them and of their fields, as the CLI takes them (the usage reader's
 * are of a CLI of its own, `usageSource.ts`). The adapter writes them, and
 * reads them back from `in.log`.
 *
 * And the other way (`ClaudeAsk`): what a CLI asks of DevHub, which the
 * decoder reads.
 */

import { Place } from "../../../../model/place.js";
import type { JsonObject, JsonValue } from "../../../../model/jsonValue.js";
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

/** Where a control request's fields are, for what is wrong with one. */
const at = Place.of("control_request.request");

/** The control `request` is, its fields read by `f`; undefined for one DevHub does not write. */
export function readControl(
	request: JsonObject,
	f: Fields,
): ClaudeControl | undefined {
	const text = (key: string) => f.string(request[key], at.at(key));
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
				tool_use_id: f.optionalString(
					request.tool_use_id,
					at.at("tool_use_id"),
				),
			};
		case "mcp_reconnect":
			return { subtype, serverName: text("serverName") };
		case "mcp_toggle":
			return {
				subtype,
				serverName: text("serverName"),
				enabled: f.boolean(request.enabled, at.at("enabled")),
			};
		default:
			subtype satisfies never;
			return undefined;
	}
}

/** What a CLI asks of DevHub by a control request. */
export type ClaudeAsk =
	| {
			readonly subtype: "can_use_tool";
			readonly tool_name: string;
			readonly input: JsonObject;
			readonly permission_suggestions?: readonly JsonObject[] | undefined;
			readonly tool_use_id?: string | undefined;
			/** No public document pins its shape down: a sentence, or anything else. */
			readonly decision_reason?: JsonValue | undefined;
	  }
	| {
			readonly subtype: "elicitation";
			readonly mcp_server_name: string;
			readonly message: string;
			/** Absent: a form. */
			readonly mode?: "form" | "url" | undefined;
			readonly url?: string | undefined;
			readonly requested_schema?: JsonValue | undefined;
	  };

/** What `request` asks of DevHub, its fields read by `f`; undefined for what DevHub does not answer. */
export function readAsk(request: JsonObject, f: Fields): ClaudeAsk | undefined {
	const text = (key: string) => f.string(request[key], at.at(key));
	const subtype = text("subtype") as ClaudeAsk["subtype"];
	switch (subtype) {
		case "can_use_tool": {
			const suggestions = request.permission_suggestions;
			return {
				subtype,
				tool_name: text("tool_name"),
				input: f.object(request.input, at.at("input")),
				permission_suggestions:
					suggestions === undefined || suggestions === null
						? undefined
						: f
								.array(suggestions, at.at("permission_suggestions"))
								.map((each, index) =>
									f.object(each, at.at("permission_suggestions").item(index)),
								),
				tool_use_id: f.optionalString(
					request.tool_use_id,
					at.at("tool_use_id"),
				),
				decision_reason: request.decision_reason,
			};
		}
		case "elicitation": {
			const mode = f.optionalString(request.mode, at.at("mode"));
			if (mode !== undefined && mode !== "form" && mode !== "url")
				return f.fail(
					at.at("mode"),
					`"form" or "url", not ${JSON.stringify(mode)}`,
				);
			return {
				subtype,
				mcp_server_name: text("mcp_server_name"),
				message: text("message"),
				mode,
				url: mode === "url" ? text("url") : undefined,
				requested_schema: request.requested_schema ?? undefined,
			};
		}
		default:
			subtype satisfies never;
			return undefined;
	}
}
