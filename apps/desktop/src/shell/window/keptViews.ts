/**
 * What a page's view was when its region left the window, for the region
 * made again (`docs/window-and-pages.md`, "Pages of Workspaces not shown
 * recently").
 *
 * The pages of a Workspace not shown recently are discarded
 * (`main/shell/livePages.ts`): their regions unmount, and shown again they
 * are made from what main keeps — a terminal's screen and history, a
 * conversation, its draft. What only the region held is how it was looked
 * at: where a conversation or a terminal was scrolled to, the group chat's
 * line not sent. That is kept here, in the document, which outlives every
 * region in it, under the page's own name: written as the region goes,
 * taken back (once) as its region is made again. As the Orchestrator's
 * board keeps its scroll per entry (`orchestratorHistory.ts`), a document
 * started over (a reload, a crash) starts from main's facts alone.
 *
 * A view at its default (a transcript following its end, a terminal at the
 * bottom, an empty line) is not kept: there is nothing to put back.
 */

const kept = new Map<string, unknown>();

/** Keep `view` as `key`'s, or forget it (`undefined`). */
export function keepView(key: string, view: unknown): void {
  if (view === undefined) kept.delete(key);
  else kept.set(key, view);
}

/** `key`'s kept view, left there: what the region made again will open on. */
export function peekView<T>(key: string): T | undefined {
  return kept.get(key) as T | undefined;
}

/** `key`'s kept view, taken: a region made again reads it once. */
export function takeView<T>(key: string): T | undefined {
  const view = kept.get(key) as T | undefined;
  kept.delete(key);
  return view;
}
