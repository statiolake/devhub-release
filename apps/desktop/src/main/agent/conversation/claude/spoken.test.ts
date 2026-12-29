/** Which records a person speaks in, told of a record and of a line nobody parsed. */

import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { MAY_BE_SPOKEN_AWK, recordedWords } from "./spoken.js";

const user = (content: unknown, more: object = {}) => ({
	type: "user",
	...more,
	message: { role: "user", content },
});
const RECORDS: Readonly<Record<string, object>> = {
	words: user("hello"),
	blocks: user([{ type: "text", text: "hello" }]),
	"words of the marks": user('what are "isMeta":true and <task-notification>?'),
	command: user(
		"<command-name>/x</command-name><command-args>y</command-args>",
	),
	meta: user("a caveat", { isMeta: true }),
	sidechain: user("a subagent's", { isSidechain: true }),
	summary: user("so far", { isCompactSummary: true }),
	"task's end": user(
		"<task-notification><task-id>1</task-id></task-notification>",
	),
	"task's end in blocks": user([
		{
			type: "text",
			text: "<task-notification><task-id>1</task-id></task-notification>",
		},
	]),
	"tool's result": user([
		{ type: "tool_result", tool_use_id: "t", content: "ok" },
	]),
	"agent's": {
		type: "assistant",
		message: { role: "assistant", content: "a" },
	},
};

describe("a person's record of a session file", () => {
	it("is passed over unparsed only where nobody speaks in it", () => {
		const taken = execFileSync(
			"awk",
			[`${MAY_BE_SPOKEN_AWK} { print NR - 1 }`],
			{
				input: Object.values(RECORDS)
					.map((record) => `${JSON.stringify(record)}\n`)
					.join(""),
				encoding: "utf8",
			},
		)
			.split("\n")
			.filter((each) => each !== "")
			.map((at) => Object.keys(RECORDS)[Number(at)]);
		const spoken = Object.entries(RECORDS)
			.filter(([, record]) => recordedWords({ ...record })?.role === "person")
			.map(([name]) => name);
		expect(spoken).toEqual([
			"words",
			"blocks",
			"words of the marks",
			"command",
		]);
		expect(taken).toEqual(spoken);
	});
});
