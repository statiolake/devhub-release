/**
 * Hearing that something is laid out at another size.
 *
 * For what one effect measures while it stands. An observer that is given its
 * elements as they come and go (the Editor's windows, a tab's page, what is
 * searched) is its owner's.
 */

import { useLayoutEffect, useState, type RefObject } from "react";
import { flushSync } from "react-dom";

/**
 * `heard` each time one of `elements` is laid out at another size, before that
 * layout is painted; returns the way to stop. A document that lays nothing out
 * (a test's) says nothing.
 */
export function onResize(
  elements: Iterable<Element>,
  heard: () => void,
): () => void {
  if (typeof ResizeObserver === "undefined") return () => undefined;
  const observer = new ResizeObserver(heard);
  for (const element of elements) observer.observe(element);
  return () => {
    observer.disconnect();
  };
}

/** The width `element` has inside, as it is laid out now; 0 before it is. */
export function useInnerWidth(element: RefObject<HTMLElement | null>): number {
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const own = element.current;
    if (own === null) return undefined;
    setWidth(own.clientWidth);
    // Drawn in the same frame: dragged narrower, it is never seen cut off.
    return onResize([own], () => {
      flushSync(() => {
        setWidth(own.clientWidth);
      });
    });
  }, [element]);
  return width;
}
