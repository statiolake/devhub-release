/**
 * What a Workspace's layout is (`layoutTree.ts` says it whole): tabs, a tree
 * of splits in each, a pane at every leaf; and what is read straight off it.
 */

import type { PageId, PaneId, SplitId, TabId, WorkspaceId } from "./ids.js";

/** `row`: beside each other. */
export type SplitAxis = "row" | "column";

/** What turns a thing on, off, or to the other of what it is (`pane fix`, `pane broadcast`). */
export const SWITCH_WORDS = ["on", "off", "toggle"] as const;
export type SwitchWord = (typeof SWITCH_WORDS)[number];

export const switched = (to: SwitchWord, now: boolean): boolean =>
  to === "toggle" ? !now : to === "on";

export type LayoutNode =
  | {
      readonly kind: "pane";
      readonly id: PaneId;
      /** What it shows. */
      readonly pageId: PageId;
      /**
       * When it was last given its page's rendering, as a count: of the
       * panes showing one page, the one given it last renders it.
       */
      readonly given?: number;
      /**
       * What the page was opened over, the one shown before it last. Each is
       * kept alive under it and comes back when what covers it ends
       * (`uncover`).
       */
      readonly coveredIds: readonly PageId[];
      readonly fixed?: PaneFixed;
    }
  | {
      readonly kind: "split";
      readonly id: SplitId;
      readonly axis: SplitAxis;
      readonly children: readonly LayoutChild[];
      /**
       * Its two panes are bound: one unit that lives and moves together
       * (`unitOf`). Only on a split of exactly two panes.
       */
      readonly bound?: true;
    };

/**
 * A pane's fixed size (`docs/panes.md`, "A fixed pane"), in CSS pixels: its
 * width while it is in a row split, its height in a column split. Only a pane
 * has one: a split inside a split is never fixed, whatever its panes are.
 */
export interface PaneFixed {
  readonly width?: number;
  readonly height?: number;
}

export function sizeAlong(axis: SplitAxis): "width" | "height" {
  return axis === "row" ? "width" : "height";
}

/** The fixed size of `node` along a split of `axis`, in pixels, if it has one. */
export function fixedAlong(
  node: LayoutNode,
  axis: SplitAxis,
): number | undefined {
  return node.kind === "pane" ? node.fixed?.[sizeAlong(axis)] : undefined;
}

/** Whether `node`'s children stand among those of a split of `axis` it is in: a split of that axis, not bound. */
export function flowsInto(
  node: LayoutNode,
  axis: SplitAxis,
): node is SplitNode {
  return node.kind === "split" && node.axis === axis && node.bound !== true;
}

export function mayBind(children: readonly LayoutChild[]): boolean {
  return (
    children.length === 2 &&
    children.every((child) => child.node.kind === "pane")
  );
}

export interface LayoutChild {
  readonly node: LayoutNode;
  /** Its share of the split, over the sum of its siblings' (> 0). */
  readonly weight: number;
  /**
   * Its weight in the sizes somebody gave the split, kept while the split
   * is even for a pane that came since (`cameIn`) and given back when that
   * pane is gone (`wentOut`). Absent on the pane that came, on every child
   * of a split that was even before, and once the split is sized again.
   */
  readonly had?: number;
}

export interface LayoutTab {
  readonly id: TabId;
  readonly root: LayoutNode;
  /** The name the person gave it (`pane tab rename`); absent: its focused pane's label. */
  readonly name?: string;
  readonly focusedId: PaneId;
  /** The pane that had it before (`pane focus back`, Vim's `CTRL-W p`). */
  readonly previousId?: PaneId;
  /** The pane that fills the tab for now (`pane zoom`), if one does. */
  readonly zoomedId?: PaneId;
  /**
   * Its panes and their arrangement do not change, it is never closed
   * and keeps its position (`allowed`); a pane asked for in it is made in
   * an ordinary tab (`landing`). The keyboard, the shares and the zoom
   * still move, and a page still opens over a pane.
   */
  readonly locked?: true;
  /**
   * What the person types in one of its terminals goes to all of them
   * (`broadcastReceivers`).
   */
  readonly broadcast?: true;
}

export interface WorkspaceLayout {
  /** In the order they are shown; never empty (no tabs is no layout). */
  readonly tabs: readonly LayoutTab[];
  /** The one on screen. */
  readonly activeId: TabId;
}

export type PaneNode = Extract<LayoutNode, { readonly kind: "pane" }>;

export interface PaneOfWorkspace {
  readonly workspaceId: WorkspaceId;
  readonly paneId: PaneId;
}

/** A pane to be laid out. */
export type NewPane = Pick<PaneNode, "id" | "pageId">;

/** The panes of one tab, left to right, top to bottom. */
export function panesOfTab(tab: LayoutTab): readonly PaneNode[] {
  const out: PaneNode[] = [];
  const walk = (node: LayoutNode) => {
    if (node.kind === "pane") out.push(node);
    else for (const child of node.children) walk(child.node);
  };
  walk(tab.root);
  return out;
}

