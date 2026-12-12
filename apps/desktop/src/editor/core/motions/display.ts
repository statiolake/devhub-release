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
 *   They are linewise, and jumps.
 */

import type { MotionContext, MotionResult } from "../context";
import { defineMotion } from "../registry";
import { startofline } from "../options/m3";
import { graphemeStart, lastGraphemeStart } from "../text";
import type { Cursor, Pos } from "../types";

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

function wantOf(cursor: Cursor): number {
  return cursor.wantX === "eol" ? Number.POSITIVE_INFINITY : cursor.wantX;
}

/** `rows` view lines down (negative: up), as far as there are (`partial` when short); `undefined` on the edge row. */
function rowDelta(
  ctx: MotionContext,
  cursor: Cursor,
  rows: number,
): Pos | MotionResult | undefined {
  const from = ctx.view.modelToView(cursor.head).viewLine;
  const to = Math.min(Math.max(from + rows, 1), ctx.view.viewLineCount());
  if (to === from) return undefined;
  const pos = ctx.view.positionAtX(to, wantOf(cursor));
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

/** The view line of the cursor's row. */
function rowOf(ctx: MotionContext, cursor: Cursor): number {
  return ctx.view.modelToView(cursor.head).viewLine;
}

export const displayStart = defineMotion({
  id: "displayStart",
  keys: ["g0", "g<Home>"],
  type: "exclusive",
  run: (ctx, cursor) =>
    ctx.view.viewToModel({ viewLine: rowOf(ctx, cursor), column: 1 }),
});

export const displayFirstNonBlank = defineMotion({
  id: "displayFirstNonBlank",
  keys: ["g^"],
  type: "exclusive",
  run(ctx, cursor) {
    const { lineNumber, start, text } = rowText(ctx, rowOf(ctx, cursor));
    const at = text.search(/[^ \t]/u);
    // A row of blanks: its last character.
    const index = at < 0 ? lastGraphemeStart(text) : at;
    return { lineNumber, column: start + index + 1 };
  },
});

export const displayEnd = defineMotion({
  id: "displayEnd",
  keys: ["g$", "g<End>"],
  type: "inclusive",
  run(ctx, cursor, count) {
    const wanted = rowOf(ctx, cursor) + count - 1;
    const row = Math.min(wanted, ctx.view.viewLineCount());
    const { lineNumber, start, text } = rowText(ctx, row);
    const column = start + lastGraphemeStart(text) + 1;
    // An empty row, or an empty line: it ends where it began, no character.
    const pos: Pos = { lineNumber, column };
    const partial = row < wanted ? { partial: true } : {};
    return text === "" && row === rowOf(ctx, cursor)
      ? { pos, type: "exclusive", ...partial }
      : { pos, ...partial };
  },
});

export const displayMiddle = defineMotion({
  id: "displayMiddle",
  keys: ["gm"],
  type: "exclusive",
  run(ctx, cursor) {
    const viewLine = rowOf(ctx, cursor);
    const { lineNumber, start, text } = rowText(ctx, viewLine);
    const last = { lineNumber, column: start + lastGraphemeStart(text) + 1 };
    const half = Math.floor(ctx.view.textAreaWidth() / 2);
    // Past the row's text: its last character.
    if (half >= ctx.view.xOf(last)) return last;
    return ctx.view.positionAtX(viewLine, half);
  },
});

// ---- H M L ------------------------------------------------------------------------

/** A window row: its line, then the first non-blank or the cursor's curswant, as `G` does. */
function toRow(
  ctx: MotionContext,
  cursor: Cursor,
  viewLine: number,
): Pos | MotionResult {
  const { lineNumber } = ctx.view.viewToModel({ viewLine, column: 1 });
  if (ctx.option(startofline)) {
    const text = ctx.buffer.getLineContent(lineNumber);
    const at = text.search(/[^ \t]/u);
    return {
      lineNumber,
      column: graphemeStart(text, at < 0 ? text.length : at) + 1,
    };
  }
  const first = ctx.view.modelToView({ lineNumber, column: 1 }).viewLine;
  const pos = ctx.view.positionAtX(first, wantOf(cursor));
  return { pos, wantX: cursor.wantX };
}

export const windowTop = defineMotion({
  id: "windowTop",
  keys: ["H"],
  type: "linewise",
  jump: true,
  absolute: true,
  run(ctx, cursor, count) {
    const { first, last } = ctx.view.visibleViewLines();
    return toRow(ctx, cursor, Math.min(first + count - 1, last));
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
    const { first, last } = ctx.view.visibleViewLines();
    return toRow(ctx, cursor, Math.max(last - count + 1, first));
  },
});
