/**
 * An item of a turn (what Codex said, ran, changed or asked of a subagent), read
 * from the protocol's `ThreadItem`.
 */

import { isJsonObject, type JsonValue } from "../../../../model/jsonValue.js";
import type { Reader } from "./reader.js";
import type { UnreadFields } from "../fieldReader.js";
import type { ImageRef } from "../../../../model/conversation.js";
import { ProtocolMismatch } from "../protocolAdapter.js";
import type { ThreadItem } from "./protocol/v2/ThreadItem.js";
import type { FileUpdateChange } from "./protocol/v2/FileUpdateChange.js";
import type { CollabAgentStatus } from "./protocol/v2/CollabAgentStatus.js";
import type { SleepItem } from "./protocol/SleepItem.js";

type Of<T extends ThreadItem["type"]> = Extract<ThreadItem, { type: T }>;

const COMMAND_STATUSES = [
	"inProgress",
	"completed",
	"failed",
	"declined",
] as const;

const TOOL_CALL_STATUSES = ["inProgress", "completed", "failed"] as const;

const COLLAB_STATUSES = [
	"inProgress",
	"completed",
	"failed",
	"interrupted",
] as const;

const COLLAB_TOOLS = [
	"spawnAgent",
	"sendInput",
	"resumeAgent",
	"wait",
	"closeAgent",
	"sendMessage",
	"followupTask",
	"interruptAgent",
	"listAgents",
] as const;

export type CollabTool = (typeof COLLAB_TOOLS)[number];

const COLLAB_AGENT_STATUSES = [
	"pendingInit",
	"running",
	"interrupted",
	"completed",
	"errored",
	"shutdown",
	"notFound",
] as const satisfies readonly CollabAgentStatus[];

const SUBAGENT_ACTIVITY = [
	"started",
	"interacted",
	"interrupted",
	"completed",
] as const;

export type UserMessageInput =
	| { readonly type: "text"; readonly text: string }
	| { readonly type: "image"; readonly image: ImageRef }
	| { readonly type: "other"; readonly label: string };

/**
 * The items the adapter draws, each as the fields it reads. Every other item
 * type the protocol names comes back as `other` with the item whole, and one
 * the protocol does not name as `unknown`: the adapter shows both, but only
 * the second is a surprise.
 */
