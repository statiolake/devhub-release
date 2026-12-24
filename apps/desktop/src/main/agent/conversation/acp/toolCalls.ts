/**
 * A tool call as an ACP agent tells of it: how it stands, what it gave back,
 * what it changes, and what a permission for it is about.
 */

import {
	isJsonObject,
	type JsonObject,
	type JsonValue,
} from "../../../../model/jsonValue.js";
import {
	contentImage,
	contentText,
	countField,
	field,
	stringField,
} from "./wire.js";
import { diffHunks } from "../../../../model/lineDiff.js";
import {
	entryId,
	type EntryId,
	type FileDiff,
	type RequestSubject,
	type ToolOutputPart,
	type ToolStatus,
} from "../../../../model/conversation.js";

/** The transcript's entry of the agent's call `callId`. */
export const callEntry = (callId: string): EntryId => entryId(`tool/${callId}`);

export function toolStatus(raw: string | undefined): ToolStatus | undefined {
	switch (raw) {
		case "pending":
		case "in_progress":
			return "running";
		case "completed":
			return "succeeded";
		case "failed":
			return "failed";
		default:
			return undefined;
	}
}

/** The unified diff of a change ACP gives as the file's text before (undefined: there was no file) and after. */
export function wholeFileDiff(
	path: string,
	before: string | undefined,
	after: string,
): string {
	return [
		`--- ${before === undefined ? "/dev/null" : path}`,
		`+++ ${path}`,
		...diffHunks(before ?? "", after).flatMap(({ header, lines }) => [
			header,
			...lines,
		]),
		"",
	].join("\n");
}

/** The changes among a call's content blocks. */
function diffsOf(content: JsonValue | undefined): FileDiff[] {
	return (Array.isArray(content) ? content : []).flatMap(
		(block): FileDiff[] => {
			if (!isJsonObject(block) || stringField(block, "type") !== "diff")
				return [];
			const path = stringField(block, "path");
			const after = stringField(block, "newText");
			if (path === undefined || after === undefined) return [];
			return [
				{
					path,
					unifiedDiff: wholeFileDiff(
						path,
						stringField(block, "oldText"),
						after,
					),
				},
			];
		},
	);
}

/** What a permission is about, as the page draws it. */
export function permissionSubject(
	call: JsonObject,
	cwd: string,
): RequestSubject {
	const kind = stringField(call, "kind");
	const raw = field(call, "rawInput");
	const input = isJsonObject(raw) ? raw : {};
	const content = field(call, "content");
	const diffs = diffsOf(content);
	if (diffs.length > 0)
		return { kind: "file-change", files: diffs, reason: undefined };
	const command = stringField(input, "command");
	if (kind === "execute" && command !== undefined) {
		return {
			kind: "command",
			command,
			cwd: stringField(input, "workdir") ?? cwd,
			reason: stringField(input, "description"),
		};
	}
	return {
		kind: "tool",
		tool: kind ?? "other",
		title: stringField(call, "title") ?? "tool",
		input,
		reason: undefined,
	};
}

export function acpToolOutput(
	content: JsonValue | undefined,
	rawOutput: JsonValue | undefined,
): ToolOutputPart[] | undefined {
	const metadata = isJsonObject(rawOutput)
		? field(rawOutput, "metadata")
		: undefined;
	if (isJsonObject(metadata) && typeof field(metadata, "exit") === "number") {
		return [
			{
				kind: "command",
				exitCode: countField(metadata, "exit"),
				output:
					stringField(metadata, "output") ??
					stringField(rawOutput as JsonObject, "output") ??
					"",
				stderr: undefined,
				interrupted: false,
			},
		];
	}
	if (!Array.isArray(content)) return undefined;
	const parts = content.flatMap((block): ToolOutputPart[] => {
		if (!isJsonObject(block) || stringField(block, "type") !== "content")
			return [];
		const given = field(block, "content");
		const image = contentImage(given);
		if (image !== undefined) return [{ kind: "image", image }];
		const words = contentText(given);
		return words === undefined ? [] : [{ kind: "text", text: words }];
	});
	return parts.length === 0 ? undefined : parts;
}

export function toolChange(
	content: JsonValue | undefined,
	rawOutput: JsonValue | undefined,
): FileDiff[] | undefined {
	const metadata = isJsonObject(rawOutput)
		? field(rawOutput, "metadata")
		: undefined;
	const filediff = isJsonObject(metadata)
		? field(metadata, "filediff")
		: undefined;
	if (isJsonObject(filediff)) {
		const file = stringField(filediff, "file");
		const patch = stringField(filediff, "patch");
		if (file !== undefined && patch !== undefined)
			return [{ path: file, unifiedDiff: patch }];
	}
	if (!Array.isArray(content)) return undefined;
	const diffs = diffsOf(content);
	return diffs.length === 0 ? undefined : diffs;
}
