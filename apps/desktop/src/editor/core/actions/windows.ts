/**
 * The window actions (`docs/editor.md` "Buffers, windows, tab pages"): Vim's
 * `CTRL-W` commands, as entries a binding can name (`action:windowLeft`).
 * None has a default key: every key that acts on DevHub's panes is typed
 * after the prefix, the same for every kind of pane (`docs/keybindings.md`,
 * "The prefix"), and `<C-w>` in normal mode is free. A window is the
 * subject of a place of the Workspace's layout tree
 * (`docs/decisions/layout.md`, step 4), so each is the pane command the
 * prefix key sends, about the current window's place (`session/windows.ts`,
 * `pane` effects):
 *
 * - `nextWindow` … `lastAccessedWindow`: `pane focus next | prev | first |
 *   last | back`;
 * - `windowLeft` …: `pane go`; `windowToLeft` …: `pane move … left | down |
 *   up | right`; `windowToNewTab`: `pane move … new-tab`;
 * - `exchangeWindow`: `pane swap`; `rotateWindows…`: `pane rotate`
 *   (`--reverse`); `equalizeWindows`: `pane equalize`;
 * - the sizes: `pane resize`, by or to the count in the tree's cells
 *   (to, without a count: as large as it goes);
 * - the splits: `pane split` (`{N}`: the new place's size), below and to
 *   the right as `:sp` and `:vs`; the closes: `pane close`, `--scope
 *   others`.
 *
 * Each runs once for the window however many cursors it has, and waits for
 * the tree's answer: what is typed after it acts on the window that results
 * (`ChangeContext.session`). A refusal (the last window on a modified
 * buffer) is the command's error. A count on the focus actions is not
 * taken: places are not numbered.
 */

import type { BufferId } from "../types";
import type { LayoutDirection } from "../../../model/layoutPlaces";
import {
  closeWindow,
  focusPane,
  paneCommand,
  splitWindow,
  type SplitSide,
} from "../../session/windows";
import { paneOf } from "../../session/model";
import type { ChangeContext } from "../context";
import { defineAction } from "../registry";
import { paneActTitle, type Relative } from "../../../model/paneCommands";

function focus(ctx: ChangeContext, target: Relative | LayoutDirection): void {
  ctx.session.apply(focusPane(ctx.session.state, target));
}

/** A pane command about the current window's place: `words` after the verb and the place. */
function onPlace(ctx: ChangeContext, verb: string, ...words: string[]): void {
  const { state, window } = ctx.session;
  ctx.session.apply(paneCommand(state, verb, paneOf(window), ...words));
}

export const nextWindow = defineAction({
  id: "nextWindow",
  title: paneActTitle("focus", "next"),
  english: "Next Window",
  keys: [],
  apart: true,
  run: (ctx) => focus(ctx, "next"),
});

export const previousWindow = defineAction({
  id: "previousWindow",
  title: "前のペーンに移る",
  english: "Previous Window",
  keys: [],
  apart: true,
  run: (ctx) => focus(ctx, "prev"),
});

export const lastAccessedWindow = defineAction({
  id: "lastAccessedWindow",
  title: "直前のペーンに移る",
  english: "Last Accessed Window",
  keys: [],
  apart: true,
  run: (ctx) => focus(ctx, "back"),
});

export const topWindow = defineAction({
  id: "topWindow",
  title: "最初のペーンに移る",
  english: "First Window",
  keys: [],
  apart: true,
  run: (ctx) => focus(ctx, "first"),
});

export const bottomWindow = defineAction({
  id: "bottomWindow",
  title: "最後のペーンに移る",
  english: "Last Window",
  keys: [],
  apart: true,
  run: (ctx) => focus(ctx, "last"),
});

function split(
  ctx: ChangeContext,
  side: SplitSide,
  buffer?: BufferId | "new",
): void {
  ctx.session.apply(
    splitWindow(ctx.session.state, {
      side,
      ...(buffer === undefined ? {} : { buffer }),
      ...(ctx.count === undefined ? {} : { size: ctx.count }),
    }),
  );
}

export const splitHorizontally = defineAction({
  id: "splitHorizontally",
  title: "ペーンを上下に分割",
  english: "Split Window Horizontally",
  keys: [],
  apart: true,
  run: (ctx) => split(ctx, "below"),
});

export const splitVertically = defineAction({
  id: "splitVertically",
  title: "ペーンを左右に分割",
  english: "Split Window Vertically",
  keys: [],
  apart: true,
  run: (ctx) => split(ctx, "right"),
});

export const newWindow = defineAction({
  id: "newWindow",
  title: "新しいバッファのペーンを開く",
  english: "New Window",
  keys: [],
  apart: true,
  run: (ctx) => split(ctx, "below", "new"),
});

