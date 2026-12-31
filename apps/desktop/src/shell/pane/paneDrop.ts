/**
 * Where a pane dragged by its handle's grip, or a tab dragged out of the
 * strip, would land (`docs/design-language.md`, "Dragging a pane"), and the
 * `pane` command that is. Pure but for `tabDropAt`, which reads the strip.
 */

import { tabNumber } from "../../model/tabNames";
import { sameJson } from "../../model/jsonValue";
import type { PaneId, TabId } from "../../model/ids";
import {
  DIRECTION_WORDS,
  layOutPixels,
  type LayoutDirection,
} from "../../model/layoutPlaces";
import { joinTab, LayoutRefusal, move, unitOf } from "../../model/layoutTree";
import {
  paneIdsOf,
  placeOfTab,
  tabWith,
  type WorkspaceLayout,
  onTabOnScreen,
} from "../../model/layoutShape";
import { within, type LayoutRect, type Point } from "../../model/geometry";
import { STANDING_TAB } from "../components/tabStrip/standingTab";
import { PANE_SEAM } from "../../model/windowLayout";

/** On a pane: beside it, in its place, or (`page`) the page there takes it. */
export type PaneDropWhere = LayoutDirection | "swap" | "page";

/** In the tab strip: a tab there, or a new one at its end. */
export type StripDrop =
  | { readonly kind: "tab"; readonly tabId: TabId }
  | { readonly kind: "new-tab" };

/** What is dragged: a pane by its grip, or a whole tab out of the strip. */
export type PaneDragSource =
  | { readonly kind: "pane"; readonly paneId: PaneId }
  | { readonly kind: "tab"; readonly tabId: TabId };

export type PaneDrop =
  | {
      readonly kind: "pane";
      readonly paneId: PaneId;
      readonly where: PaneDropWhere;
    }
  /** A whole side of the tab on screen. */
  | { readonly kind: "edge"; readonly side: LayoutDirection }
  | StripDrop;

/** The panes that move with `source`; undefined: it is there no more. */
export function panesInAir(
  layout: WorkspaceLayout,
  source: PaneDragSource,
): readonly PaneId[] | undefined {
  if (source.kind === "pane") return unitOf(layout, source.paneId);
  const tab = layout.tabs.find((one) => one.id === source.tabId);
  return tab && paneIdsOf(tab.root);
}

/** The tab of the strip under the point, or the strip's end; none elsewhere. */
export function tabDropAt(
  root: HTMLElement | null,
  layout: WorkspaceLayout,
  point: Point,
): StripDrop | undefined {
  const strip = root?.querySelector(".devhub-tabs");
  if (strip == null) return undefined;
  const box = strip.getBoundingClientRect();
  if (!within(point, box)) return undefined;
  const { x } = point;
  const tabs = [...strip.querySelectorAll(STANDING_TAB)];
  const at = tabs.findIndex((one) => {
    const r = one.getBoundingClientRect();
    return x >= r.left && x <= r.right;
  });
  const under = layout.tabs[at];
  if (under !== undefined) return { kind: "tab", tabId: under.id };
  const last = tabs.at(-1)?.getBoundingClientRect();
  return last === undefined || x > last.right ? { kind: "new-tab" } : undefined;
}

/**
 * The drop at `point` (in the panes' own coordinates), never on one of the
 * dragged `unit`.
 */
export function paneDropAt(
  point: Point,
  boxes: ReadonlyMap<PaneId, LayoutRect>,
  unit: ReadonlySet<PaneId>,
  onStrip: StripDrop | undefined,
  /** Whether the middle of a pane is a swap; else it is its nearest side's. */
  swaps = true,
): PaneDrop | undefined {
  if (onStrip !== undefined) return onStrip;
  // The tab's own edge first: it has something to go beside only where
  // the tab holds a pane that is not dragged.
  const all = bodyOf(boxes);
  if (all !== undefined && [...boxes.keys()].some((id) => !unit.has(id))) {
    const away: readonly Away[] = [
      ["left", point.x - all.x],
      ["right", all.x + all.width - point.x],
      ["up", point.y - all.y],
      ["down", all.y + all.height - point.y],
    ];
    const [edge, far] = nearestSide(away);
    if (within(point, all) && far <= EDGE) return { kind: "edge", side: edge };
  }
  for (const [paneId, box] of boxes) {
    if (unit.has(paneId)) continue;
    const at = placeIn(point, box);
    if (at === undefined) continue;
    return {
      kind: "pane",
      paneId,
      where: at.middle && swaps ? "swap" : at.side,
    };
  }
  return undefined;
}

/** The pane under the point, but for one of the dragged `unit`. */
export function paneUnder(
  point: Point,
  boxes: ReadonlyMap<PaneId, LayoutRect>,
  unit: ReadonlySet<PaneId>,
): PaneId | undefined {
  for (const [paneId, box] of boxes)
    if (!unit.has(paneId) && within(point, box)) return paneId;
  return undefined;
}

type Away = readonly [LayoutDirection, number];

const nearestSide = (sides: readonly Away[]): Away =>
  sides.reduce((a, b) => (b[1] < a[1] ? b : a));

/** The side is the nearest by the share of the pane the point is away from it. */
export function placeIn(
  point: Point,
  box: LayoutRect,
): { readonly side: LayoutDirection; readonly middle: boolean } | undefined {
  if (!within(point, box)) return undefined;
  const fx = (point.x - box.x) / box.width;
  const fy = (point.y - box.y) / box.height;
  const third = (f: number) => f >= 1 / 3 && f <= 2 / 3;
  const sides: readonly Away[] = [
    ["left", fx],
    ["right", 1 - fx],
    ["up", fy],
    ["down", 1 - fy],
  ];
  return { side: nearestSide(sides)[0], middle: third(fx) && third(fy) };
}

