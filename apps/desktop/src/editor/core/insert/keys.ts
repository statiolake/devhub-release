/**
 * Insert mode's CTRL keys (`:help ins-special-keys`), at every cursor:
 * `CTRL-W` `CTRL-U` (the undo step is closed before them, as Neovim does),
 * `CTRL-H`, `CTRL-R {reg}`, `CTRL-O`, `CTRL-T` `CTRL-D`, `CTRL-E` `CTRL-Y`
 * and `CTRL-A`.
 *
 * - `CTRL-W` deletes the word before the cursor (blanks first); at column 1
 *   it joins the line with the one above. It does not stop at where the
 *   insert began.
 * - `CTRL-U` deletes what the insert typed on the cursor's line, or, with
 *   none, the line before the cursor except its indent (all of it from inside
 *   the indent), or the line break at column 1.
 * - `CTRL-R {reg}` puts the register's text in literally (as `CTRL-R CTRL-R`:
 *   no auto-indent), one value per cursor as a put spreads them.
 * - `CTRL-T` / `CTRL-D` move the line's indent to the next / previous
 *   multiple of 'shiftwidth', the cursor staying on its text. (`0 CTRL-D`
 *   and `^ CTRL-D` are not done.)
 * - `CTRL-E` / `CTRL-Y` copy the character below / above, at the cursor's
 *   screen column. They fail, with nothing changed, when a cursor has none.
 *   While the completion menu is visible (`InsertContext.menu`) they cancel
 *   it / accept its item instead (`:help popupmenu-keys`), logged as the
 *   text the item typed (`insert/completion.ts`).
 * - `CTRL-A` types what the last insert typed; it fails before any.
 *
 * Where a key can do nothing at any cursor (`CTRL-W` at the very start of
 * the buffer) it fails, as Vim beeps.
 */

import type { InsertContext, Pos, Range } from "../context";
import { mapPos } from "../cursors";
import { acceptedLog } from "./completion";
import { expandtab, shiftwidth, tabstop } from "../options/indent";
import { defineHook, defineInsertAction, defineState } from "../registry";
import { valueText } from "../registers";
import {
  charClassAt,
  colOfVcol,
  nextGrapheme,
  previousGrapheme,
  vcolOf,
} from "../text";
import { comparePos } from "../types";

const empty = (at: Pos): Range => ({
  startLineNumber: at.lineNumber,
  startColumn: at.column,
  endLineNumber: at.lineNumber,
  endColumn: at.column,
});

const between = (start: Pos, end: Pos): Range => ({
  startLineNumber: start.lineNumber,
  startColumn: start.column,
  endLineNumber: end.lineNumber,
  endColumn: end.column,
});

// ---- where this insert's typing began ----------------------------------------------

/**
 * Where the text this insert typed begins, one per cursor (`CTRL-U` deletes
 * back to it): found from the first change made in insert mode, moved by
 * every change after, and forgotten when insert mode ends.
 */
export const enteredFrom = defineState<readonly Pos[] | undefined>({
  id: "insert.enteredFrom",
  scope: "buffer",
  init: () => undefined,
});

export const enteredFromChange = defineHook({
  id: "insert.enteredFromChange",
  on: "bufferChange",
  run(ctx, event) {
    if (ctx.mode !== "insert" && ctx.mode !== "replace") return;
    const edits = event.changes.map((c) => ({ range: c.range, text: c.text }));
    const known =
      ctx.get(enteredFrom) ??
      edits.map((e) => ({
        lineNumber: e.range.startLineNumber,
        column: e.range.startColumn,
      }));
    ctx.set(
      enteredFrom,
      known.map((p) => mapPos(p, edits, "left").pos),
    );
  },
});

export const enteredFromMode = defineHook({
  id: "insert.enteredFromMode",
  on: "mode",
  run(ctx, event) {
    if (event.to !== "insert" && event.to !== "replace") {
      ctx.set(enteredFrom, undefined);
    }
  },
});

// ---- CTRL-W CTRL-U ---------------------------------------------------------------------

/**
 * Delete `ranges[i]` for each cursor, the ranges cut so none reaches back
 * past the cursor before it (cursors in one word). Fails when none is
 * non-empty.
 */
