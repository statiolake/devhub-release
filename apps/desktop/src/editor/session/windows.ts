/**
 * Windows (`docs/editor.md` "Buffers, windows, tab pages"; devhubVim's
 * "Windows", "Closing a window and quitting"): split, close (`:q` and its
 * rules), only, going to a window (by order and by geometry), exchange,
 * rotate, move to an edge or a new tab page, resize.
 *
 * `:q` closes the window, not the buffer: the buffer becomes hidden, as
 * Neovim's default 'hidden' makes it, so nothing asks and nothing is lost.
 * In the editor's only window `:q` closes the buffer instead, as a modern
 * editor closes its last editor.
 */

import {
  equalize,
  exchange,
  layoutRects,
  moveBorder,
  type Border,
  leaf,
  moveToEdge,
  neighbour,
  removeWindow,
  resize,
  rotate,
  splitWindow as splitLayout,
  windowsOf,
  type Direction,
  type LayoutNode,
  type Rect,
  type Side,
} from "./layout";
import {
  addEntry,
  addWindow,
  beep,
  bufferOf,
  currentTabPage,
  currentWindowId,
  ensureLoaded,
  failed,
  ok,
  tabIndexOf,
  windowOf,
  windowsShowing,
  withBuffer,
  withTab,
  withWindow,
  bufferName,
  type BufferNumber,
  type Effect,
  type Session,
  type Step,
  type TabPage,
  type WindowId,
} from "./model";
import type { WindowGeometry } from "./host";
import { removeTab } from "./tabs";

export type { Direction, Rect, Side };

/**
 * `:sp` `:vs` `:new` `:vne` `CTRL-W s v n` (`side`: where the new window
 * goes; Vim's are above and left). The new window shows `buffer` (default:
 * the same one; `"new"`: a new empty untitled buffer), starts with the
 * cursors and the alternate buffer of the window it was split from, and is
 * made current. The windows are made equal again ('equalalways').
 */
export function splitWindow(
  session: Session,
  args: {
    readonly side: Side;
    readonly window?: WindowId;
    readonly buffer?: BufferNumber | "new";
  },
): Step {
  const window = args.window ?? currentWindowId(session);
  const from = windowOf(session, window);
  const effects: Effect[] = [];
  let s = session;
  let buffer = from.buffer;
  if (args.buffer === "new") {
    const added = addEntry(s, { kind: "untitled" });
    s = added.session;
    buffer = added.buffer;
  } else if (args.buffer !== undefined) {
    buffer = args.buffer;
  }
  const entry = bufferOf(s, buffer);
  if (!entry.listed) s = withBuffer(s, { ...entry, listed: true });
  s = ensureLoaded(s, buffer, effects);
  const made = addWindow(s, {
    buffer,
    alternate: buffer !== from.buffer ? from.buffer : from.alternate,
    cursorsByBuffer: new Map(from.cursorsByBuffer),
  });
  s = made.session;
  effects.push({ type: "openWindow", window: made.window, from: window });
  const index = tabIndexOf(s, window);
  const tab = s.tabPages[index];
  s = withTab(s, index, {
    ...tab,
    layout: splitLayout(tab.layout, window, made.window, args.side),
    current: made.window,
    previous: window,
  });
  return ok({ ...s, currentTab: index }, effects);
}

/** The window that gets the space when `window` closes: the first of the next sibling, else the last of the one before. */
function heir(layout: LayoutNode, window: WindowId): WindowId | undefined {
  const find = (n: LayoutNode): WindowId | undefined => {
    if (n.kind === "window") return undefined;
    const index = n.children.findIndex(
      (c) => c.node.kind === "window" && c.node.window === window,
    );
    if (index >= 0) {
      const next = n.children[index + 1] as
        | (typeof n.children)[number]
        | undefined;
      if (next) return windowsOf(next.node)[0];
      const before = n.children[index - 1] as
        | (typeof n.children)[number]
        | undefined;
      return before && windowsOf(before.node).at(-1);
    }
    for (const c of n.children) {
      const found = find(c.node);
      if (found !== undefined) return found;
    }
    return undefined;
  };
  return find(layout);
}

