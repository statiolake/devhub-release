/**
 * Where a comment pin's mark is drawn over a browser page, and the box of
 * the page's overlay that shows it (`docs/browser.md`, "What is over a
 * page"; `main/browser/tabViews.ts`, rule e).
 *
 * One fact for both ends: the overlay draws the mark at `pinMark` and main
 * lays the box `markBox` round it over a page no Agent operates, where the
 * overlay is only that box, so every press beside the mark reaches the
 * page. Sizes are the design language's (`tokens.css`, held by
 * `pinMark.test.ts`): the mark is a control of `--control-height-small`,
 * its digits padded by `--space-1`, its corner `--space-2` out from the
 * element's, and kept `INSET` inside the page.
 */

import type { LayoutRect } from "./geometry.js";

/** `--control-height-small`: the mark's height, and its least width. */
export const MARK_HEIGHT = 20;
/** `--space-2`: how far out from the element's corner the mark's corner is. */
export const MARK_OUT = 8;
/** `--space-1`: the room either side of its number. */
export const MARK_PAD = 4;
/** How far inside the page's top and left the mark's anchor stays. */
export const INSET = 9;
/** A digit of the mark's number (700 at `--text-caption`): the width it is given. */
export const DIGIT = 7;
/** The ring drawn round the mark, and its shadow below it. */
export const RING = 2;
export const SHADOW_BELOW = 3;

/** The mark of `pin`, in the overlay's pixels (the page's CSS pixels, at DevHub's zoom). */
export function pinMark(pin: DrawnPin): LayoutRect {
  const digits = String(pin.n).length;
  return {
    x: Math.max(INSET, pin.rect.x) - MARK_OUT,
    y: Math.max(INSET, pin.rect.y) - MARK_OUT,
    width: Math.max(MARK_HEIGHT, digits * DIGIT + 2 * MARK_PAD),
    height: MARK_HEIGHT,
  };
}

/**
 * The box of the overlay that shows `pin`'s mark, its ring and its shadow,
 * cut to the page (`width` × `height`), in the overlay's pixels; none when
 * nothing of the mark is on the page.
 */
export function markBox(
  pin: DrawnPin,
  width: number,
  height: number,
): LayoutRect | undefined {
  const mark = pinMark(pin);
  const left = Math.max(0, Math.floor(mark.x - RING));
  const top = Math.max(0, Math.floor(mark.y - RING));
  const right = Math.min(width, Math.ceil(mark.x + mark.width + RING));
  const bottom = Math.min(
    height,
    Math.ceil(mark.y + mark.height + Math.max(RING, SHADOW_BELOW)),
  );
  if (right <= left || bottom <= top) return undefined;
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/** One comment's pin as drawn: its number in the list, and where its element is. */
export interface DrawnPin {
  readonly n: number;
  readonly rect: LayoutRect;
}
