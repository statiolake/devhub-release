/**
 * A Workspace's Editor windows, as a kind of page (`docs/panes.md`), each kept
 * by the Editor by its page's id: the windows its page last said, else those of
 * its kept session. The Editor keeps its buffers and windows; where a
 * window is and which one has the keyboard are the tree's. The file tree is one
 * of them, a window on the session's `files` buffer.
 */

import type { WorkspaceId } from "../../model/ids.js";
import { posix } from "node:path";
import type { BufferId } from "../../model/editorIds.js";
import { newPage } from "../../model/workspacePages.js";
import type { PageEntry, PageKindPort } from "./ports.js";
import {
	FILES_NAME,
	closeLoses,
	unsavedWords,
	UNSAVED,
} from "../../model/editorSession.js";
import type { EditorHost } from "../editorHost/editorHost.js";

export function editorPages(ports: {
	readonly windows: EditorHost["windows"];
	readonly open: EditorHost["openWindow"];
	readonly save: EditorHost["saveWindows"];
	readonly close: EditorHost["closeWindows"];
}): PageKindPort<"editor"> {
	const windowOf = (workspaceId: WorkspaceId, page: PageEntry<"editor">) =>
		ports.windows(workspaceId).find((one) => one.id === page.page.id);
	return {
		kind: "editor",
		pages: (workspaceId) =>
			Promise.resolve(
				ports.windows(workspaceId).map(({ id, number, label, files }) => ({
					page: { id, content: { kind: "editor" } },
					label,
					number,
					...(files === true ? { glyph: "fileTree" as const } : {}),
				})),
			),
		making: {
			kind: "made-first",
			make: async (workspaceId, { start }) => {
				const page = newPage({ kind: "editor" });
				await ports.open(workspaceId, page.id, start.editor);
				return page;
			},
		},
		// A new window on the same buffer, with its cursors (`:sp`, `:vs`); in
		// a tab of its own, on a new empty buffer (`:tabnew`).
		same: (_workspaceId, { page }, tab) => ({
			kind: "new",
			start: {
				kind: "editor",
				editor: tab ? { on: { kind: "new" } } : { fromId: page.id },
			},
		}),
		// Where the window's file lives: a terminal opened from it starts there.
		context: (workspaceId, page) => {
			const file = windowOf(workspaceId, page)?.file;
			return file === undefined
				? undefined
				: {
						cwd: posix.dirname(file.path),
						...(file.on === "toolchain" ? { container: true } : {}),
					};
		},
		// The file (its buffer keeps the cursor) or the file tree. A
		// container's file is not one a new window is opened on by its path.
		closed: (workspaceId, page) => {
			const window = windowOf(workspaceId, page);
			if (window?.files === true) return { kind: "editor" };
			return window?.file === undefined || window.file.on !== "machine"
				? undefined
				: { kind: "editor", path: window.file.path };
		},
		// A window on a new empty buffer, the file tree, and one on each
		// buffer a window shows (the tree's is its own row).
		variants: async (workspaceId) => {
			const shown = new Map<BufferId, string>();
			for (const one of ports.windows(workspaceId))
				if (one.files !== true && !shown.has(one.bufferId))
					shown.set(one.bufferId, one.label);
			return [
				{ start: { kind: "editor", editor: { on: { kind: "new" } } } },
				{
					glyph: "fileTree",
					word: "files",
					label: FILES_NAME,
					english: "File Tree",
					start: { kind: "editor", editor: { on: { kind: "files" } } },
				},
				...[...shown].map(([bufferId, label]) => ({
					word: `buffer-${String(bufferId)}`,
					label: `新しいエディタ: ${label}`,
					english: `New Editor Window: ${label}`,
					start: {
						kind: "editor" as const,
						editor: { on: { kind: "buffer" as const, bufferId } },
					},
				})),
			];
		},
		refusal: (workspaceId, { page }, closing) => {
			const lost = closeLoses(
				ports.windows(workspaceId),
				page.id,
				closing.map(({ id }) => id),
			);
			return lost === undefined
				? undefined
				: {
						said: unsavedWords(lost.label),
						shown: UNSAVED,
						// A buffer without a name has no file to be written to.
						unsaved:
							lost.file === undefined
								? {}
								: { save: () => ports.save(workspaceId, [page.id]) },
					};
		},
		// Forced: the page drops what only this window held. Else what was
		// typed since it was asked stays, in a buffer no window shows.
		end: (workspaceId, page, forced) =>
			ports.close(workspaceId, [page.id], forced),
	};
}
