/**
 * Display motions (`:help gj`, `:help H`): by screen row, not by line, so all
 * of them go through `View` (view lines after wrapping and folding).
 *
 * - `gj` `gk` move `count` rows down or up at the cursor's curswant (a pixel
 *   x on the row, `View.positionAtX`); a count past the last row goes as far
 *   as there is and fails, as Vim's `nv_screengo` beeps (a `partial`
 *   result), and a cursor already on the edge row fails without moving.
 * - `g0` `g^` `g$` go to the first column, first non-blank or last character
 *   of the screen row (`g$` with a count: `count - 1` rows down; past the
 *   last row, the last row's end, and it fails as `gj` does).
 * - `gm` goes half a screen width (`View.textAreaWidth`) right of the row's
 *   start, or to the row's last character when it is shorter (Vim's).
 * - `H` `M` `L` are positions in the window: the cursors collapse to the
 *   primary's, as `G` does, and keep curswant unless `editor.start_of_line` is on.
 *   They are linewise, and jumps, and never scroll: they keep
 *   `editor.scroll_off` rows from the window's edges (`windowLine`).
 */

import type { MotionContext, MotionResult } from "../context";
import { positionAtWantX, wantedX } from "../change";
import { defineMotion } from "../registry";
import { startofline } from "../options/startofline";
import { scrolloff } from "../options/window";
import { lastGraphemeStart, firstNonBlankIndex } from "../text";
import type { Cursor, Pos } from "../types";
import { cursorRows, rowOf } from "../view";
import { firstNonBlankOf } from "../targets";

/** The text of a view line, and where in its model line it starts (0-based). */
function rowText(
  ctx: MotionContext,
  viewLine: number,
): { lineNumber: number; start: number; text: string } {
  const range = ctx.view.viewLineRange(viewLine);
  const line = ctx.buffer.getLineContent(range.startLineNumber);
  return {
    lineNumber: range.startLineNumber,
    start: range.startColumn - 1,
    text: line.slice(range.startColumn - 1, range.endColumn - 1),
  };
}

/** `rows` view lines down (negative: up), as far as there are (`partial` when short); `undefined` on the edge row. */
function rowDelta(
  ctx: MotionContext,
  cursor: Cursor,
  rows: number,
): Pos | MotionResult | undefined {
  const from = rowOf(ctx.view, cursor);
  const to = Math.min(Math.max(from + rows, 1), ctx.view.viewLineCount());
  if (to === from) return undefined;
  const pos = ctx.view.positionAtX(to, wantedX(cursor.wantX));
  return to === from + rows ? pos : { pos, partial: true };
}

export const displayDown = defineMotion({
  id: "displayDown",
  keys: ["gj", "g<Down>"],
  type: "exclusive",
  wantX: "keep",
  run: (ctx, cursor, count) => rowDelta(ctx, cursor, count),
});

export const displayUp = defineMotion({
  id: "displayUp",
  keys: ["gk", "g<Up>"],
  type: "exclusive",
  wantX: "keep",
  run: (ctx, cursor, count) => rowDelta(ctx, cursor, -count),
});

export const displayStart = defineMotion({
  id: "displayStart",
  keys: ["g0", "g<Home>"],
  type: "exclusive",
  run: (ctx, cursor) =>
    ctx.view.viewToModel({ viewLine: rowOf(ctx.view, cursor), column: 1 }),
});

export const displayFirstNonBlank = defineMotion({
  id: "displayFirstNonBlank",
  keys: ["g^"],
  type: "exclusive",
  run(ctx, cursor) {
    const { lineNumber, start, text } = rowText(ctx, rowOf(ctx.view, cursor));
    return { lineNumber, column: start + firstNonBlankIndex(text) + 1 };
  },
});

