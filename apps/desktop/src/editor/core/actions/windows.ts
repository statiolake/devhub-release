/**
 * The window actions (`docs/editor.md` "Buffers and windows"): Vim's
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

import {
  closeWindow,
  focusPane,
  paneCommand,
  splitWindow,
  type Direction,
  type FocusTarget,
  type Side,
} from "../../session/windows";
import { paneOf, type BufferNumber } from "../../session/model";
import type { ChangeContext } from "../context";
import { defineAction } from "../registry";

function focus(ctx: ChangeContext, target: FocusTarget | Direction): void {
  ctx.session.apply(focusPane(ctx.session.state, target));
}

/** A pane command about the current window's place: `words` after the verb and the place. */
function onPlace(ctx: ChangeContext, verb: string, ...words: string[]): void {
  const { state, window } = ctx.session;
  ctx.session.apply(paneCommand(state, verb, paneOf(window), ...words));
}

export const nextWindow = defineAction({
  id: "nextWindow",
  keys: [],
  run: (ctx) => focus(ctx, "next"),
});

export const previousWindow = defineAction({
  id: "previousWindow",
  keys: [],
  run: (ctx) => focus(ctx, "prev"),
});

export const lastAccessedWindow = defineAction({
  id: "lastAccessedWindow",
  keys: [],
  run: (ctx) => focus(ctx, "back"),
});

export const topWindow = defineAction({
  id: "topWindow",
  keys: [],
  run: (ctx) => focus(ctx, "first"),
});

export const bottomWindow = defineAction({
  id: "bottomWindow",
  keys: [],
  run: (ctx) => focus(ctx, "last"),
});

function split(
  ctx: ChangeContext,
  side: Side,
  buffer?: BufferNumber | "new",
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
  keys: [],
  run: (ctx) => split(ctx, "below"),
});

export const splitVertically = defineAction({
  id: "splitVertically",
  keys: [],
  run: (ctx) => split(ctx, "right"),
});

export const newWindow = defineAction({
  id: "newWindow",
  keys: [],
  run: (ctx) => split(ctx, "below", "new"),
});

export const closeThisWindow = defineAction({
  id: "closeThisWindow",
  keys: [],
  run: (ctx) => void ctx.session.apply(closeWindow(ctx.session.state)),
});

export const quitThisWindow = defineAction({
  id: "quitThisWindow",
  keys: [],
  run: (ctx) => void ctx.session.apply(closeWindow(ctx.session.state)),
});

export const equalWindows = defineAction({
  id: "equalWindows",
  keys: [],
  run: (ctx) =>
    void ctx.session.apply(paneCommand(ctx.session.state, "equalize")),
});

export const exchangeWindows = defineAction({
  id: "exchangeWindows",
  keys: [],
  run: (ctx) => onPlace(ctx, "swap"),
});

export const rotateWindowsDown = defineAction({
  id: "rotateWindowsDown",
  keys: [],
  run: (ctx) => onPlace(ctx, "rotate"),
});

export const rotateWindowsUp = defineAction({
  id: "rotateWindowsUp",
  keys: [],
  run: (ctx) => onPlace(ctx, "rotate", "--reverse"),
});

function toEdge(id: string, edge: Direction) {
  return defineAction({
    id,
    keys: [],
    run: (ctx) => onPlace(ctx, "move", edge),
  });
}

export const windowToLeft = toEdge("windowToLeft", "left");
export const windowToBottom = toEdge("windowToBottom", "down");
export const windowToTop = toEdge("windowToTop", "up");
export const windowToRight = toEdge("windowToRight", "right");

export const windowToNewTab = defineAction({
  id: "windowToNewTab",
  keys: [],
  run: (ctx) => onPlace(ctx, "move", "new-tab"),
});

function neighbour(id: string, direction: Direction) {
  return defineAction({
    id,
    keys: [],
    run: (ctx) => focus(ctx, direction),
  });
}

export const windowLeft = neighbour("windowLeft", "left");
export const windowDown = neighbour("windowDown", "down");
export const windowUp = neighbour("windowUp", "up");
export const windowRight = neighbour("windowRight", "right");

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
  keys: [],
  run: (ctx) => resize(ctx, "height", "by"),
});

export const decreaseHeight = defineAction({
  id: "decreaseHeight",
  keys: [],
  run: (ctx) => resize(ctx, "height", "by", -1),
});

export const setHeight = defineAction({
  id: "setHeight",
  keys: [],
  run: (ctx) => resize(ctx, "height", "to"),
});

export const increaseWidth = defineAction({
  id: "increaseWidth",
  keys: [],
  run: (ctx) => resize(ctx, "width", "by"),
});

export const decreaseWidth = defineAction({
  id: "decreaseWidth",
  keys: [],
  run: (ctx) => resize(ctx, "width", "by", -1),
});

export const setWidth = defineAction({
  id: "setWidth",
  keys: [],
  run: (ctx) => resize(ctx, "width", "to"),
});
