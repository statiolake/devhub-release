/**
 * A divider's drag shield: while a divider is dragged, the browsers' pages
 * take no pointer (`document.css`, `is-resizing-*`), so a move over a page
 * stays the drag's. It lasts the drag and no longer: the divider ends the
 * drag on `pointerup`, `pointercancel` and `lostpointercapture`, and this
 * ends it when the window loses the focus (a release outside it, a switch
 * of app mid-drag), when no pointer event may come. A shield left on would
 * leave every page out of reach.
 */

import { useEffect, useLayoutEffect, useMemo } from "react";

/** What is dragged: a tree's seam (by its axis) or the Sidebar's edge. */
export type DragShield = "pane-row" | "pane-column" | "pane-move" | "sidebar";

/**
 * Shield the pages while `shield` is set; `end` the drag if the window
 * loses the focus first. Set before the pointerdown returns, so the page
 * under the next move already takes none of it.
 */
export function useDragShield(
  shield: DragShield | undefined,
  end: () => void,
): void {
  useLayoutEffect(() => {
    if (shield === undefined) return undefined;
    const name = `is-resizing-${shield}`;
    document.body.classList.add(name);
    window.addEventListener("blur", end);
    return () => {
      window.removeEventListener("blur", end);
      document.body.classList.remove(name);
    };
  }, [shield, end]);
}

/** The body's mark while the pointer is over a divider (`document.css`). */
const OVER = "is-over-divider";

/**
 * Shield the pages from the moment the pointer is on a divider, not from
 * the press: a page still heard a drag's first move over it when the shield
 * came at the press. A mark on the body while the pointer is over the
 * divider, never `:has(.divider:hover)`: a `:hover` in `:has()` makes every
 * hover change anywhere in the document restyle every element a `:has()`
 * rule styles. Spread the handlers on the divider.
 */
export function useOverDividerShield(): {
  readonly onPointerEnter: () => void;
  readonly onPointerLeave: () => void;
} {
  // A divider that goes while the pointer is on it takes the mark with it.
  useEffect(
    () => () => {
      document.body.classList.remove(OVER);
    },
    [],
  );
  return useMemo(
    () => ({
      onPointerEnter: () => {
        document.body.classList.add(OVER);
      },
      onPointerLeave: () => {
        document.body.classList.remove(OVER);
      },
    }),
    [],
  );
}
