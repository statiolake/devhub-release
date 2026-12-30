/**
 * Scrolling (`:help scroll.txt`), all through the view: rows are view lines
 * (wrapping and folding count), as `View` has them.
 *
 * `CTRL-D` and `CTRL-U` move every cursor by the amount; the other keys move
 * only the primary, when the scroll would leave it outside the window
 * (`cursorRows`). A count before `zt` `zz` `zb` `z<CR>` `z.` `z-` is a line
 * number: the cursors collapse to that line of the primary, as `G` does.
 *
 * `CTRL-E` and `CTRL-Y` scroll as far as there are rows, and never fail.
 * `CTRL-F` and `CTRL-B` scroll a window less two rows, and fail when the last
 * row is already at the top (the first row already at the top).
 */

import { clamp } from "../../../model/clamp";
import { halfPage } from "../../../model/halfPage";
import { lineEnd, lineWithin } from "../buffer";
import { clampPos, movedTo } from "../cursors";
import type {
  ChangeContext,
  CommandContext,
  LineX,
  Placement,
} from "../context";
import { positionAtWantX, wantedX } from "../change";
import { defineAction, defineState } from "../registry";
import { startOfLine } from "../options/startofline";
import { scrolloff } from "../options/window";
import { primaryOf, isVisual, type Cursor, type Pos } from "../types";
import { cursorRows, rowOf, type ScrollPlace, type ViewLines } from "../view";
import { firstNonBlankOf } from "../targets";

/** `CTRL-D` / `CTRL-U`'s amount: the last count given, 0 for half a window. */
export const scrollAmount = defineState<number>({
  id: "scroll.amount",
  scope: "engine",
  init: () => 0,
});

function window(ctx: CommandContext): ViewLines & { readonly total: number } {
  return { ...ctx.view.visibleViewLines(), total: ctx.view.viewLineCount() };
}

/** Where `cursor` goes on view line `viewLine`; the anchor stays in visual mode. */
function onRow(
  ctx: ChangeContext,
  cursor: Cursor,
  viewLine: number,
): Placement {
  const x = startOfLine(ctx, cursor);
  let pos: Pos;
  if (x === "nonBlank") {
    const { lineNumber } = ctx.view.viewToModel({ viewLine, column: 1 });
    pos = firstNonBlankOf(ctx.buffer, lineNumber);
  } else {
    pos = ctx.view.positionAtX(viewLine, wantedX(x));
  }
  if (!isVisual(ctx.mode)) pos = clampPos(ctx.buffer, pos, "normal");
  return {
    ...movedTo(cursor, pos, ctx.mode),
    ...(x === "nonBlank" ? {} : { wantX: x }),
  };
}

/**
 * Scroll `top` to the window's first row (within the file). The row the
 * primary cursor goes to so that it stays in the window, or `undefined` when
 * it stays where it is.
 */
export function scrollTo(ctx: CommandContext, top: number): number | undefined {
  const { first, total } = window(ctx);
  const to = clamp(top, 1, total);
  ctx.view.scrollByViewLines(to - first);
  const last = Math.min(to + ctx.view.windowRows() - 1, total);
  const keep = cursorRows({ first: to, last }, total, ctx.option(scrolloff));
  const row = rowOf(ctx.view, primaryOf(ctx.cursors));
  const kept = clamp(row, keep.from, keep.to);
  return kept === row ? undefined : kept;
}

/**
 * Scroll `pages` pages, as `scrollTo` does; `false` where the window is at the
 * file's end or start already.
 */
export function scrollPages(
  ctx: CommandContext,
  pages: number,
): number | undefined | false {
  const { first, total } = window(ctx);
  if (pages > 0 ? first >= total : first <= 1) return false;
  const step = Math.max(ctx.view.windowRows() - 2, 1);
  return scrollTo(ctx, first + pages * step);
}

function movePrimary(ctx: ChangeContext, row: number | undefined): void {
  if (row === undefined) return;
  const index = ctx.cursors.primary;
  ctx.placeCursor(index, onRow(ctx, ctx.cursors.cursors[index], row));
}

function page(ctx: ChangeContext, pages: number): void {
  const row = scrollPages(ctx, pages);
  if (row === false) ctx.fail();
  else movePrimary(ctx, row);
}

export const scrollDown = defineAction({
  id: "scrollDown",
  title: "1 行下へスクロール",
  english: "Scroll Line Down",
  keys: ["<C-e>"],
  modes: ["normal", "visual"],
  run(ctx, count) {
    movePrimary(ctx, scrollTo(ctx, window(ctx).first + count));
  },
});

export const scrollUp = defineAction({
  id: "scrollUp",
  title: "1 行上へスクロール",
  english: "Scroll Line Up",
  keys: ["<C-y>"],
  modes: ["normal", "visual"],
  run(ctx, count) {
    movePrimary(ctx, scrollTo(ctx, window(ctx).first - count));
  },
});

/** A count sets it for the next ones too. */
function scrolledBy(ctx: ChangeContext): number {
  if (ctx.count !== undefined) ctx.set(scrollAmount, ctx.count);
  const set = ctx.get(scrollAmount);
  return set > 0 ? set : halfPage(ctx.view.windowRows());
}

function moveAll(ctx: ChangeContext, rows: number, total: number): void {
  ctx.cursors.cursors.forEach((cursor, index) => {
    const to = clamp(rowOf(ctx.view, cursor) + rows, 1, total);
    ctx.placeCursor(index, onRow(ctx, cursor, to));
  });
}

