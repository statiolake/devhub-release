/**
 * Motions to a line (`:help G`, `gg`, `+`, `-`, `_`, `<CR>`). `+` on the last
 * line (`-` on the first) fails the command; a count past the last line is
 * `G`'s last line, and `+ - _ <CR>`'s goes as far as there is (`99+`), as `j`
 * does.
 */

import { lineWithin } from "../buffer";
import type { MotionContext, MotionResult } from "../context";
import { defineMotion, landsOn } from "../registry";
import type { Cursor, Pos } from "../types";
import { toLine } from "../options/startofline";
import { firstNonBlankOf } from "../targets";
import { lineStep } from "../closedFold";

export const fileEnd = defineMotion({
  id: "fileEnd",
  keys: ["G", "<C-End>"],
  type: "linewise",
  jump: true,
  absolute: true,
  run(ctx, cursor, count): MotionResult {
    const line = ctx.count === undefined ? ctx.buffer.getLineCount() : count;
    return toLine(ctx, cursor, lineWithin(ctx.buffer, line));
  },
});

export const fileStart = defineMotion({
  id: "fileStart",
  keys: ["gg", "<C-Home>"],
  type: "linewise",
  jump: true,
  absolute: true,
  run(ctx, cursor, count): MotionResult {
    const line = ctx.count === undefined ? 1 : count;
    return toLine(ctx, cursor, lineWithin(ctx.buffer, line));
  },
});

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
  run: (ctx, cursor, count) => landsOn(relative(ctx, cursor, count)),
});

export const lineUpFirst = defineMotion({
  id: "lineUpFirst",
  keys: ["-"],
  type: "linewise",
  run: (ctx, cursor, count) => landsOn(relative(ctx, cursor, -count)),
});

export const lineFirst = defineMotion({
  id: "lineFirst",
  keys: ["_"],
  type: "linewise",
  run(ctx, cursor, count) {
    const pos = relative(ctx, cursor, count - 1);
    // `y_` leaves the cursor where it is, as `yy` does; the others put it at
    // the first non-blank.
    return landsOn(
      pos && ctx.operator === "yank"
        ? { ...pos, column: cursor.head.column }
        : pos,
    );
  },
});
