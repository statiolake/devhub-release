/** Claude's tool calls and what each gave back. */

import { describe, expect, it } from "vitest";
import {
	assistantLine,
	entry,
	inTurn,
	json,
	SESSION,
	stillGoesOn,
	stream,
	toolResult,
	toolUse,
} from "./adapter.testKit.js";
import type { ClaudeAdapter } from "./adapter.js";
import { noticeAccount } from "../noticeAccount.testKit.js";
import { NOTICE_WORDS } from "../../../../model/noticeWords.js";
import type { NoticeEntry, ToolEntry } from "../../../../model/conversation.js";

describe("tool calls", () => {
	it("end failed when the result is an error", () => {
		const adapter = inTurn();
		adapter.received(
			assistantLine("m", [
				toolUse("toolu_1", "Read", { file_path: "src/x.ts" }),
			]),
		);
		adapter.received(toolResult("toolu_1", "File does not exist.", true));
		expect(entry(adapter, "tool:toolu_1")).toMatchObject({
			title: "Read: src/x.ts",
			status: "failed",
			output: [{ kind: "text", text: "File does not exist." }],
		});
	});

	it("draw a result for a tool call nobody made on a call of its own, and go on", () => {
		const adapter = inTurn();
		adapter.received(toolResult("toolu_ghost", "x"));
		expect(entry(adapter, "tool:toolu_ghost")).toMatchObject({
			kind: "tool",
			status: "succeeded",
			parent: null,
		});
		stillGoesOn(adapter);
	});

	it("keep text and tool calls of one message in the order they were said", () => {
		const adapter = inTurn();
		adapter.received(
			assistantLine("m", [
				{ type: "text", text: "First." },
				toolUse("toolu_1", "Bash", { command: "ls" }),
				{ type: "text", text: "Then." },
			]),
		);
		expect(adapter.transcript.entries.slice(1).map((each) => each.id)).toEqual([
			"assistant:m:0",
			"tool:toolu_1",
			"assistant:m:2",
		]);
	});
});

// The shapes claude 2.1.331 prints under `--advisor`.
describe("the advisor's call", () => {
	const call = {
		type: "server_tool_use",
		id: "srvtoolu_a",
		name: "advisor",
		input: {},
	};
	const answer = (content: object) => ({
		type: "advisor_tool_result",
		tool_use_id: "srvtoolu_a",
		content,
	});
	const redacted = answer({
		type: "advisor_redacted_result",
		encrypted_content: "EpQE",
	});
	const warnings = (adapter: ClaudeAdapter) =>
		adapter.transcript.entries.filter((each) => each.kind === "notice");

	it("is one tool call, streamed and then said whole, ended by its result", () => {
		const adapter = inTurn();
		adapter.received(stream({ type: "message_start", message: { id: "m" } }));
		for (const [index, block] of [call, redacted].entries()) {
			adapter.received(
				stream({
					type: "content_block_start",
					index,
					content_block: block,
				}),
			);
			adapter.received(assistantLine("m", [block]));
			expect(entry(adapter, "tool:srvtoolu_a")).toMatchObject({
				tool: "advisor",
				status: index === 0 ? "running" : "succeeded",
			});
		}
		expect(adapter.transcript.entries.map((each) => each.kind)).toEqual(
			inTurn()
				.transcript.entries.map((each) => each.kind)
				.concat("tool"),
		);
		expect(warnings(adapter)).toEqual([]);
	});

	it.each([
		[
			{ type: "advisor_result", text: "Write the test first." },
			"succeeded",
			"Write the test first.",
		],
		[
			{ type: "advisor_redacted_result", encrypted_content: "EpQE" },
			"succeeded",
			"暗号化されていて",
		],
		[
			{ type: "advisor_tool_result_error", error_code: "overloaded" },
			"failed",
			"overloaded",
		],
	])("ends as its %o says, read without a stream", (content, status, said) => {
		const adapter = inTurn();
		adapter.received(assistantLine("m", [call]));
		adapter.received(assistantLine("m", [answer(content)]));
		const tool = entry(adapter, "tool:srvtoolu_a") as ToolEntry;
		expect(tool.status).toBe(status);
		expect(JSON.stringify(tool.output)).toContain(said);
		expect(warnings(adapter)).toEqual([]);
	});

	it("says an answer of another kind is unknown, and still ends the call", () => {
		const adapter = inTurn();
		adapter.received(
			assistantLine("m", [call, answer({ type: "advisor_hologram" })]),
		);
		expect(entry(adapter, "tool:srvtoolu_a")).toMatchObject({
			status: "succeeded",
		});
		expect(warnings(adapter)).toMatchObject([
			{
				text: NOTICE_WORDS.unread("Claude").text,
				detail: expect.stringContaining(
					'claude 2.1.0 printed a "advisor_tool_result/advisor_hologram" event DevHub does not know',
				),
			},
		]);
	});

	it("leaves another tool the API runs unknown", () => {
		const adapter = inTurn();
		adapter.received(
			assistantLine("m", [{ ...call, name: "hologram_search" }]),
		);
		expect(warnings(adapter)).toMatchObject([
			{
				text: NOTICE_WORDS.unread("Claude").text,
				detail: expect.stringContaining(
					'claude 2.1.0 printed a "content/server_tool_use" event DevHub does not know',
				),
			},
		]);
	});
});