export const scrollHalfDown = defineAction({
  id: "scrollHalfDown",
  title: "半画面下へスクロール",
  english: "Scroll Half Page Down",
  keys: ["<C-d>"],
  modes: ["normal", "visual"],
  run(ctx) {
    const { last, total } = window(ctx);
    const primary = primaryOf(ctx.cursors);
    if (rowOf(ctx.view, primary) >= total) {
      ctx.fail();
      return;
    }
    const amount = scrolledBy(ctx);
    const by = Math.min(amount, total - last);
    if (by > 0) ctx.view.scrollByViewLines(by);
    moveAll(ctx, amount, total);
  },
});

export const scrollHalfUp = defineAction({
  id: "scrollHalfUp",
  title: "半画面上へスクロール",
  english: "Scroll Half Page Up",
  keys: ["<C-u>"],
  modes: ["normal", "visual"],
  run(ctx) {
    const { first, total } = window(ctx);
    const primary = primaryOf(ctx.cursors);
    if (rowOf(ctx.view, primary) <= 1) {
      ctx.fail();
      return;
    }
    const amount = scrolledBy(ctx);
    const by = Math.min(amount, first - 1);
    if (by > 0) ctx.view.scrollByViewLines(-by);
    moveAll(ctx, -amount, total);
  },
});

export const scrollPageDown = defineAction({
  id: "scrollPageDown",
  title: "1 画面下へスクロール",
  english: "Scroll Page Down",
  keys: ["<C-f>", "<PageDown>", "<S-Down>"],
  modes: ["normal", "visual"],
  run: (ctx, count) => page(ctx, count),
});

export const scrollPageUp = defineAction({
  id: "scrollPageUp",
  title: "1 画面上へスクロール",
  english: "Scroll Page Up",
  keys: ["<C-b>", "<PageUp>", "<S-Up>"],
  modes: ["normal", "visual"],
  run: (ctx, count) => page(ctx, -count),
});

// ---- zt zz zb ------------------------------------------------------------------

/**
 * Put the primary's line (or line `count`) at `at` in the window.
 * `firstNonBlank`: `z<CR>`, `z.`, `z-`.
 */
function scrollLine(
  ctx: ChangeContext,
  at: ScrollPlace,
  firstNonBlank: boolean,
): void {
  const index = ctx.cursors.primary;
  const primary = ctx.cursors.cursors[index];
  let line = primary.head.lineNumber;
  if (ctx.count !== undefined) {
    line = lineWithin(ctx.buffer, ctx.count);
    const x = firstNonBlank ? "nonBlank" : primary.wantX;
    ctx.placeCursors([placeOnLine(ctx, primary, line, x)], 0);
  } else if (firstNonBlank) {
    ctx.cursors.cursors.forEach((cursor, i) => {
      ctx.placeCursor(
        i,
        placeOnLine(ctx, cursor, cursor.head.lineNumber, "nonBlank"),
      );
    });
  }
  const rowAtStart = ctx.view.modelToView({ lineNumber: line, column: 1 });
  const rowAtEnd = ctx.view.modelToView(lineEnd(ctx.buffer, line));
  const viewLine =
    at === "top"
      ? rowAtStart.viewLine
      : at === "bottom"
        ? rowAtEnd.viewLine
        : ctx.count === undefined
          ? rowOf(ctx.view, primary)
          : rowAtStart.viewLine;
  ctx.view.scrollToViewLine(viewLine, at);
}

function placeOnLine(
  ctx: ChangeContext,
  cursor: Cursor,
  lineNumber: number,
  x: LineX,
): Placement {
  if (x !== "nonBlank") {
    if (!isVisual(ctx.mode)) return { lineNumber, x };
    const head = positionAtWantX(ctx.view, lineNumber, x);
    return { head, anchor: cursor.anchor, wantX: x };
  }
  const head = firstNonBlankOf(ctx.buffer, lineNumber);
  return movedTo(cursor, head, ctx.mode);
}

export const scrollTop = defineAction({
  id: "scrollTop",
  title: "カーソル行を画面の上端に",
  english: "Scroll Cursor Line to Top",
  keys: ["zt"],
  modes: ["normal", "visual"],
  run: (ctx) => scrollLine(ctx, "top", false),
});

export const scrollCenter = defineAction({
  id: "scrollCenter",
  title: "カーソル行を画面の中央に",
  english: "Scroll Cursor Line to Center",
  keys: ["zz"],
  modes: ["normal", "visual"],
  run: (ctx) => scrollLine(ctx, "center", false),
});

export const scrollBottom = defineAction({
  id: "scrollBottom",
  title: "カーソル行を画面の下端に",
  english: "Scroll Cursor Line to Bottom",
  keys: ["zb"],
  modes: ["normal", "visual"],
  run: (ctx) => scrollLine(ctx, "bottom", false),
});

export const scrollTopFirstNonBlank = defineAction({
  id: "scrollTopFirstNonBlank",
  title: "カーソル行を画面の上端にして行頭へ",
  english: "Scroll to Top and Go to First Non-Blank",
  keys: ["z<CR>"],
  modes: ["normal", "visual"],
  run: (ctx) => scrollLine(ctx, "top", true),
});

export const scrollCenterFirstNonBlank = defineAction({
  id: "scrollCenterFirstNonBlank",
  title: "カーソル行を画面の中央にして行頭へ",
  english: "Scroll to Center and Go to First Non-Blank",
  keys: ["z."],
  modes: ["normal", "visual"],
  run: (ctx) => scrollLine(ctx, "center", true),
});

export const scrollBottomFirstNonBlank = defineAction({
  id: "scrollBottomFirstNonBlank",
  title: "カーソル行を画面の下端にして行頭へ",
  english: "Scroll to Bottom and Go to First Non-Blank",
  keys: ["z-"],
  modes: ["normal", "visual"],
  run: (ctx) => scrollLine(ctx, "bottom", true),
});