export const displayEnd = defineMotion({
  id: "displayEnd",
  keys: ["g$", "g<End>"],
  type: "inclusive",
  run(ctx, cursor, count) {
    const wanted = rowOf(ctx.view, cursor) + count - 1;
    const row = Math.min(wanted, ctx.view.viewLineCount());
    const { lineNumber, start, text } = rowText(ctx, row);
    const column = start + lastGraphemeStart(text) + 1;
    // An empty row, or an empty line: it ends where it began, no character.
    const pos: Pos = { lineNumber, column };
    const partial = row < wanted ? { partial: true } : {};
    return text === "" && row === rowOf(ctx.view, cursor)
      ? { pos, type: "exclusive", ...partial }
      : { pos, ...partial };
  },
});

export const displayMiddle = defineMotion({
  id: "displayMiddle",
  keys: ["gm"],
  type: "exclusive",
  run(ctx, cursor) {
    const viewLine = rowOf(ctx.view, cursor);
    const { lineNumber, start, text } = rowText(ctx, viewLine);
    const last = { lineNumber, column: start + lastGraphemeStart(text) + 1 };
    const half = Math.floor(ctx.view.textAreaWidth() / 2);
    // Past the row's text: its last character.
    if (half >= ctx.view.xOf(last)) return last;
    return ctx.view.positionAtX(viewLine, half);
  },
});

// ---- H M L ------------------------------------------------------------------------

/**
 * The line `H` `M` `L` go to for window row `viewLine`: one that begins on a
 * row the cursor keeps to (`cursorRows`), so that the reveal has nothing to
 * scroll. A line that begins above those rows gives way to the next, unless
 * it is too tall for the next to be there. With an operator waiting the row
 * is only kept in the window, as in Vim: `dH` is from the window's first
 * line, and the text may scroll.
 */
function windowLine(ctx: MotionContext, viewLine: number): number {
  const { view } = ctx;
  const shown = view.visibleViewLines();
  const lineAt = (row: number, from: number, to: number) =>
    view.viewToModel({
      viewLine: Math.min(Math.max(row, from), to),
      column: 1,
    }).lineNumber;
  if (ctx.operator !== undefined) {
    return lineAt(viewLine, shown.first, shown.last);
  }
  const { from, to } = cursorRows(
    shown,
    view.viewLineCount(),
    ctx.option(scrolloff),
  );
  const lineNumber = lineAt(viewLine, from, to);
  if (view.modelToView({ lineNumber, column: 1 }).viewLine >= from) {
    return lineNumber;
  }
  const column = ctx.buffer.getLineMaxColumn(lineNumber);
  const next = view.modelToView({ lineNumber, column }).viewLine + 1;
  return next <= to ? lineAt(next, from, to) : lineNumber;
}

/** A window row: its line (`windowLine`), then the first non-blank or the cursor's curswant, as `G` does. */
function toRow(
  ctx: MotionContext,
  cursor: Cursor,
  viewLine: number,
): Pos | MotionResult {
  const lineNumber = windowLine(ctx, viewLine);
  if (ctx.option(startofline)) return firstNonBlankOf(ctx.buffer, lineNumber);
  const { wantX } = cursor;
  return { pos: positionAtWantX(ctx.view, lineNumber, wantX), wantX };
}

export const windowTop = defineMotion({
  id: "windowTop",
  keys: ["H"],
  type: "linewise",
  jump: true,
  absolute: true,
  run(ctx, cursor, count) {
    const { first } = ctx.view.visibleViewLines();
    return toRow(ctx, cursor, first + count - 1);
  },
});

export const windowMiddle = defineMotion({
  id: "windowMiddle",
  keys: ["M"],
  type: "linewise",
  jump: true,
  absolute: true,
  run(ctx, cursor) {
    const { first, last } = ctx.view.visibleViewLines();
    return toRow(ctx, cursor, first + Math.ceil((last - first + 1) / 2) - 1);
  },
});

export const windowBottom = defineMotion({
  id: "windowBottom",
  keys: ["L"],
  type: "linewise",
  jump: true,
  absolute: true,
  run(ctx, cursor, count) {
    const { last } = ctx.view.visibleViewLines();
    return toRow(ctx, cursor, last - count + 1);
  },
});
