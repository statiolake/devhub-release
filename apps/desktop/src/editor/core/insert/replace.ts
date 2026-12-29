/**
 * Replace mode (`:help Replace-mode`): `R` enters it, typing overwrites the
 * character under each cursor (appending at a line end), and `<BS>` puts
 * the original back. A count types the replacement that many times
 * (`2Rx<Esc>`), and `.` repeats it, both through the insert log.
 *
 * Every cursor keeps the characters it overwrote, newest last. `<BS>`
 * (`CTRL-H`) restores the newest one only while the text before the cursor
 * still ends with what was typed over it; otherwise (before the start of the
 * replacement) it only moves left, as Vim's does before the start of the
 * replace. In the indent it goes to the indent stop before, as in insert
 * mode. `CTRL-W` and `CTRL-U` go back so too, over a word or what was typed;
 * at a line's start they take the break back as `<BS>` does (in Neovim the
 * cursor goes up and the break stays, an accident).
 * `<CR>` breaks the line without overwriting anything, the new line with the
 * indent as insert mode's, and `<BS>` after it joins the line again. An IME
 * commit (`<Commit>`, typed by Monaco before the cursor) overwrites as many
 * characters as it has, each as if typed alone. `<Tab>` overwrites one
 * character with the tab insert mode would type. `<Del>` is insert mode's
 * entry (`insert/basic.ts`).
 */

import { rangeInLine } from "../../../model/rangeInLine";
import type { InsertContext, Pos } from "../context";
import { newLineIndent, stopBefore } from "../indents";
import { shiftwidth, tabAt, tabstop } from "../options/indent";
import { defineAction, defineInsertAction, defineState } from "../registry";
import { COMMIT_KEY, CHAR_KEY, typedText } from "../keys";
import { beforeGrapheme } from "../targets";
import {
  cellsOf,
  indentOf,
  isBlankLine,
  nextGrapheme,
  previousGrapheme,
  wordStartBefore,
} from "../text";
import { atBufferStart, lineBreakBefore } from "./keys";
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
      const line = ctx.buffer.getLineContent(lineNumber);
      const indent = newLineIndent(ctx, line.slice(0, column - 1));
      const blanks = indentOf(line.slice(column - 1));
      const ref = ctx.edit(
        rangeInLine(lineNumber, column, column + blanks.length),
        LINE_BREAK + indent,
      );
      ctx.placeCursor(index, toEndOf(ref));
      return [
        ...stack,
        { typed: LINE_BREAK, original: blanks },
        ...[...indent].map((typed) => ({ typed, original: "" })),
      ];
    });
  },
});

/** Whether the last thing typed is on the cursor's line. */
function typedOn(stack: readonly Overwritten[]): boolean {
  const last = stack[stack.length - 1];
  return last !== undefined && last.typed !== LINE_BREAK;
}

/** Whether `R` typed on the cursor's line before it, at the start and still. */
interface Typed {
  readonly some: boolean;
  readonly left: boolean;
}

/**
 * Each cursor back over its line while `goes` says so of the text before it
 * (at least one character), and by one line break from a line's start: what
 * `R` typed is put back as it was, and what stood before is only passed.
 */
function back(
  ctx: InsertContext,
  goes: (before: string, start: string, typed: Typed) => boolean,
): void {
  if (atBufferStart(ctx)) return;
  eachStack(ctx, (head, index, stack) => {
    const { lineNumber, column } = head;
    const last = stack[stack.length - 1];
    if (column === 1) {
      const lineBreak = lineBreakBefore(ctx.buffer, lineNumber);
      if (last?.typed !== LINE_BREAK || lineBreak === undefined) {
        ctx.placeCursor(index, beforeGrapheme(ctx.buffer, head));
        return stack;
      }
      // Right after a line break typed here: join the lines again.
      const ref = ctx.edit(lineBreak, last.original);
      ctx.placeCursor(index, toStartOf(ref));
      return stack.slice(0, -1);
    }
    const start = ctx.buffer.getLineContent(lineNumber).slice(0, column - 1);
    const left = [...stack];
    const some = typedOn(left);
    let before = start;
    let after = "";
    do {
      const over = left[left.length - 1];
      if (
        over !== undefined &&
        over.typed !== LINE_BREAK &&
        before.endsWith(over.typed)
      ) {
        left.pop();
        before = before.slice(0, before.length - over.typed.length);
        after = over.original + after;
      } else {
        const at = previousGrapheme(before, before.length);
        after = before.slice(at) + after;
        before = before.slice(0, at);
      }
    } while (
      before !== "" &&
      goes(before, start, { some, left: typedOn(left) })
    );
    if (before + after === start) {
      ctx.placeCursor(index, { lineNumber, column: before.length + 1 });
      return left;
    }
    const ref = ctx.edit(
      rangeInLine(lineNumber, before.length + 1, column),
      after,
    );
    ctx.placeCursor(index, toStartOf(ref));
    return left;
  });
}

export const replaceBackspace = defineInsertAction({
  id: "replaceBackspace",
  keys: ["<BS>", "<C-h>"],
  modes: ["replace"],
  run(ctx) {
    const width = ctx.option(shiftwidth);
    const cells = (text: string) => cellsOf(text, ctx.option(tabstop));
    back(
      ctx,
      (before, start) =>
        isBlankLine(start) && cells(before) > stopBefore(cells(start), width),
    );
  },
});

/** `CTRL-W`: back to the start of the word before, or of what was typed. */
export const replaceWordBefore = defineInsertAction({
  id: "replaceWordBefore",
  keys: ["<C-w>"],
  modes: ["replace"],
  run(ctx) {
    ctx.breakUndo("edit");
    back(
      ctx,
      (before, start, typed) =>
        typed.some === typed.left &&
        before.length > wordStartBefore(start, start.length),
    );
  },
});

/** `CTRL-U`: back to the start of what was typed on the line, or, with none, to its indent's end or its start. */
export const replaceLineBefore = defineInsertAction({
  id: "replaceLineBefore",
  keys: ["<C-u>"],
  modes: ["replace"],
  run(ctx) {
    ctx.breakUndo("edit");
    back(ctx, (before, start, typed) => {
      if (typed.some) return typed.left;
      const indent = indentOf(start).length;
      return before.length > (start.length > indent ? indent : 0);
    });
  },
});