/** Tab page `tab` without `window` (it has another): the current window kept, or the previous window, or the heir. */
function without(tab: TabPage, window: WindowId): TabPage {
  const layout = removeWindow(tab.layout, window);
  if (!layout)
    throw new Error(
      "session: a tab page's last window is not removed this way",
    );
  if (tab.current !== window) {
    return {
      ...tab,
      layout,
      previous: tab.previous === window ? undefined : tab.previous,
    };
  }
  const left = windowsOf(layout);
  const current =
    tab.previous !== undefined && left.includes(tab.previous)
      ? tab.previous
      : (heir(tab.layout, window) ?? left[0]);
  return { id: tab.id, layout, current };
}

/**
 * `:q` `:close` `CTRL-W q c` (`force`: `:q!` `ZQ`), and `:wq` `:x` `ZZ`
 * after their write: close `window` (default: the current one). Its buffer
 * becomes hidden; with `force` it is unloaded and its changes are dropped,
 * unless another window (of any tab page) shows it. The last window of a
 * tab page closes the tab page. The last window of the last tab page is
 * not closed: its buffer is (`closeLastWindow`), as a modern editor closes
 * its last editor. The focus goes to the previous window (`CTRL-W p`'s),
 * else to the one that gets the space.
 */
export function closeWindow(
  session: Session,
  args: { readonly window?: WindowId; readonly force?: boolean } = {},
): Step {
  const window = args.window ?? currentWindowId(session);
  const win = windowOf(session, window);
  const index = tabIndexOf(session, window);
  const tab = session.tabPages[index];
  const alone = windowsOf(tab.layout).length === 1;
  // A write of the buffer is on its way (`:wq`): close once it has landed,
  // and not if it failed.
  if (bufferOf(session, win.buffer).writing === true) {
    return ok(session, [
      {
        type: "quitAfterWrites",
        all: false,
        window,
        force: args.force === true,
      },
    ]);
  }
  if (alone && session.tabPages.length === 1) {
    return closeLastWindow(session, window, args.force === true);
  }
  const effects: Effect[] = [];
  let s = session;
  if (args.force === true && windowsShowing(s, win.buffer).length === 1) {
    const entry = bufferOf(s, win.buffer);
    if (entry.loaded) {
      effects.push({
        type: "unloadBuffer",
        buffer: entry.number,
        discard: entry.modified,
      });
      s = withBuffer(s, { ...entry, loaded: false, modified: false });
    }
  }
  if (alone) {
    s = removeTab(s, index, effects);
    return ok(s, effects);
  }
  s = withTab(s, index, without(tab, window));
  const windows = new Map(s.windows);
  windows.delete(window);
  effects.push({ type: "closeWindow", window });
  return ok({ ...s, windows }, effects);
}

/**
 * `:q` in the editor's only window: the window stays and its buffer is
 * closed — unloaded and unlisted as `:bd` leaves it — and the window shows
 * a new empty untitled buffer. A modified buffer is not closed without
 * `force` (`:q!`, which drops its changes): the error is E37 / E162 naming
 * it, which the page asks about (`docs/editor.md` "Feedback"). A window
 * that already shows an empty untitled buffer nothing has changed has
 * nothing to close.
 */
function closeLastWindow(
  session: Session,
  window: WindowId,
  force: boolean,
): Step {
  const entry = bufferOf(session, windowOf(session, window).buffer);
  if (entry.modified && !force) {
    return failed(session, quitRefusal(bufferName(session, entry)));
  }
  if (entry.kind === "untitled" && !entry.modified) return ok(session);
  const effects: Effect[] = [];
  const added = addEntry(session, { kind: "untitled" });
  let s = ensureLoaded(added.session, added.buffer, effects);
  s = withWindow(s, {
    ...windowOf(s, window),
    buffer: added.buffer,
    alternate: entry.number,
  });
  if (entry.loaded) {
    effects.push({
      type: "unloadBuffer",
      buffer: entry.number,
      discard: entry.modified,
    });
  }
  s = withBuffer(s, {
    ...entry,
    listed: false,
    loaded: false,
    modified: false,
  });
  return ok(s, effects);
}

/** Neovim's message for a quit a modified buffer stops: E37, then E162 naming it. */
export function quitRefusal(name: string): string {
  return `E37: 保存していない変更があります  E162: バッファ "${name}" に保存していない変更があります`;
}