describe("what a tool gave back", () => {
	/** A tool_result for `toolUseId`, with its content as the CLI gives it and the tool's own account. */
	function resultOf(
		toolUseId: string,
		content: unknown,
		{
			isError = false,
			toolUseResult,
		}: { isError?: boolean; toolUseResult?: unknown } = {},
	): string {
		return json({
			type: "user",
			message: {
				role: "user",
				content: [
					{
						type: "tool_result",
						tool_use_id: toolUseId,
						content,
						is_error: isError,
					},
				],
			},
			parent_tool_use_id: null,
			session_id: SESSION,
			...(toolUseResult === undefined
				? {}
				: { tool_use_result: toolUseResult }),
		});
	}

	function called(name: string, input: Record<string, unknown>): ClaudeAdapter {
		const adapter = inTurn();
		adapter.received(assistantLine("msg_t", [toolUse("toolu_t", name, input)]));
		return adapter;
	}

	function output(adapter: ClaudeAdapter): ToolEntry["output"] {
		return (entry(adapter, "tool:toolu_t") as ToolEntry).output;
	}

	const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk";

	const change = (adapter: ClaudeAdapter) =>
		(entry(adapter, "tool:toolu_t") as ToolEntry).change;

	it("is an Edit's change from its input while it runs, and the CLI's patch, with its line numbers, once done", () => {
		const adapter = called("Edit", {
			file_path: "/home/testuser/project/src/x.ts",
			old_string: "const a = 1;",
			new_string: "const a = 2;",
		});
		expect(change(adapter)).toEqual([
			{
				path: "/home/testuser/project/src/x.ts",
				unifiedDiff: "@@\n-const a = 1;\n+const a = 2;",
			},
		]);
		adapter.received(
			resultOf("toolu_t", "The file has been updated.", {
				toolUseResult: {
					filePath: "/home/testuser/project/src/x.ts",
					oldString: "const a = 1;",
					newString: "const a = 2;",
					structuredPatch: [
						{
							oldStart: 3,
							oldLines: 1,
							newStart: 3,
							newLines: 1,
							lines: ["-const a = 1;", "+const a = 2;"],
						},
					],
				},
			}),
		);
		expect(change(adapter)).toEqual([
			{
				path: "/home/testuser/project/src/x.ts",
				unifiedDiff: "@@ -3,1 +3,1 @@\n-const a = 1;\n+const a = 2;",
			},
		]);
		// The result's words stay its output; the change is not repeated there.
		expect(output(adapter)).toEqual([
			{ kind: "text", text: "The file has been updated." },
		]);
	});

	it("is an edit's change from its input when the CLI gave no patch: Edit, MultiEdit, and a Write of a new file", () => {
		const edit = called("Edit", {
			file_path: "src/x.ts",
			old_string: "a\nb",
			new_string: "c",
		});
		edit.received(resultOf("toolu_t", "The file has been updated."));
		expect(change(edit)).toEqual([
			{ path: "src/x.ts", unifiedDiff: "@@\n-a\n-b\n+c" },
		]);
		const multi = called("MultiEdit", {
			file_path: "src/y.ts",
			edits: [
				{ old_string: "one", new_string: "1" },
				{ old_string: "two", new_string: "2" },
			],
		});
		multi.received(resultOf("toolu_t", "Applied 2 edits."));
		expect(change(multi)).toEqual([
			{ path: "src/y.ts", unifiedDiff: "@@\n-one\n+1\n@@\n-two\n+2" },
		]);
		const write = called("Write", {
			file_path: "notes.md",
			content: "# Notes\nhi",
		});
		write.received(
			resultOf("toolu_t", "File created.", {
				toolUseResult: {
					type: "create",
					filePath: "notes.md",
					content: "# Notes\nhi",
					structuredPatch: [],
				},
			}),
		);
		expect(change(write)).toEqual([
			{ path: "notes.md", unifiedDiff: "@@\n+# Notes\n+hi" },
		]);
	});

	it("is a streamed Edit's change once its complete block says the input, and a final line end starts no line", () => {
		const adapter = inTurn();
		adapter.received(
			stream({ type: "message_start", message: { id: "msg_t" } }),
		);
		adapter.received(
			stream({
				type: "content_block_start",
				index: 0,
				content_block: {
					type: "tool_use",
					id: "toolu_t",
					name: "Edit",
					input: {},
				},
			}),
		);
		expect(change(adapter)).toBeUndefined();
		adapter.received(
			assistantLine("msg_t", [
				toolUse("toolu_t", "Edit", {
					file_path: "calc.py",
					old_string: "def add(",
					new_string: "def mul(a, b):\n    return a * b\n\ndef add(",
				}),
			]),
		);
		expect(change(adapter)).toEqual([
			{
				path: "calc.py",
				unifiedDiff: "@@\n+def mul(a, b):\n+    return a * b\n+\n def add(",
			},
		]);
		const write = called("Write", { file_path: "t.py", content: "a\nb\n" });
		expect((entry(write, "tool:toolu_t") as ToolEntry).change).toEqual([
			{ path: "t.py", unifiedDiff: "@@\n+a\n+b" },
		]);
	});

	it("is an edit's lines that change, with their context, not its two strings whole", () => {
		const edit = called("Edit", {
			file_path: "src/core/core1.ts",
			old_string: "  const shifted = doubled + 1;\n  return shifted;",
			new_string:
				"  const shifted = doubled + 1;\n  // Never below zero.\n  return Math.max(0, shifted);",
		});
		edit.received(resultOf("toolu_t", "The file has been updated."));
		expect(change(edit)).toEqual([
			{
				path: "src/core/core1.ts",
				unifiedDiff:
					"@@\n   const shifted = doubled + 1;\n-  return shifted;\n+  // Never below zero.\n+  return Math.max(0, shifted);",
			},
		]);
	});

	it("is a failed edit's own words, beside the change it meant to make", () => {
		const adapter = called("Edit", {
			file_path: "src/x.ts",
			old_string: "a",
			new_string: "b",
		});
		adapter.received(
			resultOf("toolu_t", "String to replace not found in file.", {
				isError: true,
				toolUseResult: "Error: String to replace not found in file.",
			}),
		);
		expect(output(adapter)).toEqual([
			{ kind: "text", text: "String to replace not found in file." },
		]);
		// What it meant to change is still what the call was.
		expect(change(adapter)).toEqual([
			{ path: "src/x.ts", unifiedDiff: "@@\n-a\n+b" },
		]);
	});

	it("is a command's output with stderr apart, and whether it was interrupted", () => {
		const adapter = called("Bash", { command: "make" });
		adapter.received(
			resultOf("toolu_t", "built\nwarning: old", {
				toolUseResult: {
					stdout: "built",
					stderr: "warning: old",
					interrupted: true,
					isImage: false,
				},
			}),
		);
		expect(output(adapter)).toEqual([
			{
				kind: "command",
				exitCode: undefined,
				output: "built",
				stderr: "warning: old",
				interrupted: true,
			},
		]);
	});

	it("is a failed command's exit code and output, read from the words the CLI gives the model", () => {
		const adapter = called("Bash", { command: "npm test" });
		adapter.received(
			resultOf("toolu_t", "Exit code 2\n1 test failed", {
				isError: true,
				toolUseResult: "Error: Exit code 2\n1 test failed",
			}),
		);
		expect(output(adapter)).toEqual([
			{
				kind: "command",
				exitCode: 2,
				output: "1 test failed",
				stderr: undefined,
				interrupted: false,
			},
		]);
		expect((entry(adapter, "tool:toolu_t") as ToolEntry).status).toBe("failed");
	});

	it("is output too large for the conversation, as the CLI's note of where it saved it and the start it kept", () => {
		const adapter = called("Bash", { command: "cat big.log" });
		adapter.received(
			resultOf(
				"toolu_t",
				"<persisted-output>\nOutput too large (60KB). Full output saved to: /home/testuser/.claude/out/abc.txt\n\nPreview (first 2KB):\nline 1\nline 2\n</persisted-output>",
				{
					toolUseResult: {
						stdout: "line 1\nline 2\n…",
						stderr: "",
						interrupted: false,
						persistedOutputPath: "/home/testuser/.claude/out/abc.txt",
						persistedOutputSize: 61440,
					},
				},
			),
		);
		expect(output(adapter)).toEqual([
			{
				kind: "persisted",
				note: "Output too large (60KB). Full output saved to: /home/testuser/.claude/out/abc.txt",
				path: "/home/testuser/.claude/out/abc.txt",
				preview: "line 1\nline 2",
			},
		]);
	});

	it("keeps an image and a tool reference in the order the tool gave them, beside its words", () => {
		const adapter = called("mcp__browser__screenshot", { tabId: 1 });
		adapter.received(
			resultOf(
				"toolu_t",
				[
					{ type: "text", text: "Captured the page." },
					{
						type: "image",
						source: { type: "base64", media_type: "image/png", data: PNG },
					},
					{ type: "tool_reference", tool_name: "mcp__browser__click" },
				],
				{ toolUseResult: [{ type: "text", text: "Captured the page." }] },
			),
		);
		expect(output(adapter)).toEqual([
			{ kind: "text", text: "Captured the page." },
			{
				kind: "image",
				image: {
					mediaType: "image/png",
					source: { kind: "data", base64: PNG },
					label: "image",
				},
			},
			{ kind: "reference", name: "mcp__browser__click" },
		]);
		expect(
			adapter.transcript.entries.filter((each) => each.kind === "notice"),
		).toEqual([]);
	});

	it("says once that a tool result held a block DevHub does not know, never dropping it in silence", () => {
		const adapter = called("Read", { file_path: "a.bin" });
		adapter.received(
			resultOf("toolu_t", [
				{ type: "text", text: "read" },
				{ type: "hologram", data: "…" },
			]),
		);
		const notices = adapter.transcript.entries.filter(
			(each): each is NoticeEntry => each.kind === "notice",
		);
		expect(notices.map((each) => [each.level, noticeAccount(each)])).toEqual([
			[
				"warning",
				'claude 2.1.0 printed a "tool_result/hologram" event DevHub does not know',
			],
		]);
		expect(output(adapter)).toEqual([{ kind: "text", text: "read" }]);
	});

	it("reads a result whose own account is the error's words as no launch, not as a mismatch", () => {
		const adapter = called("Agent", { description: "look", prompt: "look" });
		adapter.received(
			resultOf("toolu_t", "User rejected the call.", {
				isError: true,
				toolUseResult: "User rejected the call.",
			}),
		);
		expect(entry(adapter, "tool:toolu_t")).toMatchObject({
			status: "failed",
			spawns: { state: "failed" },
		});
	});
});

