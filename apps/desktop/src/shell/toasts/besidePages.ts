/**
 * Where the notice stack stands so that no live browser page is under it:
 * the notices stand while the person goes on working, so they are no float
 * of the float layer (`window/floats.ts`), which would make every page a
 * still while one is up; they stand beside the pages instead.
 *
 * The stack is at the top right of the window's body (`styles/toast.css`).
 * Where a page's place is under it there, it moves left, to stand the
 * gutter from that page's left edge, and so on past every page it meets.
 * Where no room is left in the window, it stays in its corner over the
 * page, and is then drawn in the float layer, so the pages are stills
 * while it stands: said, not hidden, in `docs/browser.md`.
 */

/** A box in the document's CSS pixels. */
export interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** Whether two boxes share any area. */
export function overlaps(a: Box, b: Box): boolean {
  return (
    a.x < b.x + b.width &&
    b.x < a.x + a.width &&
    a.y < b.y + b.height &&
    b.y < a.y + a.height
  );
}

/**
 * Where the stack stands among `pages`: its distance from the window's
 * right edge, in CSS pixels, so that it shares no area with any of them;
 * `undefined` when it stays in its corner with no page under it; `"over"`
 * when no room is left beside the pages and it stands in its corner over
 * one.
 */
export function besidePages(
  stack: Box,
  pages: readonly Box[],
  windowWidth: number,
  gutter: number,
): number | "over" | undefined {
  let right = gutter;
  for (let moves = 0; moves <= pages.length; moves += 1) {
    const box: Box = {
      x: windowWidth - right - stack.width,
      y: stack.y,
      width: stack.width,
      height: stack.height,
    };
    if (box.x < gutter) return "over";
    const under = pages.find((page) => overlaps(page, box));
    if (under === undefined) return right === gutter ? undefined : right;
    right = windowWidth - under.x + gutter;
  }
  return "over";
}
