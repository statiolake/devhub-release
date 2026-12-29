/**
 * How much there is to scroll, read off the box that scrolls it: whether its
 * content is cut, how far it goes, how much is left under what is shown, and
 * how many of its rows are in sight.
 */

import { ownBox } from "./cssZoom";

type Down = Pick<Element, "scrollHeight" | "clientHeight">;

/** Heights are told in whole pixels: content this little over its box is not cut. */
const SLACK = 1;

/** Whether `box`'s content is taller than what it shows. */
export function overflows({ scrollHeight, clientHeight }: Down): boolean {
  return scrollHeight > clientHeight + SLACK;
}

/**
 * Whether `box`'s content is wider than what it shows, by the numbers as they
 * are told: both are rounded from the same edges, so content that fits is
 * never told wider, at any device scale or zoom, and content told a pixel
 * wider is cut by up to two (laid out in Chromium at widths and places a
 * fraction of a pixel apart).
 */
export function overflowsAcross({
  scrollWidth,
  clientWidth,
}: Pick<Element, "scrollWidth" | "clientWidth">): boolean {
  return scrollWidth > clientWidth;
}

/** The furthest `scrollLeft` of `box`. */
export function furthestLeft(box: Element): number {
  return Math.max(0, box.scrollWidth - box.clientWidth);
}

/** The furthest `scrollTop` of `box`. */
export function furthestTop({ scrollHeight, clientHeight }: Down): number {
  return Math.max(0, scrollHeight - clientHeight);
}

/** What `box`'s scrollbars take of it. */
export const barsOf = (box: HTMLElement) => ({
  x: Math.max(0, box.offsetWidth - box.clientWidth),
  y: Math.max(0, box.offsetHeight - box.clientHeight),
});

/** How much of `box`'s content is under what it shows. */
export function roomBelow(box: Down & Pick<Element, "scrollTop">): number {
  return furthestTop(box) - box.scrollTop;
}

/** How many of the rows `row` finds `list` shows, by the first one's height; 0 with none drawn. */
export function rowsInSight(
  list: Element | null | undefined,
  row: string,
): number {
  const first = list?.querySelector(row);
  const height = first ? ownBox(first).height : 0;
  return list && height > 0 ? list.clientHeight / height : 0;
}

/** A row a list draws by its `data-index` (a selector). */
export const INDEXED_ROW = "[data-index]";

/** Bring the row `list` draws at `index` (`data-index`) in sight, if it is not. */
export function indexInSight(list: Element | null, index: number): void {
  list
    ?.querySelector(`[data-index="${String(index)}"]`)
    ?.scrollIntoView({ block: "nearest" });
}
