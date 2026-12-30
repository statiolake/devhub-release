import { aPageId, aPaneId, aPtyId } from "./ids.testKit.js";
import type { PageId, PtyId, SplitId, TabId } from "./ids.js";
import type { LayoutDirection } from "./layoutPlaces.js";
import {
  held,
  type LayoutNode,
  type NewPane,
  panesOfTab,
  placeOfTab,
  type WorkspaceLayout,
} from "./layoutShape.js";
import type { IntoTab, MoveTo } from "./layoutTree.js";
import type { PageContent } from "./page.js";
import { pagesById, type WorkspacePages } from "./workspacePages.js";

/** The page `aNewPane` puts in a pane of that name. */
export const pageOfPane = (pane: string): PageId => aPageId(`page-${pane}`);

export const aNewPane = (id: string): NewPane => ({
  id: aPaneId(id),
  pageId: pageOfPane(id),
});

export const ptyOfPane = (pane: string): PtyId => aPtyId(`pty-${pane}`);

/**
 * What a Workspace has when it is laid out as `layout`: what each page shows by
 * its id, or a terminal where `contents` says nothing of it.
 */
export const laidWith = (
  layout: WorkspaceLayout,
  contents: Readonly<Partial<Record<PageId, PageContent>>> = {},
): WorkspacePages => ({
  pages: pagesById(
    [...new Set(held(layout))].map((id) => ({
      id,
      content: contents[id] ?? {
        kind: "terminal",
        ptyId: ptyOfPane(id.replace(/^page-/u, "")),
      },
    })),
  ),
  layout,
});

/** The tab at `place`, from 0. */
export const tabIn = (layout: WorkspaceLayout, place: number): TabId =>
  layout.tabs[place]!.id;

export const placeOnScreen = (layout: WorkspaceLayout): number =>
  placeOfTab(layout, layout.activeId);

/** The ids of each tab's panes, tab by tab. */
export const paneIdsByTab = (layout: WorkspaceLayout) =>
  layout.tabs.map((tab) => panesOfTab(tab).map((one) => one.id));

/** The split at `path`, a child's index at each step from the tab's root. */
export function splitIn(
  layout: WorkspaceLayout,
  place: number,
  path: readonly number[] = [],
): SplitId {
  const node = path.reduce<LayoutNode>((at, index) => {
    if (at.kind === "pane") throw new Error("a pane has no children");
    return at.children[index]!.node;
  }, layout.tabs[place]!.root);
  if (node.kind === "pane") throw new Error("a pane stands there");
  return node.id;
}

export const toEdge = (side: LayoutDirection): MoveTo => ({
  kind: "edge",
  side,
});

export const toTab = (layout: WorkspaceLayout, place: number): MoveTo => ({
  kind: "tab",
  tabId: tabIn(layout, place),
});

export const beside = (pane: string, side: LayoutDirection): IntoTab => ({
  kind: "beside",
  paneId: aPaneId(pane),
  side,
});

export const tabEdge = (
  layout: WorkspaceLayout,
  place: number,
  side: LayoutDirection,
): IntoTab => ({ kind: "tab-edge", tabId: tabIn(layout, place), side });