export type Item =
	| (Pick<Of<"userMessage">, "type" | "id" | "clientId"> & {
			readonly content: readonly UserMessageInput[];
	  })
	| Pick<Of<"agentMessage">, "type" | "id" | "text">
	| Pick<Of<"plan">, "type" | "id" | "text">
	| Pick<Of<"reasoning">, "type" | "id" | "summary" | "content">
	| (Pick<
			Of<"commandExecution">,
			"type" | "id" | "command" | "cwd" | "aggregatedOutput" | "exitCode"
	  > & {
			/** Null: a status DevHub does not know (reported as drift). */
			readonly status: Of<"commandExecution">["status"] | null;
	  })
	| (Pick<Of<"fileChange">, "type" | "id"> & {
			readonly status: Of<"fileChange">["status"] | null;
			readonly changes: readonly CodexFileChange[];
	  })
	| (Pick<Of<"mcpToolCall">, "type" | "id" | "server" | "tool"> & {
			readonly status: Of<"mcpToolCall">["status"] | null;
			/** Kept only to show, so as DevHub's JSON rather than upstream's. */
			readonly arguments: JsonValue;
			readonly result: JsonValue;
			readonly error: string | null;
	  })
	| (Pick<Of<"dynamicToolCall">, "type" | "id" | "namespace" | "tool"> & {
			readonly status: Of<"dynamicToolCall">["status"] | null;
			readonly arguments: JsonValue;
			readonly output: readonly string[];
	  })
	| (Pick<
			Of<"collabAgentToolCall">,
			"type" | "id" | "tool" | "receiverThreadIds" | "prompt" | "model"
	  > & {
			readonly status: Of<"collabAgentToolCall">["status"] | null;
			/** Null: a state DevHub does not know. */
			readonly agentsStates: Readonly<Record<string, CollabAgentStatus | null>>;
	  })
	| Pick<
			Of<"subAgentActivity">,
			"type" | "id" | "kind" | "agentThreadId" | "agentPath"
	  >
	| {
			readonly type: "webSearch";
			readonly id: string;
			readonly query: string;
			/** The page opened or searched in, for a search that is not a query. */
			readonly url: string | null;
			readonly results: JsonValue;
	  }
	| {
			readonly type: "imageGeneration";
			readonly id: string;
			/** Upstream's word, which it keeps open: `generating`, `completed`, `failed`… */
			readonly status: string;
			readonly revisedPrompt: string | null;
			/** Where Codex saved the image, on the Agent's machine. */
			readonly savedPath: string | null;
			/** The image itself, base64, when Codex hands it over. */
			readonly result: string | null;
			readonly fileId: string | null;
			/** Why it failed: the kind (`usageLimitExceeded`), when it did. */
			readonly failure: string | null;
	  }
	| Pick<SleepItem & { readonly type: "sleep" }, "type" | "id" | "durationMs">
	| Pick<Of<"imageView">, "type" | "id" | "path">
	| Pick<Of<"enteredReviewMode">, "type" | "id" | "review">
	| Pick<Of<"exitedReviewMode">, "type" | "id" | "review">
	| Pick<Of<"contextCompaction">, "type" | "id">
	| {
			readonly type: "other";
			readonly itemType: ThreadItem["type"];
			readonly id: string;
			readonly raw: JsonValue;
	  }
	| {
			readonly type: "unknown";
			readonly itemType: string;
			readonly id: string;
			readonly raw: JsonValue;
	  }
	/**
	 * An item of a type DevHub reads that does not have the shape it reads
	 * (a newer Codex changed it): shown as it came, with what did not fit.
	 */
	| {
			readonly type: "unreadable";
			readonly itemType: string;
			/** Null when the item has no id to read either. */
			readonly id: string | null;
			readonly raw: JsonValue;
			readonly reason: string;
	  };

export type CodexFileChange = Pick<FileUpdateChange, "path" | "diff"> & {
	readonly kind: FileUpdateChange["kind"]["type"];
};

export function fileChange(
	r: Reader,
	value: unknown,
	path: string,
): CodexFileChange {
	const o = r.fields(value, path);
	return {
		path: r.string(o, "path", path),
		diff: r.string(o, "diff", path),
		// A kind DevHub does not know still changed the file.
		kind: r.known(
			r.fields(o["kind"], `${path}.kind`),
			"type",
			`${path}.kind`,
			["add", "delete", "update"],
			"update",
		),
	};
}

function userInput(r: Reader, value: unknown, path: string): UserMessageInput {
	const o = r.fields(value, path);
	const type = r.string(o, "type", path);
	switch (type) {
		case "text":
			return { type: "text", text: r.string(o, "text", path) };
		case "image": {
			const url = r.nullableString(o, "url", path);
			// An image the OpenAI file store holds: named, not drawable here.
			if (url === null) {
				return pictureFile(r.string(o, "fileId", path));
			}
			return {
				type: "image",
				image: imageAt(url),
			};
		}
		case "localImage": {
			return pictureFile(r.string(o, "path", path));
		}
		default:
			return {
				type: "other",
				label:
					r.nullableString(o, "name", path) ??
					r.nullableString(o, "path", path) ??
					type,
			};
	}
}

/**
 * Every item type the vendored `ThreadItem` names, and whether the adapter
 * draws it. A type upstream adds is a compile error here until it is placed.
 */
