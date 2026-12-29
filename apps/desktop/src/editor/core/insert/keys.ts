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
 * - In replace mode `CTRL-H`, `CTRL-W` and `CTRL-U` put back what was
 *   overwritten (`insert/replace.ts`).
 * - `CTRL-R {reg}` puts the register's text in literally (as `CTRL-R CTRL-R`:
 *   no auto-indent), one value per cursor as a put spreads them.
 * - `CTRL-T` / `CTRL-D` move the line's indent to the next / previous
 *   multiple of `editor.indent_width`, the cursor staying on its text. (`0 CTRL-D`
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

import { lineEnd, type Lines } from "../buffer";
import { eachText, putAtCursors } from "../putText";
import type { InsertContext, Key, Pos, Range } from "../context";
import { mapPos } from "../cursors";
import { acceptSelected } from "./completion";
import { shiftwidth, tabstop } from "../options/indent";
import { defineHook, defineInsertAction, defineState } from "../registry";
import {
  colOfVcol,
  graphemeAt,
  cellsOf,
  vcolOf,
  indentOf,
  wordStartBefore,
} from "../text";
import { isTyping, comparePos, range, rangeStart } from "../types";
import { setIndent, stopBefore } from "../indents";

const empty = (at: Pos): Range => range(at, at);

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
    if (!isTyping(ctx.mode)) return;
    const edits = event.changes.map((c) => ({ range: c.range, text: c.text }));
    const known = ctx.get(enteredFrom) ?? edits.map((e) => rangeStart(e.range));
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
    if (!isTyping(event.to)) {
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
  if (atBufferStart(ctx)) {
    ctx.fail();
    return;
  }
  let previous: Pos | undefined;
  let any = false;
  ctx.breakUndo("edit");
  for (const { head, i } of order) {
    const taken = rangeFor(head, i);
    if (taken) {
      let start = rangeStart(taken);
      if (previous && comparePos(start, previous) < 0) start = previous;
      if (comparePos(start, head) < 0) {
        ctx.edit(range(start, head), "");
        any = true;
      }
    }
    previous = head;
  }
  if (!any) ctx.fail();
}

/** The line break above `lineNumber`, whose removal joins the two; undefined on line 1. */
export function lineBreakBefore(
  buffer: Lines,
  lineNumber: number,
): Range | undefined {
  if (lineNumber === 1) return undefined;
  return range(lineEnd(buffer, lineNumber - 1), {
    lineNumber,
    column: 1,
  });
}

/**
 * Whether every cursor is at the buffer's start: a key that goes back does
 * nothing there, and is not among what `.` and a count type again
 * (`3i<BS>x` types `xxx`), as in Vim.
 */
export function atBufferStart(ctx: InsertContext): boolean {
  const all = ctx.cursors.cursors.every(
    ({ head }) => head.lineNumber === 1 && head.column === 1,
  );
  if (all) ctx.logAs([]);
  return all;
}

export const deleteWordBefore = defineInsertAction({
  id: "deleteWordBefore",
  keys: ["<C-w>"],
  modes: ["insert"],
  run(ctx) {
    deleteBefore(ctx, (head) => {
      if (head.column === 1)
        return lineBreakBefore(ctx.buffer, head.lineNumber);
      const text = ctx.buffer.getLineContent(head.lineNumber);
      const column = wordStartBefore(text, head.column - 1) + 1;
      return range({ lineNumber: head.lineNumber, column }, head);
    });
  },
});

export const deleteLineBefore = defineInsertAction({
  id: "deleteLineBefore",
  keys: ["<C-u>"],
  modes: ["insert"],
  run(ctx) {
    const entered = ctx.get(enteredFrom) ?? [];
    deleteBefore(ctx, (head) => {
      if (head.column === 1)
        return lineBreakBefore(ctx.buffer, head.lineNumber);
      // What was typed on this line, when the cursor is past some of it.
      const typed = entered
        .filter(
          (p) => p.lineNumber === head.lineNumber && p.column < head.column,
        )
        .sort((a, b) => b.column - a.column)[0];
      if (typed) return range(typed, head);
      const text = ctx.buffer.getLineContent(head.lineNumber);
      const indent = indentOf(text).length;
      const column = head.column - 1 > indent ? indent + 1 : 1;
      return range({ lineNumber: head.lineNumber, column }, head);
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
    const textOf = eachText(ctx, value);
    // `<C-r>` is logged before it: the register's name is the key that types.
    ctx.logAs([{ key: name, typed: textOf(ctx.cursors.primary) }]);
    putAtCursors(ctx, textOf);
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
    ctx.logAs([{ key: "<C-a>", typed: text }]);
    text.split("\n").forEach((part, i) => {
      if (i > 0) ctx.insert.newline();
      if (part !== "") ctx.insert.type(part);
    });
  },
});

// ---- CTRL-T CTRL-D ------------------------------------------------------------------------

/** The indent of each cursor's line one 'shiftwidth' further in or out, to a multiple of it. */
function shiftIndent(ctx: InsertContext, direction: 1 | -1): void {
  const sw = ctx.option(shiftwidth);
  const done = new Map<number, { oldLength: number; newLength: number }>();
  ctx.cursors.cursors.forEach((c) => {
    const lineNumber = c.head.lineNumber;
    if (done.has(lineNumber)) return;
    const text = ctx.buffer.getLineContent(lineNumber);
    const old = indentOf(text);
    const width = cellsOf(old, ctx.option(tabstop));
    const next =
      direction > 0 ? (Math.floor(width / sw) + 1) * sw : stopBefore(width, sw);
    const { length: newLength } = setIndent(ctx, lineNumber, next);
    done.set(lineNumber, { oldLength: old.length, newLength });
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

function copyChar(ctx: InsertContext, key: Key, step: 1 | -1): void {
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
    copies.push({ head, text: graphemeAt(there, col) });
  }
  ctx.logAs([{ key, typed: copies[ctx.cursors.primary].text }]);
  for (const { head, text } of copies) ctx.edit(empty(head), text);
}

export const copyFromBelow = defineInsertAction({
  id: "copyFromBelow",
  keys: ["<C-e>"],
  run(ctx) {
    if (!ctx.menu.visible()) {
      copyChar(ctx, "<C-e>", 1);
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
      copyChar(ctx, "<C-y>", -1);
      return;
    }
    // `.` types what it typed (`insert/completion.ts`).
    if (!acceptSelected(ctx)) ctx.fail();
  },
});
