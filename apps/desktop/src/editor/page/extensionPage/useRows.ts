/**
 * What a `list` and a `table` do with their rows: the focused one stays in
 * sight, and half of those in sight is the page's half page (`<C-d>`) while
 * the keys are theirs.
 */

import { useEffect, type RefObject } from "react";
import type { ExtensionPage } from "./surface";

/** `scroller` scrolls the rows, each `data-index`ed; `at` of `count` is focused (-1: none is). */
export function useRows(
  page: ExtensionPage,
  scroller: RefObject<HTMLElement | null>,
  { at, count, keyed }: { at: number; count: number; keyed: boolean },
): void {
  useEffect(() => {
    if (at < 0) return;
    scroller.current
      ?.querySelector(`[data-index="${String(at)}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [scroller, at, count]);
  useEffect(() => {
    const element = scroller.current;
    if (element === null || !keyed) return;
    const measure = () => {
      page.setHalfPage(rowsInSight(element) / 2);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => {
      observer.disconnect();
    };
  }, [page, scroller, keyed]);
}

/**
 * How many rows a scrolling list shows: its height over a row's, as the
 * row is drawn (the one row height, `--row-height`, which this never
 * names a second time). With no row drawn yet there is nothing to page.
 */
function rowsInSight(list: HTMLElement): number {
  const row = list.querySelector<HTMLElement>("[data-index]");
  const height = row?.getBoundingClientRect().height ?? 0;
  return height > 0 ? list.clientHeight / height : 0;
}