const ITEM_TYPES: { readonly [T in ThreadItem["type"]]: "drawn" | "other" } = {
	userMessage: "drawn",
	hookPrompt: "other",
	agentMessage: "drawn",
	functionCallOutput: "other",
	plan: "drawn",
	reasoning: "drawn",
	commandExecution: "drawn",
	fileChange: "drawn",
	mcpToolCall: "drawn",
	dynamicToolCall: "drawn",
	collabAgentToolCall: "drawn",
	subAgentActivity: "drawn",
	webSearch: "drawn",
	imageView: "drawn",
	sleep: "drawn",
	imageGeneration: "drawn",
	enteredReviewMode: "drawn",
	exitedReviewMode: "drawn",
	contextCompaction: "drawn",
};

function isItemType(type: string): type is ThreadItem["type"] {
	return Object.hasOwn(ITEM_TYPES, type);
}

/**
 * One item. An item of a type DevHub reads that does not have the shape it
 * reads is `unreadable`, not a mismatch: the rest of the turn, and of a
 * resumed thread's history, still reads.
 */
export function item(r: Reader, value: unknown, path: string): Item {
	try {
		return readItem(r, value, path);
	} catch (error) {
		if (!(error instanceof ProtocolMismatch)) throw error;
		const o = isJsonObject(value) ? (value as UnreadFields) : {};
		return {
			type: "unreadable",
			itemType: typeof o["type"] === "string" ? o["type"] : "?",
			id: typeof o["id"] === "string" ? o["id"] : null,
			raw: (value ?? null) as JsonValue,
			reason: error.message,
		};
	}
}

