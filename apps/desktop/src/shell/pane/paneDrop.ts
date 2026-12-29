/**
 * Where a pane dragged by its handle's grip, or a tab dragged out of the
 * strip, would land (`docs/design-language.md`, "Dragging a pane"): on a
 * pane, the half where that pane would split or all of it (the middle
 * third each way) where the page there takes it or the two would swap;
 * within `EDGE` of the tab's outer edge, that whole side of the tab; on a
 * tab, that tab; past the strip's last tab, a tab of its own. Pure but for
 * `tabDropAt`, which reads the strip.
 */

import { tabNumber } from "../../model/tabNames";
import { sameJson } from "../../model/jsonValue";
import type { PageId } from "../../model/pageId";
import { DIRECTION_WORDS } from "../../model/layoutPlaces";
import { joinTab, LayoutRefusal, move, unitOf } from "../../model/layoutTree";
import { layOutPixels, type LayoutDirection } from "../../model/layoutPlaces";
import {
  paneIdsOf,
  tabIndexOf,
  type WorkspaceLayout,
  onTabOnScreen,
} from "../../model/layoutShape";
import { within, type LayoutRect, type Point } from "../../model/geometry";
import { STANDING_TAB } from "../components/tabStrip/standingTab";
import { PANE_SEAM } from "../../model/windowLayout";

/** On a pane: beside it, in its place, or (`page`) the page there takes it. */
export type PaneDropWhere = LayoutDirection | "swap" | "page";

/** In the tab strip: a tab there, or a new one at its end. */
export type StripDrop = { readonly tab: number } | "new-tab";

/** What is dragged: a pane by its grip, or a whole tab out of the strip. */
export type PaneDragSource =
  | { readonly pane: PageId }
  | { readonly tab: number };

export type PaneDrop =
  | { readonly pane: PageId; readonly where: PaneDropWhere }
  /** A whole side of the tab on screen. */
  | { readonly edge: LayoutDirection }
  | StripDrop;

/** The tab of the strip under the point, or the strip's end; none elsewhere. */
export function tabDropAt(
  root: HTMLElement | null,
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
  if (at >= 0) return { tab: at };
  const last = tabs.at(-1)?.getBoundingClientRect();
  return last === undefined || x > last.right ? "new-tab" : undefined;
}

/**
 * The drop at `point` (in the panes' own coordinates): `onStrip` when the
 * pointer is on the strip, else the pane under it, never one of the
 * dragged `unit`.
 */
export function paneDropAt(
  point: Point,
  boxes: ReadonlyMap<PageId, LayoutRect>,
  unit: ReadonlySet<PageId>,
  onStrip: StripDrop | undefined,
  /** Whose the middle of a pane is; undefined: nobody's, its nearest side's. */
  middle: (
    pane: PageId,
  ) => Exclude<PaneDropWhere, LayoutDirection> | undefined = () => "swap",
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
    if (within(point, all) && far <= EDGE) return { edge };
  }
  for (const [pane, box] of boxes) {
    if (unit.has(pane)) continue;
    const at = placeIn(point, box);
    if (at === undefined) continue;
    const whole = at.middle ? middle(pane) : undefined;
    return { pane, where: whole ?? at.side };
  }
  return undefined;
}

/** How far a side is. */
type Away = readonly [LayoutDirection, number];

const nearestSide = (sides: readonly Away[]): Away =>
  sides.reduce((a, b) => (b[1] < a[1] ? b : a));

/**
 * Where in a pane's rectangle a point is: its nearest side, by the share of
 * the pane it is away, and whether it is in the middle third each way.
 */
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
  boxes: ReadonlyMap<PageId, LayoutRect>,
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
  if (drop === "new-tab") return "新しいタブにする";
  if ("tab" in drop) return "このタブに入れる";
  if ("edge" in drop) return `タブの${DIRECTION_WORDS[drop.edge]}端に並べる`;
  if (drop.where === "page")
    throw new Error("what a page does with a drop is the page's to say");
  return drop.where === "swap"
    ? "入れ替える"
    : `${DIRECTION_WORDS[drop.where]}に並べる`;
}

/**
 * The `pane` command a dragged pane's drop is; none for one the page
 * takes. `shown` is the tab on screen (0 first) and `own` whether that is
 * the pane's own tab.
 */
export function paneDropWords(
  pane: PageId,
  drop: PaneDrop,
  shown: { readonly tab: number; readonly own: boolean } = {
    tab: 0,
    own: true,
  },
): readonly string[] | undefined {
  if (drop === "new-tab") return ["move", pane, "new-tab"];
  if ("tab" in drop) return ["move", pane, "tab", String(tabNumber(drop.tab))];
  if ("edge" in drop)
    return shown.own
      ? ["move", pane, drop.edge]
      : ["move", pane, drop.edge, "--tab", String(tabNumber(shown.tab))];
  if (drop.where === "page") return undefined;
  return drop.where === "swap"
    ? ["swap", pane, "--with", drop.pane]
    : ["move", pane, drop.where, "--of", drop.pane];
}

/**
 * Where the mark of a drop on a pane is drawn, in its rectangle: the half
 * on the side it goes to, or all of it. The half says the side, not the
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

/**
 * The `pane` command a dragged tab's drop is (`tab`, 0 first): all of it
 * beside the pane, or along that side of the tab on screen. The strip is
 * the reorder's, not a drop of this kind.
 */
export function tabDropWords(
  tab: number,
  drop: PaneDrop,
): readonly string[] | undefined {
  if (drop === "new-tab" || "tab" in drop) return undefined;
  const join = ["tab", "join", String(tabNumber(tab))];
  if ("edge" in drop) return [...join, drop.edge];
  return drop.where === "swap" || drop.where === "page"
    ? undefined
    : [...join, drop.where, "--of", drop.pane];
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
  const { active } = layout;
  const ids =
    "pane" in source
      ? unitOf(layout, source.pane)
      : paneIdsOf(layout.tabs[source.tab]!.root);
  let after: WorkspaceLayout;
  try {
    after =
      "tab" in source
        ? joinTab(layout, source.tab, { tab: active, side: edge })
        : move(
            layout,
            source.pane,
            onTabOnScreen(layout, source.pane)
              ? edge
              : { tab: active, side: edge },
          );
  } catch (error) {
    if (error instanceof LayoutRefusal) return undefined;
    throw error;
  }
  const { panes } = layOutPixels(
    after.tabs[tabIndexOf(after, ids[0]!)!]!,
    body,
    PANE_SEAM,
  );
  return bodyOf(new Map(ids.map((id) => [id, panes.get(id)!])));
}
