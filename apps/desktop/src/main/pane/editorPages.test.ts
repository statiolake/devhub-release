import { aWorkspaceId, aPageId } from "../../model/ids.testKit.js";
import { type PageEntry, variantWord } from "./ports.js";
import { describe, expect, it } from "vitest";
import { PAGE_KIND, type PageOf } from "../../model/page.js";
import { unsavedWords, type EditorWindow } from "../../model/editorSession.js";
import type { NewEditorWindow } from "../../ipc/editor.js";
import { editorPages } from "./editorPages.js";

/** The `number`th window of the session, and its page. */
const window = (
	number: number,
	label: string,
	buffer: number,
	more: Partial<EditorWindow> = {},
): EditorWindow => ({
	id: aPageId(`p${number}`),
	number,
	label,
	bufferId: buffer,
	...more,
});
const page = (number: number): PageOf<"editor"> => ({
	id: aPageId(`p${number}`),
	content: { kind: "editor" },
});
const entry = (number: number): PageEntry<"editor"> => ({
	page: page(number),
	label: "",
});

function port(windows: EditorWindow[]) {
	const asked: unknown[] = [];
	const made = editorPages({
		windows: () => windows,
		open: (workspaceId, pageId, request) => {
			asked.push({ open: workspaceId, pageId, ...request });
			return Promise.resolve();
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
	it("lives in its pane: its pages are the windows, labelled by their buffers", async () => {
		const { made } = port([
			window(1, "a.ts", 1),
			window(2, "b.ts", 2, { modified: true }),
		]);
		expect(made.kind).toBe("editor");
		expect(PAGE_KIND.editor.livesIn).toBe("pane");
		expect(await made.pages(aWorkspaceId("w1"), [])).toEqual([
			{ page: page(1), label: "a.ts", number: 1 },
			{ page: page(2), label: "b.ts", number: 2 },
		]);
	});

	it("asks the page for a window for a new pane, with the buffer and the window split from", async () => {
		const { made, asked } = port([]);
		const { making } = made;
		if (making?.kind !== "made-first") throw new Error("not made first");
		const make = (editor: NewEditorWindow) =>
			making.make(aWorkspaceId("w1"), {
				start: { kind: "editor", editor },
				size: { cols: 80, rows: 24 },
			});
		const from = await make({
			on: { kind: "buffer", bufferId: 3 },
			fromId: aPageId("p1"),
		});
		const plain = await make({});
		expect(from.content).toEqual({ kind: "editor" });
		// The Editor keeps each window by its page's id.
		expect(asked).toEqual([
			{
				open: "w1",
				pageId: from.id,
				on: { kind: "buffer", bufferId: 3 },
				fromId: "p1",
			},
			{ open: "w1", pageId: plain.id },
		]);
		expect(plain.id).not.toBe(from.id);
	});

	it("refuses to close the last windows on a modified buffer, counting every window closing with it", () => {
		const { made } = port([
			window(1, "a.ts", 1, { modified: true }),
			window(2, "a.ts", 1, { modified: true }),
			window(3, "b.ts", 2),
		]);
		// Another window still shows it: nothing is lost.
		expect(
			made.refusal!(aWorkspaceId("w1"), entry(1), [1].map(page)),
		).toBeUndefined();
		// Both close together: its changes would be out of reach.
		expect(
			made.refusal!(aWorkspaceId("w1"), entry(1), [1, 2].map(page)),
		).toEqual({
			said: unsavedWords("a.ts"),
			shown: "保存していない変更",
			unsaved: {},
		});
		expect(
			made.refusal!(aWorkspaceId("w1"), entry(3), [1, 2, 3].map(page)),
		).toBeUndefined();
	});

	it("can keep what a close would lose where the buffer has a file", async () => {
		const { made, asked } = port([
			window(1, "a.ts", 1, {
				modified: true,
				file: { on: "machine", path: "/w/a.ts" },
			}),
			window(2, "[無名]", 2, { modified: true }),
		]);
		const save = (id: number) =>
			made.refusal!(aWorkspaceId("w1"), entry(id), [page(id)])!.unsaved?.save;
		expect(save(2)).toBeUndefined();
		await save(1)!();
		expect(asked).toEqual([{ save: "w1", ids: ["p1"] }]);
	});

	it("offers a window on a new buffer, the file tree, and one on each buffer a window shows, each a row", async () => {
		const { made } = port([
			window(1, "a.ts", 1),
			window(2, "a.ts", 1),
			window(3, "b.ts", 2),
			// The tree shown already: its row is the tree's own, not its buffer's.
			window(4, "ファイル", 3, { files: true }),
		]);
		expect(
			(await made.pages(aWorkspaceId("w1"), [])).map((one) => one.glyph),
		).toEqual([undefined, undefined, undefined, "fileTree"]);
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
		expect(variants.map((one) => one.glyph)).toEqual([
			undefined,
			"fileTree",
			undefined,
			undefined,
		]);
		expect(variants[1]?.start).toEqual({
			kind: "editor",
			editor: { on: { kind: "files" } },
		});
		expect(variants[3]?.start).toEqual({
			kind: "editor",
			editor: { on: { kind: "buffer", bufferId: 2 } },
		});
	});

	it("says where a window's file lives: a terminal opened from it starts there", () => {
		const { made } = port([
			window(1, "a.ts", 1, {
				file: { on: "machine", path: "/work/src/a.ts" },
			}),
			window(2, "b.ts", 2, {
				file: { on: "toolchain", path: "/workspace/src/b.ts" },
			}),
			window(3, "[無名]", 3),
		]);
		expect(made.context?.(aWorkspaceId("w1"), entry(1))).toEqual({
			cwd: "/work/src",
		});
		expect(made.context?.(aWorkspaceId("w1"), entry(2))).toEqual({
			container: true,
			cwd: "/workspace/src",
		});
		// A buffer of no file: the Workspace's default.
		expect(made.context?.(aWorkspaceId("w1"), entry(3))).toBeUndefined();
	});

	it("lets the page drop what only the closed window held where the close was forced alone", async () => {
		const { made, asked } = port([]);
		await made.end!(aWorkspaceId("w1"), page(2), true);
		await made.end!(aWorkspaceId("w1"), page(3), false);
		expect(asked).toEqual([
			{ close: "w1", ids: ["p2"], force: true },
			{ close: "w1", ids: ["p3"], force: false },
		]);
	});
});