export const closeThisWindow = defineAction({
  id: "closeThisWindow",
  title: "このペーンを閉じる",
  english: "Close Window",
  keys: [],
  apart: true,
  run: (ctx) => void ctx.session.apply(closeWindow(ctx.session.state)),
});

export const equalWindows = defineAction({
  id: "equalWindows",
  title: paneActTitle("equalize"),
  english: "Make Windows Equal Size",
  keys: [],
  apart: true,
  run: (ctx) =>
    void ctx.session.apply(paneCommand(ctx.session.state, "equalize")),
});

export const exchangeWindows = defineAction({
  id: "exchangeWindows",
  title: paneActTitle("swap", "focused"),
  english: "Exchange Windows",
  keys: [],
  apart: true,
  run: (ctx) => onPlace(ctx, "swap"),
});

export const rotateWindowsDown = defineAction({
  id: "rotateWindowsDown",
  title: paneActTitle("rotate"),
  english: "Rotate Windows Down",
  keys: [],
  apart: true,
  run: (ctx) => onPlace(ctx, "rotate"),
});

export const rotateWindowsUp = defineAction({
  id: "rotateWindowsUp",
  title: paneActTitle("rotate", "--reverse"),
  english: "Rotate Windows Up",
  keys: [],
  apart: true,
  run: (ctx) => onPlace(ctx, "rotate", "--reverse"),
});

function toEdge(id: string, edge: LayoutDirection, english: string) {
  return defineAction({
    id,
    title: paneActTitle("move", "focused", edge),
    english,
    keys: [],
    apart: true,
    run: (ctx) => onPlace(ctx, "move", edge),
  });
}

export const windowToLeft = toEdge(
  "windowToLeft",
  "left",
  "Move Window to Far Left",
);
export const windowToBottom = toEdge(
  "windowToBottom",
  "down",
  "Move Window to Bottom",
);
export const windowToTop = toEdge("windowToTop", "up", "Move Window to Top");
export const windowToRight = toEdge(
  "windowToRight",
  "right",
  "Move Window to Far Right",
);

export const windowToNewTab = defineAction({
  id: "windowToNewTab",
  title: paneActTitle("move", "focused", "new-tab"),
  english: "Move Window to New Tab",
  keys: [],
  apart: true,
  run: (ctx) => onPlace(ctx, "move", "new-tab"),
});

function neighbour(id: string, direction: LayoutDirection, english: string) {
  return defineAction({
    id,
    title: paneActTitle("go", direction),
    english,
    keys: [],
    apart: true,
    run: (ctx) => focus(ctx, direction),
  });
}

export const windowLeft = neighbour("windowLeft", "left", "Window Left");
export const windowDown = neighbour("windowDown", "down", "Window Below");
export const windowUp = neighbour("windowUp", "up", "Window Above");
export const windowRight = neighbour("windowRight", "right", "Window Right");

/**
 * `pane resize` of the current window's place along `dimension`: by the
 * count (`+ - < >`, 1 without one), or to it (`_ |`; without a count, as
 * large as the tab lets it be).
 */
function resize(
  ctx: ChangeContext,
  dimension: "height" | "width",
  change: "by" | "to",
  sign: 1 | -1 = 1,
): void {
  const n = ctx.count;
  const size =
    change === "by"
      ? `${sign < 0 ? "-" : "+"}${String(n ?? 1)}`
      : n === undefined
        ? "99%"
        : String(Math.max(1, n));
  onPlace(ctx, "resize", `--${dimension}`, size);
}

export const increaseHeight = defineAction({
  id: "increaseHeight",
  title: "ペーンの高さを増やす",
  english: "Increase Window Height",
  keys: [],
  apart: true,
  run: (ctx) => resize(ctx, "height", "by"),
});

export const decreaseHeight = defineAction({
  id: "decreaseHeight",
  title: "ペーンの高さを減らす",
  english: "Decrease Window Height",
  keys: [],
  apart: true,
  run: (ctx) => resize(ctx, "height", "by", -1),
});

export const setHeight = defineAction({
  id: "setHeight",
  title: "ペーンの高さを設定する（カウントなしで最大）",
  english: "Set Window Height",
  keys: [],
  apart: true,
  run: (ctx) => resize(ctx, "height", "to"),
});

export const increaseWidth = defineAction({
  id: "increaseWidth",
  title: "ペーンの幅を増やす",
  english: "Increase Window Width",
  keys: [],
  apart: true,
  run: (ctx) => resize(ctx, "width", "by"),
});

export const decreaseWidth = defineAction({
  id: "decreaseWidth",
  title: "ペーンの幅を減らす",
  english: "Decrease Window Width",
  keys: [],
  apart: true,
  run: (ctx) => resize(ctx, "width", "by", -1),
});

export const setWidth = defineAction({
  id: "setWidth",
  title: "ペーンの幅を設定する（カウントなしで最大）",
  english: "Set Window Width",
  keys: [],
  apart: true,
  run: (ctx) => resize(ctx, "width", "to"),
});
