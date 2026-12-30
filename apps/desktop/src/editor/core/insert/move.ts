/**
 * Insert mode's cursor keys (`docs/editor.md` "Insert mode's cursor keys"), in
 * insert and replace mode alike. A key that moves no cursor fails (Vim beeps)
 * and the insert goes on.
 */

import { afterGrapheme, beforeGrapheme } from "../targets";
import { lineEnd, hasLine } from "../buffer";
import { scrollPages } from "../actions/scroll";
import type { InsertContext, Placement } from "../context";
import { positionAtWantX, wantedX } from "../change";
import { wraps } from "../options/whichwrap";
import { defineInsertAction } from "../registry";
import { type Cursor, type Pos, type WantX, posEquals } from "../types";
import {
  wordBackward,
  wordBackwardBig,
  wordForward,
  wordForwardBig,
} from "../motions/word";
import { normaliseResult } from "../commandTargets";

type Mover = (ctx: InsertContext, cursor: Cursor) => Pos | undefined;

function moveAll(ctx: InsertContext, move: Mover): void {
  const places: Placement[] = [];
  let moved = false;
  for (const cursor of ctx.cursors.cursors) {
    const to = move(ctx, cursor);
    if (to !== undefined && !posEquals(to, cursor.head)) moved = true;
    places.push(to ?? cursor.head);
  }
  if (!moved) {
    ctx.fail();
    return;
  }
  ctx.breakUndo("cursor");
  ctx.placeCursors(places, ctx.cursors.primary);
  ctx.restartInsert();
}

const left: Mover = (ctx, { head }) =>
  head.column > 1 || (wraps(ctx, "[") && head.lineNumber > 1)
    ? beforeGrapheme(ctx.buffer, head)
    : undefined;

const right: Mover = (ctx, { head }) => {
  const inLine = head.column < lineEnd(ctx.buffer, head.lineNumber).column;
  const more = head.lineNumber < ctx.buffer.getLineCount();
  return inLine || (wraps(ctx, "]") && more)
    ? afterGrapheme(ctx.buffer, head)
    : undefined;
};

/** Where it is now: insert mode types, so curswant is where the caret is. */
function xOf(ctx: InsertContext, cursor: Cursor): WantX {
  return cursor.wantX === "eol" ? "eol" : ctx.view.xOf(cursor.head);
}

function vertical(lines: number): Mover {
  return (ctx, cursor) => {
    const to = cursor.head.lineNumber + lines;
    if (!hasLine(ctx.buffer, to)) return undefined;
    return positionAtWantX(ctx.view, to, xOf(ctx, cursor));
  };
}

function word(entry: typeof wordForward, forward: boolean): Mover {
  return (ctx, cursor) => {
    const motionCtx = Object.assign(Object.create(ctx) as InsertContext, {
      operator: undefined,
      forced: undefined,
    });
    const found = entry.run(motionCtx as never, cursor, 1);
    const result = found === undefined ? undefined : normaliseResult(found);
    // Past the last word of the buffer, forward is the line end.
    if (
      forward &&
      (result === undefined || ("partial" in result && result.partial === true))
    ) {
      const last = ctx.buffer.getLineCount();
      return lineEnd(ctx.buffer, last);
    }
    return result?.pos;
  };
}

function page(direction: 1 | -1) {
  return (ctx: InsertContext): void => {
    const row = scrollPages(ctx, direction);
    if (row === false) {
      ctx.fail();
      return;
    }
    const index = ctx.cursors.primary;
    const cursor = ctx.cursors.cursors[index];
    const x = xOf(ctx, cursor);
    const pos =
      row === undefined ? cursor.head : ctx.view.positionAtX(row, wantedX(x));
    ctx.breakUndo("cursor");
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
export const insertEnd = key("insertEnd", ["<End>"], (ctx, c) =>
  lineEnd(ctx.buffer, c.head.lineNumber),
);
export const insertBufferStart = key("insertBufferStart", ["<C-Home>"], () => ({
  lineNumber: 1,
  column: 1,
}));
export const insertBufferEnd = key("insertBufferEnd", ["<C-End>"], (ctx) => {
  const last = ctx.buffer.getLineCount();
  return lineEnd(ctx.buffer, last);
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
