/**
 * What a `list` and a `table` do with their rows: the focused one stays in
 * sight, and half of those in sight is the page's half page (`<C-d>`) while
 * the keys are theirs.
 */

import type { RowsAt } from "../rowKeys";
import { onResize } from "../../../shell/onResize";
import {
  INDEXED_ROW,
  indexInSight,
  rowsInSight,
} from "../../../shell/scrollRoom";
import { useEffect, type RefObject } from "react";
import type { ExtensionPage } from "./surface";

/** `scroller` scrolls the rows, each `data-index`ed; `at` of `length` is focused (-1: none is). */
export function useRows(
  page: ExtensionPage,
  scroller: RefObject<HTMLElement | null>,
  { at, length, keyed }: Omit<RowsAt, "halfPage"> & { readonly keyed: boolean },
): void {
  useEffect(() => {
    if (at < 0) return;
    indexInSight(scroller.current, at);
  }, [scroller, at, length]);
  useEffect(() => {
    const element = scroller.current;
    if (element === null || !keyed) return;
    const measure = () => {
      page.setRowsInSight(rowsInSight(element, INDEXED_ROW));
    };
    measure();
    return onResize([element], measure);
  }, [page, scroller, keyed]);
}
