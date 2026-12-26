/**
 * Where the pointer asks for a pane's handle (`PaneHandle.tsx`): in the gap
 * around the card's top right corner, which is DevHub's own ground and no
 * page's, and on the grip in that corner of the card, which is seen there.
 * Nowhere else over the card asks, so what the page holds, whatever kind of
 * page it is, is not covered on the way to pressing it.
 */

import type { Point, LayoutRect } from "../../model/geometry";
import { PANE_INSET } from "../../model/windowLayout";
import { SETTLED_MS } from "../../model/hand";

/** How far along the card's top edge, and down its right one, the gap asks. */
const CORNER = { across: 96, down: 48 } as const;

/** The handle's height, and its grip's width (`--control-height-small`). */
const HANDLE_HEIGHT = 20;

/** The handle's right edge and top: the inset from the card's, as every box in a card. */
export function handleCorner(box: LayoutRect): Point {
  return { x: box.x + box.width - PANE_INSET, y: box.y + PANE_INSET };
}

/** Whether `at` is in the gap around this card's top right corner, or on its grip. */
function inCorner(box: LayoutRect, at: Point): boolean {
  const right = box.x + box.width;
  if (at.x >= right + PANE_INSET || at.y < box.y - PANE_INSET) return false;
  const above = at.y < box.y && at.x >= right - CORNER.across;
  const beside = at.x >= right && at.y < box.y + CORNER.down;
  const corner = handleCorner(box);
  const grip =
    at.x >= corner.x - HANDLE_HEIGHT &&
    at.x < corner.x &&
    at.y >= corner.y &&
    at.y < corner.y + HANDLE_HEIGHT;
  return above || beside || grip;
}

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
  for (const [id, box] of panes) if (inCorner(box, at)) return id;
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
 * it: in the corner that asks for it, or between there and the handle's
 * lower edge.
 */
export function keepsHandle(box: LayoutRect, at: Point): boolean {
  const right = box.x + box.width;
  return (
    inCorner(box, at) ||
    (at.x >= right - CORNER.across &&
      at.x < right + PANE_INSET &&
      at.y >= box.y &&
      at.y < handleCorner(box).y + HANDLE_HEIGHT)
  );
}
