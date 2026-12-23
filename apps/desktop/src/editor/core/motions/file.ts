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
import { positionAtWantX } from "../change";
import { defineMotion } from "../registry";
import type { Cursor, Pos } from "../types";
import { startofline } from "../options/startofline";
import { firstNonBlankOf } from "../targets";
import { lineStep } from "./char";

/** `G` and `gg`: the line, then the first non-blank or the cursor's curswant. */
function toLine(
  ctx: MotionContext,
  cursor: Cursor,
  lineNumber: number,
): Pos | MotionResult {
  if (ctx.option(startofline)) return firstNonBlankOf(ctx.buffer, lineNumber);
  const { wantX } = cursor;
  return { pos: positionAtWantX(ctx.view, lineNumber, wantX), wantX };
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
 * already on the edge line fails (`lineStep`, as `j`).
 */
function relative(
  ctx: MotionContext,
  cursor: Cursor,
  delta: number,
): Pos | undefined {
  const from = cursor.head.lineNumber;
  const to = delta === 0 ? from : lineStep(ctx, from, delta);
  return to === undefined ? undefined : firstNonBlankOf(ctx.buffer, to);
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
