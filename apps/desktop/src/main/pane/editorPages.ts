/**
 * A Workspace's Editor windows, as a kind of page (`ports.ts`,
 * `PageKindPort`; `docs/decisions/layout.md`, step 4): each window is the
 * page of a pane, by its number, owned by it. The Editor keeps its
 * buffers and windows; where a window is and which one has the keyboard
 * are the tree's.
 *
 * Its pages are the windows the Workspace's page last said, else those
 * of its kept session (`EditorHost.windows`). The file tree is one of
 * them, a window on the session's `files` buffer: made from the same
 * picker as every other page (`variants`, its row ファイルツリー), and
 * placed, moved, closed and kept as any window is. A new pane asks the page for
 * a window (made for it if the Workspace has none); a pane closed asks it
 * to let its window go, the buffer staying. A close is refused for the
 * last window on a modified buffer, as the page said it.
 */

import type { PageKindPort } from "./ports.js";
import type { EditorWindowWire } from "../../ipc/contract.js";
import { closeRefusal } from "../../model/editorSession.js";

export function editorPages(ports: {
	/** The Workspace's windows (`EditorHost.windows`). */
	readonly windows: (workspaceId: string) => readonly EditorWindowWire[];
	readonly open: (
		workspaceId: string,
		request: {
			readonly buffer?: number | "new" | "files";
			readonly from?: string;
			readonly file?: {
				readonly path: string;
				readonly line?: number;
				readonly column?: number;
			};
		},
	) => Promise<string>;
	readonly close: (
		workspaceId: string,
		windows: readonly string[],
		force: boolean,
	) => Promise<void>;
}): PageKindPort {
	return {
		of: "editor",
		pages: (workspaceId) =>
			Promise.resolve(
				ports
					.windows(workspaceId)
					.map((one) => ({ id: one.id, label: one.label })),
			),
		make: (workspaceId, request) =>
			ports.open(workspaceId, request.editor ?? {}),
		// A new window on the same buffer, with its cursors (`:sp`, `:vs`); in
		// a tab of its own, on a new empty buffer (`:tabnew`).
		same: (_workspaceId, page, tab) => ({
			kind: "new",
			of: "editor",
			editor: tab ? { buffer: "new" } : { from: page.id },
		}),
		// Where the window's file lives.
		context: (workspaceId, page) =>
			ports.windows(workspaceId).find((one) => one.id === page.id)?.context,
		// A window on a new empty buffer, the file tree, and one on each
		// buffer a window shows (the tree's is its own row).
		variants: (workspaceId) => {
			const shown = new Map<number, string>();
			for (const one of ports.windows(workspaceId))
				if (one.files !== true && !shown.has(one.buffer))
					shown.set(one.buffer, one.label);
			return [
				{
					of: "editor",
					what: { kind: "new", of: "editor", editor: { buffer: "new" } },
				},
				{
					of: "editor",
					id: "files",
					label: "ファイルツリー",
					english: "File Tree",
					what: { kind: "new", of: "editor", editor: { buffer: "files" } },
				},
				...[...shown].map(([buffer, label]) => ({
					of: "editor" as const,
					id: `buffer-${String(buffer)}`,
					label: `新しいエディタウィンドウ: ${label}`,
					english: `New Editor Window: ${label}`,
					what: {
						kind: "new" as const,
						of: "editor" as const,
						editor: { buffer },
					},
				})),
			];
		},
		refusal: (workspaceId, page, closing) => {
			const said = closeRefusal(ports.windows(workspaceId), page.id, closing);
			return said === undefined
				? undefined
				: { said, shown: "保存していない変更" };
		},
		// An end that reaches here was not refused, or was forced: the page
		// drops what only the windows closing held.
		end: (workspaceId, page) => ports.close(workspaceId, [page], true),
	};
}
