/**
 * Replace mode (`:help Replace-mode`): `R` enters it, typing overwrites the
 * character under each cursor (appending at a line end), and `<BS>` puts
 * the original back. A count types the replacement that many times
 * (`2Rx<Esc>`), and `.` repeats it, both through the insert log.
 *
 * Every cursor keeps the characters it overwrote, newest last. `<BS>`
 * restores the newest one only while the text before the cursor still ends
 * with what was typed over it; otherwise (before the start of the
 * replacement) it only moves left, as Vim's does before the start of the
 * replace. `<CR>` breaks the line without overwriting anything, and `<BS>`
 * right after it joins the line again. An IME commit (`<Commit>`, typed by
 * Monaco before the cursor) overwrites as many characters as it has, each
 * as if typed alone. `<Tab>` overwrites one character with the tab insert
 * mode would type. `<Del>` is insert mode's entry (`insert/basic.ts`).
 */

import type { InsertContext, Pos } from "../context";
import { tabAt } from "../options/indent";
import { defineAction, defineInsertAction, defineState } from "../registry";
import { graphemes, nextGrapheme, previousGrapheme } from "../text";

/** What one typed character overwrote. */
interface Overwritten {
  readonly typed: string;
  /** The text it replaced: `""` where it was appended. */
  readonly original: string;
}

/** Per cursor, what it overwrote since `R`. */
const overwritten = defineState<readonly (readonly Overwritten[])[]>({
  id: "replace.overwritten",
  scope: "buffer",
  init: () => [],
});

export const replaceMode = defineAction({
  id: "replaceMode",
  title: "置換モード",
  english: "Replace Mode",
  keys: ["R"],
  repeatable: true,
  inserts: true,
  run(ctx, count) {
    ctx.set(overwritten, []);
    ctx.startInsert({ replace: true, count });
  },
});

/** `textAt` over the character under each cursor. */
function overwrite(
  ctx: InsertContext,
  textAt: (head: Pos, line: string) => string,
): void {
  const before = ctx.get(overwritten);
  const next: (readonly Overwritten[])[] = [];
  ctx.cursors.cursors.forEach((cursor, index) => {
    const { lineNumber, column } = cursor.head;
    const line = ctx.buffer.getLineContent(lineNumber);
    const endColumn =
      column - 1 < line.length ? nextGrapheme(line, column - 1) + 1 : column;
    const typed = textAt(cursor.head, line);
    const ref = ctx.edit(
      {
        startLineNumber: lineNumber,
        startColumn: column,
        endLineNumber: lineNumber,
        endColumn,
      },
      typed,
    );
    ctx.placeCursor(index, (after) => {
      const end = after.rangeOf(ref);
      return {
        lineNumber: end.endLineNumber,
        column: end.endColumn,
      };
    });
    next[index] = [
      ...(before[index] ?? []),
      { typed, original: line.slice(column - 1, endColumn - 1) },
    ];
  });
  ctx.set(overwritten, next);
}

export const replaceChar = defineInsertAction({
  id: "replaceChar",
  keys: ["<Char>"],
  modes: ["replace"],
  run(ctx) {
    overwrite(ctx, () => ctx.chars[0]);
  },
});

export const replaceTab = defineInsertAction({
  id: "replaceTab",
  keys: ["<Tab>"],
  modes: ["replace"],
  run(ctx) {
    overwrite(ctx, (head, line) => tabAt(ctx, line, head.column - 1));
  },
});

/** A line break typed in replace mode (Vim's replace stack keeps it, so `<BS>` joins). */
const LINE_BREAK = "\n";

