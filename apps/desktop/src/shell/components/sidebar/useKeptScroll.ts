/**
 * Where the person scrolled the Sidebar to, kept across its presentations.
 *
 * The rail and the floating card are one scroll container, so there is one
 * `scrollTop`. But what it can scroll is not the same in both (the rail's
 * foot is another height, a row the rail does not draw), so going from one
 * to the other the browser may cut the offset to what the new one allows,
 * and going back leaves it there: the list had moved when the card
 * retracted (statiolake/project-items#230).
 *
 * So the offset the person chose is the fact, held here, and the
 * container is put back to it (as far as it now allows) whenever its
 * presentation or its size changes. A scroll the browser made by cutting
 * the offset is not the person's and does not change the fact.
 */

import { useLayoutEffect, useRef, type RefObject } from "react";

/** How far `region` can scroll now. */
function reach(region: HTMLElement): number {
  return Math.max(0, region.scrollHeight - region.clientHeight);
}

export function useKeptScroll(
  region: RefObject<HTMLElement | null>,
  /** What the container is drawn as: a change of it puts the offset back. */
  presentation: string,
): void {
  const wanted = useRef(0);

  useLayoutEffect(() => {
    const element = region.current;
    if (element === null) return undefined;
    const put = () => {
      const top = Math.min(wanted.current, reach(element));
      if (element.scrollTop !== top) element.scrollTop = top;
    };
    const onScroll = () => {
      // The offset cut to what the container allows is the browser's doing,
      // and what `put` wrote is ours: neither is a place the person chose.
      if (element.scrollTop === Math.min(wanted.current, reach(element)))
        return;
      wanted.current = element.scrollTop;
    };
    // The person's own scroll to the very end is a place too, even where it
    // equals the cut offset: said by what they scrolled with.
    const byPerson = () => {
      requestAnimationFrame(() => {
        wanted.current = element.scrollTop;
      });
    };
    put();
    element.addEventListener("scroll", onScroll, { passive: true });
    element.addEventListener("wheel", byPerson, { passive: true });
    element.addEventListener("keydown", byPerson);
    const watch =
      typeof ResizeObserver === "undefined"
        ? undefined
        : new ResizeObserver(put);
    watch?.observe(element);
    for (const child of element.children) watch?.observe(child);
    return () => {
      element.removeEventListener("scroll", onScroll);
      element.removeEventListener("wheel", byPerson);
      element.removeEventListener("keydown", byPerson);
      watch?.disconnect();
    };
  }, [region, presentation]);
}
