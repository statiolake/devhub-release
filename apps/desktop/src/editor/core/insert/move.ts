/**
 * Insert mode's cursor keys (`:help ins-special-special`), as Vim has them:
 * `<Left>` `<Right>` `<Up>` `<Down>`, `<Home>` `<End>`, `<C-Home>`
 * `<C-End>`, `<S-Left>` `<S-Right>` (a word, as `b` `w`), `<C-Left>`
 * `<C-Right>` (a WORD, as `B` `W`), and `<PageUp>` `<PageDown>` `<S-Up>`
 * `<S-Down>` (a page). `<M-Left>` `<M-Right>` are `<C-Left>` `<C-Right>`,
 * as MacVim maps them: Option+arrow on a Mac.
 *
 * Each moves every cursor, in insert and replace mode alike, and the insert
 * starts again there (Vim's start_arrow): the undo step closes, and `.`
 * repeats only what is typed after it, with no count
 * (`InsertContext.restartInsert`). `<Left>` and `<Right>` leave the line
 * only where `editor.which_wrap` holds `[` and `]`; `<Up>` and `<Down>` keep the
 * cursor's x. A key that moves no cursor fails (Vim beeps) and the insert
 * goes on.
 */

import type { InsertContext, Placement } from "../context";
import { positionAtWantX } from "../change";
import { whichwrap } from "../options/m1";
import { defineInsertAction } from "../registry";
import { nextGrapheme, previousGrapheme } from "../text";
import type { Cursor, Pos } from "../types";
import {
  wordBackward,
  wordBackwardBig,
  wordForward,
  wordForwardBig,
} from "../motions/word";

type Mover = (ctx: InsertContext, cursor: Cursor) => Pos | undefined;

const same = (a: Pos, b: Pos) =>
  a.lineNumber === b.lineNumber && a.column === b.column;

/** Move every cursor by `move`; the insert starts again where they land. */
function moveAll(ctx: InsertContext, move: Mover): void {
  const places: Placement[] = [];
  let moved = false;
  for (const cursor of ctx.cursors.cursors) {
    const to = move(ctx, cursor);
    if (to !== undefined && !same(to, cursor.head)) moved = true;
    places.push(to ?? cursor.head);
  }
  if (!moved) {
    ctx.fail();
    return;
  }
  ctx.breakUndo();
  ctx.placeCursors(places, ctx.cursors.primary);
  ctx.restartInsert();
}

function wraps(ctx: InsertContext, flag: string): boolean {
  return ctx.option(whichwrap).includes(flag);
}

const left: Mover = (ctx, { head }) => {
  if (head.column > 1) {
    const text = ctx.buffer.getLineContent(head.lineNumber);
    return {
      lineNumber: head.lineNumber,
      column: previousGrapheme(text, head.column - 1) + 1,
    };
  }
  if (!wraps(ctx, "[") || head.lineNumber === 1) return undefined;
  const above = head.lineNumber - 1;
  return { lineNumber: above, column: ctx.buffer.getLineMaxColumn(above) };
};

const right: Mover = (ctx, { head }) => {
  const text = ctx.buffer.getLineContent(head.lineNumber);
  if (head.column - 1 < text.length) {
    return {
      lineNumber: head.lineNumber,
      column: nextGrapheme(text, head.column - 1) + 1,
    };
  }
  if (!wraps(ctx, "]") || head.lineNumber === ctx.buffer.getLineCount())
    return undefined;
  return { lineNumber: head.lineNumber + 1, column: 1 };
};

/** The cursor's x: where it is now (insert mode types, so curswant is where the caret is). */
function xOf(ctx: InsertContext, cursor: Cursor): number | "eol" {
  return cursor.wantX === "eol" ? "eol" : ctx.view.xOf(cursor.head);
}

function vertical(lines: number): Mover {
  return (ctx, cursor) => {
    const to = cursor.head.lineNumber + lines;
    if (to < 1 || to > ctx.buffer.getLineCount()) return undefined;
    return positionAtWantX(ctx.view, to, xOf(ctx, cursor));
  };
}

