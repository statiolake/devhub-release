/**
 * Where a pane dragged by its handle's grip, or a tab dragged out of the
 * strip, would land (`docs/design-language.md`, "Dragging a pane"): on a
 * pane, the half where that pane would split or all of it (the middle
 * third each way) where the page there takes it or the two would swap;
 * within `EDGE` of the tab's outer edge, that whole side of the tab; on a
 * tab, that tab; past the strip's last tab, a tab of its own. Pure but for
 * `tabDropAt`, which reads the strip.
 */

import type { PageId } from "../../model/pageId";
import { DIRECTION_WORDS } from "../../model/layoutPlaces";
import { joinTab, LayoutRefusal, move, unitOf } from "../../model/layoutTree";
import { layOutPixels, type LayoutDirection } from "../../model/layoutPlaces";
import {
  paneIdsOf,
  tabIndexOf,
  type WorkspaceLayout,
} from "../../model/layoutShape";
import type { LayoutRect } from "../../model/geometry";
import { PANE_SEAM } from "../../model/windowLayout";

/** On a pane: beside it, in its place, or (`page`) the page there takes it. */
export type PaneDropWhere = LayoutDirection | "swap" | "page";

export type PaneDrop =
  | { readonly pane: string; readonly where: PaneDropWhere }
  /** A whole side of the tab on screen. */
  | { readonly edge: LayoutDirection }
  | { readonly tab: number }
  | "new-tab";

/** The tab of the strip under the point, or the strip's end; none elsewhere. */
export function tabDropAt(
  root: HTMLElement | null,
  x: number,
  y: number,
): { readonly tab: number } | "new-tab" | undefined {
  const strip = root?.querySelector(".devhub-tabs");
  if (strip == null) return undefined;
  const box = strip.getBoundingClientRect();
  if (x < box.left || x > box.right || y < box.top || y > box.bottom)
    return undefined;
  const tabs = [...strip.querySelectorAll(".devhub-tab:not([data-leaving])")];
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
  point: { readonly x: number; readonly y: number },
  boxes: ReadonlyMap<string, LayoutRect>,
  unit: ReadonlySet<string>,
  onStrip: { readonly tab: number } | "new-tab" | undefined,
  /** Whose the middle of a pane is; undefined: nobody's, its nearest side's. */
  middle: (pane: string) => "swap" | "page" | undefined = () => "swap",
): PaneDrop | undefined {
  if (onStrip !== undefined) return onStrip;
  // The tab's own edge first: it has something to go beside only where
  // the tab holds a pane that is not dragged.
  const all = bodyOf(boxes);
  if (all !== undefined && [...boxes.keys()].some((id) => !unit.has(id))) {
    const inside =
      point.x >= all.x &&
      point.x <= all.x + all.width &&
      point.y >= all.y &&
      point.y <= all.y + all.height;
    const away: readonly (readonly [LayoutDirection, number])[] = [
      ["left", point.x - all.x],
      ["right", all.x + all.width - point.x],
      ["up", point.y - all.y],
      ["down", all.y + all.height - point.y],
    ];
    const nearest = away.reduce((a, b) => (b[1] < a[1] ? b : a));
    if (inside && nearest[1] <= EDGE) return { edge: nearest[0] };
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

/**
 * Where in a pane's rectangle a point is: its nearest side, by the share of
 * the pane it is away, and whether it is in the middle third each way.
 */
export function placeIn(
  point: { readonly x: number; readonly y: number },
  box: LayoutRect,
): { readonly side: LayoutDirection; readonly middle: boolean } | undefined {
  const fx = (point.x - box.x) / box.width;
  const fy = (point.y - box.y) / box.height;
  if (fx < 0 || fx > 1 || fy < 0 || fy > 1) return undefined;
  const third = (f: number) => f >= 1 / 3 && f <= 2 / 3;
  const sides: readonly (readonly [LayoutDirection, number])[] = [
    ["left", fx],
    ["right", 1 - fx],
    ["up", fy],
    ["down", 1 - fy],
  ];
  const nearest = sides.reduce((a, b) => (b[1] < a[1] ? b : a));
  return { side: nearest[0], middle: third(fx) && third(fy) };
}

export function sameDrop(a: PaneDrop | undefined, b: PaneDrop | undefined) {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** How near the tab's outer edge a drop is that whole side's. */
export const EDGE = 24;

/** The rectangle the panes of the tab on screen cover together. */
export function bodyOf(
  boxes: ReadonlyMap<string, LayoutRect>,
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
  pane: string,
  drop: PaneDrop,
  shown: { readonly tab: number; readonly own: boolean } = {
    tab: 0,
    own: true,
  },
): readonly string[] | undefined {
  if (drop === "new-tab") return ["move", pane, "new-tab"];
  if ("tab" in drop) return ["move", pane, "tab", String(drop.tab + 1)];
  if ("edge" in drop)
    return shown.own
      ? ["move", pane, drop.edge]
      : ["move", pane, drop.edge, "--tab", String(shown.tab + 1)];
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
  const join = ["tab", "join", String(tab + 1)];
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
  source: { readonly pane: PageId } | { readonly tab: number },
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
            tabIndexOf(layout, source.pane) === active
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
