/**
 * Which of the panes showing a page draws it: one is live, every other a
 * dimmed placeholder.
 */

import {
  type LayoutNode,
  allPanes,
  paneIdsOf,
  type PaneNode,
  type WorkspaceLayout,
} from "./layoutShape.js";
import { pageHeld } from "./pageKinds.js";

export function highestGiven(layout: WorkspaceLayout): number {
  return allPanes(layout).reduce(
    (last, one) => Math.max(last, one.given ?? 0),
    0,
  );
}

/** Where a pane's page is rendered: here, or at another pane. */
export type Rendering =
  | { readonly kind: "live" }
  | { readonly kind: "dimmed"; readonly at: string };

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
): ReadonlyMap<string, Rendering> {
  const all = allPanes(layout);
  const shown = layout.tabs[layout.active];
  const onScreen = new Set(shown === undefined ? [] : paneIdsOf(shown.root));
  const key = (one: PaneNode) => `${one.of}\u0000${pageHeld(one)}`;
  const live = new Map<string, PaneNode>();
  for (const one of all) {
    const held = live.get(key(one));
    const better =
      held === undefined ||
      (onScreen.has(one.id) && !onScreen.has(held.id)) ||
      (onScreen.has(one.id) === onScreen.has(held.id) &&
        (one.given ?? 0) > (held.given ?? 0));
    if (better) live.set(key(one), one);
  }
  return new Map(
    all.map((one) => {
      const at = live.get(key(one))!.id;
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
  id: string,
): WorkspaceLayout {
  const last = highestGiven(layout);
  const given = (node: LayoutNode): LayoutNode =>
    node.kind === "pane"
      ? node.id === id
        ? { ...node, given: last + 1 }
        : node
      : {
          ...node,
          children: node.children.map((child) => ({
            ...child,
            node: given(child.node),
          })),
        };
  return {
    ...layout,
    tabs: layout.tabs.map((tab) => ({ ...tab, root: given(tab.root) })),
  };
}