/** A word motion of normal mode's, at one cursor. */
function word(entry: typeof wordForward, forward: boolean): Mover {
  return (ctx, cursor) => {
    const motionCtx = Object.assign(Object.create(ctx) as InsertContext, {
      operator: undefined,
      forced: undefined,
    });
    const found = entry.run(motionCtx as never, cursor, 1);
    const result =
      found === undefined ? undefined : "pos" in found ? found : { pos: found };
    // Past the last word of the buffer, forward is the line end.
    if (
      forward &&
      (result === undefined || ("partial" in result && result.partial === true))
    ) {
      const last = ctx.buffer.getLineCount();
      return { lineNumber: last, column: ctx.buffer.getLineMaxColumn(last) };
    }
    return result?.pos;
  };
}

function page(direction: 1 | -1) {
  return (ctx: InsertContext): void => {
    const { first, last } = ctx.view.visibleViewLines();
    const rows = ctx.view.windowRows();
    const total = ctx.view.viewLineCount();
    const step = Math.max(rows - 2, 1);
    if (direction > 0 ? first >= total : first <= 1) {
      ctx.fail();
      return;
    }
    const top =
      direction > 0 ? Math.min(first + step, total) : Math.max(first - step, 1);
    ctx.view.scrollByViewLines(top - first);
    const index = ctx.cursors.primary;
    const cursor = ctx.cursors.cursors[index];
    const row = ctx.view.modelToView(cursor.head).viewLine;
    const bottom = top + (last - first);
    const target = Math.min(Math.max(row, top), bottom);
    const x = xOf(ctx, cursor);
    const pos =
      target === row
        ? cursor.head
        : ctx.view.positionAtX(
            target,
            x === "eol" ? Number.POSITIVE_INFINITY : x,
          );
    ctx.breakUndo();
    ctx.placeCursor(index, pos);
    ctx.restartInsert();
  };
}

function key(id: string, keys: readonly string[], move: Mover) {
  return defineInsertAction({
    id,
    keys,
    run(ctx) {
      moveAll(ctx, move);
    },
  });
}

export const insertLeft = key("insertLeft", ["<Left>"], left);
export const insertRight = key("insertRight", ["<Right>"], right);
export const insertUp = key("insertUp", ["<Up>"], vertical(-1));
export const insertDown = key("insertDown", ["<Down>"], vertical(1));
export const insertHome = key("insertHome", ["<Home>"], (_ctx, c) => ({
  lineNumber: c.head.lineNumber,
  column: 1,
}));
export const insertEnd = key("insertEnd", ["<End>"], (ctx, c) => ({
  lineNumber: c.head.lineNumber,
  column: ctx.buffer.getLineMaxColumn(c.head.lineNumber),
}));
export const insertBufferStart = key("insertBufferStart", ["<C-Home>"], () => ({
  lineNumber: 1,
  column: 1,
}));
export const insertBufferEnd = key("insertBufferEnd", ["<C-End>"], (ctx) => {
  const last = ctx.buffer.getLineCount();
  return { lineNumber: last, column: ctx.buffer.getLineMaxColumn(last) };
});
export const insertWordBack = key(
  "insertWordBack",
  ["<S-Left>"],
  word(wordBackward, false),
);
export const insertWordForward = key(
  "insertWordForward",
  ["<S-Right>"],
  word(wordForward, true),
);
export const insertBigWordBack = key(
  "insertBigWordBack",
  ["<C-Left>", "<M-Left>"],
  word(wordBackwardBig, false),
);
export const insertBigWordForward = key(
  "insertBigWordForward",
  ["<C-Right>", "<M-Right>"],
  word(wordForwardBig, true),
);
export const insertPageDown = defineInsertAction({
  id: "insertPageDown",
  keys: ["<PageDown>", "<S-Down>"],
  run: page(1),
});
export const insertPageUp = defineInsertAction({
  id: "insertPageUp",
  keys: ["<PageUp>", "<S-Up>"],
  run: page(-1),
});
