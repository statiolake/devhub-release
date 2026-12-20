/**
 * Motions to a line (`:help G`, `gg`, `+`, `-`, `_`, `<CR>`). All are
 * linewise. `G` and `gg` are positions in the file: they run at the primary
 * cursor and the cursors collapse to it. With `editor.start_of_line` off they keep
 * the column (curswant), as `j` does; `+ - _ <CR>` always go to the first
 * non-blank. `+` on the last line (`-` on the first) fails the command; a
 * count past the last line is `G`'s last line, and `+ - _ <CR>`'s goes as
 * far as there is (`99+`), as `j` does.
 */

import type { MotionContext, MotionResult } from "../context";
import { defineMotion } from "../registry";
import type { Cursor, Pos } from "../types";
import { startofline } from "../options/m3";

/** The column of the first non-blank of the line, or past its end when it is all blank. */
function firstNonBlank(ctx: MotionContext, lineNumber: number): Pos {
  const text = ctx.buffer.getLineContent(lineNumber);
  const at = text.search(/[^ \t]/u);
  return { lineNumber, column: (at < 0 ? text.length : at) + 1 };
}

/** `G` and `gg`: the line, then the first non-blank or the cursor's curswant. */
function toLine(
  ctx: MotionContext,
  cursor: Cursor,
  lineNumber: number,
): Pos | MotionResult {
  if (ctx.option(startofline)) return firstNonBlank(ctx, lineNumber);
  const { wantX } = cursor;
  const viewLine = ctx.view.modelToView({ lineNumber, column: 1 }).viewLine;
  const pos = ctx.view.positionAtX(
    viewLine,
    wantX === "eol" ? Number.POSITIVE_INFINITY : wantX,
  );
  return { pos, wantX };
}

export const fileEnd = defineMotion({
  id: "fileEnd",
  keys: ["G", "<C-End>"],
  type: "linewise",
  jump: true,
  absolute: true,
  run(ctx, cursor, count): Pos | MotionResult {
    const last = ctx.buffer.getLineCount();
    const line = ctx.count === undefined ? last : Math.min(count, last);
    return toLine(ctx, cursor, line);
  },
});

export const fileStart = defineMotion({
  id: "fileStart",
  keys: ["gg", "<C-Home>"],
  type: "linewise",
  jump: true,
  absolute: true,
  run(ctx, cursor, count): Pos | MotionResult {
    const last = ctx.buffer.getLineCount();
    const line = ctx.count === undefined ? 1 : Math.min(count, last);
    return toLine(ctx, cursor, line);
  },
});

/**
 * `count` lines from the cursor's, at the first non-blank; a count past
 * either end of the file goes as far as there is, and only a cursor
 * already on the edge line fails (Vim's `cursor_down`, as `j`).
 */
function relative(
  ctx: MotionContext,
  cursor: Cursor,
  delta: number,
): Pos | undefined {
  const from = cursor.head.lineNumber;
  const lineNumber = Math.min(
    Math.max(from + delta, 1),
    ctx.buffer.getLineCount(),
  );
  if (delta !== 0 && lineNumber === from) return undefined;
  return firstNonBlank(ctx, lineNumber);
}

export const lineDownFirst = defineMotion({
  id: "lineDownFirst",
  keys: ["+", "<CR>"],
  type: "linewise",
  run: (ctx, cursor, count) => relative(ctx, cursor, count),
});

export const lineUpFirst = defineMotion({
  id: "lineUpFirst",
  keys: ["-"],
  type: "linewise",
  run: (ctx, cursor, count) => relative(ctx, cursor, -count),
});

export const lineFirst = defineMotion({
  id: "lineFirst",
  keys: ["_"],
  type: "linewise",
  run: (ctx, cursor, count) => relative(ctx, cursor, count - 1),
});
