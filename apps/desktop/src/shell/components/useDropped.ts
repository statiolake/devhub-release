import { useLayoutEffect, useRef, useState } from "react";
import { overflowsAcross } from "../scrollRoom";

/**
 * How many of a row's parts leave it, so that what stays fits: one more for
 * as long as the row overflows, at most `most`, and all back to be measured
 * again when `measured` (the row's width, and whatever its parts' widths
 * follow) changes. Settled before the paint. Which part leaves first is the
 * row's own order; it draws all but the first `dropped` of that.
 */
export function useDropped(
  row: () => Element | null | undefined,
  most: number,
  measured: string,
): number {
  const [dropped, setDropped] = useState(0);
  const last = useRef(measured);
  if (last.current !== measured) {
    last.current = measured;
    if (dropped !== 0) setDropped(0);
  }
  const drawn = useRef(row);
  drawn.current = row;
  useLayoutEffect(() => {
    const own = drawn.current();
    if (!own) return;
    if (overflowsAcross(own) && dropped < most) setDropped(dropped + 1);
  }, [dropped, most, measured]);
  return dropped;
}
