/**
 * What a Workspace's layout is (`layoutTree.ts` says it whole): tabs, a tree
 * of splits in each, a pane at every leaf; and what is read straight off it.
 */

import type { PageId } from "./pageId.js";
import {
  holdsPage,
  type PageKind,
  type PageRef,
  type PageName,
} from "./pageKinds.js";

/** Which way a split's panes stand: beside each other, or one over the other. */
export type SplitAxis = "row" | "column";

/** What turns a thing on, off, or to the other of what it is (`pane fix`, `pane broadcast`). */
export const SWITCH_WORDS = ["on", "off", "toggle"] as const;
export type SwitchWord = (typeof SWITCH_WORDS)[number];

/** The tab after this one, or before it. */
export const TAB_STEPS = ["next", "prev"] as const;
export type TabStep = (typeof TAB_STEPS)[number];

export type LayoutNode =
  | ({
      readonly kind: "pane";
      /**
       * When it was last given its page's rendering, as a count: of the
       * panes showing one page, the one given it last renders it.
       */
      readonly given?: number;
      /**
       * What it was opened over, the one shown before it last: the pane
       * holds a stack and shows its top (`push`). Each is kept alive under
       * it and comes back when what covers it ends (`pop`).
       */
      readonly under?: readonly PageRef[];
      /** Its size, kept whatever becomes of the panes around it (`PaneFixed`). */
      readonly fixed?: PaneFixed;
    } & PageRef)
  | {
      readonly kind: "split";
      readonly axis: SplitAxis;
      readonly children: readonly LayoutChild[];
      /**
       * Its two panes are bound: one unit that lives and moves together
       * (`unitOf`). Only on a split of exactly two panes.
       */
      readonly bound?: true;
    };

/**
 * A pane's fixed size (`pane fix`, Vim's 'winfixwidth' and
 * 'winfixheight'), in CSS pixels: its width while it is in a row split,
 * its height in a column split. It is kept whatever becomes of the other
 * panes — made, closed, resized, the tab evened, the window resized — and
 * changes only when the pane itself is resized: `pane resize` aimed at it,
 * or a border of it dragged (`divide`). A split's other children share
 * what it leaves (`splitShares`). Only a pane has one: a split inside a
 * split is never fixed, whatever its panes are.
 */
export interface PaneFixed {
  readonly width?: number;
  readonly height?: number;
}

/** The size a split of `axis` divides, as a pane's fixed size names it. */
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

/** Whether a split of `children` may be bound: two of them, each a pane. */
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
  readonly root: LayoutNode;
  /** The name the person gave it (`pane tab rename`); absent: its focused pane's label. */
  readonly name?: string;
  /** The pane with the keyboard in this tab. */
  readonly focused: PageId;
  /** The pane that had it before (`pane focus back`, Vim's `CTRL-W p`). */
  readonly previous?: PageId;
  /** The pane that fills the tab for now (`pane zoom`), if one does. */
  readonly zoomed?: PageId;
  /**
   * Its panes and their arrangement do not change, it is never closed
   * and keeps its position (`allowed`); a pane asked for in it is made in
   * an ordinary tab (`landing`). The keyboard, the shares and the zoom
   * still move, and a page still opens over a pane.
   */
  readonly locked?: true;
  /**
   * What the person types in one of its terminals goes to all of them
   * (`pane broadcast`, tmux's synchronize-panes): the terminals that are
   * the top page of a pane of this tab (`broadcastReceivers`). Of this run
   * only: a layout read back (`readLayout`) has it nowhere.
   */
  readonly broadcast?: true;
}

export interface WorkspaceLayout {
  /** In the order they are shown; never empty (no tabs is no layout). */
  readonly tabs: readonly LayoutTab[];
  /** The tab on screen, by index. */
  readonly active: number;
}

/** A pane's node. */
export type PaneNode = Extract<LayoutNode, { readonly kind: "pane" }>;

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

/** The panes of a tab that are seen while it is on screen: the zoomed one alone while one is. */
export function panesSeen(tab: LayoutTab): readonly PaneNode[] {
  const panes = panesOfTab(tab);
  return tab.zoomed === undefined
    ? panes
    : panes.filter((one) => one.id === tab.zoomed);
}

/** The page a pane shows, then those it covers. */
export function pagesHeld(pane: PaneNode): readonly PageRef[] {
  return [pane, ...(pane.under ?? [])];
}

/** Every page of the layout, whole, every tab's; none where nothing is laid out. */
export function allPanes(
  layout: WorkspaceLayout | undefined,
): readonly PaneNode[] {
  return layout === undefined ? [] : layout.tabs.flatMap(panesOfTab);
}