function deleteBefore(
  ctx: InsertContext,
  rangeFor: (head: Pos, index: number) => Range | undefined,
): void {
  const { cursors } = ctx.cursors;
  const order = cursors
    .map((c, i) => ({ head: c.head, i }))
    .sort((a, b) => comparePos(a.head, b.head));
  let previous: Pos | undefined;
  let any = false;
  ctx.breakUndo();
  for (const { head, i } of order) {
    const range = rangeFor(head, i);
    if (range) {
      let start = {
        lineNumber: range.startLineNumber,
        column: range.startColumn,
      };
      if (previous && comparePos(start, previous) < 0) start = previous;
      if (comparePos(start, head) < 0) {
        ctx.edit(between(start, head), "");
        any = true;
      }
    }
    previous = head;
  }
  if (!any) ctx.fail();
}

/** The end of the line above `lineNumber`, for joining; undefined on line 1. */
function lineBreakBefore(
  ctx: InsertContext,
  lineNumber: number,
): Range | undefined {
  if (lineNumber === 1) return undefined;
  return between(
    {
      lineNumber: lineNumber - 1,
      column: ctx.buffer.getLineMaxColumn(lineNumber - 1),
    },
    { lineNumber, column: 1 },
  );
}

export const deleteWordBefore = defineInsertAction({
  id: "deleteWordBefore",
  keys: ["<C-w>"],
  run(ctx) {
    deleteBefore(ctx, (head) => {
      if (head.column === 1) return lineBreakBefore(ctx, head.lineNumber);
      const text = ctx.buffer.getLineContent(head.lineNumber);
      let i = head.column - 1;
      const classBefore = (at: number) =>
        charClassAt(text, previousGrapheme(text, at), false);
      while (i > 0 && classBefore(i) === 0) i = previousGrapheme(text, i);
      if (i > 0) {
        const cls = classBefore(i);
        while (i > 0 && classBefore(i) === cls) i = previousGrapheme(text, i);
      }
      return between({ lineNumber: head.lineNumber, column: i + 1 }, head);
    });
  },
});

export const deleteLineBefore = defineInsertAction({
  id: "deleteLineBefore",
  keys: ["<C-u>"],
  run(ctx) {
    const entered = ctx.get(enteredFrom) ?? [];
    deleteBefore(ctx, (head) => {
      if (head.column === 1) return lineBreakBefore(ctx, head.lineNumber);
      // What was typed on this line, when the cursor is past some of it.
      const typed = entered
        .filter(
          (p) => p.lineNumber === head.lineNumber && p.column < head.column,
        )
        .sort((a, b) => b.column - a.column)[0];
      if (typed) return between(typed, head);
      const text = ctx.buffer.getLineContent(head.lineNumber);
      const indent = /^[ \t]*/u.exec(text)?.[0].length ?? 0;
      const column = head.column - 1 > indent ? indent + 1 : 1;
      return between({ lineNumber: head.lineNumber, column }, head);
    });
  },
});

export const deleteLeftH = defineInsertAction({
  id: "deleteLeftH",
  keys: ["<C-h>"],
  modes: ["insert"],
  run(ctx) {
    ctx.insert.deleteLeft();
  },
});

// ---- CTRL-R CTRL-O CTRL-A ----------------------------------------------------------------

export const insertRegister = defineInsertAction({
  id: "insertRegister",
  keys: ["<C-r>"],
  chars: 1,
  run(ctx) {
    const name = ctx.chars[0];
    if (!ctx.registers.isValid(name)) {
      ctx.fail();
      return;
    }
    const value = ctx.registers.get(name);
    if (!value) return;
    const each = ctx.registers.forPut(value, ctx.cursors.cursors.length);
    ctx.cursors.cursors.forEach((c, i) => {
      const text = valueText(each[i]);
      if (text === "") return;
      const edit = ctx.edit(empty(c.head), text);
      ctx.placeCursor(i, (after) => {
        const end = after.rangeOf(edit);
        return { lineNumber: end.endLineNumber, column: end.endColumn };
      });
    });
  },
});

export const oneNormalCommand = defineInsertAction({
  id: "oneNormalCommand",
  keys: ["<C-o>"],
  run(ctx) {
    ctx.oneNormalCommand();
  },
});

