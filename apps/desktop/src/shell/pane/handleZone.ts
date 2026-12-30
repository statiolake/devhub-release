/**
 * Where the pointer asks for a pane's handle (`PaneHandle.tsx`): in the gap
 * around the card's top right corner, and on the grip in that corner. Why
 * nowhere else over the card is `docs/design-language.md`'s ("Panes, the gap,
 * focus, the handle").
 */

import { type PaneId } from "../../model/ids";
import { type Point, type LayoutRect, within } from "../../model/geometry";
import { PANE_INSET } from "../../model/windowLayout";
import { SETTLED_MS } from "../../model/hand";

/** How far along the card's top edge, and down its right one, the gap asks. */
const CORNER = { across: 96, down: 48 } as const;

/** The handle's height, and its grip's width (`--control-height-small`). */
export const HANDLE_HEIGHT = 20;

/** The handle's right edge and top. */
export function handleCorner(box: LayoutRect): Point {
  return { x: box.x + box.width - PANE_INSET, y: box.y + PANE_INSET };
}

function inCorner(box: LayoutRect, at: Point): boolean {
  const right = box.x + box.width;
  if (at.x >= right + PANE_INSET || at.y < box.y - PANE_INSET) return false;
  const above = at.y < box.y && at.x >= right - CORNER.across;
  const beside = at.x >= right && at.y < box.y + CORNER.down;
  const corner = handleCorner(box);
  const grip = within(at, {
    x: corner.x - HANDLE_HEIGHT,
    y: corner.y,
    width: HANDLE_HEIGHT,
    height: HANDLE_HEIGHT,
  });
  return above || beside || grip;
}

/** How long the pointer rests there first. */
export const HANDLE_REST_MS = SETTLED_MS;

export function asksForHandle(
  panes: ReadonlyMap<PaneId, LayoutRect>,
  at: Point,
): PaneId | undefined {
  for (const [id, box] of panes) if (inCorner(box, at)) return id;
  return undefined;
}

export function paneAt(
  panes: ReadonlyMap<PaneId, LayoutRect>,
  at: Point,
): PaneId | undefined {
  for (const [id, box] of panes) if (within(at, box)) return id;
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
    within(at, {
      x: right - CORNER.across,
      y: box.y,
      width: CORNER.across + PANE_INSET,
      height: PANE_INSET + HANDLE_HEIGHT,
    })
  );
}
