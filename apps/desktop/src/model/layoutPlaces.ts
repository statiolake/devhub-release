/**
 * Where each pane is: in cells, over the area its page last measured
 * (`layOut`), and in pixels, as the page draws them (`layOutPixels`).
 */

import type { PageId } from "./pageId.js";
import type { LayoutRect, Size, GridSize } from "./geometry.js";
import type {
  LayoutNode,
  LayoutTab,
  PageInTab,
  SplitAxis,
  WorkspaceLayout,
} from "./layoutShape.js";
import { sizeAlong, tabOnScreen } from "./layoutShape.js";
import { sized, splitShares } from "./layoutShares.js";

/** Which way a pane is from another, or which edge a pane goes to. */
export type LayoutDirection = (typeof DIRECTIONS)[number];

export const DIRECTIONS = ["left", "right", "up", "down"] as const;

/** A direction, in words. */
export const DIRECTION_WORDS: Readonly<Record<LayoutDirection, string>> = {
  left: "左",
  right: "右",
  up: "上",
  down: "下",
};

/** The size of a place in the tree, as a terminal takes it. */
export const gridSizeOf = (place: Size): GridSize => ({
  cols: place.width,
  rows: place.height,
});

/** The terminal area of a Workspace, in cells, as its page last measured it. */
export interface LayoutArea extends GridSize {
  /**
   * The fewest columns a split to the left or right may leave a pane with
   * before it stacks instead (`leavesRoom`): `PANE_LEAST_WIDTH` in the
   * cells of the page's font. Absent until a page has measured: none.
   */
  readonly least?: Pick<GridSize, "cols">;
  /**
   * A cell's size in CSS pixels, in the page's font: what a fixed size
   * (`PaneFixed`, pixels) is in cells. Absent until a page has measured:
   * `DEFAULT_CELL`.
   */
  readonly cell?: Size;
}

/** A pane's extent as it is asked for: in cells, or as a part of a whole. */
export type PaneSize =
  | { readonly cells: number }
  | { readonly percent: number };

/** What a pane is made as wide and as high as; absent: as it is. */
export interface PaneResize {
  readonly width?: PaneSize;
  readonly height?: PaneSize;
}

/**
 * The narrowest pane a split to the left or right leaves, in CSS pixels:
 * the design language's "a split that would leave a pane under 240 wide
 * stacks under the pane instead" (`docs/design-language.md`). Nothing
 * bounds a pane's height: a split up or down is made as asked.
 */
export const PANE_LEAST_WIDTH = 240;

/** Until a page has measured one: what a terminal's area is taken to be. */
export const DEFAULT_AREA: LayoutArea = { cols: 160, rows: 48 };

/** Until a page has measured one: what a cell is taken to be, in pixels. */
export const DEFAULT_CELL = { width: 8, height: 16 } as const;

/** A cell's pixels along a split of `axis`. */
export function cellAlong(area: LayoutArea, axis: SplitAxis): number {
  return (area.cell ?? DEFAULT_CELL)[sizeAlong(axis)];
}

/** The least a pane not fixed keeps along a split of `axis`, in cells (`splitShares`). */
function leastAlong(area: LayoutArea, axis: SplitAxis): number {
  return axis === "row" ? (area.least?.cols ?? 1) : 1;
}

/**
 * A pane's place in its tab, in cells from the top left, under tmux's names:
 * never pixels (`LayoutRect`, `model/geometry.ts`).
 */
export interface CellRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

/** Where a pane is, as if nothing were zoomed. */
export interface PaneCells extends PageInTab, CellRect {}

export function axisOf(direction: LayoutDirection): SplitAxis {
  return direction === "left" || direction === "right" ? "row" : "column";
}

/** Where each pane of every tab is, in cells of `area`, unzoomed. */
export function layOut(
  layout: WorkspaceLayout,
  area: LayoutArea,
): readonly PaneCells[] {
  return layout.tabs.flatMap((tab, index) =>
    paneNode(tab.root, index, 0, 0, area.cols, area.rows, area),
  );
}

/** Whole extents for weights over `total` (cells, pixels), tiling it exactly, each at least `least`. */
function extents(
  weights: readonly number[],
  total: number,
  least: number,
): number[] {
  const whole = weights.reduce((a, b) => a + b, 0) || 1;
  const out: number[] = [];
  let used = 0;
  let acc = 0;
  for (const [i, weight] of weights.entries()) {
    acc += weight;
    const end =
      i === weights.length - 1 ? total : Math.round((acc / whole) * total);
    const size = Math.max(least, end - used);
    out.push(size);
    used += size;
  }
  return out;
}

/** The cells of each of a split's children along it, out of `length` (`splitShares`). */
export function splitCells(
  node: Extract<LayoutNode, { readonly kind: "split" }>,
  length: number,
  area: LayoutArea,
): number[] {
  return extents(
    splitShares(
      node,
      length,
      cellAlong(area, node.axis),
      leastAlong(area, node.axis),
    ),
    length,
    1,
  );
}

