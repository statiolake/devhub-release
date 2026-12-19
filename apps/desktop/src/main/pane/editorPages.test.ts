import { variantWord } from "./ports.js";
import { describe, expect, it } from "vitest";
import { OWNED } from "../../model/layoutTree.js";
import type { EditorWindowWire } from "../../ipc/contract.js";
import { quitRefusal } from "../../model/editorSession.js";
import { editorPages } from "./editorPages.js";

function port(windows: EditorWindowWire[]) {
	const asked: unknown[] = [];
	const made = editorPages({
		windows: () => windows,
		open: (workspaceId, request) => {
			asked.push({ open: workspaceId, ...request });
			return Promise.resolve("9");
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
			{ id: "1", label: "a.ts", buffer: 1 },
			{ id: "2", label: "b.ts", buffer: 2, modified: true },
		]);
		expect(made.of).toBe("editor");
		expect(OWNED.editor).toBe(true);
		expect(await made.pages("w1")).toEqual([
			{ id: "1", label: "a.ts" },
			{ id: "2", label: "b.ts" },
		]);
	});

	it("asks the page for a window for a new pane, with the buffer and the window split from", async () => {
		const { made, asked } = port([]);
		const size = { cols: 80, rows: 24 };
		expect(
			await made.make!("w1", {
				pane: "rabcdefgh",
				size,
				editor: { buffer: 3, from: "1" },
			}),
		).toBe("9");
		expect(await made.make!("w1", { pane: "rabcdefgi", size })).toBe("9");
		expect(asked).toEqual([
			{ open: "w1", buffer: 3, from: "1" },
			{ open: "w1" },
		]);
	});

	it("refuses to close the last windows on a modified buffer, counting every window closing with it", () => {
		const { made } = port([
			{ id: "1", label: "a.ts", buffer: 1, modified: true },
			{ id: "2", label: "a.ts", buffer: 1, modified: true },
			{ id: "3", label: "b.ts", buffer: 2 },
		]);
		const page = (id: string) => ({ id, label: "" });
		// Another window still shows it: nothing is lost.
		expect(made.refusal("w1", page("1"), ["1"])).toBeUndefined();
		// Both close together: its changes would be out of reach.
		expect(made.refusal("w1", page("1"), ["1", "2"])).toEqual({
			said: quitRefusal("a.ts"),
			shown: "保存していない変更",
		});
		expect(made.refusal("w1", page("3"), ["1", "2", "3"])).toBeUndefined();
	});

	it("offers a window on a new buffer, the file tree, and one on each buffer a window shows, each a row", () => {
		const { made } = port([
			{ id: "1", label: "a.ts", buffer: 1 },
			{ id: "2", label: "a.ts", buffer: 1 },
			{ id: "3", label: "b.ts", buffer: 2 },
			// The tree shown already: its row is the tree's own, not its buffer's.
			{ id: "4", label: "ファイル", buffer: 3, files: true },
		]);
		const variants = made.variants?.("w1") ?? [];
		expect(variants.map(variantWord)).toEqual([
			"new:editor",
			"new:editor:files",
			"new:editor:buffer-1",
			"new:editor:buffer-2",
		]);
		expect(variants.map((one) => one.label)).toEqual([
			undefined,
			"ファイルツリー",
			"新しいエディタウィンドウ: a.ts",
			"新しいエディタウィンドウ: b.ts",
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
			{ id: "1", label: "a.ts", buffer: 1, context: { cwd: "/work/src" } },
			{
				id: "2",
				label: "b.ts",
				buffer: 2,
				context: { container: true, cwd: "/workspace/src" },
			},
			{ id: "3", label: "[No Name]", buffer: 3 },
		]);
		const page = (id: string) => ({ id, label: "" });
		expect(made.context?.("w1", page("1"))).toEqual({ cwd: "/work/src" });
		expect(made.context?.("w1", page("2"))).toEqual({
			container: true,
			cwd: "/workspace/src",
		});
		// A buffer of no file: the Workspace's default.
		expect(made.context?.("w1", page("3"))).toBeUndefined();
	});

	it("lets the page drop what only the closed window held", async () => {
		const { made, asked } = port([]);
		await made.end("w1", "2");
		expect(asked).toEqual([{ close: "w1", ids: ["2"], force: true }]);
	});
});
