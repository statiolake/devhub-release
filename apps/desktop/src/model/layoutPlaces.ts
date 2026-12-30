/**
 * Where each pane is: in cells, over the area its page last measured
 * (`layOut`), and in pixels, as the page draws them (`layOutPixels`).
 */

import { type PaneId, type SplitId, type TabId } from "./ids.js";
import type { LayoutRect, Size, GridSize } from "./geometry.js";
import {
  type LayoutNode,
  type LayoutTab,
  type SplitAxis,
  type WorkspaceLayout,
  sizeAlong,
  tabOnScreen,
} from "./layoutShape.js";
import { sized, splitShares } from "./layoutShares.js";

export type LayoutDirection = (typeof DIRECTIONS)[number];

export const DIRECTIONS = ["left", "right", "up", "down"] as const;

export const DIRECTION_WORDS: Readonly<Record<LayoutDirection, string>> = {
  left: "左",
  right: "右",
  up: "上",
  down: "下",
};

export const gridSizeOf = (place: Size): GridSize => ({
  cols: place.width,
  rows: place.height,
});

/** The terminal area of a Workspace, as its page last measured it. */
export interface LayoutArea extends GridSize {
  /**
   * The fewest columns a split to the left or right may leave a pane with
   * (`leavesRoom`): `PANE_LEAST_WIDTH` in the cells of the page's font. Absent
   * until a page has measured: none.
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
  | { readonly kind: "cells"; readonly cells: number }
  | { readonly kind: "percent"; readonly percent: number };

/** What a pane is made; absent: as it is. */
export interface PaneResize {
  readonly width?: PaneSize;
  readonly height?: PaneSize;
}

/**
 * The narrowest pane a split to the left or right leaves, in CSS pixels:
 * one that would leave less stacks under the pane instead. Nothing
 * bounds a pane's height: a split up or down is made as asked.
 */
export const PANE_LEAST_WIDTH = 240;

/** Until a page has measured one: what a terminal's area is taken to be. */
export const DEFAULT_AREA: LayoutArea = { cols: 160, rows: 48 };

/** Until a page has measured one: what a cell is taken to be, in pixels. */
export const DEFAULT_CELL = { width: 8, height: 16 } as const;

export function cellAlong(area: LayoutArea, axis: SplitAxis): number {
  return (area.cell ?? DEFAULT_CELL)[sizeAlong(axis)];
}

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
export interface PaneCells extends CellRect {
  readonly id: PaneId;
  readonly tabId: TabId;
}

export function axisOf(direction: LayoutDirection): SplitAxis {
  return direction === "left" || direction === "right" ? "row" : "column";
}

export function layOut(
  layout: WorkspaceLayout,
  area: LayoutArea,
): readonly PaneCells[] {
  return layout.tabs.flatMap((tab) =>
    paneNode(tab.root, tab.id, 0, 0, area.cols, area.rows, area),
  );
}

/** Whole extents for weights, tiling `total` exactly. */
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
  tabId: TabId,
  left: number,
  top: number,
  width: number,
  height: number,
  area: LayoutArea,
): PaneCells[] {
  if (node.kind === "pane")
    return [{ id: node.id, tabId, left, top, width, height }];
  const row = node.axis === "row";
  const sizes = splitCells(node, row ? width : height, area);
  let offset = 0;
  return node.children.flatMap((child, i) => {
    const size = sizes[i]!;
    const placed = row
      ? paneNode(child.node, tabId, left + offset, top, size, height, area)
      : paneNode(child.node, tabId, left, top + offset, width, size, area);
    offset += size;
    return placed;
  });
}

export function neighbour(
  layout: WorkspaceLayout,
  direction: LayoutDirection,
  area: LayoutArea,
): PaneId | undefined {
  const tab = tabOnScreen(layout)!;
  const panes = layOut(layout, area).filter(
    (one) => one.tabId === layout.activeId,
  );
  const from = panes.find((one) => one.id === tab.focusedId);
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
  readonly splitId: SplitId;
  readonly index: number;
  readonly axis: SplitAxis;
  /** The seam's own line: `seam` pixels across, the split's length long. */
  readonly line: LayoutRect;
  /** The split's children's sizes along it, in whole pixels, as drawn. */
  readonly sizes: readonly number[];
  readonly bound?: true;
}

/** A drag's sizes for one split of a tab, in pixels. */
export interface DividedSplit {
  readonly splitId: SplitId;
  readonly sizes: readonly number[];
}

/**
 * Where a tab's panes go in `rect`, in whole pixels, a seam of `seam` pixels
 * between each two: the one placement every page's region and the tree's own
 * chrome are laid by (`model/windowLayout.ts`).
 */
export function layOutPixels(
  tab: LayoutTab,
  rect: LayoutRect,
  seam: number,
  dividing?: DividedSplit,
): {
  readonly panes: ReadonlyMap<PaneId, LayoutRect>;
  readonly seams: readonly PixelSeam[];
} {
  if (tab.zoomedId !== undefined)
    return { panes: new Map([[tab.zoomedId, rect]]), seams: [] };
  const panes = new Map<PaneId, LayoutRect>();
  const seams: PixelSeam[] = [];
  const walk = (node: LayoutNode, box: LayoutRect) => {
    if (node.kind === "pane") {
      panes.set(node.id, box);
      return;
    }
    const row = node.axis === "row";
    const dragged =
      dividing?.splitId === node.id ? sized(node, dividing.sizes) : undefined;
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
      walk(child.node, inner);
      offset += size;
      if (index < node.children.length - 1) {
        const line = across(seam);
        seams.push({
          splitId: node.id,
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
  walk(tab.root, rect);
  return { panes, seams };
}