/** The panes showing a page of a kind, every tab's. */
export function panesShowing(
  layout: WorkspaceLayout,
  of: PageKind,
  page: PageName,
): readonly PageId[] {
  return allPanes(layout)
    .filter((one) => holdsPage(one, of, page))
    .map((one) => one.id);
}

/** Everything a pane covers, with the pane that covers it, every tab's. */
export function covered(
  layout: WorkspaceLayout,
): readonly { readonly ref: PageRef; readonly top: PageId }[] {
  return allPanes(layout).flatMap((one) =>
    (one.under ?? []).map((ref) => ({ ref, top: one.id })),
  );
}

/**
 * Every page the layout holds, every tab's: the one each pane shows and
 * the ones it covers. What a record kept by a page's id is kept for (a
 * terminal's grants): a terminal under an Editor window is still there.
 */
export function held(layout: WorkspaceLayout): readonly PageRef[] {
  return [...allPanes(layout), ...covered(layout).map((one) => one.ref)];
}

/** The pane of an id as the tree shows it; none without a tree, or under another page. */
export function paneShown(
  layout: WorkspaceLayout | undefined,
  id: PageId | undefined,
): PaneNode | undefined {
  return layout === undefined
    ? undefined
    : allPanes(layout).find((one) => one.id === id);
}

/** The id of every pane of the tree, those under another page too; none without a tree. */
export function paneIds(layout: WorkspaceLayout | undefined): PageId[] {
  return layout === undefined ? [] : held(layout).map((one) => one.id);
}

/**
 * The pane that holds a page of a kind: the one showing it, or the one
 * it is under. Undefined: no pane holds it. (Of a page its panes do
 * not own, the first pane showing it.)
 */
export function paneHolding(
  layout: WorkspaceLayout,
  of: PageKind,
  page: PageName,
): PageId | undefined {
  return (
    panesShowing(layout, of, page)[0] ??
    covered(layout).find((one) => holdsPage(one.ref, of, page))?.top
  );
}

/** Every page of a node, left to right, top to bottom. */
export function paneIdsOf(node: LayoutNode): readonly PageId[] {
  return node.kind === "pane"
    ? [node.id]
    : node.children.flatMap((child) => paneIdsOf(child.node));
}

/** A page, and the tab it is in. */
export interface PageInTab {
  readonly id: PageId;
  /** Its tab, by index. */
  readonly tab: number;
}

/** Every page of the layout, with its tab. */
export function panesIn(layout: WorkspaceLayout): readonly PageInTab[] {
  return layout.tabs.flatMap((tab, index) =>
    paneIdsOf(tab.root).map((id) => ({ id, tab: index })),
  );
}

/** The tab a page is in, by index; undefined when it is in none. */
export function tabIndexOf(
  layout: WorkspaceLayout,
  id: PageId,
): number | undefined {
  const index = layout.tabs.findIndex((tab) =>
    paneIdsOf(tab.root).includes(id),
  );
  return index < 0 ? undefined : index;
}

/**
 * Splits flattened and single children lifted: the one spelling of a node.
 * Nothing moves by it: what is flattened shares the room it had.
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
    axis: node.axis,
    children,
    ...(bound ? { bound: true as const } : {}),
  };
}

export function sum(children: readonly LayoutChild[]): number {
  return children.reduce((total, child) => total + child.weight, 0);
}

/** The layout of a tree that holds nothing. */
export const EMPTY_LAYOUT: WorkspaceLayout = { tabs: [], active: 0 };

/** The tab on screen, of whatever lists its tabs so; none where there is no tab. */
export function tabOnScreen<Tab>(
  tree: { readonly tabs: readonly Tab[]; readonly active: number } | undefined,
): Tab | undefined {
  return tree?.tabs[tree.active];
}

/** Whether pane `id` is in the tab on screen. */
export function onTabOnScreen(layout: WorkspaceLayout, id: PageId): boolean {
  return tabIndexOf(layout, id) === layout.active;
}

/** Whether `node` is pane `id`. */
export function isPane(node: LayoutNode, id: PageId): node is PaneNode {
  return node.kind === "pane" && node.id === id;
}

/** The pane with the keys: the tab on screen's. */
export function focusedOf(
  layout: WorkspaceLayout | undefined,
): PageId | undefined {
  return tabOnScreen(layout)?.focused;
}

/** The pane a tab gives the keys to, whole. */
export function focusedInTab(tab: LayoutTab): PaneNode | undefined {
  return panesOfTab(tab).find((one) => one.id === tab.focused);
}

/** The pane with the keys, whole. */
export function focusedPane(
  layout: WorkspaceLayout | undefined,
): PaneNode | undefined {
  const tab = tabOnScreen(layout);
  return tab === undefined ? undefined : focusedInTab(tab);
}

export type SplitNode = Extract<LayoutNode, { readonly kind: "split" }>;
