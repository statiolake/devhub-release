/** How much there is to scroll, read off the box that scrolls it. */

import { ownBox } from "./cssZoom";

type Down = Pick<Element, "scrollHeight" | "clientHeight">;

/** Heights are told in whole pixels: content this little over its box is not cut. */
const SLACK = 1;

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

export function furthestLeft(box: Element): number {
  return Math.max(0, box.scrollWidth - box.clientWidth);
}

export function furthestTop({ scrollHeight, clientHeight }: Down): number {
  return Math.max(0, scrollHeight - clientHeight);
}

/** What `box`'s scrollbars take of it. */
export const barsOf = (box: HTMLElement) => ({
  x: Math.max(0, box.offsetWidth - box.clientWidth),
  y: Math.max(0, box.offsetHeight - box.clientHeight),
});

export function roomBelow(box: Down & Pick<Element, "scrollTop">): number {
  return furthestTop(box) - box.scrollTop;
}

/** By the first row's height; 0 with none drawn. */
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

export function indexInSight(list: Element | null, index: number): void {
  list
    ?.querySelector(`[data-index="${String(index)}"]`)
    ?.scrollIntoView({ block: "nearest" });
}