export const replaceCommit = defineInsertAction({
  id: "replaceCommit",
  keys: ["<Commit>"],
  modes: ["replace"],
  run(ctx) {
    const typed = graphemes(ctx.chars[0]).map((g) => g.text);
    const before = ctx.get(overwritten);
    const next: (readonly Overwritten[])[] = [];
    ctx.cursors.cursors.forEach((cursor, index) => {
      // Monaco has typed the text before the cursor: what follows it, one
      // character for each typed, is what the text overwrites.
      const { lineNumber, column } = cursor.head;
      const line = ctx.buffer.getLineContent(lineNumber);
      const stack = [...(before[index] ?? [])];
      let end = column - 1;
      for (const g of typed) {
        const from = end;
        if (end < line.length) end = nextGrapheme(line, end);
        stack.push({ typed: g, original: line.slice(from, end) });
      }
      next[index] = stack;
      const ref = ctx.edit(
        {
          startLineNumber: lineNumber,
          startColumn: column,
          endLineNumber: lineNumber,
          endColumn: end + 1,
        },
        "",
      );
      ctx.placeCursor(index, (after) => {
        const range = after.rangeOf(ref);
        return { lineNumber: range.startLineNumber, column: range.startColumn };
      });
    });
    ctx.set(overwritten, next);
  },
});

export const replaceNewline = defineInsertAction({
  id: "replaceNewline",
  keys: ["<CR>"],
  modes: ["replace"],
  run(ctx) {
    const before = ctx.get(overwritten);
    const next: (readonly Overwritten[])[] = [];
    ctx.cursors.cursors.forEach((cursor, index) => {
      const { lineNumber, column } = cursor.head;
      const ref = ctx.edit(
        {
          startLineNumber: lineNumber,
          startColumn: column,
          endLineNumber: lineNumber,
          endColumn: column,
        },
        LINE_BREAK,
      );
      ctx.placeCursor(index, (after) => {
        const range = after.rangeOf(ref);
        return { lineNumber: range.endLineNumber, column: range.endColumn };
      });
      next[index] = [
        ...(before[index] ?? []),
        { typed: LINE_BREAK, original: "" },
      ];
    });
    ctx.set(overwritten, next);
  },
});

export const replaceBackspace = defineInsertAction({
  id: "replaceBackspace",
  keys: ["<BS>"],
  modes: ["replace"],
  run(ctx) {
    const before = ctx.get(overwritten);
    const next: (readonly Overwritten[])[] = [];
    ctx.cursors.cursors.forEach((cursor, index) => {
      const { lineNumber, column } = cursor.head;
      const line = ctx.buffer.getLineContent(lineNumber);
      const stack = before[index] ?? [];
      const last = stack[stack.length - 1];
      next[index] = stack;
      if (last?.typed === LINE_BREAK && column === 1 && lineNumber > 1) {
        // Right after a line break typed here: join the lines again.
        const ref = ctx.edit(
          {
            startLineNumber: lineNumber - 1,
            startColumn: ctx.buffer.getLineMaxColumn(lineNumber - 1),
            endLineNumber: lineNumber,
            endColumn: 1,
          },
          "",
        );
        ctx.placeCursor(index, (after) => {
          const range = after.rangeOf(ref);
          return {
            lineNumber: range.startLineNumber,
            column: range.startColumn,
          };
        });
        next[index] = stack.slice(0, -1);
      } else if (
        last !== undefined &&
        last.typed !== LINE_BREAK &&
        line.slice(0, column - 1).endsWith(last.typed)
      ) {
        const startColumn = column - last.typed.length;
        const ref = ctx.edit(
          {
            startLineNumber: lineNumber,
            startColumn,
            endLineNumber: lineNumber,
            endColumn: column,
          },
          last.original,
        );
        ctx.placeCursor(index, (after) => {
          const range = after.rangeOf(ref);
          return {
            lineNumber: range.startLineNumber,
            column: range.startColumn,
          };
        });
        next[index] = stack.slice(0, -1);
      } else if (column > 1) {
        ctx.placeCursor(index, {
          lineNumber,
          column: previousGrapheme(line, column - 1) + 1,
        });
      } else if (lineNumber > 1) {
        ctx.placeCursor(index, {
          lineNumber: lineNumber - 1,
          column: ctx.buffer.getLineMaxColumn(lineNumber - 1),
        });
      } else {
        ctx.placeCursor(index, { lineNumber, column });
      }
    });
    ctx.set(overwritten, next);
  },
});
