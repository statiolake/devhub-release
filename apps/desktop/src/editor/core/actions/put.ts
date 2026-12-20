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

import type {
  ChangeContext,
  EditRef,
  Pos,
  Range,
  RegisterValue,
} from "../context";
import { expandtab, tabstop } from "../options/indent";
import { defineAction } from "../registry";
import { colOfVcol, nextGrapheme, previousGrapheme, vcolOf } from "../text";

interface PutKind {
  /** Above the line / before the cursor. */
  readonly before: boolean;
  /** `gp` `gP`: the cursor goes after the new text. */
  readonly cursorEnd?: boolean;
  /** `]p` `[p` ...: a linewise text takes the indent of the cursor's line. */
  readonly fixIndent?: boolean;
}

const indentOf = (line: string) => /^[ \t]*/u.exec(line)?.[0] ?? "";

/** `lines` moved so the first one has the indent of `reference`. */
function reindent(
  ctx: ChangeContext,
  lines: readonly string[],
  reference: string,
): string[] {
  const size = ctx.option(tabstop);
  const width = (line: string) => {
    const indent = indentOf(line);
    return vcolOf(indent, indent.length, size);
  };
  const delta = width(reference) - width(lines[0]);
  return lines.map((line) => {
    if (line === "") return line;
    const target = Math.max(0, width(line) + delta);
    const indent = ctx.option(expandtab)
      ? " ".repeat(target)
      : "\t".repeat(Math.floor(target / size)) + " ".repeat(target % size);
    return indent + line.slice(indentOf(line).length);
  });
}

function putLines(
  ctx: ChangeContext,
  cursor: number,
  at: Pos,
  lines: readonly string[],
  count: number,
  kind: PutKind,
): void {
  const { lineNumber } = at;
  const reference = ctx.buffer.getLineContent(lineNumber);
  const put = kind.fixIndent ? reindent(ctx, lines, reference) : lines;
  const all = Array.from({ length: count }, () => put).flat();
  const body = all.join("\n");
  const column = kind.before ? 1 : ctx.buffer.getLineMaxColumn(lineNumber);
  const edit = ctx.edit(
    {
      startLineNumber: lineNumber,
      startColumn: column,
      endLineNumber: lineNumber,
      endColumn: column,
    },
    kind.before ? `${body}\n` : `\n${body}`,
  );
  ctx.placeCursor(cursor, (after) => {
    const first = after.rangeOf(edit).startLineNumber + (kind.before ? 0 : 1);
    if (kind.cursorEnd) {
      const next = first + all.length;
      return {
        lineNumber:
          next > after.buffer.getLineCount() ? first + all.length - 1 : next,
        column: 1,
      };
    }
    const text = after.buffer.getLineContent(first);
    return {
      lineNumber: first,
      column: indentOf(text).length + 1,
    };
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
  const edit = ctx.edit(
    {
      startLineNumber: lineNumber,
      startColumn: column,
      endLineNumber: lineNumber,
      endColumn: column,
    },
    text,
  );
  ctx.placeCursor(cursor, (after) => {
    const range = after.rangeOf(edit);
    const start = {
      lineNumber: range.startLineNumber,
      column: range.startColumn,
    };
    const end = { lineNumber: range.endLineNumber, column: range.endColumn };
    if (kind.cursorEnd) return end;
    if (text === "" || lines.length > 1) return start;
    const last = after.buffer.getLineContent(end.lineNumber);
    return {
      lineNumber: end.lineNumber,
      column: previousGrapheme(last, end.column - 1) + 1,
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

const cells = (text: string, size: number) => vcolOf(text, text.length, size);

function putBlock(
  ctx: ChangeContext,
  cursor: number,
  at: Pos,
  rows: readonly string[],
  count: number,
  kind: PutKind,
): void {
  const size = ctx.option(tabstop);
  const width = Math.max(...rows.map((row) => cells(row, size)));
  const here = ctx.buffer.getLineContent(at.lineNumber);
  let column = 0;
  if (here !== "") {
    column = kind.before
      ? vcolOf(here, at.column - 1, size)
      : vcolOf(here, nextGrapheme(here, at.column - 1), size);
  }
  const piece = (row: string, follows: boolean): string => {
    const padded = row + " ".repeat(width - cells(row, size));
    return padded.repeat(count - 1) + (follows ? padded : row);
  };
  const lineCount = ctx.buffer.getLineCount();
  const put: BlockRow[] = [];
  const appended: string[] = [];
  rows.forEach((row, i) => {
    const lineNumber = at.lineNumber + i;
    if (lineNumber > lineCount) {
      appended.push(" ".repeat(column) + piece(row, false));
      return;
    }
    const text = ctx.buffer.getLineContent(lineNumber);
    const total = cells(text, size);
    let from = text.length;
    let to = text.length;
    let lead = "";
    let tail = "";
    if (total < column) {
      lead = " ".repeat(column - total);
    } else if (total > column) {
      const found = colOfVcol(text, column, size);
      from = to = found.col;
      if (text[found.col] === "\t") {
        const start = vcolOf(text, found.col, size);
        if (start < column) {
          lead = " ".repeat(column - start);
          tail = " ".repeat(start + size - (start % size) - column);
          to = found.col + 1;
        }
      }
    }
    const edit = ctx.edit(
      {
        startLineNumber: lineNumber,
        startColumn: from + 1,
        endLineNumber: lineNumber,
        endColumn: to + 1,
      },
      lead + piece(row, to < text.length || tail !== "") + tail,
    );
    put.push({ edit, lead: lead.length, tail: tail.length });
  });
  let extra: EditRef | undefined;
  if (appended.length > 0) {
    const end = ctx.buffer.getLineMaxColumn(lineCount);
    extra = ctx.edit(
      {
        startLineNumber: lineCount,
        startColumn: end,
        endLineNumber: lineCount,
        endColumn: end,
      },
      `\n${appended.join("\n")}`,
    );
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

function rangeEnd(r: Range): Pos {
  return { lineNumber: r.endLineNumber, column: r.endColumn };
}

function put(ctx: ChangeContext, count: number, kind: PutKind): void {
  const value: RegisterValue | undefined = ctx.registers.get(ctx.register);
  if (!value) {
    ctx.error(`E353: レジスタ ${ctx.register ?? '"'} には何もありません`);
    return;
  }
  const each = ctx.registers.forPut(value, ctx.cursors.cursors.length);
  ctx.cursors.cursors.forEach((cursor, index) => {
    const lines = each[index].values[0];
    const run =
      value.type === "line"
        ? putLines
        : value.type === "block"
          ? putBlock
          : putChars;
    run(ctx, index, cursor.head, lines, count, kind);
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
