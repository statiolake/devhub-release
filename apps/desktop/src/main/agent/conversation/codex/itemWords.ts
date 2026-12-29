/**
 * How one of Codex's items reads in the transcript: its status, its title and
 * what it gave back.
 */

import { listIn } from "../../../../model/record.js";
import { isJsonObject, type JsonValue } from "../../../../model/jsonValue.js";
import type { CollabAgentStatus } from "./protocol/v2/CollabAgentStatus.js";
import type { CollabTool, Item } from "./items.js";
import type {
	StartedWorkState,
	ToolOutput,
	ToolOutputPart,
	ToolStatus,
} from "../../../../model/conversation.js";

export const COLLAB_TITLES: Readonly<Record<CollabTool, string>> = {
	spawnAgent: "サブエージェントを始める",
	sendInput: "サブエージェントにメッセージを送る",
	resumeAgent: "サブエージェントを再開する",
	wait: "サブエージェントを待つ",
	closeAgent: "サブエージェントを閉じる",
	sendMessage: "サブエージェントにメッセージを送る",
	followupTask: "サブエージェントに続きのタスクを渡す",
	interruptAgent: "サブエージェントを中断する",
	listAgents: "サブエージェントの一覧",
};

/**
 * A status as the page draws it. `null` is a status DevHub does not know
 * (said as drift where it was read): running while the item is, and once it
 * has ended, ended without saying it succeeded.
 */
export function commandStatus(
	status: Extract<Item, { type: "commandExecution" }>["status"],
	streaming: boolean,
): ToolStatus {
	switch (status) {
		case null:
			return streaming ? "running" : "interrupted";
		case "inProgress":
			return "running";
		case "completed":
			return "succeeded";
		case "failed":
			return "failed";
		case "declined":
			return "denied";
	}
}

export function toolCallStatus(
	status: Extract<Item, { type: "mcpToolCall" }>["status"],
	streaming: boolean,
): ToolStatus {
	return commandStatus(status, streaming);
}

export function collabStatus(
	status: Extract<Item, { type: "collabAgentToolCall" }>["status"],
	streaming: boolean,
): ToolStatus {
	return status === "interrupted"
		? "interrupted"
		: commandStatus(status, streaming);
}

/** A subagent's state; `null` is a state DevHub does not know. */
export function subagentState(
	status: CollabAgentStatus | null,
): StartedWorkState {
	switch (status) {
		case null:
			return "unknown";
		case "pendingInit":
		case "running":
			return "running";
		case "completed":
		case "shutdown":
			return "succeeded";
		case "errored":
			return "failed";
		case "interrupted":
			return "interrupted";
		case "notFound":
			return "unknown";
	}
}

/**
 * An image generation's status, as upstream words it (`generating`,
 * `completed`, `failed`; the set is open): a failure says it failed whatever
 * the word, and a word DevHub does not know is the item's phase.
 */
export function imageGenerationStatus(
	item: Extract<Item, { type: "imageGeneration" }>,
	streaming: boolean,
): ToolStatus {
	if (item.failure !== null || item.status === "failed") return "failed";
	if (item.status === "completed") return "succeeded";
	return streaming ? "running" : "succeeded";
}

/** The image an image generation made: the file Codex saved, or the image it handed over. */
export function imageGenerationOutput(
	item: Extract<Item, { type: "imageGeneration" }>,
): ToolOutput | undefined {
	if (item.failure !== null) {
		return [
			{
				kind: "text",
				text:
					item.failure === "usageLimitExceeded"
						? "画像生成が使用上限に達しました。"
						: `画像生成に失敗しました (${item.failure})。`,
			},
		];
	}
	if (item.savedPath !== null) {
		return [
			{
				kind: "image",
				image: {
					mediaType: "image/*",
					source: { kind: "file", path: item.savedPath },
					label: item.savedPath,
				},
			},
		];
	}
	if (item.result !== null && item.result !== "") {
		return [
			{
				kind: "image",
				image: {
					mediaType: "image/png",
					source: { kind: "data", base64: item.result },
					label: "image",
				},
			},
		];
	}
	return item.fileId === null
		? undefined
		: [{ kind: "text", text: `Image ${item.fileId}` }];
}

/** A call's arguments, as a title reads them: an object, or nothing to read. */
export function argumentsOf(value: JsonValue): {
	readonly [key: string]: JsonValue;
} {
	return isJsonObject(value) ? value : {};
}

/** A command's output as Codex gives it: stdout and stderr as one. */
export function commandPart(
	exitCode: number | undefined,
	output: string,
): ToolOutputPart {
	return {
		kind: "command",
		exitCode,
		output,
		stderr: undefined,
		interrupted: false,
	};
}

/**
 * An MCP tool's result, as MCP content: its text and its images (which carry
 * their pixels inline), in order. A result with neither is shown as the JSON
 * it is.
 */
export function mcpParts(result: JsonValue): ToolOutput {
	const content = isJsonObject(result) ? result.content : undefined;
	const parts = listIn(content).flatMap((part): ToolOutputPart[] => {
		if (!isJsonObject(part)) return [];
		const { type, text, data, mimeType } = part;
		if (type === "text" && typeof text === "string")
			return [{ kind: "text", text }];
		if (
			type === "image" &&
			typeof data === "string" &&
			typeof mimeType === "string"
		) {
			return [
				{
					kind: "image",
					image: {
						mediaType: mimeType,
						source: { kind: "data", base64: data },
						label: "image",
					},
				},
			];
		}
		return [];
	});
	return parts.length > 0
		? parts
		: [{ kind: "text", text: JSON.stringify(result, null, 2) }];
}
