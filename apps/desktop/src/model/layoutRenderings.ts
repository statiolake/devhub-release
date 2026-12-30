/**
 * Which of the panes showing a page draws it: one is live, every other a
 * dimmed placeholder.
 */

import { type PageId, type PaneId } from "./ids.js";
import { withReplaced } from "./layoutShares.js";
import {
  type LayoutNode,
  allPanes,
  paneIdsOf,
  type PaneNode,
  type WorkspaceLayout,
  tabOnScreen,
  isPane,
} from "./layoutShape.js";

export function highestGiven(layout: WorkspaceLayout): number {
  return allPanes(layout).reduce(
    (last, one) => Math.max(last, one.given ?? 0),
    0,
  );
}

/**
 * The panes that do not draw their page, each with the pane that does. A page
 * has one live rendering, and only the panes on screen compete for it: of the
 * panes showing it in the tab on screen, the one given it last (`given`) draws
 * it and the others are placeholders for it, dimmed, saying where it is. A pane
 * in another tab is no placeholder: it draws the page when its tab comes on
 * screen, by this same rule, and until then names the pane that draws it now. A
 * page no pane of the tab on screen shows is drawn by the pane given it last,
 * wherever that is. A pane that closes leaves the tree, so the rendering
 * returns to the one given it before.
 */
export function drawnElsewhere(
  layout: WorkspaceLayout,
): ReadonlyMap<PaneId, PaneId> {
  const all = allPanes(layout);
  const shown = tabOnScreen(layout);
  const onScreen = new Set(shown === undefined ? [] : paneIdsOf(shown.root));
  const live = new Map<PageId, PaneNode>();
  for (const one of all) {
    const held = live.get(one.pageId);
    const better =
      held === undefined ||
      (onScreen.has(one.id) && !onScreen.has(held.id)) ||
      (onScreen.has(one.id) === onScreen.has(held.id) &&
        (one.given ?? 0) > (held.given ?? 0));
    if (better) live.set(one.pageId, one);
  }
  return new Map(
    all.flatMap((one) => {
      const at = live.get(one.pageId)!.id;
      return at === one.id ? [] : [[one.id, at] as const];
    }),
  );
}

/** Undefined: no pane shows the page. */
export function paneDrawing(
  layout: WorkspaceLayout,
  pageId: PageId,
): PaneNode | undefined {
  const elsewhere = drawnElsewhere(layout);
  return allPanes(layout).find(
    (one) => one.pageId === pageId && !elsewhere.has(one.id),
  );
}

export function takeRendering(
  layout: WorkspaceLayout,
  id: PaneId,
): WorkspaceLayout {
  const last = highestGiven(layout);
  const given = (root: LayoutNode): LayoutNode =>
    withReplaced(root, (node) =>
      isPane(node, id) ? { ...node, given: last + 1 } : undefined,
    );
  return {
    ...layout,
    tabs: layout.tabs.map((tab) => ({ ...tab, root: given(tab.root) })),
  };
}
