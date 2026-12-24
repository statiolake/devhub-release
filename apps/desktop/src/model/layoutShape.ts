/**
 * What a Workspace's layout is (`layoutTree.ts` says it whole): tabs, a tree
 * of splits in each, a pane at every leaf; and what is read straight off it.
 */

import type { PageId } from "./pageId.js";
import { holdsPage, type PageKind, type PageRef } from "./pageKinds.js";

/** Which way a split's panes stand: beside each other, or one over the other. */
export type SplitAxis = "row" | "column";

/** What turns a thing on, off, or to the other of what it is (`pane fix`, `pane broadcast`). */
export const SWITCH_WORDS = ["on", "off", "toggle"] as const;
export type SwitchWord = (typeof SWITCH_WORDS)[number];

/** The tab after this one, or before it. */
export const TAB_STEPS = ["next", "prev"] as const;
export type TabStep = (typeof TAB_STEPS)[number];

export type LayoutNode =
  | {
      readonly kind: "pane";
      readonly id: PageId;
      readonly of: PageKind;
      /**
       * What it shows, when that is not its own id (an Agent's id, a
       * browser tab's, a page's; absent for a terminal, whose PTY has its
       * id, and an Editor window, which is its id).
       */
      readonly page?: string;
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
    }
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

/** The fixed size of `node` along a split of `axis`, in pixels, if it has one. */
export function fixedAlong(
  node: LayoutNode,
  axis: SplitAxis,
): number | undefined {
  return node.kind === "pane"
    ? node.fixed?.[axis === "row" ? "width" : "height"]
    : undefined;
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

/** Every page of the layout, whole, every tab's. */
export function allPanes(layout: WorkspaceLayout): readonly PaneNode[] {
  const out: PaneNode[] = [];
  const walk = (node: LayoutNode) => {
    if (node.kind === "pane") out.push(node);
    else for (const child of node.children) walk(child.node);
  };
  for (const tab of layout.tabs) walk(tab.root);
  return out;
}

/** The panes showing a page of a kind, every tab's. */
export function panesShowing(
  layout: WorkspaceLayout,
  of: PageKind,
  page: string,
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

/**
 * The pane that holds a page of a kind: the one showing it, or the one
 * it is under. Undefined: no pane holds it. (Of a page its panes do
 * not own, the first pane showing it.)
 */
export function paneHolding(
  layout: WorkspaceLayout,
  of: PageKind,
  page: string,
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

/** Every page of the layout, with its tab's index. */
export function panesIn(
  layout: WorkspaceLayout,
): readonly { readonly id: string; readonly tab: number }[] {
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
    if (inner.kind === "split" && inner.axis === node.axis && !inner.bound) {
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

/** The pane with the keys: the tab on screen's. */
export function focusedOf(
  layout: WorkspaceLayout | undefined,
): PageId | undefined {
  return layout?.tabs[layout.active]?.focused;
}

export type SplitNode = Extract<LayoutNode, { readonly kind: "split" }>;
