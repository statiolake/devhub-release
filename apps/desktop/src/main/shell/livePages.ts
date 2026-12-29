/**
 * Which Workspaces have their pages in the window: the one rule for every
 * per-Workspace page (`docs/window-and-pages.md`, "Pages of Workspaces not
 * shown recently").
 *
 * A Workspace's pages are its tree's regions of the window's document — its
 * tree's own UI, each terminal, Agent, browser pane and group chat at its
 * pane (`windowRegions`) — its page host's instance, and its Editor (a
 * region of its own with Monaco and every buffer's model in it). They
 * stayed in the window for every open Workspace (its tree's from the start,
 * its page host and Editor once shown), so the DOM, the pty host's views and
 * the idle work grew with the Workspaces open and visited. Now the
 * pages live for the Workspace on screen and the others shown most
 * recently, `LIVE_WORKSPACES` in all; every other Workspace's are
 * discarded. What they draw is main's and stays: the terminals' screens and
 * history in the pty host, the conversations and their drafts, the browser's
 * tabs, the group chat and its draft; shown again, each page is made again from it, and
 * what only the document held (a conversation's or a terminal's scroll) is
 * put back from the document's kept views (`shell/window/keptViews.ts`).
 *
 * The edges, each kept by its own reason:
 *
 * - An Editor page is discarded only once it has sent everything (its
 *   session — the file tree's folders and scroll among it — every modified
 *   buffer as hot exit's backup, each window's view: `EditorHost.retire`);
 *   one that cannot (it runs a command, it did not answer) is kept, and so
 *   is its Workspace's every page, since its windows are panes of that
 *   tree. One the tree waits on (`EditorHost.asking`) is kept too. Shown
 *   again, it is made again from what was sent, as `:restart` makes it
 *   (`docs/editor.md`, "Pages kept").
 * - An extension's page (`of: "page"`) is never discarded with its
 *   Workspace: what its frames hold is the extension's own, and the
 *   extension API has no way to save and restore it, so its region and its
 *   Workspace's page host stay while its pane does.
 */

import type { WorkspaceId } from "../../model/ids.js";

/**
 * How many Workspaces keep their pages in the window, the one on screen
 * among them.
 */
export const LIVE_WORKSPACES = 4;

/**
 * `id` first in `recency` (most recent first), the rest in order: shown
 * now, it is the most recently used.
 */
export function touched(
	recency: readonly WorkspaceId[],
	id: WorkspaceId,
): readonly WorkspaceId[] {
	return recency[0] === id
		? recency
		: [id, ...recency.filter((one) => one !== id)];
}

/**
 * The Workspaces whose pages live: every one on screen, then the most
 * recent until there are `limit`.
 */
export function liveWorkspaces(
	recency: readonly WorkspaceId[],
	onScreen: ReadonlySet<WorkspaceId>,
	limit = LIVE_WORKSPACES,
): ReadonlySet<WorkspaceId> {
	const live = new Set(onScreen);
	for (const id of recency) {
		if (live.size >= limit) break;
		live.add(id);
	}
	return live;
}

/**
 * The Workspaces whose Editor page is wanted: the one whose tree on screen
 * has an Editor window in any tab, each that has a page and is live (the Workspace on screen is given
 * its first one ahead: `PagePublication`), and each the tree waits on (`EditorHost.asking`). A page
 * not wanted is flushed and then discarded (`PagePublication.followPages`).
 */
export function editorPagesWanted(
	live: ReadonlySet<WorkspaceId>,
	pages: ReadonlySet<WorkspaceId>,
	editorInTree: ReadonlySet<WorkspaceId>,
	asking: ReadonlySet<WorkspaceId>,
): ReadonlySet<WorkspaceId> {
	const wanted = new Set([...editorInTree, ...asking]);
	for (const id of pages) if (live.has(id)) wanted.add(id);
	return wanted;
}

/**
 * The Workspaces whose tree's pages are in the window: the live ones, and
 * each whose Editor page is still there (being flushed, or kept because it
 * could not be): its windows are panes of that tree.
 */
export function treesInWindow(
	live: ReadonlySet<WorkspaceId>,
	editorPages: ReadonlySet<WorkspaceId>,
): ReadonlySet<WorkspaceId> {
	return new Set([...live, ...editorPages]);
}
