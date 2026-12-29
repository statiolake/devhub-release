/**
 * What a `list` and a `table` do with their rows: the focused one stays in
 * sight, and half of those in sight is the page's half page (`<C-d>`) while
 * the keys are theirs.
 */

import { onResize } from "../../../shell/onResize";
import {
  INDEXED_ROW,
  indexInSight,
  rowsInSight,
} from "../../../shell/scrollRoom";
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
    indexInSight(scroller.current, at);
  }, [scroller, at, count]);
  useEffect(() => {
    const element = scroller.current;
    if (element === null || !keyed) return;
    const measure = () => {
      page.setHalfPage(rowsInSight(element, INDEXED_ROW) / 2);
    };
    measure();
    return onResize([element], measure);
  }, [page, scroller, keyed]);
}
