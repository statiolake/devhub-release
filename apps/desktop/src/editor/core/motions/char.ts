/**
 * Left, right, up and down (`:help left-right-motions`, `:help
 * up-down-motions`).
 *
 * A step left or right that moves nowhere fails, but the count only has to move
 * once: `5l` three characters from the end goes there. After `c` it never
 * fails: `cl` on an empty line (and `s`, which is it) and `ch` at a line start
 * delete nothing and insert.
 *
 * Up and down go to the line's first screen row, at curswant (`docs/editor.md`
 * "Cursors"). They fail on the first and last line only; a count past them goes
 * as far as there is. A closed fold is one line to them (`closedFold.ts`).
 */

import { lineEnd } from "../buffer";
import type { MotionContext, MotionResult } from "../context";
import { positionAtWantX } from "../change";
import { lineStep } from "../closedFold";
import { defineMotion, landsOn } from "../registry";
import { clampPos } from "../cursors";
import { wraps } from "../options/whichwrap";
import { columnAfter, columnBefore } from "../text";
import { type Cursor, type Pos, type WantX, takesText } from "../types";

/** `d` and `c` are waiting (`d<BS>` at a line start). */
function deletes(ctx: MotionContext): boolean {
  return ctx.operator === "delete" || ctx.operator === "change";
}

/**
 * `undefined` if it did not move. After `d` or `c` a wrap lands past the line
 * above's last character, and the motion's end is exempt from `:help
 * exclusive-linewise`, so `d<BS>` at a line start deletes the line break (Vim's
 * `nv_left`).
 */
export function stepLeft(
  ctx: MotionContext,
  cursor: Cursor,
  count: number,
  wrap: boolean,
): MotionResult | undefined {
  let { lineNumber, column } = cursor.head;
  let moved = false;
  let noExclusiveAdjust = false;
  for (let n = 0; n < count; n++) {
    const before = columnBefore(ctx.buffer.getLineContent(lineNumber), column);
    if (before !== undefined) {
      column = before;
    } else if (wrap && lineNumber > 1) {
      lineNumber--;
      const text = ctx.buffer.getLineContent(lineNumber);
      // Visual mode goes onto the line end, which takes the line break; so
      // does `d<BS>` (but onto an empty line, where the usual rule deletes it).
      const join = deletes(ctx) && text !== "";
      if (join) noExclusiveAdjust = true;
      const end = lineEnd(ctx.buffer, lineNumber);
      column = join ? end.column : clampPos(ctx.buffer, end, ctx.mode).column;
    } else {
      break;
    }
    moved = true;
  }
  if (!moved && ctx.operator !== "change") return undefined;
  const pos = { lineNumber, column };
  return noExclusiveAdjust ? { pos, noExclusiveAdjust } : { pos };
}

/**
 * `undefined` if it did not move. After an operator and in visual mode the line
 * end counts as a position (`dl` on the last character deletes it).
 */
export function stepRight(
  ctx: MotionContext,
  cursor: Cursor,
  count: number,
  wrap: boolean,
): Pos | undefined {
  let { lineNumber, column } = cursor.head;
  const lineEndStops = takesText(ctx);
  let moved = false;
  for (let n = 0; n < count; n++) {
    const text = ctx.buffer.getLineContent(lineNumber);
    const next =
      columnAfter(text, column) ??
      (lineEndStops && column < text.length + 1 ? text.length + 1 : undefined);
    if (next !== undefined) {
      column = next;
    } else if (wrap && lineNumber < ctx.buffer.getLineCount()) {
      lineNumber++;
      column = 1;
    } else {
      break;
    }
    moved = true;
  }
  return moved || ctx.operator === "change"
    ? { lineNumber, column }
    : undefined;
}

export function positionOnLine(
  ctx: MotionContext,
  lineNumber: number,
  wantX: WantX,
): Pos {
  if (wantX === "eol") {
    return lineEnd(ctx.buffer, lineNumber);
  }
  return positionAtWantX(ctx.view, lineNumber, wantX);
}

export function lineDelta(
  ctx: MotionContext,
  cursor: Cursor,
  lines: number,
): Pos | undefined {
  const to = lineStep(ctx, cursor.head.lineNumber, lines);
  return to === undefined ? undefined : positionOnLine(ctx, to, cursor.wantX);
}

export const left = defineMotion({
  id: "left",
  keys: ["h"],
  type: "exclusive",
  run: (ctx, cursor, count) => stepLeft(ctx, cursor, count, wraps(ctx, "h")),
});

export const right = defineMotion({
  id: "right",
  keys: ["l"],
  type: "exclusive",
  run: (ctx, cursor, count) =>
    landsOn(stepRight(ctx, cursor, count, wraps(ctx, "l"))),
});

export const leftArrow = defineMotion({
  id: "leftArrow",
  keys: ["<Left>"],
  type: "exclusive",
  run: (ctx, cursor, count) => stepLeft(ctx, cursor, count, wraps(ctx, "<")),
});

export const rightArrow = defineMotion({
  id: "rightArrow",
  keys: ["<Right>"],
  type: "exclusive",
  run: (ctx, cursor, count) =>
    landsOn(stepRight(ctx, cursor, count, wraps(ctx, ">"))),
});

export const backspace = defineMotion({
  id: "backspace",
  keys: ["<BS>"],
  type: "exclusive",
  run: (ctx, cursor, count) => stepLeft(ctx, cursor, count, wraps(ctx, "b")),
});

export const space = defineMotion({
  id: "space",
  keys: ["<Space>"],
  type: "exclusive",
  run: (ctx, cursor, count) =>
    landsOn(stepRight(ctx, cursor, count, wraps(ctx, "s"))),
});

export const down = defineMotion({
  id: "down",
  keys: ["j", "<Down>"],
  type: "linewise",
  wantX: "keep",
  run: (ctx, cursor, count) => landsOn(lineDelta(ctx, cursor, count)),
});

export const up = defineMotion({
  id: "up",
  keys: ["k", "<Up>"],
  type: "linewise",
  wantX: "keep",
  run: (ctx, cursor, count) => landsOn(lineDelta(ctx, cursor, -count)),
});
