/**
 * Motions within a line (`:help left-right-motions`): `0` `<Home>`, `^`,
 * `$` `<End>`, `g_`, `|` and `gM`. Columns are screen cells (tabs to
 * `editor.tab_width`, wide characters two), as Vim's, so `|` and `gM` agree with the
 * display in a monospace font.
 */

import type { MotionContext, MotionResult } from "../context";
import { isVisual } from "../cursors";
import { defineMotion } from "../registry";
import { tabstop } from "../options/indent";
import { colOfVcol, graphemeStart, lastGraphemeStart, vcolOf } from "../text";
import type { Cursor, Pos } from "../types";
import { lineDelta } from "./char";

const isWhite = (ch: string) => ch === " " || ch === "\t";

/** The line's last character, or its end in visual mode (`v$` takes the line break). */
function endOfLine(ctx: MotionContext, lineNumber: number): Pos {
  const text = ctx.buffer.getLineContent(lineNumber);
  return {
    lineNumber,
    column: isVisual(ctx.mode) ? text.length + 1 : lastGraphemeStart(text) + 1,
  };
}

/** The line moved down by `count - 1` (`$`, `g_`); `undefined` when there is no such line. */
function lineOfCount(
  ctx: MotionContext,
  cursor: Cursor,
  count: number,
): number | undefined {
  if (count === 1) return cursor.head.lineNumber;
  return lineDelta(ctx, cursor, count - 1)?.lineNumber;
}

/** The grapheme at screen column `vcol` (0-based) of the line; the last one when past the end. */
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
  run: (_ctx, cursor) => ({ lineNumber: cursor.head.lineNumber, column: 1 }),
});

export const firstNonBlank = defineMotion({
  id: "firstNonBlank",
  keys: ["^"],
  type: "exclusive",
  run(ctx, cursor) {
    const { lineNumber } = cursor.head;
    const text = ctx.buffer.getLineContent(lineNumber);
    const at = text.search(/[^ \t]/u);
    // A line of blanks: its last character, never past it.
    return {
      lineNumber,
      column: (at < 0 ? lastGraphemeStart(text) : at) + 1,
    };
  },
});

/**
 * An inclusive motion that ends where it began, on an empty line, covers no
 * character (`d$` there does nothing), which `inclusive` alone would read as
 * the line break.
 */
function inclusiveEnd(
  ctx: MotionContext,
  cursor: Cursor,
  pos: Pos,
): Pos | MotionResult {
  const empty = ctx.buffer.getLineContent(pos.lineNumber) === "";
  return empty && pos.lineNumber === cursor.head.lineNumber
    ? { pos, type: "exclusive" }
    : pos;
}

export const lineEnd = defineMotion({
  id: "lineEnd",
  keys: ["$", "<End>"],
  type: "inclusive",
  wantX: "eol",
  run(ctx, cursor, count) {
    const lineNumber = lineOfCount(ctx, cursor, count);
    return lineNumber === undefined
      ? undefined
      : inclusiveEnd(ctx, cursor, endOfLine(ctx, lineNumber));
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
    let at = text.length;
    while (at > 0 && isWhite(text[at - 1])) at--;
    // A line of blanks: its first character.
    return inclusiveEnd(ctx, cursor, {
      lineNumber,
      column: graphemeStart(text, Math.max(at - 1, 0)) + 1,
    });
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
    const width = vcolOf(text, text.length, ctx.option(tabstop));
    const percent = ctx.count;
    const vcol =
      percent !== undefined && percent >= 1 && percent <= 100
        ? Math.floor((width * percent) / 100)
        : Math.floor(width / 2);
    return atVcol(ctx, lineNumber, vcol);
  },
});
