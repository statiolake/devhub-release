/*
 * What an Editor says to main is checked where it is declared: what is not
 * that is refused before a session is kept, a file is touched or a command
 * runs, and no refusal repeats what was given.
 */

import { describe, expect, it } from "vitest";
import { EDITOR_CALLS } from "./editor.js";
import { EDITOR_FILE_CALLS } from "./editorFiles.js";
import { PAGE_DROP_CALLS } from "./pageDrops.js";
import { PAGE_HOST_PAGE_CALLS } from "./pageHost.js";

const W1 = "550e8400-e29b-41d4-a716-4466554400b0";

/** Each of `wrong` is refused, and none of its words repeated. */
function refuses(
	{ heard }: { heard: (given: readonly unknown[]) => unknown },
	...wrong: readonly (readonly unknown[])[]
): void {
	for (const given of wrong) {
		let said: unknown;
		try {
			heard(given);
		} catch (error: unknown) {
			said = error;
		}
		expect(said, JSON.stringify(given)).toBeInstanceOf(Error);
		expect(String(said)).not.toContain("s3cret");
	}
}

describe("an Editor's commands", () => {
	it("are a name and words", () => {
		const { runBoundCommand, runEditorPane } = EDITOR_CALLS;
		expect(runBoundCommand.heard(["open_picker", ["files"]])).toEqual([
			"open_picker",
			["files"],
		]);
		refuses(runBoundCommand, [], ["open_picker"], ["open_picker", [3]]);
		expect(runEditorPane.heard([["split", "right"], true])).toEqual([
			["split", "right"],
			true,
		]);
		refuses(runEditorPane, [["split"]], ["split", true], [[1], true]);
	});

	it("are what a shell runs, with the paths `%` stands for", () => {
		const { runShell } = EDITOR_CALLS;
		const whole = { command: "sort", stdin: "b", machine: true, paths: ["a"] };
		expect(runShell.heard([1, [whole]])).toEqual([1, [whole]]);
		refuses(
			runShell,
			["1", [whole]],
			[1, whole],
			[1, [undefined]],
			[1, [{ stdin: "s3cret" }]],
			[1, [{ ...whole, stdin: 3 }]],
			[1, [{ ...whole, machine: "yes" }]],
			[1, [{ ...whole, paths: [{ start: 0, end: 2 }] }]],
			[1, [{ ...whole, paths: ["a\0b"] }]],
		);
	});
});

describe("an Editor's setting", () => {
	it("is a key, a scalar or none, and a language or none", () => {
		for (const { heard } of [
			EDITOR_CALLS.setEditorSetting,
			EDITOR_CALLS.persistEditorSetting,
		]) {
			for (const value of [true, 4, "on", null])
				expect(heard(["editor.tab_size", value, "go"])).toEqual([
					"editor.tab_size",
					value,
					"go",
				]);
			refuses(
				{ heard },
				[3, 4, null],
				["editor.tab_size", { s3cret: 1 }, null],
				["editor.tab_size", undefined, null],
				["editor.tab_size", 4],
			);
		}
	});
});

describe("what an Editor tells the person", () => {
	const { heard } = EDITOR_CALLS.reportEditorNotice;

	it("is a notice, and nothing beside it", () => {
		expect(heard([{ summary: "x", detail: "y", more: 1 }])).toEqual([
			{ summary: "x", detail: "y" },
		]);
		// An info notice (an answer asked for) keeps its level; no other is one.
		expect(heard([{ summary: "全 3 行", level: "info" }])).toEqual([
			{ summary: "全 3 行", level: "info" },
		]);
		refuses({ heard }, [], [{}], [{ summary: "x", level: "loud" }]);
	});

	it("has a handle when it has buttons", () => {
		const asked = {
			summary: "x",
			actions: [{ label: "a" }],
			handle: "event:1",
		};
		expect(heard([asked])).toEqual([asked]);
		refuses({ heard }, [{ summary: "x", actions: [{ label: "a" }] }]);
	});
});

describe("what a page asks in the quick pick", () => {
	const question = {
		title: "Files",
		question: "Delete?",
		rows: [{ label: "Yes" }, { label: "No", unavailable: "locked" }],
		input: { default: "a.ts", problem: "taken" },
	};

	it("is a question, an Editor's and an extension page's alike", () => {
		for (const { heard } of [
			EDITOR_CALLS.askEditor,
			PAGE_HOST_PAGE_CALLS.askPage,
		]) {
			expect(heard([{ ...question, more: 1 }])).toEqual([question]);
			refuses(
				{ heard },
				[],
				[{ ...question, title: undefined }],
				[{ ...question, rows: [{}] }],
				[{ ...question, input: { default: 3 } }],
			);
		}
	});
});