export function panesSeen(tab: LayoutTab): readonly PaneNode[] {
  const panes = panesOfTab(tab);
  return tab.zoomedId === undefined
    ? panes
    : panes.filter((one) => one.id === tab.zoomedId);
}

/** The page a pane shows, then those it covers. */
export function pagesHeld(pane: PaneNode): readonly PageId[] {
  return [pane.pageId, ...pane.coveredIds];
}

export function allPanes(
  layout: WorkspaceLayout | undefined,
): readonly PaneNode[] {
  return layout === undefined ? [] : layout.tabs.flatMap(panesOfTab);
}

export function panesShowing(
  layout: WorkspaceLayout | undefined,
  pageId: PageId,
): readonly PaneNode[] {
  return allPanes(layout).filter((one) => one.pageId === pageId);
}

/**
 * Every page the layout holds, the covered ones too: a terminal under an Editor
 * window is still there.
 */
export function held(layout: WorkspaceLayout | undefined): readonly PageId[] {
  return allPanes(layout).flatMap(pagesHeld);
}

/** Undefined without a tree, or a pane of the id. */
export function paneShown(
  layout: WorkspaceLayout | undefined,
  id: PaneId | undefined,
): PaneNode | undefined {
  return layout === undefined
    ? undefined
    : allPanes(layout).find((one) => one.id === id);
}

export function paneIds(layout: WorkspaceLayout | undefined): PaneId[] {
  return allPanes(layout).map((one) => one.id);
}

/**
 * The pane showing a page, or the one it is under. Of a page shown in several,
 * the first.
 */
export function paneHolding(
  layout: WorkspaceLayout | undefined,
  pageId: PageId,
): PaneNode | undefined {
  return (
    panesShowing(layout, pageId)[0] ??
    allPanes(layout).find((one) => one.coveredIds.includes(pageId))
  );
}

export function paneIdsOf(node: LayoutNode): readonly PaneId[] {
  return node.kind === "pane"
    ? [node.id]
    : node.children.flatMap((child) => paneIdsOf(child.node));
}

export function tabWith(
  layout: WorkspaceLayout | undefined,
  id: PaneId,
): LayoutTab | undefined {
  return layout?.tabs.find((tab) => paneIdsOf(tab.root).includes(id));
}

/** Where the tab stands, from 0; -1: it is gone. */
export function placeOfTab(layout: WorkspaceLayout, id: TabId): number {
  return layout.tabs.findIndex((tab) => tab.id === id);
}

/**
 * The one spelling of a node (`layoutTree.ts`). Nothing moves by it: what is
 * flattened shares the room it had.
 */
export function normal(node: LayoutNode): LayoutNode {
  if (node.kind === "pane") return node;
  const children: LayoutChild[] = [];
  for (const child of node.children) {
    const inner = normal(child.node);
    if (flowsInto(inner, node.axis)) {
      const total = sum(inner.children);
      for (const grand of inner.children) {
        const part = grand.weight / total;
        children.push({
          node: grand.node,
          weight: child.weight * part,
          ...(child.had === undefined ? {} : { had: child.had * part }),
        });
      }
    } else children.push({ ...child, node: inner });
  }
  if (children.length === 1) return children[0]!.node;
  // A bond holds between two panes: one gone, or another inside, and it is
  // an ordinary split.
  const bound = node.bound === true && mayBind(children);
  return {
    kind: "split",
    id: node.id,
    axis: node.axis,
    children,
    ...(bound ? { bound: true as const } : {}),
  };
}

export function sum(children: readonly LayoutChild[]): number {
  return children.reduce((total, child) => total + child.weight, 0);
}

export function tabOnScreen(
  layout: WorkspaceLayout | undefined,
): LayoutTab | undefined {
  return layout?.tabs.find((tab) => tab.id === layout.activeId);
}

export function onTabOnScreen(layout: WorkspaceLayout, id: PaneId): boolean {
  return tabWith(layout, id)?.id === layout.activeId;
}

export function isPane(node: LayoutNode, id: PaneId): node is PaneNode {
  return node.kind === "pane" && node.id === id;
}

export function focusedOf(
  layout: WorkspaceLayout | undefined,
): PaneId | undefined {
  return tabOnScreen(layout)?.focusedId;
}

export function focusedInTab(tab: LayoutTab): PaneNode | undefined {
  return panesOfTab(tab).find((one) => one.id === tab.focusedId);
}

export function focusedPane(
  layout: WorkspaceLayout | undefined,
): PaneNode | undefined {
  const tab = tabOnScreen(layout);
  return tab === undefined ? undefined : focusedInTab(tab);
}

export type SplitNode = Extract<LayoutNode, { readonly kind: "split" }>;
