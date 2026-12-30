import {
  type Fence,
  fenceCloses,
  fenceOpening,
} from "../../model/markdownCode";

/**
 * Where a streaming answer stops being final.
 *
 * An assistant entry that is still streaming grows at its end and nowhere else,
 * so its Markdown is two parts: a prefix whose blocks can no longer change,
 * drawn once and kept, and a tail that the next delta may still rewrite, parsed
 * again on every delta. A code block is highlighted only once it is in the
 * prefix: a fence still open would flicker between colourings as its grammar
 * state moved under it.
 *
 * A block is settled once a line after it proves it has ended: a blank line
 * outside a fence, or the fence's own closing line. Only lines that have ended
 * count, because the last line of a delta may still be growing — "```" becomes
 * "``` js" and stops closing anything.
 */

/** The length of the prefix of `markdown` whose blocks are final. */
export function settledLength(markdown: string): number {
  return settledBounds(markdown).at(-1) ?? 0;
}

/**
 * Where each of `markdown`'s final blocks ends, in order. `from` is where to
 * start reading: 0, or a bound this returned for a shorter source this one grew
 * from — a bound is never inside a fence, so reading on from it finds the same
 * blocks after it as reading the whole.
 */
export function settledBounds(markdown: string, from = 0): number[] {
  const bounds: number[] = [];
  const settle = (end: number) => {
    if (bounds.at(-1) !== end) bounds.push(end);
  };
  let open: Fence | undefined;
  let start = from;
  for (;;) {
    const newline = markdown.indexOf("\n", start);
    if (newline < 0) return bounds;
    const line = markdown.slice(start, newline);
    const end = newline + 1;
    if (open) {
      if (fenceCloses(line, open)) {
        open = undefined;
        settle(end);
      }
    } else if (line.trim() === "") {
      settle(end);
    } else {
      open = fenceOpening(line);
    }
    start = end;
  }
}
