/**
 * What the person looks at stays where it is while the row of notices under
 * it comes, grows and goes (`PageNoticesHere.tsx`). The row takes its height
 * from the page's foot, so nothing above moves by itself, but for two
 * things:
 *
 * - a list scrolled to its end, given the row's height back, would be drawn
 *   further down: it keeps its place, over as much room at its foot, until
 *   it is scrolled where it needs none;
 * - the field typed in, where the row now is, would be out of sight: it is
 *   scrolled just into it, the one move there is.
 */

import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";

/** The room at a list's foot that keeps it in place, in px. */
const ROOM = "--notice-room";

const roomOf = (list: HTMLElement): number =>
  Number.parseFloat(list.style.getPropertyValue(ROOM)) || 0;

function giveRoom(list: HTMLElement, room: number): void {
  if (room > 0) list.style.setProperty(ROOM, `${String(room)}px`);
  else list.style.removeProperty(ROOM);
}

/** Holds what is in `page` in place as its height changes with `row`'s. */
export function useKeepsPlace(
  page: RefObject<HTMLElement | null>,
  row: RefObject<HTMLElement | null>,
): void {
  /** Where each list of the page was last scrolled to. */
  const places = useRef(new Map<HTMLElement, number>());

  useEffect(() => {
    const drawn = page.current;
    if (drawn === null) return;
    const scrolled = ({ target }: Event) => {
      if (!(target instanceof HTMLElement)) return;
      places.current.set(target, target.scrollTop);
      const room = roomOf(target);
      if (room === 0) return;
      const under =
        target.scrollHeight - target.clientHeight - target.scrollTop;
      giveRoom(target, Math.max(0, room - Math.max(0, under)));
    };
    drawn.addEventListener("scroll", scrolled, true);
    return () => {
      drawn.removeEventListener("scroll", scrolled, true);
    };
  }, [page]);

  const height = useRef(0);
  // With every drawing: the row's height is what its notices say.
  useLayoutEffect(() => {
    const now = row.current?.offsetHeight ?? 0;
    const before = height.current;
    if (now === before) return;
    height.current = now;
    if (now > before) {
      const typed = document.activeElement;
      if (!(typed instanceof HTMLElement) || !page.current?.contains(typed))
        return;
      const seen = page.current.getBoundingClientRect();
      const field = typed.getBoundingClientRect();
      if (field.bottom > seen.top && field.top < seen.bottom + now - before)
        typed.scrollIntoView({ block: "nearest" });
      return;
    }
    for (const [list, place] of places.current) {
      if (!list.isConnected) {
        places.current.delete(list);
        continue;
      }
      const missing = place - list.scrollTop;
      if (missing <= 0) continue;
      giveRoom(list, roomOf(list) + missing);
      list.scrollTop = place;
    }
  });
}
