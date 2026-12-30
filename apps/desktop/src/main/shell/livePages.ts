/**
 * Which Workspaces have their pages in the window: the one rule for every
 * per-Workspace page (`docs/window-and-pages.md`, "Pages of Workspaces not
 * shown recently").
 *
 * An Editor page that cannot send everything (it runs a command, it did not
 * answer), or that the tree waits on (`EditorHost.asking`), is kept, and so is
 * its Workspace's every page, since its windows are panes of that tree. One
 * discarded is made again from what it sent, as `:restart` makes it
 * (`docs/editor.md`, "Pages kept").
 */

import type { WorkspaceId } from "../../model/ids.js";

/**
 * How many Workspaces keep their pages in the window, the one on screen among
 * them.
 */
export const LIVE_WORKSPACES = 4;

/** `id`, shown now, first in `recency` (most recent first). */
export function touched(
	recency: readonly WorkspaceId[],
	id: WorkspaceId,
): readonly WorkspaceId[] {
	return recency[0] === id
		? recency
		: [id, ...recency.filter((one) => one !== id)];
}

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
 * The Workspaces whose Editor page is wanted. One not wanted is flushed and
 * then discarded (`PagePublication.followPages`).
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

export function treesInWindow(
	live: ReadonlySet<WorkspaceId>,
	editorPages: ReadonlySet<WorkspaceId>,
): ReadonlySet<WorkspaceId> {
	return new Set([...live, ...editorPages]);
}
