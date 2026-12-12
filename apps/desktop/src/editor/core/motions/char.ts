/**
 * Left, right, up and down (`:help left-right-motions`, `:help up-down-motions`):
 * `h` `l` `<Left>` `<Right>` `<BS>` `<Space>` by graphemes, `j` `k`
 * `<Down>` `<Up>` by lines.
 *
 * Left and right wrap to the neighbouring line where `editor.which_wrap` says so
 * (`options/m1.ts`: `<BS>` `b`, `<Space>` `s`, `h`, `l`, `<Left>` `<`,
 * `<Right>` `>`). A step that moves nowhere fails, but the count only has to
 * move once: `5l` three characters from the end goes there.
 *
 * Up and down keep curswant, a pixel x: the cursor goes to the line's
 * first screen row, at the position nearest to that x (`View.positionAtX`),
 * or to the line end after `$` (`wantX: "eol"`). They fail on the first and
 * last line only; a count past them goes as far as there is. A closed fold
 * is one line to them (`View.folding`): the cursor stops on its first line
 * and the next step leaves it; after an operator `j` takes all its lines.
 */

import type { MotionContext, MotionResult } from "../context";
import { isVisual } from "../cursors";
import { positionAtWantX } from "../change";
import { defineMotion } from "../registry";
import { whichwrap } from "../options/m1";
import { graphemeStart, lastGraphemeStart, nextGrapheme } from "../text";
import type { Cursor, Pos } from "../types";

/** The column of the grapheme before `column` on the line (1-based), or `undefined` at its start. */
function columnBefore(text: string, column: number): number | undefined {
  if (column <= 1 || text.length === 0) return undefined;
  return graphemeStart(text, Math.min(column - 2, text.length - 1)) + 1;
}

/** The column of the grapheme after the one at `column` (1-based), or `undefined` past the last. */
function columnAfter(text: string, column: number): number | undefined {
  if (column - 1 >= text.length) return undefined;
  const next = nextGrapheme(text, column - 1);
  return next < text.length ? next + 1 : undefined;
}

/** Whether `editor.which_wrap` holds the flag. */
function wraps(ctx: MotionContext, flag: string): boolean {
  return ctx.option(whichwrap).includes(flag);
}

/** `d` and `c` are waiting (`d<BS>` at a line start). */
function deletes(ctx: MotionContext): boolean {
  return ctx.operator === "delete" || ctx.operator === "change";
}

/**
 * `count` graphemes left, wrapping to the line above when `wrap`;
 * `undefined` if it did not move. After `d` or `c` a wrap lands past the
 * line above's last character, and the motion's end is exempt from
 * `:help exclusive-linewise`, so `d<BS>` at a line start deletes the line
 * break (Vim's `nv_left`).
 */
export function stepLeft(
  ctx: MotionContext,
  cursor: Cursor,
  count: number,
  wrap: boolean,
): Pos | MotionResult | undefined {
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
      column =
        isVisual(ctx.mode) || join
          ? text.length + 1
          : lastGraphemeStart(text) + 1;
    } else {
      break;
    }
    moved = true;
  }
  if (!moved) return undefined;
  const pos = { lineNumber, column };
  return noExclusiveAdjust ? { pos, noExclusiveAdjust } : pos;
}

/**
 * `count` graphemes right, wrapping to the line below when `wrap`;
 * `undefined` if it did not move. After an operator and in visual mode the
 * line end counts as a position (`dl` on the last character deletes it).
 */
export function stepRight(
  ctx: MotionContext,
  cursor: Cursor,
  count: number,
  wrap: boolean,
): Pos | undefined {
  let { lineNumber, column } = cursor.head;
  const lineEndStops = ctx.operator !== undefined || isVisual(ctx.mode);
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
  return moved ? { lineNumber, column } : undefined;
}

/** Line `lineNumber` at curswant: its first screen row's position nearest to the x, or the line end. */
export function positionOnLine(
  ctx: MotionContext,
  lineNumber: number,
  wantX: number | "eol",
): Pos {
  if (wantX === "eol") {
    return { lineNumber, column: ctx.buffer.getLineMaxColumn(lineNumber) };
  }
  return positionAtWantX(ctx.view, lineNumber, wantX);
}

/**
 * `lines` lines down (negative: up), as far as there are, at the cursor's
 * curswant; `undefined` when already on the edge line (Vim's `cursor_down`).
 */
export function lineDelta(
  ctx: MotionContext,
  cursor: Cursor,
  lines: number,
): Pos | undefined {
  const from = cursor.head.lineNumber;
  const last = ctx.buffer.getLineCount();
  const closed = ctx.view.folding.regions().filter((r) => r.collapsed);
  // The outermost closed fold over a line, which a step takes as one line.
  const foldAt = (line: number) =>
    closed.find((r) => r.startLine <= line && line <= r.endLine);
  let to = from;
  for (let n = Math.abs(lines); n > 0; n--) {
    if (lines > 0) {
      const next = (foldAt(to)?.endLine ?? to) + 1;
      if (next > last) break;
      to = next;
    } else {
      if (to <= 1) break;
      to = foldAt(to - 1)?.startLine ?? to - 1;
    }
  }
  const fold = foldAt(to);
  // On a closed fold the cursor is on its first line (Vim's cursor_down);
  // after an operator `j` takes the whole fold (Vim widens the lines).
  if (fold && ctx.operator !== undefined && lines > 0) {
    // a hidden line has no place on screen: the line is what counts
    return { lineNumber: fold.endLine, column: 1 };
  }
  if (fold) to = fold.startLine;
  if (to === from) return undefined;
  return positionOnLine(ctx, to, cursor.wantX);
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
  run: (ctx, cursor, count) => stepRight(ctx, cursor, count, wraps(ctx, "l")),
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
  run: (ctx, cursor, count) => stepRight(ctx, cursor, count, wraps(ctx, ">")),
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
  run: (ctx, cursor, count) => stepRight(ctx, cursor, count, wraps(ctx, "s")),
});

export const down = defineMotion({
  id: "down",
  keys: ["j", "<Down>"],
  type: "linewise",
  wantX: "keep",
  run: (ctx, cursor, count) => lineDelta(ctx, cursor, count),
});

export const up = defineMotion({
  id: "up",
  keys: ["k", "<Up>"],
  type: "linewise",
  wantX: "keep",
  run: (ctx, cursor, count) => lineDelta(ctx, cursor, -count),
});