describe("an Editor's windows", () => {
	it("are windows, each with a buffer and where its file is", () => {
		const { tellEditorWindows } = EDITOR_CALLS;
		const one = { id: "1", label: "a.ts", buffer: 1 };
		const all = [
			one,
			{ ...one, modified: true, file: { on: "toolchain", path: "/w/a.ts" } },
			{ ...one, files: true },
		];
		expect(tellEditorWindows.heard([all])).toEqual([all]);
		refuses(
			tellEditorWindows,
			[one],
			[[undefined]],
			[[{ ...one, id: 1 }]],
			[[{ ...one, modified: false }]],
			[[{ ...one, file: { on: "machine", path: "s3cret" } }]],
			[[{ ...one, file: { on: "s3cret", path: "/w/a.ts" } }]],
		);
	});

	it("are what an ask is answered with, or why not", () => {
		const { answerEditorPane } = EDITOR_CALLS;
		for (const answer of [{ window: "2" }, { done: true }, { error: "no" }])
			expect(answerEditorPane.heard([4, answer])).toEqual([4, answer]);
		refuses(answerEditorPane, [undefined, { done: true }], [4, {}], [4]);
	});
});

describe("what an Editor sends to be kept", () => {
	it("is a modified buffer, in chunks", () => {
		const { backupEditorBuffer, discardEditorBackup } = EDITOR_CALLS;
		const buffer = {
			number: 2,
			kind: "file",
			file: { on: "machine", path: "/w/a.ts" },
			base: null,
			bom: false,
			encoding: "utf-8",
			cursor: { lineNumber: 1, column: 1 },
			chunks: ["a", "b"],
		};
		expect(backupEditorBuffer.heard([buffer])).toEqual([buffer]);
		refuses(
			backupEditorBuffer,
			[],
			[{ ...buffer, chunks: "s3cret" }],
			[{ ...buffer, file: { on: "machine", path: "s3cret" } }],
			[{ ...buffer, encoding: "s3cret" }],
		);
		expect(discardEditorBackup.heard([2])).toEqual([2]);
		refuses(discardEditorBackup, [], [1.5]);
	});

	it("is where it stood as it was flushed: views, settings and its file tree", () => {
		const { editorFlushed } = EDITOR_CALLS;
		const settings = { buffers: [], windows: [] };
		const tree = { root: "/w", expanded: ["/w/a"], cursor: "/w", scrollTop: 0 };
		expect(editorFlushed.heard([[], settings, tree])).toEqual([
			[],
			settings,
			tree,
		]);
		refuses(
			editorFlushed,
			[undefined, settings, tree],
			[[], { buffers: [] }, tree],
			[[], settings, { ...tree, expanded: [3] }],
			[[], settings, { ...tree, scrollTop: Number.NaN }],
		);
	});
});

describe("a file an Editor names", () => {
	const file = { on: "machine", path: "/w/a.ts" };
	const decoding = { fallback: "shift_jis" };

	it("is read as it says", () => {
		const { readEditorFile } = EDITOR_FILE_CALLS;
		expect(readEditorFile.heard([file, decoding])).toEqual([
			file,
			decoding,
			undefined,
			undefined,
		]);
		expect(
			readEditorFile.heard([
				{ on: "toolchain", path: "/etc/hosts" },
				{ ...decoding, encoding: "euc-jp" },
				true,
				1024,
			]),
		).toEqual([
			{ on: "toolchain", path: "/etc/hosts" },
			{ ...decoding, encoding: "euc-jp" },
			true,
			1024,
		]);
		refuses(
			readEditorFile,
			[undefined, decoding],
			[{ path: "/w/a.ts" }, decoding],
			[{ on: "machine", path: "s3cret/a.ts" }, decoding],
			[file],
			[file, { fallback: "s3cret" }],
			[file, decoding, true, "1024"],
		);
	});

	it("is written with its text, its encoding and what it was read at", () => {
		const { writeEditorFile } = EDITOR_FILE_CALLS;
		const write = {
			file,
			text: "s3cret",
			encoding: "utf-8",
			bom: false,
			hash: null,
			force: false,
		};
		expect(writeEditorFile.heard([{ ...write, more: 1 }])).toEqual([write]);
		refuses(
			writeEditorFile,
			[],
			[{ ...write, file: undefined }],
			[{ ...write, encoding: "ascii" }],
			[{ ...write, hash: undefined }],
			[{ ...write, force: undefined }],
		);
	});

	it("is followed by its side and its path", () => {
		const { watchEditorFiles, watchEditorDirectories } = EDITOR_FILE_CALLS;
		expect(watchEditorFiles.heard([[file]])).toEqual([[file]]);
		refuses(watchEditorFiles, [], [file], [["/w/a.ts"]]);
		expect(watchEditorDirectories.heard([["/w"]])).toEqual([["/w"]]);
		refuses(watchEditorDirectories, [], ["/w"], [["s3cret"]]);
	});
});

