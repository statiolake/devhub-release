/**
 * Which of the panes showing a page draws it: one is live, every other a
 * dimmed placeholder.
 */

import type { PageId } from "./pageId.js";
import { withReplaced } from "./layoutShares.js";
import {
  type LayoutNode,
  allPanes,
  paneIdsOf,
  type PaneNode,
  type WorkspaceLayout,
} from "./layoutShape.js";
import { pageOfRef } from "./pageKinds.js";

export function highestGiven(layout: WorkspaceLayout): number {
  return allPanes(layout).reduce(
    (last, one) => Math.max(last, one.given ?? 0),
    0,
  );
}

/** Where a pane's page is rendered: here, or at another pane. */
export type Rendering =
  | { readonly kind: "live" }
  | { readonly kind: "dimmed"; readonly at: PageId };

/**
 * Every page's rendering. A page has one live rendering, and only
 * the panes on screen compete for it: of the panes showing it in the tab
 * on screen, the one given it last (`given`) is live and the others are
 * placeholders for it, dimmed, saying where it is. A pane in another tab
 * is no placeholder: it is live when its tab comes on screen, by this same
 * rule, and until then names the pane that draws the page now. A
 * page no pane of the tab on screen shows is drawn by the pane given
 * it last, wherever that is. A pane that closes leaves the tree, so the
 * rendering returns to the one given it before; a placeholder taken back
 * (`takeRendering`) is given it last.
 */
export function renderings(
  layout: WorkspaceLayout,
): ReadonlyMap<PageId, Rendering> {
  const all = allPanes(layout);
  const shown = layout.tabs[layout.active];
  const onScreen = new Set(shown === undefined ? [] : paneIdsOf(shown.root));
  const live = new Map<string, PaneNode>();
  for (const one of all) {
    const held = live.get(pageOfRef(one));
    const better =
      held === undefined ||
      (onScreen.has(one.id) && !onScreen.has(held.id)) ||
      (onScreen.has(one.id) === onScreen.has(held.id) &&
        (one.given ?? 0) > (held.given ?? 0));
    if (better) live.set(pageOfRef(one), one);
  }
  return new Map(
    all.map((one) => {
      const at = live.get(pageOfRef(one))!.id;
      return [
        one.id,
        at === one.id
          ? ({ kind: "live" } as const)
          : ({ kind: "dimmed", at } as const),
      ];
    }),
  );
}

/** A placeholder takes its page's rendering back: it is given it last. */
export function takeRendering(
  layout: WorkspaceLayout,
  id: PageId,
): WorkspaceLayout {
  const last = highestGiven(layout);
  const given = (root: LayoutNode): LayoutNode =>
    withReplaced(root, (node) =>
      node.kind === "pane" && node.id === id
        ? { ...node, given: last + 1 }
        : undefined,
    );
  return {
    ...layout,
    tabs: layout.tabs.map((tab) => ({ ...tab, root: given(tab.root) })),
  };
}