describe("a command run outside the sandbox", () => {
	it("is marked on its call, from the call's own input, and no other call is", () => {
		const adapter = inTurn();
		adapter.received(
			assistantLine("msg_s", [
				toolUse("toolu_off", "Bash", {
					command: "brew install jq",
					dangerouslyDisableSandbox: true,
				}),
				toolUse("toolu_on", "Bash", { command: "ls" }),
			]),
		);
		expect(entry(adapter, "tool:toolu_off")).toMatchObject({
			outsideSandbox: true,
		});
		expect(entry(adapter, "tool:toolu_on")).toMatchObject({
			outsideSandbox: false,
		});
	});
});

describe("a TodoWrite call", () => {
	it("carries the plan it sets, each step with its status, the one under way in its present form", () => {
		const adapter = inTurn();
		adapter.received(
			assistantLine("m", [
				toolUse("toolu_todo", "TodoWrite", {
					todos: [
						{
							content: "Read the code",
							status: "completed",
							activeForm: "Reading the code",
						},
						{
							content: "Fix the bug",
							status: "in_progress",
							activeForm: "Fixing the bug",
						},
						{
							content: "Run the tests",
							status: "pending",
							activeForm: "Running the tests",
						},
					],
				}),
			]),
		);
		expect(entry(adapter, "tool:toolu_todo")).toMatchObject({
			title: "TodoWrite: 3 件中 1 件完了",
			plan: [
				{ text: "Read the code", status: "completed" },
				{ text: "Fixing the bug", status: "in_progress" },
				{ text: "Run the tests", status: "pending" },
			],
		});
	});
});
