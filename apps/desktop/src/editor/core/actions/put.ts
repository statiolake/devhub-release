/**
 * Put (`:help put`): `p P gp gP ]p [p ]P [P`. The register's value is spread
 * over the cursors (`ctx.registers.forPut`: one value each when the counts
 * match, otherwise the whole register at every cursor), and every cursor puts
 * its own, as one batch.
 *
 * - `p` / `P`: after / before the cursor (characterwise) or below / above
 *   its line (linewise). The cursor ends on the last character of a one-line
 *   characterwise text, at the start of a longer one, and on the first
 *   non-blank of the first new line of a linewise text.
 * - `gp` / `gP`: the same, with the cursor just after the new text (a
 *   linewise one: the line after it, or the last line when it ends the
 *   buffer).
 * - `]p` puts below like `p`, `[p` `]P` `[P` above like `P`, each with a
 *   linewise text moved to the indent of the cursor's line (the first line
 *   gets that indent, the others keep their distance from it). A
 *   characterwise text is put as by `p` / `P`.
 *
 * A count puts the text that many times.
 *
 * A block value (`:help blockwise-register`) goes in a column: from the
 * cursor's screen column (after its cell for `p`, at it for `P`), each of
 * its lines on the line below the last, new lines added at the end of the
 * buffer. A line that is too short is padded with spaces up to the column;
 * a tab the column falls in is turned to spaces. Every piece is padded to the
 * block's width where text follows it, and a count repeats the block along
 * the line. The cursor ends at the top left of the new text (`gp` `gP`: just
 * after its last line).
 */

import { lineWithin } from "../buffer";
import { compareRangesUsingEnds, overlapIn } from "../cursors";
import { rangeInLine } from "../../../model/rangeInLine";
import { vimError } from "../../../model/vimErrors";
import type { ChangeContext, EditRef, Pos, RegisterValue } from "../context";
import { shownAsOne } from "../closedFold";
import { expandtab, tabstop } from "../options/indent";
import { defineAction } from "../registry";
import {
  cellsAt,
  cellsOf,
  colOfVcol,
  nextGrapheme,
  previousGrapheme,
  vcolOf,
  indentOf,
  blanksTo,
} from "../text";
import { firstNonBlankOf, insertLines } from "../targets";
import { indentOfCells } from "../textFormat";
import { rangeEnd, rangeStart, type Range } from "../types";

interface PutKind {
  /** Above the line / before the cursor. */
  readonly before: boolean;
  /** `gp` `gP`: the cursor goes after the new text. */
  readonly cursorEnd?: boolean;
  /** `]p` `[p` ...: a linewise text takes the indent of the cursor's line. */
  readonly fixIndent?: boolean;
}

/** `lines` moved so the first one has the indent of `reference`. */
function reindent(
  ctx: ChangeContext,
  lines: readonly string[],
  reference: string,
): string[] {
  const size = ctx.option(tabstop);
  const width = (line: string) => {
    const indent = indentOf(line);
    return cellsOf(indent, size);
  };
  const delta = width(reference) - width(lines[0]);
  return lines.map((line) => {
    if (line === "") return line;
    const target = Math.max(0, width(line) + delta);
    const indent = indentOfCells(target, size, ctx.option(expandtab));
    return indent + line.slice(indentOf(line).length);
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
  const above = kind.before ? lineNumber : lineNumber + 1;
  // Below the last line, the text begins with that line's end.
  const lead = above > ctx.buffer.getLineCount() ? 1 : 0;
  const edit = insertLines(ctx, above, all);
  ctx.placeCursor(cursor, (after) => {
    const first = after.rangeOf(edit).startLineNumber + lead;
    if (kind.cursorEnd) {
      return {
        lineNumber: lineWithin(after.buffer, first + all.length),
        column: 1,
      };
    }
    return firstNonBlankOf(after.buffer, first);
  });
}

function putChars(
  ctx: ChangeContext,
  cursor: number,
  at: Pos,
  lines: readonly string[],
  count: number,
  kind: PutKind,
): void {
  const { lineNumber } = at;
  const line = ctx.buffer.getLineContent(lineNumber);
  const column =
    kind.before || line === ""
      ? at.column
      : nextGrapheme(line, at.column - 1) + 1;
  const text = lines.join("\n").repeat(count);
  const edit = ctx.edit(rangeInLine(lineNumber, column, column), text);
  placeAtPut(ctx, cursor, edit, lines, text, kind.cursorEnd);
}

/**
 * The cursor after a characterwise put (`edit`, its `text`): on the last
 * character, at the start of several lines, or past the text (`end`).
 */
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
    const last = after.buffer.getLineContent(range.endLineNumber);
    return {
      lineNumber: range.endLineNumber,
      column: previousGrapheme(last, range.endColumn - 1) + 1,
    };
  });
}

/** One row of a block put: its edit, and what the edit's text has around the piece. */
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
  const here = ctx.buffer.getLineContent(at.lineNumber);
  let column = 0;
  if (here !== "") {
    column = kind.before
      ? vcolOf(here, at.column - 1, size)
      : vcolOf(here, nextGrapheme(here, at.column - 1), size);
  }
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

/** What the command's register holds, to put; undefined once it is said that it holds nothing. */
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
