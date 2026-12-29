import { aWorkspaceId, aPageId } from "../../model/ids.testKit.js";
import { variantWord } from "./ports.js";
import { describe, expect, it } from "vitest";
import { OWNED } from "../../model/pageKinds.js";
import { unsavedWords, type EditorWindow } from "../../model/editorSession.js";
import { editorPages } from "./editorPages.js";

function port(windows: EditorWindow[]) {
	const asked: unknown[] = [];
	const made = editorPages({
		windows: () => windows,
		open: (workspaceId, request) => {
			asked.push({ open: workspaceId, ...request });
			return Promise.resolve(9);
		},
		save: (workspaceId, ids) => {
			asked.push({ save: workspaceId, ids });
			return Promise.resolve();
		},
		close: (workspaceId, ids, force) => {
			asked.push({ close: workspaceId, ids, force });
			return Promise.resolve();
		},
	});
	return { made, asked };
}

describe("an Editor window as a page", () => {
	it("is owned by its pane: its pages are the windows, labelled by their buffers", async () => {
		const { made } = port([
			{ id: 1, label: "a.ts", buffer: 1 },
			{ id: 2, label: "b.ts", buffer: 2, modified: true },
		]);
		expect(made.of).toBe("editor");
		expect(OWNED.editor).toBe(true);
		expect(await made.pages(aWorkspaceId("w1"))).toEqual([
			{ id: 1, label: "a.ts" },
			{ id: 2, label: "b.ts" },
		]);
	});

	it("asks the page for a window for a new pane, with the buffer and the window split from", async () => {
		const { made, asked } = port([]);
		const size = { cols: 80, rows: 24 };
		const place = { kind: "tab", focus: true } as const;
		expect(
			await made.make!(aWorkspaceId("w1"), {
				pane: aPageId("rabcdefgh"),
				size,
				place,
				editor: { buffer: 3, from: 1 },
			}),
		).toBe(9);
		expect(
			await made.make!(aWorkspaceId("w1"), {
				pane: aPageId("rabcdefgi"),
				size,
				place,
			}),
		).toBe(9);
		expect(asked).toEqual([{ open: "w1", buffer: 3, from: 1 }, { open: "w1" }]);
	});

	it("refuses to close the last windows on a modified buffer, counting every window closing with it", () => {
		const { made } = port([
			{ id: 1, label: "a.ts", buffer: 1, modified: true },
			{ id: 2, label: "a.ts", buffer: 1, modified: true },
			{ id: 3, label: "b.ts", buffer: 2 },
		]);
		const page = (id: number) => ({ id, label: "" });
		// Another window still shows it: nothing is lost.
		expect(made.refusal(aWorkspaceId("w1"), page(1), [1])).toBeUndefined();
		// Both close together: its changes would be out of reach.
		expect(made.refusal(aWorkspaceId("w1"), page(1), [1, 2])).toEqual({
			said: unsavedWords("a.ts"),
			shown: "保存していない変更",
			unsaved: {},
		});
		expect(
			made.refusal(aWorkspaceId("w1"), page(3), [1, 2, 3]),
		).toBeUndefined();
	});

	it("can keep what a close would lose where the buffer has a file", async () => {
		const { made, asked } = port([
			{
				id: 1,
				label: "a.ts",
				buffer: 1,
				modified: true,
				file: { on: "machine", path: "/w/a.ts" },
			},
			{ id: 2, label: "[無名]", buffer: 2, modified: true },
		]);
		const save = (id: number) =>
			made.refusal(aWorkspaceId("w1"), { id, label: "" }, [id])!.unsaved?.save;
		expect(save(2)).toBeUndefined();
		await save(1)!();
		expect(asked).toEqual([{ save: "w1", ids: [1] }]);
	});

	it("offers a window on a new buffer, the file tree, and one on each buffer a window shows, each a row", async () => {
		const { made } = port([
			{ id: 1, label: "a.ts", buffer: 1 },
			{ id: 2, label: "a.ts", buffer: 1 },
			{ id: 3, label: "b.ts", buffer: 2 },
			// The tree shown already: its row is the tree's own, not its buffer's.
			{ id: 4, label: "ファイル", buffer: 3, files: true },
		]);
		expect([1, 4].map((id) => made.lookOf!(aWorkspaceId("w1"), id))).toEqual([
			undefined,
			"fileTree",
		]);
		const variants = await made.variants!(aWorkspaceId("w1"));
		expect(variants.map(variantWord)).toEqual([
			"new:editor",
			"new:editor:files",
			"new:editor:buffer-1",
			"new:editor:buffer-2",
		]);
		expect(variants.map((one) => one.label)).toEqual([
			undefined,
			"ファイルツリー",
			"新しいエディタ: a.ts",
			"新しいエディタ: b.ts",
		]);
		// An Editor window that shows no file is drawn as what it is.
		expect(variants.map((one) => one.look)).toEqual([
			undefined,
			"fileTree",
			undefined,
			undefined,
		]);
		expect(variants[1]?.what).toEqual({
			kind: "new",
			of: "editor",
			editor: { buffer: "files" },
		});
		expect(variants[3]?.what).toEqual({
			kind: "new",
			of: "editor",
			editor: { buffer: 2 },
		});
	});

	it("says where a window's file lives: a terminal opened from it starts there", () => {
		const { made } = port([
			{
				id: 1,
				label: "a.ts",
				buffer: 1,
				file: { on: "machine", path: "/work/src/a.ts" },
			},
			{
				id: 2,
				label: "b.ts",
				buffer: 2,
				file: { on: "toolchain", path: "/workspace/src/b.ts" },
			},
			{ id: 3, label: "[無名]", buffer: 3 },
		]);
		const page = (id: number) => ({ id, label: "" });
		expect(made.context?.(aWorkspaceId("w1"), page(1))).toEqual({
			cwd: "/work/src",
		});
		expect(made.context?.(aWorkspaceId("w1"), page(2))).toEqual({
			container: true,
			cwd: "/workspace/src",
		});
		// A buffer of no file: the Workspace's default.
		expect(made.context?.(aWorkspaceId("w1"), page(3))).toBeUndefined();
	});

	it("lets the page drop what only the closed window held where the close was forced alone", async () => {
		const { made, asked } = port([]);
		await made.end(aWorkspaceId("w1"), 2, true);
		await made.end(aWorkspaceId("w1"), 3, false);
		expect(asked).toEqual([
			{ close: "w1", ids: [2], force: true },
			{ close: "w1", ids: [3], force: false },
		]);
	});
});
