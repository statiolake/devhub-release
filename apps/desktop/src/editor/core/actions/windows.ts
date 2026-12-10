/**
 * `CTRL-W` window keys (`:help CTRL-W`, `docs/editor.md` "Buffers, windows,
 * tab pages"): `w W p t b` (going to a window by order), `s v n` (split),
 * `c q` (close), `o` (only), `=` (equalise), `x` (exchange), `r R`
 * (rotate), `H J K L` (move to an edge) and `T` (to a new tab page). They
 * are the session's operations (`editor/session/windows.ts`), run once for
 * the window however many cursors it has; a step that fails fails the
 * command (E37 / E162, `E443`, a beep with no previous window or no window to
 * exchange with).
 *
 * `h j k l` go by the geometry of the windows (`SessionPort.geometry`), from
 * where the primary cursor is on screen; at the left edge, where no window
 * is, the page may take the focus to its file tree (`SessionPort.pastEdge`),
 * else it is a beep. The resize keys `+ - < > _ |` and a count on `s v n`
 * (the new window's height or width) count lines and columns of text.
 *
 * Vim also takes the control form of most of them (`CTRL-W CTRL-W`).
 */

import {
  closeWindow,
  resizeWindowBy,
  equalizeWindows,
  exchangeWindow,
  focusWindow,
  moveWindowToEdge,
  moveWindowToNewTab,
  onlyWindow,
  rotateWindows,
  splitWindow,
  type FocusTarget,
  type Side,
} from "../../session/windows";
import { layoutRects, type Direction, type Rect } from "../../session/layout";
import {
  currentTabPage,
  type BufferNumber,
  type Step,
} from "../../session/model";
import type { ChangeContext } from "../context";
import { defineAction } from "../registry";

function focus(ctx: ChangeContext, target: FocusTarget): void {
  ctx.session.apply(focusWindow(ctx.session.state, target));
}

export const nextWindow = defineAction({
  id: "nextWindow",
  keys: ["<C-w>w", "<C-w><C-w>"],
  run: (ctx) => focus(ctx, { to: "next", count: ctx.count }),
});

export const previousWindow = defineAction({
  id: "previousWindow",
  keys: ["<C-w>W"],
  run: (ctx) => focus(ctx, { to: "previous", count: ctx.count }),
});

export const lastAccessedWindow = defineAction({
  id: "lastAccessedWindow",
  keys: ["<C-w>p", "<C-w><C-p>"],
  run: (ctx) => focus(ctx, { to: "lastAccessed" }),
});

export const topWindow = defineAction({
  id: "topWindow",
  keys: ["<C-w>t", "<C-w><C-t>"],
  run: (ctx) => focus(ctx, { to: "top" }),
});

export const bottomWindow = defineAction({
  id: "bottomWindow",
  keys: ["<C-w>b", "<C-w><C-b>"],
  run: (ctx) => focus(ctx, { to: "bottom" }),
});

/**
 * Carry out a split (`split`, made on `side` of the current window): with
 * `count`, the new window is `count` lines high (above, below) or columns
 * wide (left, right): `{N}CTRL-W s`, `:{N}sp`. False when it failed.
 */
export function splitWithSize(
  ctx: ChangeContext,
  split: Step,
  side: Side,
  count: number | undefined,
): boolean {
  if (!ctx.session.apply(split)) return false;
  if (count === undefined) return true;
  const dimension = side === "above" || side === "below" ? "height" : "width";
  return resize(ctx, dimension, { to: count });
}

function resize(
  ctx: ChangeContext,
  dimension: "height" | "width",
  change: { readonly to: number } | { readonly by: number },
): boolean {
  const { session } = ctx;
  return session.apply(
    resizeWindowBy(session.state, session.geometry(), dimension, change),
  );
}

function split(
  ctx: ChangeContext,
  side: Side,
  buffer?: BufferNumber | "new",
): void {
  const step = splitWindow(ctx.session.state, { side, buffer });
  splitWithSize(ctx, step, side, ctx.count);
}

export const splitHorizontally = defineAction({
  id: "splitHorizontally",
  keys: ["<C-w>s", "<C-w>S", "<C-w><C-s>"],
  run: (ctx) => split(ctx, "above"),
});

export const splitVertically = defineAction({
  id: "splitVertically",
  keys: ["<C-w>v", "<C-w><C-v>"],
  run: (ctx) => split(ctx, "left"),
});

export const newWindow = defineAction({
  id: "newWindow",
  keys: ["<C-w>n", "<C-w><C-n>"],
  run: (ctx) => split(ctx, "above", "new"),
});

export const closeThisWindow = defineAction({
  id: "closeThisWindow",
  keys: ["<C-w>c"],
  run: (ctx) => void ctx.session.apply(closeWindow(ctx.session.state)),
});

export const quitThisWindow = defineAction({
  id: "quitThisWindow",
  keys: ["<C-w>q", "<C-w><C-q>"],
  run: (ctx) => void ctx.session.apply(closeWindow(ctx.session.state)),
});

export const onlyThisWindow = defineAction({
  id: "onlyThisWindow",
  keys: ["<C-w>o", "<C-w><C-o>"],
  run: (ctx) => void ctx.session.apply(onlyWindow(ctx.session.state)),
});

export const equalWindows = defineAction({
  id: "equalWindows",
  keys: ["<C-w>="],
  run: (ctx) => void ctx.session.apply(equalizeWindows(ctx.session.state)),
});