function paneNode(
  node: LayoutNode,
  tab: number,
  left: number,
  top: number,
  width: number,
  height: number,
  area: LayoutArea,
): PaneCells[] {
  if (node.kind === "pane")
    return [{ id: node.id, tab, left, top, width, height }];
  const row = node.axis === "row";
  const sizes = splitCells(node, row ? width : height, area);
  let offset = 0;
  return node.children.flatMap((child, i) => {
    const size = sizes[i]!;
    const placed = row
      ? paneNode(child.node, tab, left + offset, top, size, height, area)
      : paneNode(child.node, tab, left, top + offset, width, size, area);
    offset += size;
    return placed;
  });
}

/** The pane beside the focused one of the tab on screen, in `direction`. */
export function neighbour(
  layout: WorkspaceLayout,
  direction: LayoutDirection,
  area: LayoutArea,
): PageId | undefined {
  const tab = tabOnScreen(layout)!;
  const panes = layOut(layout, area).filter((one) => one.tab === layout.active);
  const from = panes.find((one) => one.id === tab.focused);
  if (from === undefined) return undefined;
  const across = axisOf(direction) === "row";
  // The line through the middle of the focused pane, across the way it goes.
  const middle = across
    ? from.top + from.height / 2
    : from.left + from.width / 2;
  const candidates = panes.filter((one) => {
    if (one.id === from.id) return false;
    switch (direction) {
      case "left":
        return one.left + one.width === from.left;
      case "right":
        return one.left === from.left + from.width;
      case "up":
        return one.top + one.height === from.top;
      case "down":
        return one.top === from.top + from.height;
    }
  });
  const covering = candidates.find((one) =>
    across
      ? one.top <= middle && middle < one.top + one.height
      : one.left <= middle && middle < one.left + one.width,
  );
  return (covering ?? candidates[0])?.id;
}

/** The seam after child `index` of the split at `path`, in pixels. */
export interface PixelSeam {
  /** The split, by its children's indices from the tab's root. */
  readonly path: readonly number[];
  readonly index: number;
  readonly axis: SplitAxis;
  /** The seam's own line: `seam` pixels across, the split's length long. */
  readonly line: LayoutRect;
  /** The split's children's sizes along it, in whole pixels, as drawn. */
  readonly sizes: readonly number[];
  /** The two panes it lies between are bound: drawn with the link mark. */
  readonly bound?: true;
}

/** A split's path (`PixelSeam.path`) as one word: what a drag names it by. */
export function pathKey(path: readonly number[]): string {
  return path.join(".");
}

/** A drag's sizes for one split of a tab, in pixels, laid as it leaves them. */
export interface DividedSplit {
  /** The split (`pathKey`). */
  readonly path: string;
  readonly sizes: readonly number[];
}

/**
 * Where a tab's panes go in `rect`, in whole pixels, a seam of `seam`
 * pixels between each two: the one placement every page's region and
 * the tree's own chrome are laid by (`model/windowLayout.ts`). A zoomed pane
 * takes the whole rectangle and no seam is drawn.
 */
export function layOutPixels(
  tab: LayoutTab,
  rect: LayoutRect,
  seam: number,
  dividing?: DividedSplit,
): {
  readonly panes: ReadonlyMap<PageId, LayoutRect>;
  readonly seams: readonly PixelSeam[];
} {
  if (tab.zoomed !== undefined)
    return { panes: new Map([[tab.zoomed, rect]]), seams: [] };
  const panes = new Map<PageId, LayoutRect>();
  const seams: PixelSeam[] = [];
  const walk = (node: LayoutNode, box: LayoutRect, path: readonly number[]) => {
    if (node.kind === "pane") {
      panes.set(node.id, box);
      return;
    }
    const row = node.axis === "row";
    const dragged =
      dividing?.path === pathKey(path)
        ? sized(node, dividing.sizes)
        : undefined;
    const length = row ? box.width : box.height;
    const room = Math.max(0, length - seam * (node.children.length - 1));
    const sizes = extents(
      splitShares(dragged ?? node, room, 1, row ? PANE_LEAST_WIDTH : 0),
      room,
      0,
    );
    let offset = 0;
    /** From `offset` on, `length` of the split's own direction and all of the other. */
    const across = (length: number): LayoutRect =>
      row
        ? { x: box.x + offset, y: box.y, width: length, height: box.height }
        : { x: box.x, y: box.y + offset, width: box.width, height: length };
    node.children.forEach((child, index) => {
      const size = sizes[index]!;
      const inner = across(size);
      walk(child.node, inner, [...path, index]);
      offset += size;
      if (index < node.children.length - 1) {
        const line = across(seam);
        seams.push({
          path,
          index,
          axis: node.axis,
          line,
          sizes,
          ...(node.bound === true ? { bound: true as const } : {}),
        });
        offset += seam;
      }
    });
  };
  walk(tab.root, rect, []);
  return { panes, seams };
}
