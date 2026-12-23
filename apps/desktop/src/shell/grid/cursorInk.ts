/**
 * The text under a block cursor: the cursor is a shape over the text, and
 * the characters under it stay the grid's. Nothing is drawn in the cursor's
 * own element but its ground and the _ink_: the grid's cells near it painted
 * again in the cursor's colours (`GridPainter.paintCursorInk`), placed where
 * the grid shows them and cut by the cursor's shape. So a glyph wider than
 * its cell is recoloured for just the part of it the block covers.
 *
 * Here is which cells the ink holds, apart from the DOM.
 */

import type { Grid } from "./state";

/** Cells of a row: columns `col0` to `col1` (end excluded). */
export interface CellSpan {
  readonly row: number;
  readonly col0: number;
  readonly col1: number;
}

/** Whether the cell is the second of a wide character's two (`Grid.chars`). */
export function isTail(
  grid: Pick<Grid, "width" | "chars">,
  x: number,
  y: number,
): boolean {
  return x < grid.width && grid.chars[y * grid.width + x] === "";
}

/** Whether the cell is the first of a wide character's two. */
export function isWide(
  grid: Pick<Grid, "width" | "chars">,
  x: number,
  y: number,
): boolean {
  return isTail(grid, x + 1, y);
}

/**
 * The cells of `grid` under a cursor on the character at `x`, `y`, and a
 * column more each side, for an icon given two cells or a glyph that
 * overhangs its cell; a wide character is taken whole. Undefined when the
 * cursor is off the grid.
 */
export function inkSpan(
  grid: Pick<Grid, "width" | "height" | "chars">,
  x: number,
  y: number,
): CellSpan | undefined {
  if (x < 0 || x >= grid.width || y < 0 || y >= grid.height) return undefined;
  let col0 = Math.max(0, x - 1);
  let col1 = Math.min(grid.width, x + (isWide(grid, x, y) ? 2 : 1) + 1);
  // Start at a wide character's first cell, and end after its second.
  while (col0 > 0 && isTail(grid, col0, y)) col0 -= 1;
  while (isTail(grid, col1, y)) col1 += 1;
  return { row: y, col0, col1 };
}