export const exchangeWindows = defineAction({
  id: "exchangeWindows",
  keys: ["<C-w>x", "<C-w><C-x>"],
  run: (ctx) =>
    void ctx.session.apply(
      exchangeWindow(ctx.session.state, { count: ctx.count }),
    ),
});

export const rotateWindowsDown = defineAction({
  id: "rotateWindowsDown",
  keys: ["<C-w>r", "<C-w><C-r>"],
  run: (ctx, count) =>
    void ctx.session.apply(
      rotateWindows(ctx.session.state, { downwards: true, count }),
    ),
});

export const rotateWindowsUp = defineAction({
  id: "rotateWindowsUp",
  keys: ["<C-w>R"],
  run: (ctx, count) =>
    void ctx.session.apply(
      rotateWindows(ctx.session.state, { downwards: false, count }),
    ),
});

function toEdge(
  id: string,
  key: string,
  edge: "left" | "bottom" | "top" | "right",
) {
  return defineAction({
    id,
    keys: [key],
    run: (ctx) =>
      void ctx.session.apply(moveWindowToEdge(ctx.session.state, edge)),
  });
}

export const windowToLeft = toEdge("windowToLeft", "<C-w>H", "left");
export const windowToBottom = toEdge("windowToBottom", "<C-w>J", "bottom");
export const windowToTop = toEdge("windowToTop", "<C-w>K", "top");
export const windowToRight = toEdge("windowToRight", "<C-w>L", "right");

export const windowToNewTab = defineAction({
  id: "windowToNewTab",
  keys: ["<C-w>T"],
  run: (ctx) => void ctx.session.apply(moveWindowToNewTab(ctx.session.state)),
});

/**
 * Where the primary cursor is on screen, along the edge `direction` leaves
 * by, in the area's units: an x for `j` `k`, a y for `h` `l` (Vim goes to
 * the window beside the cursor).
 */
function cursorAt(
  ctx: ChangeContext,
  rect: Rect,
  direction: Direction,
): number {
  const geometry = ctx.session.geometry();
  const head = ctx.cursors.cursors[ctx.cursors.primary].head;
  if (direction === "up" || direction === "down") {
    return rect.x + Math.min(ctx.view.xOf(head), Math.max(0, rect.width - 1));
  }
  const row =
    ctx.view.modelToView(head).viewLine - ctx.view.visibleViewLines().first;
  return (
    rect.y +
    Math.min(
      Math.max(0, row) * geometry.lineHeight,
      Math.max(0, rect.height - 1),
    )
  );
}

function toNeighbour(ctx: ChangeContext, direction: Direction): void {
  const { session } = ctx;
  const geometry = session.geometry();
  const tab = currentTabPage(session.state);
  const rect = layoutRects(tab.layout, geometry.area).get(tab.current) as Rect;
  const target: FocusTarget = {
    to: direction,
    area: geometry.area,
    at: cursorAt(ctx, rect, direction),
    count: ctx.count,
  };
  const step = focusWindow(session.state, target);
  // No window that way: the page's file tree, at the left edge (FT1), or a beep.
  if (step.beep === true && session.pastEdge(direction)) return;
  session.apply(step);
}

function neighbourKey(id: string, direction: Direction, keys: string[]) {
  return defineAction({
    id,
    keys,
    run: (ctx) => toNeighbour(ctx, direction),
  });
}

export const windowLeft = neighbourKey("windowLeft", "left", [
  "<C-w>h",
  "<C-w><C-h>",
  "<C-w><Left>",
  "<C-w><BS>",
]);
export const windowDown = neighbourKey("windowDown", "down", [
  "<C-w>j",
  "<C-w><C-j>",
  "<C-w><Down>",
]);
export const windowUp = neighbourKey("windowUp", "up", [
  "<C-w>k",
  "<C-w><C-k>",
  "<C-w><Up>",
]);
export const windowRight = neighbourKey("windowRight", "right", [
  "<C-w>l",
  "<C-w><C-l>",
  "<C-w><Right>",
]);

export const increaseHeight = defineAction({
  id: "increaseHeight",
  keys: ["<C-w>+"],
  run: (ctx) => void resize(ctx, "height", { by: ctx.count ?? 1 }),
});

export const decreaseHeight = defineAction({
  id: "decreaseHeight",
  keys: ["<C-w>-"],
  run: (ctx) => void resize(ctx, "height", { by: -(ctx.count ?? 1) }),
});

export const setHeight = defineAction({
  id: "setHeight",
  keys: ["<C-w>_", "<C-w><C-_>"],
  run: (ctx) => void resize(ctx, "height", { to: ctx.count ?? Infinity }),
});

export const increaseWidth = defineAction({
  id: "increaseWidth",
  keys: ["<C-w>>"],
  run: (ctx) => void resize(ctx, "width", { by: ctx.count ?? 1 }),
});

export const decreaseWidth = defineAction({
  id: "decreaseWidth",
  keys: ["<C-w><lt>"],
  run: (ctx) => void resize(ctx, "width", { by: -(ctx.count ?? 1) }),
});

export const setWidth = defineAction({
  id: "setWidth",
  keys: ["<C-w>|"],
  run: (ctx) => void resize(ctx, "width", { to: ctx.count ?? Infinity }),
});
