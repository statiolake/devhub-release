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
 *
 * What a notice never covers (`clearPlaces.ts`) — where the person writes,
 * the status bar, words they have just asked for — it stands above or goes
 * down past, and where all the notices do not fit there, fewer are drawn and
 * the rest are counted under them.
 */

import type { LayoutRect } from "../../model/geometry";

/** Whether two boxes share any area. */
export function boxesOverlap(a: LayoutRect, b: LayoutRect): boolean {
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
  stack: LayoutRect,
  pages: readonly LayoutRect[],
  windowWidth: number,
  gutter: number,
): number | "over" | undefined {
  let right = gutter;
  for (let moves = 0; moves <= pages.length; moves += 1) {
    const box: LayoutRect = {
      x: windowWidth - right - stack.width,
      y: stack.y,
      width: stack.width,
      height: stack.height,
    };
    if (box.x < gutter) return "over";
    const under = pages.find((page) => boxesOverlap(page, box));
    if (under === undefined) return right === gutter ? undefined : right;
    right = windowWidth - under.x + gutter;
  }
  return "over";
}

/** Where the stack stands: `besidePages`, how far under its corner, and how many are on it. */
export interface StackPlace {
  readonly right: number | "over" | undefined;
  readonly down: number;
  /** How many of the notices are drawn: the last of `heights`. */
  readonly shown: number;
}

/** What is measured of the stack: its top, its width and what is on it. */
export interface StackParts {
  readonly y: number;
  readonly width: number;
  /** Each notice's height, the first to give its place first. */
  readonly heights: readonly number[];
  /** Between two of them. */
  readonly gap: number;
  /** The height of the line that counts the ones not drawn. */
  readonly counted: number;
}

/** The height of the stack with the last `shown` notices on it. */
export function stackHeight(
  { heights, gap, counted }: StackParts,
  shown: number,
): number {
  const parts = [
    ...heights.slice(heights.length - shown),
    ...(shown < heights.length ? [counted] : []),
  ];
  return parts.reduce((sum, one) => sum + one, 0) + gap * (parts.length - 1);
}

/**
 * Where the stack stands among `pages` and what is kept `clear`: as many of
 * the notices as fit, in its corner or the gutter under something kept
 * clear. Where not even one fits anywhere, it stands in the corner
 * over what is there: a notice is never without a place.
 */
export function stackPlace(
  stack: StackParts,
  pages: readonly LayoutRect[],
  clear: readonly LayoutRect[],
  window: { readonly width: number; readonly height: number },
  gutter: number,
): StackPlace {
  const at = (y: number, height: number) =>
    besidePages(
      { x: 0, y, width: stack.width, height },
      pages,
      window.width,
      gutter,
    );
  const tops = [
    stack.y,
    ...clear
      .map((one) => one.y + one.height + gutter)
      .filter((y) => y > stack.y)
      .sort((a, b) => a - b),
  ];
  for (let shown = stack.heights.length; shown > 0; shown -= 1) {
    const height = stackHeight(stack, shown);
    for (const y of tops) {
      if (y + height > window.height) break;
      const right = at(y, height);
      const box: LayoutRect = {
        x:
          window.width -
          (typeof right === "number" ? right : gutter) -
          stack.width,
        y,
        width: stack.width,
        // The gap under the stack, to what stands there.
        height: height + stack.gap,
      };
      if (!clear.some((one) => boxesOverlap(one, box)))
        return { right, down: y - stack.y, shown };
    }
  }
  return { right: at(stack.y, stackHeight(stack, 1)), down: 0, shown: 1 };
}