function readItem(r: Reader, value: unknown, path: string): Item {
	const o = r.fields(value, path);
	const type = r.string(o, "type", path);
	const id = r.string(o, "id", path);
	switch (type) {
		case "userMessage":
			return {
				type,
				id,
				clientId: r.nullableString(o, "clientId", path),
				content: r.array(o, "content", path, (value, at) =>
					userInput(r, value, at),
				),
			};
		case "agentMessage":
		case "plan":
			return { type, id, text: r.string(o, "text", path) };
		case "reasoning":
			return {
				type,
				id,
				summary: r.array(o, "summary", path, r.stringItem),
				content: r.array(o, "content", path, r.stringItem),
			};
		case "commandExecution":
			return {
				type,
				id,
				command: r.string(o, "command", path),
				cwd: r.string(o, "cwd", path),
				status: r.known(o, "status", path, COMMAND_STATUSES, null),
				aggregatedOutput: r.nullableString(o, "aggregatedOutput", path),
				exitCode: r.nullableNumber(o, "exitCode", path),
			};
		case "fileChange":
			return {
				type,
				id,
				status: r.known(o, "status", path, COMMAND_STATUSES, null),
				changes: r.array(o, "changes", path, (value, at) =>
					fileChange(r, value, at),
				),
			};
		case "mcpToolCall": {
			const error = o["error"];
			return {
				type,
				id,
				server: r.string(o, "server", path),
				tool: r.string(o, "tool", path),
				status: r.known(o, "status", path, TOOL_CALL_STATUSES, null),
				arguments: r.json(o, "arguments"),
				result: r.json(o, "result"),
				error:
					error === null || error === undefined
						? null
						: r.string(
								r.fields(error, `${path}.error`),
								"message",
								`${path}.error`,
							),
			};
		}
		case "dynamicToolCall":
			return {
				type,
				id,
				namespace: r.nullableString(o, "namespace", path),
				tool: r.string(o, "tool", path),
				status: r.known(o, "status", path, TOOL_CALL_STATUSES, null),
				arguments: r.json(o, "arguments"),
				output: (
					r.nullableArray(o, "contentItems", path, (content, at) => {
						const c = r.fields(content, at);
						return r.string(c, "type", at) === "inputText"
							? r.string(c, "text", at)
							: null;
					}) ?? []
				).filter((text): text is string => text !== null),
			};
		case "collabAgentToolCall": {
			// A collab tool DevHub does not know is shown as the item it is.
			const tool = r.known(o, "tool", path, COLLAB_TOOLS, null);
			if (tool === null)
				return { type: "other", itemType: type, id, raw: value as JsonValue };
			const states =
				o["agentsStates"] === undefined || o["agentsStates"] === null
					? {}
					: r.fields(o["agentsStates"], `${path}.agentsStates`);
			const agentsStates: Record<string, CollabAgentStatus | null> = {};
			for (const [threadId, state] of Object.entries(states)) {
				const at = `${path}.agentsStates.${threadId}`;
				agentsStates[threadId] = r.known(
					r.fields(state, at),
					"status",
					at,
					COLLAB_AGENT_STATUSES,
					null,
				);
			}
			return {
				type,
				id,
				tool,
				status: r.known(o, "status", path, COLLAB_STATUSES, null),
				receiverThreadIds: r.array(o, "receiverThreadIds", path, r.stringItem),
				prompt: r.nullableString(o, "prompt", path),
				model: r.nullableString(o, "model", path),
				agentsStates,
			};
		}
		case "subAgentActivity": {
			const kind = r.known(o, "kind", path, SUBAGENT_ACTIVITY, null);
			if (kind === null)
				return { type: "other", itemType: type, id, raw: value as JsonValue };
			return {
				type,
				id,
				kind,
				agentThreadId: r.string(o, "agentThreadId", path),
				agentPath: r.string(o, "agentPath", path),
			};
		}
		case "webSearch": {
			const action = o["action"];
			const a = isJsonObject(action) ? (action as UnreadFields) : {};
			return {
				type,
				id,
				query: r.nullableString(o, "query", path) ?? "",
				url: typeof a["url"] === "string" ? a["url"] : null,
				results: r.json(o, "results"),
			};
		}
		case "imageGeneration": {
			const failure = o["failure"];
			return {
				type,
				id,
				status: r.nullableString(o, "status", path) ?? "",
				revisedPrompt: r.nullableString(o, "revisedPrompt", path),
				savedPath: r.nullableString(o, "savedPath", path),
				result: r.nullableString(o, "result", path),
				fileId: r.nullableString(o, "fileId", path),
				failure:
					failure === null || failure === undefined
						? null
						: (r.nullableString(
								r.fields(failure, `${path}.failure`),
								"type",
								`${path}.failure`,
							) ?? "failed"),
			};
		}
		case "sleep":
			return {
				type,
				id,
				durationMs: r.nullableNumber(o, "durationMs", path) ?? 0,
			};
		case "imageView":
			return { type, id, path: r.string(o, "path", path) };
		case "enteredReviewMode":
		case "exitedReviewMode":
			return { type, id, review: r.string(o, "review", path) };
		case "contextCompaction":
			return { type, id };
		default:
			return isItemType(type)
				? { type: "other", itemType: type, id, raw: value as JsonValue }
				: { type: "unknown", itemType: type, id, raw: value as JsonValue };
	}
}

/**
 * An image Codex names by a URL. A data URL is the image's own bytes, which
 * can be sent again; any other is a place.
 */
export function imageAt(url: string): ImageRef {
	const inline = /^data:([^;,]+);base64,(.*)$/su.exec(url);
	return inline === null
		? { mediaType: "image/*", source: { kind: "url", url }, label: url }
		: {
				mediaType: inline[1]!,
				source: { kind: "data", base64: inline[2]! },
				label: "image",
			};
}

/** A picture sent as a file. */
function pictureFile(path: string): UserMessageInput {
	return {
		type: "image",
		image: {
			mediaType: "image/*",
			source: { kind: "file", path },
			label: path,
		},
	};
}

/** `changes` as the drawn entry and the request card hold them. */
export const fileDiffs = (
	changes: readonly CodexFileChange[],
): { readonly path: string; readonly unifiedDiff: string }[] =>
	changes.map(({ path, diff }) => ({ path, unifiedDiff: diff }));
