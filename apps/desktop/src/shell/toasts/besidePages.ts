/**
 * Where the notice stack stands so that no live browser page is under it: past
 * every page it meets, going left.
 *
 * What a notice never covers (`clearPlaces.ts`) it stands above or goes down
 * past.
 */

import { boxesOverlap, type LayoutRect, type Size } from "../../model/geometry";

export type StackBeside =
  /** In its corner, with no page under it. */
  | { readonly kind: "corner" }
  /** So far from the window's right edge, in CSS pixels. */
  | { readonly kind: "beside"; readonly right: number }
  /** In its corner, over a page: no room is left beside the pages. */
  | { readonly kind: "over" };

/** Where the stack shares no area with any of `pages`. */
export function besidePages(
  stack: LayoutRect,
  pages: readonly LayoutRect[],
  windowWidth: number,
  gutter: number,
): StackBeside {
  let right = gutter;
  for (let moves = 0; moves <= pages.length; moves += 1) {
    const box: LayoutRect = {
      x: windowWidth - right - stack.width,
      y: stack.y,
      width: stack.width,
      height: stack.height,
    };
    if (box.x < gutter) return { kind: "over" };
    const under = pages.find((page) => boxesOverlap(page, box));
    if (under === undefined)
      return right === gutter ? { kind: "corner" } : { kind: "beside", right };
    right = windowWidth - under.x + gutter;
  }
  return { kind: "over" };
}

/** `down`, how far under its corner. */
export interface StackPlace {
  readonly beside: StackBeside;
  readonly down: number;
  /** How many of the notices are drawn: the last of `heights`. */
  readonly shown: number;
}

export interface StackParts {
  readonly y: number;
  readonly width: number;
  /** Each notice's height, the first to give its place first. */
  readonly heights: readonly number[];
  readonly gap: number;
  /** The height of the line that counts the ones not drawn. */
  readonly counted: number;
}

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
 * As many of the notices as fit, in the corner or the gutter under something
 * kept `clear`. Where not even one fits anywhere, it stands in the corner over
 * what is there: a notice is never without a place.
 */
export function stackPlace(
  stack: StackParts,
  pages: readonly LayoutRect[],
  clear: readonly LayoutRect[],
  window: Size,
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
      const beside = at(y, height);
      const box: LayoutRect = {
        x:
          window.width -
          (beside.kind === "beside" ? beside.right : gutter) -
          stack.width,
        y,
        width: stack.width,
        // The gap under the stack, to what stands there.
        height: height + stack.gap,
      };
      if (!clear.some((one) => boxesOverlap(one, box)))
        return { beside, down: y - stack.y, shown };
    }
  }
  return { beside: at(stack.y, stackHeight(stack, 1)), down: 0, shown: 1 };
}
