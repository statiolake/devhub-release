/**
 * Put (`:help put`, `:help blockwise-register`). The value is spread over the
 * cursors (`Registers.forPut`), and all they put is one batch.
 *
 * A block's line that is too short is padded with spaces up to the column, and
 * a tab the column falls in is turned to spaces; a piece is padded to the
 * block's width only where text follows it.
 */

import { lineWithin } from "../buffer";
import { compareRangesUsingEnds, overlapIn } from "../cursors";
import { rangeInLine } from "../../../model/rangeInLine";
import { vimError } from "../../../model/vimErrors";
import type { ChangeContext, EditRef, Pos, RegisterValue } from "../context";
import { toLineOf } from "../change";
import { shownAsOne } from "../closedFold";
import { expandtab, tabstop } from "../options/indent";
import { defineAction } from "../registry";
import {
  cellsAt,
  cellsOf,
  colOfVcol,
  vcolOf,
  blanksTo,
  columnPast,
  indentCells,
  withoutIndent,
} from "../text";
import { insertLines, beforeGrapheme } from "../targets";
import { indentOfCells } from "../textFormat";
import { rangeEnd, rangeStart, type Range } from "../types";

interface PutKind {
  readonly before: boolean;
  /** `gp` `gP`. */
  readonly cursorEnd?: boolean;
  /** `]p` `[p` `[P` `]P`. */
  readonly fixIndent?: boolean;
}

/**
 * The first line gets the indent of `reference`; the others keep their distance
 * from it.
 */
function reindent(
  ctx: ChangeContext,
  lines: readonly string[],
  reference: string,
): string[] {
  const size = ctx.option(tabstop);
  const delta = indentCells(reference, size) - indentCells(lines[0], size);
  return lines.map((line) => {
    if (line === "") return line;
    const target = Math.max(0, indentCells(line, size) + delta);
    const indent = indentOfCells(target, size, ctx.option(expandtab));
    return indent + withoutIndent(line);
  });
}

export function putLines(
  ctx: ChangeContext,
  cursor: number,
  at: Pos,
  lines: readonly string[],
  count: number,
  kind: PutKind,
): void {
  // Below a closed fold, not in it.
  const lineNumber = kind.before
    ? at.lineNumber
    : shownAsOne(ctx.view, ctx.buffer, at.lineNumber).end;
  const reference = ctx.buffer.getLineContent(lineNumber);
  const put = kind.fixIndent ? reindent(ctx, lines, reference) : lines;
  const all = Array.from({ length: count }, () => put).flat();
  const edit = insertLines(ctx, kind.before ? lineNumber : lineNumber + 1, all);
  ctx.placeCursor(
    cursor,
    kind.cursorEnd
      ? (after) => ({
          lineNumber: lineWithin(after.buffer, after.linesOf(edit).end + 1),
          column: 1,
        })
      : toLineOf(edit),
  );
}

const putColumn = (
  ctx: Pick<ChangeContext, "buffer">,
  at: Pos,
  { before }: PutKind,
): number =>
  before
    ? at.column
    : columnPast(ctx.buffer.getLineContent(at.lineNumber), at.column);

function putChars(
  ctx: ChangeContext,
  cursor: number,
  at: Pos,
  lines: readonly string[],
  count: number,
  kind: PutKind,
): void {
  const { lineNumber } = at;
  const column = putColumn(ctx, at, kind);
  const text = charsPut(lines, count);
  const edit = ctx.edit(rangeInLine(lineNumber, column, column), text);
  placeAtPut(ctx, cursor, edit, lines, text, kind.cursorEnd);
}

/** Each time goes on on the last line of the one before. */
export const charsPut = (lines: readonly string[], count: number): string =>
  lines.join("\n").repeat(count);

export function placeAtPut(
  ctx: ChangeContext,
  cursor: number,
  edit: EditRef,
  lines: readonly string[],
  text: string,
  end = false,
): void {
  ctx.placeCursor(cursor, (after) => {
    const range = after.rangeOf(edit);
    if (end) return rangeEnd(range);
    if (text === "" || lines.length > 1) return rangeStart(range);
    return beforeGrapheme(after.buffer, rangeEnd(range));
  });
}

interface BlockRow {
  readonly edit: EditRef;
  /** Characters of the edit's text before the piece (padding, a split tab's spaces). */
  readonly lead: number;
  /** Characters of the edit's text after the piece (the rest of a split tab). */
  readonly tail: number;
}

/**
 * `replaced`: what the block takes the place of (visual `p`), the first
 * range from the first row's place: each row goes in place of its range, the
 * rows left over go on below, and the ranges left over are deleted.
 *
 * `taken`: what the command replaces already, for the other cursors too: a
 * row whose place is inside such text goes just after what is put there. A
 * tab this splits is added to it.
 */
