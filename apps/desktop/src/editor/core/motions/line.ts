/**
 * Motions within a line (`:help left-right-motions`): `0` `<Home>`, `^`,
 * `$` `<End>`, `g_`, `|` and `gM`. Columns are screen cells (tabs to
 * `editor.tab_width`, wide characters two), as Vim's, so `|` and `gM` agree with the
 * display in a monospace font.
 */

import type { MotionContext, MotionResult } from "../context";
import { defineMotion } from "../registry";
import { tabstop } from "../options/indent";
import {
  cellsOf,
  colOfVcol,
  graphemeStart,
  lastGraphemeStart,
  withoutTrailingBlanks,
} from "../text";
import { type Cursor, type Pos } from "../types";
import { lineDelta } from "./char";
import { firstNonBlankOf } from "../targets";
import { lineEnd as endOf } from "../buffer";
import { clampPos } from "../cursors";

/** Its end in visual mode: `v$` takes the line break. */
function endOfLine(ctx: MotionContext, lineNumber: number): Pos {
  return clampPos(ctx.buffer, endOf(ctx.buffer, lineNumber), ctx.mode);
}

/** `undefined` when there is no such line. */
function lineOfCount(
  ctx: MotionContext,
  cursor: Cursor,
  count: number,
): number | undefined {
  if (count === 1) return cursor.head.lineNumber;
  return lineDelta(ctx, cursor, count - 1)?.lineNumber;
}

/** `vcol` is 0-based; past the end it is the last grapheme. */
function atVcol(ctx: MotionContext, lineNumber: number, vcol: number): Pos {
  const text = ctx.buffer.getLineContent(lineNumber);
  const { col } = colOfVcol(text, vcol, ctx.option(tabstop));
  return {
    lineNumber,
    column: graphemeStart(text, Math.min(col, lastGraphemeStart(text))) + 1,
  };
}

export const lineStart = defineMotion({
  id: "lineStart",
  keys: ["0", "<Home>"],
  type: "exclusive",
  run: (_ctx, cursor) => ({
    pos: { lineNumber: cursor.head.lineNumber, column: 1 },
  }),
});

export const firstNonBlank = defineMotion({
  id: "firstNonBlank",
  keys: ["^"],
  type: "exclusive",
  run(ctx, cursor) {
    return { pos: firstNonBlankOf(ctx.buffer, cursor.head.lineNumber) };
  },
});

export const lineEnd = defineMotion({
  id: "lineEnd",
  keys: ["$", "<End>"],
  type: "inclusive",
  wantX: "eol",
  run(ctx, cursor, count) {
    const lineNumber = lineOfCount(ctx, cursor, count);
    return lineNumber === undefined
      ? undefined
      : { pos: endOfLine(ctx, lineNumber) };
  },
});

export const lastNonBlank = defineMotion({
  id: "lastNonBlank",
  keys: ["g_"],
  type: "inclusive",
  run(ctx, cursor, count) {
    const lineNumber = lineOfCount(ctx, cursor, count);
    if (lineNumber === undefined) return undefined;
    const text = ctx.buffer.getLineContent(lineNumber);
    const end = withoutTrailingBlanks(text).length;
    // A line of blanks: its first character.
    return {
      pos: {
        lineNumber,
        column: graphemeStart(text, Math.max(end - 1, 0)) + 1,
      },
    };
  },
});

export const screenColumn = defineMotion({
  id: "screenColumn",
  keys: ["|"],
  type: "exclusive",
  // curswant is the column typed, past the line's end too (Vim's), in cells
  run: (ctx, cursor, count): MotionResult => ({
    pos: atVcol(ctx, cursor.head.lineNumber, count - 1),
    wantX: (count - 1) * ctx.view.cellWidth(),
  }),
});

export const lineMiddle = defineMotion({
  id: "lineMiddle",
  keys: ["gM"],
  type: "exclusive",
  run(ctx, cursor) {
    const { lineNumber } = cursor.head;
    const text = ctx.buffer.getLineContent(lineNumber);
    const width = cellsOf(text, ctx.option(tabstop));
    const percent = ctx.count;
    const vcol =
      percent !== undefined && percent >= 1 && percent <= 100
        ? Math.floor((width * percent) / 100)
        : Math.floor(width / 2);
    return { pos: atVcol(ctx, lineNumber, vcol) };
  },
});