/** `:on[ly]` `CTRL-W o`: close every other window of `window`'s tab page. */
export function onlyWindow(
  session: Session,
  args: { readonly window?: WindowId } = {},
): Step {
  const window = args.window ?? currentWindowId(session);
  const index = tabIndexOf(session, window);
  const tab = session.tabPages[index];
  const others = windowsOf(tab.layout).filter((w) => w !== window);
  if (others.length === 0) {
    return { ...ok(session), message: "既にウィンドウは 1 つしかありません" };
  }
  const windows = new Map(session.windows);
  const effects: Effect[] = [];
  for (const w of others) {
    windows.delete(w);
    effects.push({ type: "closeWindow", window: w });
  }
  const s = withTab({ ...session, windows }, index, {
    id: tab.id,
    layout: leaf(window),
    current: window,
  });
  return ok({ ...s, currentTab: index }, effects);
}

/**
 * Make `window` the current one, in whichever tab page it is (that page
 * becomes current). The window left becomes the previous one (`CTRL-W p`).
 * The page ends visual and insert mode in the window left (`editor.md`
 * "Modes": one mode per editor session).
 */
export function goToWindow(session: Session, window: WindowId): Step {
  const index = tabIndexOf(session, window);
  const tab = session.tabPages[index];
  const s =
    tab.current === window
      ? session
      : withTab(session, index, {
          ...tab,
          current: window,
          previous: tab.current,
        });
  return ok({ ...s, currentTab: index });
}

/** Where `CTRL-W` goes (`focusWindow`). */
export type FocusTarget =
  /** `CTRL-W w` / `W`: the next / previous window, round; with a count, window {count} (the last when there are fewer). */
  | { readonly to: "next" | "previous"; readonly count?: number }
  /** `CTRL-W t` / `b`: the first / last window. */
  | { readonly to: "top" | "bottom" }
  /** `CTRL-W p`: the previous window (a beep without one). */
  | { readonly to: "lastAccessed" }
  /**
   * `CTRL-W h j k l`: by the geometry of the windows laid out in `area`,
   * `count` windows on, from `at` (`neighbour`). A beep at the edge.
   */
  | {
      readonly to: Direction;
      readonly area: Rect;
      readonly at?: number;
      readonly count?: number;
    };

/** The window `target` names in the current tab page, or `undefined`. */
export function windowFor(
  session: Session,
  target: FocusTarget,
): WindowId | undefined {
  const tab = currentTabPage(session);
  const order = windowsOf(tab.layout);
  const here = order.indexOf(tab.current);
  switch (target.to) {
    case "next":
    case "previous":
      if (target.count !== undefined) {
        return order[Math.min(order.length, Math.max(1, target.count)) - 1];
      }
      return order[
        (here + (target.to === "next" ? 1 : order.length - 1)) % order.length
      ];
    case "top":
      return order[0];
    case "bottom":
      return order[order.length - 1];
    case "lastAccessed":
      return tab.previous !== undefined && order.includes(tab.previous)
        ? tab.previous
        : undefined;
    default:
      return neighbour(
        layoutRects(tab.layout, target.area),
        tab.current,
        target.to,
        { at: target.at, count: target.count },
      );
  }
}

/** `CTRL-W w W t b p h j k l`: go there, or beep when there is no such window. */
export function focusWindow(session: Session, target: FocusTarget): Step {
  const window = windowFor(session, target);
  return window === undefined ? beep(session) : goToWindow(session, window);
}

/**
 * `CTRL-W x` / `{N}CTRL-W x`: the current window changes places with the
 * next one of its row or column (the {N}th; the previous one from the
 * last). The cursor stays where it was on screen, so the other window is
 * current after. A beep when that one is split.
 */
export function exchangeWindow(
  session: Session,
  args: { readonly count?: number } = {},
): Step {
  const tab = currentTabPage(session);
  const done = exchange(tab.layout, tab.current, args.count);
  if (!done) return beep(session);
  return ok(
    withTab(session, session.currentTab, {
      ...tab,
      layout: done.layout,
      current: done.other,
      previous: tab.current,
    }),
  );
}

/** `CTRL-W r` (`downwards`) / `CTRL-W R`: rotate the windows of the current one's row or column; it stays current (E443). */
export function rotateWindows(
  session: Session,
  args: { readonly downwards: boolean; readonly count?: number },
): Step {
  const tab = currentTabPage(session);
  const done = rotate(tab.layout, tab.current, args.downwards, args.count ?? 1);
  if ("error" in done) return failed(session, done.error);
  return ok(withTab(session, session.currentTab, { ...tab, layout: done }));
}

