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

/** The handle's height (`--control-height-small`). */
const HANDLE_HEIGHT = 20;

/**
 * Where the handle's top is, its mark's and the grip's in the gap being the
 * same: all are centred on the gap over the card, so opening moves nothing
 * up or down.
 */
export function handleTop(box: LayoutRect): number {
  return box.y - (PANE_INSET + HANDLE_HEIGHT) / 2;
}

/** Whether `at` is in the gap around this card's top right corner. */
function inCorner(box: LayoutRect, at: Point): boolean {
  const right = box.x + box.width;
  if (at.x >= right + PANE_INSET || at.y < box.y - PANE_INSET) return false;
  const above = at.y < box.y && at.x >= right - CORNER.across;
  const beside = at.x >= right && at.y < box.y + CORNER.down;
  return above || beside;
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
 * it: in the corner that asks for it, or level with the handle there.
 */
export function keepsHandle(box: LayoutRect, at: Point): boolean {
  const right = box.x + box.width;
  const top = handleTop(box);
  return (
    inCorner(box, at) ||
    (at.x >= right - CORNER.across &&
      at.x < right + PANE_INSET &&
      at.y >= top &&
      at.y < top + HANDLE_HEIGHT)
  );
}