export function putBlock(
  ctx: ChangeContext,
  cursor: number,
  at: Pos,
  rows: readonly string[],
  count: number,
  kind: PutKind,
  taken: Range[],
  replaced: readonly Range[] = [],
): void {
  const size = ctx.option(tabstop);
  const width = Math.max(...rows.map((row) => cellsOf(row, size)));
  const column = vcolOf(
    ctx.buffer.getLineContent(at.lineNumber),
    putColumn(ctx, at, kind) - 1,
    size,
  );
  const piece = (row: string, follows: boolean): string => {
    const padded = row + blanksTo(width, row, size);
    return padded.repeat(count - 1) + (follows ? padded : row);
  };
  const lineCount = ctx.buffer.getLineCount();
  const lineOf = (row: number): number =>
    replaced.length === 0
      ? at.lineNumber + row
      : replaced[replaced.length - 1].endLineNumber +
        (row - replaced.length + 1);
  const put: BlockRow[] = [];
  const appended: string[] = [];
  rows.forEach((row, i) => {
    if (i < replaced.length) {
      const range = replaced[i];
      const before = ctx.buffer
        .getLineContent(range.startLineNumber)
        .slice(0, range.startColumn - 1);
      const lead = blanksTo(column, before, size);
      const follows =
        range.endColumn < ctx.buffer.getLineMaxColumn(range.endLineNumber);
      const edit = ctx.edit(range, lead + piece(row, follows));
      put.push({ edit, lead: lead.length, tail: 0 });
      return;
    }
    const lineNumber = lineOf(i);
    if (lineNumber > lineCount) {
      appended.push(" ".repeat(column) + piece(row, false));
      return;
    }
    const text = ctx.buffer.getLineContent(lineNumber);
    const total = cellsOf(text, size);
    let from = text.length;
    let to = text.length;
    let lead = "";
    let tail = "";
    if (total < column) {
      lead = blanksTo(column, text, size);
    } else if (total > column) {
      const found = colOfVcol(text, column, size);
      from = to = found.col;
      if (text[found.col] === "\t") {
        const start = vcolOf(text, found.col, size);
        if (start < column) {
          lead = " ".repeat(column - start);
          tail = " ".repeat(start + cellsAt("\t", start, size) - column);
          to = found.col + 1;
        }
      }
    }
    const place = rangeInLine(lineNumber, from + 1, to + 1);
    const over = taken.find((range) =>
      overlapIn([range, place].sort(compareRangesUsingEnds)),
    );
    if (over) {
      const end = rangeEnd(over);
      const { lineNumber: line, column } = end;
      const follows = column < ctx.buffer.getLineMaxColumn(line);
      const edit = ctx.edit(
        rangeInLine(line, column, column),
        piece(row, follows),
      );
      put.push({ edit, lead: 0, tail: 0 });
      return;
    }
    if (from !== to) taken.push(place);
    const edit = ctx.edit(
      place,
      lead + piece(row, to < text.length || tail !== "") + tail,
    );
    put.push({ edit, lead: lead.length, tail: tail.length });
  });
  for (const range of replaced.slice(rows.length)) ctx.edit(range, "");
  let extra: EditRef | undefined;
  if (appended.length > 0) {
    extra = insertLines(ctx, lineCount + 1, appended);
  }
  ctx.placeCursor(cursor, (after) => {
    if (kind.cursorEnd) {
      if (extra !== undefined) return rangeEnd(after.rangeOf(extra));
      const last = put[put.length - 1];
      const end = after.rangeOf(last.edit);
      return {
        lineNumber: end.endLineNumber,
        column: end.endColumn - last.tail,
      };
    }
    const first = put[0];
    const start = after.rangeOf(first.edit);
    return {
      lineNumber: start.startLineNumber,
      column: start.startColumn + first.lead,
    };
  });
}

export function valueToPut(
  ctx: ChangeContext,
  register = ctx.register,
): RegisterValue | undefined {
  const value = ctx.registers.get(register);
  if (!value) ctx.error(vimError.nothingInRegister(register));
  return value;
}

function put(ctx: ChangeContext, count: number, kind: PutKind): void {
  const value = valueToPut(ctx);
  if (!value) return;
  const each = ctx.registers.forPut(value, ctx.cursors.cursors.length);
  const split: Range[] = [];
  ctx.cursors.cursors.forEach((cursor, index) => {
    const lines = each[index].values[0];
    if (value.type === "block")
      putBlock(ctx, index, cursor.head, lines, count, kind, split);
    else
      (value.type === "line" ? putLines : putChars)(
        ctx,
        index,
        cursor.head,
        lines,
        count,
        kind,
      );
  });
}

export const putAfter = defineAction({
  id: "put",
  title: "カーソルの後ろに貼り付け",
  english: "Put After Cursor",
  keys: ["p"],
  repeatable: true,
  run: (ctx, count) => put(ctx, count, { before: false }),
});

export const putBefore = defineAction({
  id: "putBefore",
  title: "カーソルの前に貼り付け",
  english: "Put Before Cursor",
  keys: ["P"],
  repeatable: true,
  run: (ctx, count) => put(ctx, count, { before: true }),
});

export const putAfterCursorEnd = defineAction({
  id: "putCursorEnd",
  title: "カーソルの後ろに貼り付けて末尾へ移動",
  english: "Put After and Move Past",
  keys: [],
  repeatable: true,
  run: (ctx, count) => put(ctx, count, { before: false, cursorEnd: true }),
});

export const putBeforeCursorEnd = defineAction({
  id: "putBeforeCursorEnd",
  title: "カーソルの前に貼り付けて末尾へ移動",
  english: "Put Before and Move Past",
  keys: ["gP"],
  repeatable: true,
  run: (ctx, count) => put(ctx, count, { before: true, cursorEnd: true }),
});

export const putIndented = defineAction({
  id: "putIndented",
  title: "インデントを合わせて後ろに貼り付け",
  english: "Put After with Indent",
  keys: ["]p"],
  repeatable: true,
  run: (ctx, count) => put(ctx, count, { before: false, fixIndent: true }),
});

export const putBeforeIndented = defineAction({
  id: "putBeforeIndented",
  title: "インデントを合わせて前に貼り付け",
  english: "Put Before with Indent",
  keys: ["[p", "]P", "[P"],
  repeatable: true,
  run: (ctx, count) => put(ctx, count, { before: true, fixIndent: true }),
});
