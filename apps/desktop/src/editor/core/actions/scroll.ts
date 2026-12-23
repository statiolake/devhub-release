/**
 * Scrolling (`:help scroll.txt`), all through the view: `CTRL-E`, `CTRL-Y`,
 * `CTRL-D`, `CTRL-U`, `CTRL-F` (`<PageDown>`), `CTRL-B` (`<PageUp>`) and
 * `zt zz zb z<CR> z. z-`. Rows are view lines (wrapping and folding count),
 * as `View` has them.
 *
 * The window scrolls with the primary cursor; the primary is kept inside the
 * window, `editor.scroll_off` rows from its edges (`cursorRows`). `CTRL-D` and `CTRL-U` move every cursor by the amount (curswant
 * kept, or the first non-blank with `editor.start_of_line`); the other keys move only
 * the primary, when the scroll would leave it outside. A count before `zt`
 * `zz` `zb` `z<CR>` `z.` `z-` is a line number: the cursors collapse to that
 * line of the primary, as `G` does.
 *
 * `CTRL-D` and `CTRL-U` scroll half a window, or the last count given
 * (Vim's 'scroll'); they fail on the last or first line. `CTRL-E` and
 * `CTRL-Y` scroll `count` rows, as far as there are, and never fail.
 * `CTRL-F` and `CTRL-B` scroll a window less two rows, `count` times, and
 * fail when the last row is already at the top (the first row already at the
 * top). Half a window is half `View.windowRows`, the window's height also
 * with the end of the file on screen (Vim's 'scroll'); a page is
 * `View.windowRows` too.
 */

import type { ChangeContext, CommandContext, Placement } from "../context";
import { positionAtWantX, wantedX } from "../change";
import { defineAction, defineState } from "../registry";
import { startofline } from "../options/startofline";
import { scrolloff } from "../options/window";
import { lastGraphemeStart } from "../text";
import { isVisual, type Cursor, type Pos } from "../types";
import { cursorRows, rowOf } from "../view";
import { firstNonBlankOf } from "../targets";

/** `CTRL-D` / `CTRL-U`'s amount: the last count given, 0 for half a window. */
export const scrollAmount = defineState<number>({
  id: "scroll.amount",
  scope: "engine",
  init: () => 0,
});

function window(ctx: CommandContext): {
  first: number;
  last: number;
  total: number;
} {
  return { ...ctx.view.visibleViewLines(), total: ctx.view.viewLineCount() };
}

/** Where `cursor` goes on view line `viewLine`: curswant kept, or the first non-blank; the anchor stays in visual mode. */
function onRow(
  ctx: ChangeContext,
  cursor: Cursor,
  viewLine: number,
): Placement {
  let pos: Pos;
  if (ctx.option(startofline)) {
    const { lineNumber } = ctx.view.viewToModel({ viewLine, column: 1 });
    pos = firstNonBlankOf(ctx.buffer, lineNumber);
  } else {
    pos = ctx.view.positionAtX(viewLine, wantedX(cursor.wantX));
  }
  const visual = isVisual(ctx.mode);
  if (!visual) {
    const text = ctx.buffer.getLineContent(pos.lineNumber);
    pos = {
      lineNumber: pos.lineNumber,
      column: Math.min(pos.column, lastGraphemeStart(text) + 1),
    };
  }
  return {
    head: pos,
    anchor: visual ? cursor.anchor : pos,
    wantX: cursor.wantX,
  };
}

/**
 * Scroll `top` to the window's first row (within the file). The row the
 * primary cursor goes to so that it stays in the window, or `undefined` when
 * it stays where it is.
 */
export function scrollTo(ctx: CommandContext, top: number): number | undefined {
  const { first, total } = window(ctx);
  const to = Math.min(Math.max(top, 1), total);
  ctx.view.scrollByViewLines(to - first);
  const last = Math.min(to + ctx.view.windowRows() - 1, total);
  const keep = cursorRows({ first: to, last }, total, ctx.option(scrolloff));
  const row = rowOf(ctx.view, ctx.cursors.cursors[ctx.cursors.primary]);
  const kept = Math.min(Math.max(row, keep.from), keep.to);
  return kept === row ? undefined : kept;
}

/**
 * Scroll `pages` pages (negative: up), as `scrollTo` does; `false` where the
 * window is at the file's end or start already.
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

/** The primary cursor to `row`, where a scroll says it goes. */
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

/** The amount `CTRL-D` and `CTRL-U` move: a count sets it for the next ones too. */
function halfPage(ctx: ChangeContext): number {
  if (ctx.count !== undefined) ctx.set(scrollAmount, ctx.count);
  const set = ctx.get(scrollAmount);
  // half the window's height, also with the end of the file on screen
  return set > 0 ? set : Math.max(Math.floor(ctx.view.windowRows() / 2), 1);
}

/** Every cursor `rows` view lines down (negative: up), within the file. */
function moveAll(ctx: ChangeContext, rows: number, total: number): void {
  ctx.cursors.cursors.forEach((cursor, index) => {
    const to = Math.min(Math.max(rowOf(ctx.view, cursor) + rows, 1), total);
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
    const primary = ctx.cursors.cursors[ctx.cursors.primary];
    if (rowOf(ctx.view, primary) >= total) {
      ctx.fail();
      return;
    }
    const amount = halfPage(ctx);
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
    const primary = ctx.cursors.cursors[ctx.cursors.primary];
    if (rowOf(ctx.view, primary) <= 1) {
      ctx.fail();
      return;
    }
    const amount = halfPage(ctx);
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

type At = "top" | "center" | "bottom";

/**
 * Put the primary's line (or line `count`) at `at` in the window. With a
 * count the cursors collapse to that line; `firstNonBlank` (`z<CR>`, `z.`,
 * `z-`) moves every cursor to the first non-blank of its line.
 */
function scrollLine(ctx: ChangeContext, at: At, firstNonBlank: boolean): void {
  const index = ctx.cursors.primary;
  const primary = ctx.cursors.cursors[index];
  let line = primary.head.lineNumber;
  if (ctx.count !== undefined) {
    line = Math.min(ctx.count, ctx.buffer.getLineCount());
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
  const rowAtEnd = ctx.view.modelToView({
    lineNumber: line,
    column: ctx.buffer.getLineMaxColumn(line),
  });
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
  x: number | "eol" | "nonBlank",
): Placement {
  const visual = isVisual(ctx.mode);
  if (x !== "nonBlank") {
    if (!visual) return { lineNumber, x };
    const head = positionAtWantX(ctx.view, lineNumber, x);
    return { head, anchor: cursor.anchor, wantX: x };
  }
  const head = firstNonBlankOf(ctx.buffer, lineNumber);
  return { head, anchor: visual ? cursor.anchor : head };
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
