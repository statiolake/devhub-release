/**
 * A divider's drag shield: while a divider is dragged, the browsers' pages
 * take no pointer (`document.css`, `is-resizing-*`), so a move over a page
 * stays the drag's. It lasts the drag and no longer: the divider ends the
 * drag on `pointerup`, `pointercancel` and `lostpointercapture`, and this
 * ends it when the window loses the focus (a release outside it, a switch
 * of app mid-drag), when no pointer event may come. A shield left on would
 * leave every page out of reach.
 */

import { useLayoutEffect } from "react";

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
