/**
 * A tool call's title, `Tool: what it does`, for any CLI: the tool's name, and
 * the one argument that says what this call does — the first of `TELLING` it
 * has, else its first argument in words — so a transcript of calls to tools
 * DevHub has never heard of still reads as what they did, not as a wall of
 * their names. A CLI whose tools DevHub knows says which argument that is
 * (`claude/tools.ts`).
 */

import { firstSaid } from "../../../model/cutText.js";
import {
	isJsonObject,
	type JsonObject,
	type JsonValue,
} from "../../../model/jsonValue.js";
import type { CallTarget, CallTitle } from "../../../model/conversation.js";

/** The arguments that most often say what a call does, most telling first. */
const TELLING = [
	"description",
	"command",
	"file_path",
	"path",
	"url",
	"query",
	"action",
	"name",
	"subject",
	"pattern",
	"prompt",
	"text",
];

export function toolTitle(name: string, input: JsonObject): CallTitle {
	return titled(
		name,
		TELLING.map((key) => firstLine(input[key])).find(
			(value) => value !== undefined,
		) ??
			Object.values(input)
				.map(firstLine)
				.find((value) => value !== undefined),
	);
}

/** An MCP server's tool is named by both. */
export function mcpToolTitle(
	server: string,
	tool: string,
	input: JsonObject,
): CallTitle {
	return toolTitle(`${server} · ${tool}`, input);
}

export function titled(name: string, what: string | undefined): CallTitle {
	return what === undefined ? { target: name } : { verb: name, target: what };
}

/** The arguments by which a tool is given its file or folder. */
const PATHS = ["file_path", "notebook_path", "path"] as const;

/** The command a call runs, else the file or folder it is given, whichever CLI made it. */
export function callTarget(input: JsonValue): CallTarget | undefined {
	if (!isJsonObject(input)) return undefined;
	const given = input;
	if (typeof given.command === "string")
		return { text: given.command, as: "command" };
	for (const key of PATHS) {
		const path = given[key];
		if (typeof path === "string") return { text: path, as: "path" };
	}
	return undefined;
}

/** A value's first line, when it is words. */
export function firstLine(value: JsonValue | undefined): string | undefined {
	if (typeof value !== "string") return undefined;
	return firstSaid(value) || undefined;
}