/** `CTRL-W H J K L`: the current window to the far left, bottom, top or right. */
export function moveWindowToEdge(
  session: Session,
  edge: "left" | "bottom" | "top" | "right",
): Step {
  const tab = currentTabPage(session);
  return ok(
    withTab(session, session.currentTab, {
      ...tab,
      layout: moveToEdge(tab.layout, tab.current, edge),
    }),
  );
}

/**
 * `CTRL-W T`: the current window moved to a new tab page after this one
 * (the same window: its cursors and engine go with it). Not when it is the
 * only window of its page ("Already only one window").
 */
export function moveWindowToNewTab(session: Session): Step {
  const tab = currentTabPage(session);
  const window = tab.current;
  if (windowsOf(tab.layout).length === 1) {
    return { ...ok(session), message: "既にウィンドウは 1 つしかありません" };
  }
  const s = withTab(session, session.currentTab, without(tab, window));
  const at = s.currentTab + 1;
  const tabPages = [...s.tabPages];
  tabPages.splice(at, 0, {
    id: s.next.tab,
    layout: leaf(window),
    current: window,
  });
  return ok({
    ...s,
    tabPages,
    currentTab: at,
    next: { ...s.next, tab: s.next.tab + 1 },
  });
}

/**
 * `CTRL-W + - _` (`height`) and `< > |` (`width`): the current window's
 * extent set (`to`; `Infinity` for `_` and `|` without a count) or changed
 * (`by`), in the units of `area` (the page passes its lines or columns
 * times their size), none smaller than `min`.
 */
export function resizeWindow(
  session: Session,
  args: {
    readonly dimension: "height" | "width";
    readonly change: { readonly to: number } | { readonly by: number };
    readonly area: Rect;
    readonly min?: number;
  },
): Step {
  const tab = currentTabPage(session);
  return ok(
    withTab(session, session.currentTab, {
      ...tab,
      layout: resize(
        tab.layout,
        args.area,
        tab.current,
        args.dimension,
        args.change,
        args.min,
      ),
    }),
  );
}

/**
 * `n` lines (`height`) or columns (`width`) of text as a window's extent
 * in `geometry`'s units, its frame with it (`:{N}sp`, `{N}CTRL-W _`); at
 * least one of them.
 */
export function windowExtent(
  geometry: WindowGeometry,
  dimension: "height" | "width",
  n: number,
): number {
  const lines = Math.max(1, n);
  return dimension === "height"
    ? lines * geometry.lineHeight + geometry.frame.height
    : lines * geometry.cellWidth + geometry.frame.width;
}

/**
 * `resizeWindow` by lines or columns of `geometry` (`CTRL-W + - _ < > |`,
 * `:{N}sp`): `to` that many (`Infinity`: as large as it goes), or `by`
 * that many more (fewer when negative); no window below one line or
 * column.
 */
export function resizeWindowBy(
  session: Session,
  geometry: WindowGeometry,
  dimension: "height" | "width",
  change: { readonly to: number } | { readonly by: number },
): Step {
  const unit =
    dimension === "height" ? geometry.lineHeight : geometry.cellWidth;
  return resizeWindow(session, {
    dimension,
    area: geometry.area,
    change:
      "to" in change
        ? {
            to: Number.isFinite(change.to)
              ? windowExtent(geometry, dimension, change.to)
              : Infinity,
          }
        : { by: change.by * unit },
    min: windowExtent(geometry, dimension, 1),
  });
}

/** `CTRL-W =`: every window of the current tab page the same size. */
export function equalizeWindows(session: Session): Step {
  const tab = currentTabPage(session);
  return ok(
    withTab(session, session.currentTab, {
      ...tab,
      layout: equalize(tab.layout),
    }),
  );
}

/**
 * A border between windows dragged by the pointer (a sash) to `at`, in
 * `geometry`'s units: its two neighbours share their extent anew, no window
 * below one line or column, the others as they were. As a resize key does,
 * it gives those windows sizes of their own until 'equalalways' or `CTRL-W
 * =` makes them equal again.
 */
export function dragBorder(
  session: Session,
  geometry: WindowGeometry,
  border: Pick<Border, "path" | "index" | "axis">,
  at: number,
): Step {
  const tab = currentTabPage(session);
  const dimension = border.axis === "row" ? "width" : "height";
  return ok(
    withTab(session, session.currentTab, {
      ...tab,
      layout: moveBorder(
        tab.layout,
        geometry.area,
        border.path,
        border.index,
        at,
        windowExtent(geometry, dimension, 1),
      ),
    }),
  );
}
