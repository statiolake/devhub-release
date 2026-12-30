/**
 * The change a file tool's call asks for, read from its input: drawn once the
 * call is made, until the CLI's own patch replaces it (`toolCalls.ts`), and in
 * the request that asks whether it may be (`toolRequests.ts`).
 *
 * The diff has no line numbers (each hunk is a bare `@@`): the input says what
 * is replaced, not where.
 */

import { listIn } from "../../../../model/record.js";
import { isJsonObject, type JsonValue } from "../../../../model/jsonValue.js";
import type { FileDiff } from "../../../../model/conversation.js";
import { diffHunks, type DiffHunk } from "../../../../model/lineDiff.js";

export const FILE_TOOLS: ReadonlySet<string> = new Set([
	"Edit",
	"MultiEdit",
	"Write",
]);

const text = (value: JsonValue | undefined): string =>
	typeof value === "string" ? value : "";

function replaced(edit: JsonValue): DiffHunk[] {
	if (!isJsonObject(edit)) return [];
	const { old_string: before, new_string: after } = edit;
	return diffHunks(text(before), text(after));
}

export function toolInputDiff(
	name: string,
	value: JsonValue,
): FileDiff | undefined {
	if (!FILE_TOOLS.has(name)) return undefined;
	if (!isJsonObject(value)) return undefined;
	const input = value;
	const path = input.file_path;
	if (typeof path !== "string") return undefined;
	const hunks =
		name === "Write"
			? diffHunks("", text(input.content))
			: name === "MultiEdit"
				? listIn(input.edits).flatMap(replaced)
				: replaced(input);
	if (hunks.length === 0) return undefined;
	return {
		path,
		unifiedDiff: hunks
			.map(({ lines }) => ["@@", ...lines].join("\n"))
			.join("\n"),
	};
}
