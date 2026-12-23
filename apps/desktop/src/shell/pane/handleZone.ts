/**
 * Where the pointer asks for a pane's handle (`PaneHandle.tsx`): in the gap
 * around the card's top right corner, which is DevHub's own ground and no
 * page's. Over the card itself nothing asks, so what the page holds there,
 * whatever kind of page it is, is never covered on the way to pressing it.
 */

import type { Point, LayoutRect } from "../../model/geometry";
import { PANE_INSET } from "../../model/windowLayout";
import { SETTLED_MS } from "../../model/hand";

/** How far along the card's top edge, and down its right one, the gap asks. */
const CORNER = { across: 96, down: 48 } as const;

/** How far down from the card's top edge an open handle and its inset go. */
const OPEN_DOWN = 36;

/**
 * How long the pointer rests there first: crossing the gap, from the tab
 * strip into a page, asks for nothing.
 */
export const HANDLE_REST_MS = SETTLED_MS;

/** The pane whose corner of the gap `at` is in. */
export function asksForHandle(
  panes: ReadonlyMap<string, LayoutRect>,
  at: Point,
): string | undefined {
  for (const [id, box] of panes) {
    const right = box.x + box.width;
    if (at.x >= right + PANE_INSET || at.y < box.y - PANE_INSET) continue;
    const above = at.y < box.y && at.x >= right - CORNER.across;
    const beside = at.x >= right && at.y < box.y + CORNER.down;
    if (above || beside) return id;
  }
  return undefined;
}

/** The pane whose card `at` is over. */
export function paneAt(
  panes: ReadonlyMap<string, LayoutRect>,
  at: Point,
): string | undefined {
  for (const [id, box] of panes)
    if (
      at.x >= box.x &&
      at.x < box.x + box.width &&
      at.y >= box.y &&
      at.y < box.y + box.height
    )
      return id;
  return undefined;
}

/**
 * Whether the pointer, the handle of the pane at `box` open, is still by
 * it: in the corner, from the gap down to the handle's own lower edge.
 */
export function keepsHandle(box: LayoutRect, at: Point): boolean {
  const right = box.x + box.width;
  return (
    at.x >= right - CORNER.across &&
    at.x < right + PANE_INSET &&
    at.y >= box.y - PANE_INSET &&
    at.y < box.y + OPEN_DOWN
  );
}
