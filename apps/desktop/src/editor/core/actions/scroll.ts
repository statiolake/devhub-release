/**
 * Scrolling (`:help scroll.txt`), all through the view: `CTRL-Y`, `CTRL-D`,
 * `CTRL-U`, `<PageDown>`, `<PageUp>` and `zt zz zb z<CR> z. z-`. Rows are
 * view lines (wrapping and folding count), as `View` has them. `CTRL-E`
 * `CTRL-F` `CTRL-B` are Wave P's keys.
 *
 * The window scrolls with the primary cursor; the primary is kept inside the
 * window. `CTRL-D` and `CTRL-U` move every cursor by the amount (curswant
 * kept, or the first non-blank with `editor.start_of_line`); the other keys move only
 * the primary, when the scroll would leave it outside. A count before `zt`
 * `zz` `zb` `z<CR>` `z.` `z-` is a line number: the cursors collapse to that
 * line of the primary, as `G` does.
 *
 * `CTRL-D` and `CTRL-U` scroll half a window, or the last count given
 * (Vim's 'scroll'); they fail on the last or first line. `<PageDown>` and
 * `<PageUp>` scroll a window less two rows, `count` times, and fail when the
 * last line is already at the top (the first row already at the top). Half
 * a window is half `View.windowRows`, the window's height also with the end
 * of the file on screen (Vim's 'scroll'); a page is `View.windowRows` too. `editor.scroll_off` is the view's (Monaco's
 * `cursorSurroundingLines`, kept on every reveal of the cursor).
 */

import type { ChangeContext, Placement } from "../context";
import { isVisual } from "../cursors";
import { defineAction, defineState } from "../registry";
import { startofline } from "../options/m3";
import { graphemeStart, lastGraphemeStart } from "../text";
import type { Cursor, Pos } from "../types";

/** `CTRL-D` / `CTRL-U`'s amount: the last count given, 0 for half a window. */
export const scrollAmount = defineState<number>({
  id: "scroll.amount",
  scope: "engine",
  init: () => 0,
});

function window(ctx: ChangeContext): {
  first: number;
  last: number;
  rows: number;
  total: number;
} {
  const { first, last } = ctx.view.visibleViewLines();
  return {
    first,
    last,
    rows: last - first + 1,
    total: ctx.view.viewLineCount(),
  };
}

function rowOf(ctx: ChangeContext, cursor: Cursor): number {
  return ctx.view.modelToView(cursor.head).viewLine;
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
    const text = ctx.buffer.getLineContent(lineNumber);
    const at = text.search(/[^ \t]/u);
    pos = {
      lineNumber,
      column: graphemeStart(text, at < 0 ? text.length : at) + 1,
    };
  } else {
    pos = ctx.view.positionAtX(
      viewLine,
      cursor.wantX === "eol" ? Number.POSITIVE_INFINITY : cursor.wantX,
    );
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

/** Move the primary to `viewLine` when it is not already in `from..to`. */
function keepPrimaryIn(ctx: ChangeContext, from: number, to: number): void {
  const index = ctx.cursors.primary;
  const cursor = ctx.cursors.cursors[index];
  const row = rowOf(ctx, cursor);
  const clamped = Math.min(Math.max(row, from), to);
  if (clamped !== row) ctx.placeCursor(index, onRow(ctx, cursor, clamped));
}

export const scrollUp = defineAction({
  id: "scrollUp",
  title: "1 行上へスクロール",
  english: "Scroll Line Up",
  keys: ["<C-y>"],
  modes: ["normal", "visual"],
  run(ctx, count) {
    const { first, last } = window(ctx);
    const by = Math.min(count, first - 1);
    if (by === 0) return;
    ctx.view.scrollByViewLines(-by);
    keepPrimaryIn(ctx, first - by, last - by);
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
    const to = Math.min(Math.max(rowOf(ctx, cursor) + rows, 1), total);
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
    if (rowOf(ctx, primary) >= total) {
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
    if (rowOf(ctx, primary) <= 1) {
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
  keys: ["<PageDown>", "<S-Down>"],
  modes: ["normal", "visual"],
  run(ctx, count) {
    const { first, total } = window(ctx);
    // A page is the window's height, also with the end of the file on screen.
    const rows = ctx.view.windowRows();
    if (first >= total) {
      ctx.fail();
      return;
    }
    const top = Math.min(first + count * Math.max(rows - 2, 1), total);
    ctx.view.scrollByViewLines(top - first);
    keepPrimaryIn(ctx, top, top + rows - 1);
  },
});

export const scrollPageUp = defineAction({
  id: "scrollPageUp",
  title: "1 画面上へスクロール",
  english: "Scroll Page Up",
  keys: ["<PageUp>", "<S-Up>"],
  modes: ["normal", "visual"],
  run(ctx, count) {
    const { first } = window(ctx);
    const rows = ctx.view.windowRows();
    if (first <= 1) {
      ctx.fail();
      return;
    }
    const top = Math.max(first - count * Math.max(rows - 2, 1), 1);
    ctx.view.scrollByViewLines(top - first);
    keepPrimaryIn(ctx, top, top + rows - 1);
  },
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
          ? rowOf(ctx, primary)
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
    const viewLine = ctx.view.modelToView({ lineNumber, column: 1 }).viewLine;
    const head = ctx.view.positionAtX(
      viewLine,
      x === "eol" ? Number.POSITIVE_INFINITY : x,
    );
    return { head, anchor: cursor.anchor, wantX: x };
  }
  const text = ctx.buffer.getLineContent(lineNumber);
  const at = text.search(/[^ \t]/u);
  const head = {
    lineNumber,
    column: graphemeStart(text, at < 0 ? text.length : at) + 1,
  };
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