export const insertLastInserted = defineInsertAction({
  id: "insertLastInserted",
  keys: ["<C-a>"],
  run(ctx) {
    const text = ctx.lastInserted;
    if (text === undefined) {
      ctx.fail();
      return;
    }
    text.split("\n").forEach((part, i) => {
      if (i > 0) ctx.insert.newline();
      if (part !== "") ctx.insert.type(part);
    });
  },
});

// ---- CTRL-T CTRL-D ------------------------------------------------------------------------

/** The indent text of screen width `width`. */
function indentOfWidth(width: number, size: number, spaces: boolean): string {
  return spaces
    ? " ".repeat(width)
    : "\t".repeat(Math.floor(width / size)) + " ".repeat(width % size);
}

function shiftIndent(ctx: InsertContext, direction: 1 | -1): void {
  const sw = ctx.option(shiftwidth);
  const ts = ctx.option(tabstop);
  const spaces = ctx.option(expandtab);
  const done = new Map<number, { oldLength: number; newLength: number }>();
  ctx.cursors.cursors.forEach((c) => {
    const lineNumber = c.head.lineNumber;
    if (done.has(lineNumber)) return;
    const text = ctx.buffer.getLineContent(lineNumber);
    const old = /^[ \t]*/u.exec(text)?.[0] ?? "";
    const width = vcolOf(old, old.length, ts);
    const next =
      direction > 0
        ? (Math.floor(width / sw) + 1) * sw
        : width % sw === 0
          ? Math.max(0, width - sw)
          : Math.floor(width / sw) * sw;
    const indent = indentOfWidth(next, ts, spaces);
    done.set(lineNumber, { oldLength: old.length, newLength: indent.length });
    if (indent !== old) {
      ctx.edit(
        between(
          { lineNumber, column: 1 },
          { lineNumber, column: old.length + 1 },
        ),
        indent,
      );
    }
  });
  ctx.cursors.cursors.forEach((c, i) => {
    const line = done.get(c.head.lineNumber);
    if (!line || line.oldLength === line.newLength) return;
    const index = c.head.column - 1;
    const column =
      index >= line.oldLength
        ? c.head.column + line.newLength - line.oldLength
        : line.newLength + 1;
    ctx.placeCursor(i, () => ({ lineNumber: c.head.lineNumber, column }));
  });
}

export const indentMore = defineInsertAction({
  id: "indentMore",
  keys: ["<C-t>"],
  run: (ctx) => shiftIndent(ctx, 1),
});

export const indentLess = defineInsertAction({
  id: "indentLess",
  keys: ["<C-d>"],
  run: (ctx) => shiftIndent(ctx, -1),
});

// ---- CTRL-E CTRL-Y ---------------------------------------------------------------------------

function copyChar(ctx: InsertContext, step: 1 | -1): void {
  const ts = ctx.option(tabstop);
  const copies: { head: Pos; text: string }[] = [];
  for (const { head } of ctx.cursors.cursors) {
    const other = head.lineNumber + step;
    if (other < 1 || other > ctx.buffer.getLineCount()) {
      ctx.fail();
      return;
    }
    const mine = ctx.buffer.getLineContent(head.lineNumber);
    const there = ctx.buffer.getLineContent(other);
    const { col, past } = colOfVcol(
      there,
      vcolOf(mine, head.column - 1, ts),
      ts,
    );
    if (past > 0 || col >= there.length) {
      ctx.fail();
      return;
    }
    copies.push({ head, text: there.slice(col, nextGrapheme(there, col)) });
  }
  for (const { head, text } of copies) ctx.edit(empty(head), text);
}

export const copyFromBelow = defineInsertAction({
  id: "copyFromBelow",
  keys: ["<C-e>"],
  run(ctx) {
    if (!ctx.menu.visible()) {
      copyChar(ctx, 1);
      return;
    }
    ctx.menu.cancel();
    ctx.logAs([]);
  },
});

export const copyFromAbove = defineInsertAction({
  id: "copyFromAbove",
  keys: ["<C-y>"],
  run(ctx) {
    if (!ctx.menu.visible()) {
      copyChar(ctx, -1);
      return;
    }
    const item = ctx.menu.accept();
    // `.` types what it typed (`insert/completion.ts`).
    ctx.logAs(item ? acceptedLog(item) : []);
    if (!item) ctx.fail();
  },
});