export function sameDrop(a: PaneDrop | undefined, b: PaneDrop | undefined) {
  return sameJson(a, b);
}

/** How near the tab's outer edge a drop is that whole side's. */
export const EDGE = 24;

/** The rectangle the panes of the tab on screen cover together. */
export function bodyOf(
  boxes: ReadonlyMap<PaneId, LayoutRect>,
): LayoutRect | undefined {
  let all: LayoutRect | undefined;
  for (const box of boxes.values()) {
    if (all === undefined) {
      all = box;
      continue;
    }
    const x = Math.min(all.x, box.x);
    const y = Math.min(all.y, box.y);
    all = {
      x,
      y,
      width: Math.max(all.x + all.width, box.x + box.width) - x,
      height: Math.max(all.y + all.height, box.y + box.height) - y,
    };
  }
  return all;
}

/** What a drop the layout does is, in words, said beside the pointer. */
export function paneDropSays(drop: PaneDrop): string {
  if (drop.kind === "new-tab") return "新しいタブにする";
  if (drop.kind === "tab") return "このタブに入れる";
  if (drop.kind === "edge")
    return `タブの${DIRECTION_WORDS[drop.side]}端に並べる`;
  if (drop.where === "page")
    throw new Error("what a page does with a drop is the page's to say");
  return drop.where === "swap"
    ? "入れ替える"
    : `${DIRECTION_WORDS[drop.where]}に並べる`;
}

/** How a command line names a tab now. */
const typedTab = (layout: WorkspaceLayout, id: TabId): string =>
  String(tabNumber(placeOfTab(layout, id)));

/** The `pane` command a dragged pane's drop is; none for one the page takes. */
export function paneDropWords(
  layout: WorkspaceLayout,
  paneId: PaneId,
  drop: PaneDrop,
): readonly string[] | undefined {
  switch (drop.kind) {
    case "new-tab":
      return ["move", paneId, "new-tab"];
    case "tab":
      return ["move", paneId, "tab", typedTab(layout, drop.tabId)];
    case "edge":
      return onTabOnScreen(layout, paneId)
        ? ["move", paneId, drop.side]
        : [
            "move",
            paneId,
            drop.side,
            "--tab",
            typedTab(layout, layout.activeId),
          ];
    case "pane":
      if (drop.where === "page") return undefined;
      return drop.where === "swap"
        ? ["swap", paneId, "--with", drop.paneId]
        : ["move", paneId, drop.where, "--of", drop.paneId];
  }
}

/**
 * Where the mark of a drop on a pane is drawn. The half says the side, not the
 * size: the row or column it comes into is shared evenly
 * (`model/layoutShares.ts`, `cameIn`).
 */
export function paneDropRect(
  box: LayoutRect,
  where: LayoutDirection | "swap",
): LayoutRect {
  const half = { width: box.width / 2, height: box.height / 2 };
  switch (where) {
    case "left":
      return { ...box, width: half.width };
    case "right":
      return { ...box, x: box.x + half.width, width: half.width };
    case "up":
      return { ...box, height: half.height };
    case "down":
      return { ...box, y: box.y + half.height, height: half.height };
    case "swap":
      return box;
  }
}

/** The `pane` command that shows a tab. */
export const showTabWords = (
  layout: WorkspaceLayout,
  id: TabId,
): readonly string[] => ["tab", typedTab(layout, id)];

/**
 * The `pane` command a dragged tab's drop is. Along the strip the drag is the
 * reorder's, not a drop of this kind.
 */
export function tabDropWords(
  layout: WorkspaceLayout,
  id: TabId,
  drop: PaneDrop,
): readonly string[] | undefined {
  if (drop.kind === "new-tab" || drop.kind === "tab") return undefined;
  const join = ["tab", "join", typedTab(layout, id)];
  if (drop.kind === "edge") return [...join, drop.side];
  return drop.where === "swap" || drop.where === "page"
    ? undefined
    : [...join, drop.where, "--of", drop.paneId];
}

/**
 * Where the mark of a drop along a whole side of the tab on screen is
 * drawn: the very place what is dragged takes there, as the layout has it.
 * None where the layout refuses it (a locked tab): nothing goes there.
 */
export function edgeDropRect(
  layout: WorkspaceLayout,
  source: PaneDragSource,
  edge: LayoutDirection,
  body: LayoutRect,
): LayoutRect | undefined {
  const to = {
    kind: "tab-edge",
    tabId: layout.activeId,
    side: edge,
  } as const;
  const ids = panesInAir(layout, source);
  if (ids === undefined) return undefined;
  let after: WorkspaceLayout;
  try {
    after =
      source.kind === "tab"
        ? joinTab(layout, source.tabId, to)
        : move(
            layout,
            source.paneId,
            onTabOnScreen(layout, source.paneId)
              ? { kind: "edge", side: edge }
              : to,
          );
  } catch (error) {
    if (error instanceof LayoutRefusal) return undefined;
    throw error;
  }
  const { panes } = layOutPixels(tabWith(after, ids[0]!)!, body, PANE_SEAM);
  return bodyOf(new Map(ids.map((id) => [id, panes.get(id)!])));
}
