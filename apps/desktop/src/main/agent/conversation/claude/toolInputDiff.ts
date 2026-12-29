/**
 * The change a file tool's call asks for, read from its input: Claude's
 * `Edit` (`old_string` → `new_string`), `MultiEdit` (each of its `edits`)
 * and `Write` (the whole `content`, added). One function for the two places
 * that draw it: the call's readable view once the call is made
 * (`toolCalls.ts`, until the CLI's own patch replaces it) and the request that
 * asks whether it may be (`toolRequests.ts`).
 *
 * An edit is drawn as the lines it changes, with their context
 * (`diffHunks`), not its two strings whole. The diff has no line numbers
 * (each hunk is a bare `@@`): the input says what is replaced, not where. A
 * text's final line end ends its last line, it does not start another
 * (`splitLines`), so `"a\n"` is one line, as a file's is.
 */

import { listIn } from "../../../../model/record.js";
import { isJsonObject, type JsonValue } from "../../../../model/jsonValue.js";
import type { FileDiff } from "../../../../model/conversation.js";
import { diffHunks, type DiffHunk } from "../../../../model/lineDiff.js";

/** The tools whose input is a change to a file. */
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

/** What `name`'s call with `input` changes, or undefined for any other tool or an input with nothing to draw. */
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
