/**
 * What a request to run one of Claude's tools asks, in the model's words.
 */

import { describe, expect, it } from "vitest";
import { toolRequestSubject, toolTarget } from "./toolRequests.js";
import type { JsonValue } from "../../../../model/jsonValue.js";

const asked = (tool: string, input: { readonly [key: string]: JsonValue }) =>
	toolRequestSubject(tool, input, undefined);

describe("a request to run one of Claude's tools", () => {
	it("is a command, or a change to a file, where the tool is one", () => {
		expect(
			toolRequestSubject(
				"Bash",
				{ command: "ls -l", description: "一覧を見る" },
				"ls is not in the allow list",
			),
		).toEqual({
			kind: "command",
			command: "ls -l",
			cwd: undefined,
			heading: "一覧を見る",
			notes: [],
			reason: "ls is not in the allow list",
		});
		expect(
			asked("Edit", {
				file_path: "/w/a.ts",
				old_string: "a",
				new_string: "b",
				replace_all: true,
			}),
		).toEqual({
			kind: "file-change",
			files: [{ path: "/w/a.ts", unifiedDiff: "@@\n-a\n+b" }],
			heading: "ファイルを編集",
			notes: [{ text: "すべての出現箇所" }],
			reason: undefined,
		});
		expect(
			asked("Write", { file_path: "/w/b.ts", content: "x" }),
		).toMatchObject({ kind: "file-change", heading: "ファイルを書き込む" });
		// Nothing to draw of it: the file is what it acts on.
		expect(asked("Write", { file_path: "/w/b.ts", content: "" })).toMatchObject(
			{
				kind: "tool",
				target: { text: "/w/b.ts", as: "path" },
			},
		);
	});

	it.each([
		["Read", { file_path: "/w/a.ts" }, "ファイルを読む", "/w/a.ts", "path"],
		[
			"WebFetch",
			{ url: "https://example.com", prompt: "the title" },
			"Web ページを取得",
			"https://example.com",
			"text",
		],
		["WebSearch", { query: "devhub" }, "Web を検索", "devhub", "text"],
		["Glob", { pattern: "**/*.ts" }, "ファイルを探す", "**/*.ts", "text"],
		[
			"Grep",
			{ pattern: "TODO", path: "src" },
			"ファイルの内容を検索",
			"TODO",
			"text",
		],
		[
			"ExitPlanMode",
			{ plan: "# P" },
			"この計画で進めますか？",
			"# P",
			"document",
		],
	] as const)(
		"reads %s as what it does and its target",
		(tool, input, heading, text, as) => {
			expect(asked(tool, input)).toMatchObject({
				kind: "tool",
				heading,
				target: { text, as },
			});
		},
	);

	it("says what else changes the call, a note each", () => {
		const notes = (
			tool: string,
			input: { readonly [key: string]: JsonValue },
		) => {
			const subject = asked(tool, input);
			return "notes" in subject ? subject.notes : undefined;
		};
		expect(notes("Read", { file_path: "/a", offset: 10, limit: 5 })).toEqual([
			{ text: "10–14 行目" },
		]);
		expect(
			notes("Bash", { command: "make", dangerouslyDisableSandbox: true }),
		).toEqual([{ text: "サンドボックスの外", warning: true }]);
		expect(notes("Grep", { pattern: "x", path: "/w/src" })).toEqual([
			{ text: "場所: ", path: "/w/src" },
		]);
		expect(
			notes("ExitPlanMode", {
				plan: "# P",
				allowedPrompts: [{ tool: "Bash", prompt: "run tests" }],
			}),
		).toEqual([{ text: "実行の許可も求める: run tests" }]);
	});

	it("goes as its input when the shape is not the known one", () => {
		for (const [tool, input] of [
			// A key the tool is not known to take: nothing the call carries is hidden.
			["Bash", { command: "ls", surprise: true }],
			// The target missing, or not text.
			["Read", { path: "/a" }],
			["Bash", { command: ["ls"] }],
			// A tool DevHub does not know, and a name that only looks like a key.
			["mcp__x__y", { command: "ls" }],
			["toString", { command: "ls" }],
		] as const) {
			const subject = asked(tool, input);
			expect(subject).toMatchObject({ kind: "tool", tool, input });
			expect(subject).not.toHaveProperty("target");
			expect(subject).not.toHaveProperty("heading");
		}
	});
});

it("a call's target is its command, its file, or the plan it puts before the person", () => {
	expect(
		toolTarget("Bash", { command: "ls", run_in_background: true }),
	).toEqual({ text: "ls", as: "command", background: true });
	expect(toolTarget("Read", { file_path: "/a" })).toEqual({
		text: "/a",
		as: "path",
	});
	expect(toolTarget("ExitPlanMode", { plan: "# P" })).toEqual({
		text: "# P",
		as: "document",
	});
	expect(toolTarget("WebSearch", { query: "q" })).toBeUndefined();
});
