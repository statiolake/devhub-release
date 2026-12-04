/**
 * Which Workspaces keep a live Editor page (`editor.html#<workspace id>`).
 *
 * A page is a renderer with Monaco and every buffer's model in it, so one
 * per Workspace ever shown was a renderer per Workspace for the life of the
 * process. Now the pages live for the Workspaces whose エディタ was shown
 * most recently, `LIVE_EDITOR_PAGES` of them, and every one on screen (the
 * right area's tab, the Orchestrator's Editor tab) whatever the count.
 *
 * An older one is discarded only once it has sent everything (its session,
 * every modified buffer as hot exit's backup, each window's view:
 * `EditorHost.retire`); one that cannot (it runs a command, it did not
 * answer) is kept. Shown again, it is made again from what was sent, as
 * `:restart` makes it: the session, the kept buffers, and the windows'
 * views (`docs/editor.md`, "Pages kept").
 */

/** How many Editor pages are kept live, besides those on screen. */
export const LIVE_EDITOR_PAGES = 3;

/**
 * `id` first in `recency` (most recent first), the rest in order: shown
 * now, it is the most recently used.
 */
export function touched(
	recency: readonly string[],
	id: string,
): readonly string[] {
	return recency[0] === id
		? recency
		: [id, ...recency.filter((one) => one !== id)];
}

/**
 * The Workspaces whose Editor page lives: every one on screen, then the
 * most recent until there are `limit`.
 */
export function liveEditorPages(
	recency: readonly string[],
	onScreen: ReadonlySet<string>,
	limit = LIVE_EDITOR_PAGES,
): ReadonlySet<string> {
	const live = new Set(onScreen);
	for (const id of recency) {
		if (live.size >= limit) break;
		live.add(id);
	}
	return live;
}
