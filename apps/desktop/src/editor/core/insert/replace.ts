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

import { rangeInLine } from "../../../model/rangeInLine";
import { lineEnd } from "../buffer";
import type { InsertContext, Pos } from "../context";
import { tabAt } from "../options/indent";
import { defineAction, defineInsertAction, defineState } from "../registry";
import { COMMIT_KEY, CHAR_KEY, typedText } from "../keys";
import { nextGrapheme, previousGrapheme } from "../text";
import { toEndOf, toStartOf } from "../change";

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

/** What each cursor overwrote is what `at` makes of what it had, which edits and places the cursor. */
function eachStack(
  ctx: InsertContext,
  at: (
    head: Pos,
    index: number,
    stack: readonly Overwritten[],
  ) => readonly Overwritten[],
): void {
  const before = ctx.get(overwritten);
  ctx.set(
    overwritten,
    ctx.cursors.cursors.map(({ head }, index) =>
      at(head, index, before[index] ?? []),
    ),
  );
}

/** `textAt` over the character under each cursor. */
function overwrite(
  ctx: InsertContext,
  textAt: (head: Pos, line: string) => string,
): void {
  eachStack(ctx, (head, index, stack) => {
    const { lineNumber, column } = head;
    const line = ctx.buffer.getLineContent(lineNumber);
    const endColumn =
      column - 1 < line.length ? nextGrapheme(line, column - 1) + 1 : column;
    const typed = textAt(head, line);
    const ref = ctx.edit(rangeInLine(lineNumber, column, endColumn), typed);
    ctx.placeCursor(index, toEndOf(ref));
    return [
      ...stack,
      { typed, original: line.slice(column - 1, endColumn - 1) },
    ];
  });
}

export const replaceChar = defineInsertAction({
  id: "replaceChar",
  keys: [CHAR_KEY],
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
  keys: [COMMIT_KEY],
  modes: ["replace"],
  run(ctx) {
    const typed = typedText(ctx.chars[0]);
    eachStack(ctx, (head, index, stack) => {
      // Monaco has typed the text before the cursor: what follows it, one
      // character for each typed, is what the text overwrites.
      const { lineNumber, column } = head;
      const line = ctx.buffer.getLineContent(lineNumber);
      const over = [...stack];
      let end = column - 1;
      for (const g of typed) {
        const from = end;
        if (end < line.length) end = nextGrapheme(line, end);
        over.push({ typed: g, original: line.slice(from, end) });
      }
      const ref = ctx.edit(rangeInLine(lineNumber, column, end + 1), "");
      ctx.placeCursor(index, toStartOf(ref));
      return over;
    });
  },
});

export const replaceNewline = defineInsertAction({
  id: "replaceNewline",
  keys: ["<CR>"],
  modes: ["replace"],
  run(ctx) {
    eachStack(ctx, (head, index, stack) => {
      const { lineNumber, column } = head;
      const ref = ctx.edit(rangeInLine(lineNumber, column, column), LINE_BREAK);
      ctx.placeCursor(index, toEndOf(ref));
      return [...stack, { typed: LINE_BREAK, original: "" }];
    });
  },
});

export const replaceBackspace = defineInsertAction({
  id: "replaceBackspace",
  keys: ["<BS>"],
  modes: ["replace"],
  run(ctx) {
    eachStack(ctx, (head, index, stack) => {
      const { lineNumber, column } = head;
      const line = ctx.buffer.getLineContent(lineNumber);
      const last = stack[stack.length - 1];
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
        ctx.placeCursor(index, toStartOf(ref));
        return stack.slice(0, -1);
      }
      if (
        last !== undefined &&
        last.typed !== LINE_BREAK &&
        line.slice(0, column - 1).endsWith(last.typed)
      ) {
        const startColumn = column - last.typed.length;
        const ref = ctx.edit(
          rangeInLine(lineNumber, startColumn, column),
          last.original,
        );
        ctx.placeCursor(index, toStartOf(ref));
        return stack.slice(0, -1);
      }
      if (column > 1) {
        ctx.placeCursor(index, {
          lineNumber,
          column: previousGrapheme(line, column - 1) + 1,
        });
      } else if (lineNumber > 1) {
        ctx.placeCursor(index, lineEnd(ctx.buffer, lineNumber - 1));
      } else {
        ctx.placeCursor(index, { lineNumber, column });
      }
      return stack;
    });
  },
});