describe("the file tree's operation", () => {
	const { editorTreeOp, runEditorFileTreeEntry } = EDITOR_FILE_CALLS;
	const root = "/w";

	it("is one of its kinds, every path absolute", () => {
		for (const op of [
			{ kind: "create", root, path: "/w/a", directory: true },
			{ kind: "rename", root, from: "/w/a", to: "/w/b" },
			{ kind: "transfer", root, way: "move", paths: ["/w/a"], folder: "/w/b" },
			{
				kind: "transfer",
				root,
				way: "copy",
				paths: ["/tmp/a"],
				folder: "/w",
				outside: true,
			},
			{ kind: "trash", root, paths: ["/w/a"] },
		])
			expect(editorTreeOp.heard([{ ...op, more: 1 }])).toEqual([op]);
		refuses(
			editorTreeOp,
			[],
			[{ kind: "erase", root, paths: ["/w/a"] }],
			[{ kind: "trash", paths: ["/w/a"] }],
			[{ kind: "trash", root, paths: ["s3cret"] }],
			[{ kind: "create", root, path: "/w/a" }],
			[{ kind: "transfer", root, way: "link", paths: [], folder: "/w" }],
		);
	});

	it("only copies in what is outside the tree", () => {
		refuses(editorTreeOp, [
			{
				kind: "transfer",
				root,
				way: "move",
				paths: ["/tmp/a"],
				folder: "/w",
				outside: true,
			},
		]);
	});

	it("is an extension's, on the paths chosen", () => {
		expect(
			runEditorFileTreeEntry.heard(["o/r", "blame", "/w", ["/w/a"]]),
		).toEqual(["o/r", "blame", "/w", ["/w/a"]]);
		refuses(
			runEditorFileTreeEntry,
			["o/r", undefined, "/w", ["/w/a"]],
			["o/r", "blame", "w", ["/w/a"]],
			["o/r", "blame", "/w", []],
			["o/r", "blame", "/w", ["s3cret"]],
		);
	});
});

describe("an Editor's search", () => {
	it("is of files' names, or of a pattern in them", () => {
		const { searchEditorFiles } = EDITOR_FILE_CALLS;
		for (const search of [
			{ id: 1, kind: "files" },
			{ id: 2, kind: "grep", pattern: "a+", ignored: false },
			{ id: 3, kind: "grep", pattern: "a+", ignored: true, glob: "*.ts" },
		])
			expect(searchEditorFiles.heard([{ ...search, more: 1 }])).toEqual([
				search,
			]);
		refuses(
			searchEditorFiles,
			[],
			[{ kind: "files" }],
			[{ id: 1, kind: "grep" }],
			[{ id: 1, kind: "grep", pattern: "s3cret" }],
			[{ id: 1, kind: "grep", pattern: "s3cret", ignored: false, glob: 3 }],
		);
	});
});

describe("files dropped on an Agent's page", () => {
	it("are paths, for a Workspace or for none", () => {
		const { placeDroppedFiles } = PAGE_DROP_CALLS;
		expect(placeDroppedFiles.heard([W1, ["/tmp/a"], true])).toEqual([
			W1,
			["/tmp/a"],
			true,
		]);
		expect(placeDroppedFiles.heard([undefined, ["/tmp/a"], false])).toEqual([
			undefined,
			["/tmp/a"],
			false,
		]);
		refuses(
			placeDroppedFiles,
			[3, ["/tmp/a"], true],
			[W1, "/tmp/s3cret", true],
			[W1, ["/tmp/a"]],
		);
	});
});
