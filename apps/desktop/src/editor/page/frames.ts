/**
 * Where everything on the Editor page goes (`docs/editor.md` "Buffers,
 * windows, tab pages", "The command line, messages and status lines"):
 * pure, from the session and the page's size, so the one layout owner
 * inside the page is this function and `layoutRects`.
 *
 * Top to bottom: the tab line (only with two or more tab pages, Vim's
 * 'showtabline' 1), the current tab page's windows as `layoutRects` lays
 * them, each with its status line under it and a one-pixel separator on its
 * right unless it is at the area's right edge, and the command line row at
 * the bottom (messages show there too).
 */

import type { Mode } from "../core/types";
import { layoutRects, type Rect } from "../session/layout";
import {
  bufferName,
  bufferOf,
  currentTabPage,
  currentWindowId,
  windowOf,
  type Session,
  type WindowId,
} from "../session/model";
import { tabLabel } from "../session/tabs";
import { windowsOf } from "../session/layout";

export const TAB_LINE_HEIGHT = 26;
export const STATUS_LINE_HEIGHT = 22;
export const COMMAND_LINE_HEIGHT = 22;
export const SEPARATOR_WIDTH = 1;

export interface WindowFrame {
  readonly window: WindowId;
  /** The Monaco editor. */
  readonly editor: Rect;
  readonly status: Rect;
  /** The vertical separator right of it, when a window is there. */
  readonly separator?: Rect;
  readonly current: boolean;
}

export interface PageFrames {
  /** The whole page (the pager lies over its bottom). */
  readonly page: Rect;
  readonly tabLine?: Rect;
  /** Where the windows are laid (Wave P's file tree takes from the page's left). */
  readonly windowArea: Rect;
  readonly windows: readonly WindowFrame[];
  readonly commandLine: Rect;
}

/** The page's frames in `page` (its own box, or less of it). */
export function pageFrames(session: Session, page: Rect): PageFrames {
  const tabs = session.tabPages.length > 1;
  const top = page.y + (tabs ? TAB_LINE_HEIGHT : 0);
  const bottom = Math.max(top, page.y + page.height - COMMAND_LINE_HEIGHT);
  const windowArea: Rect = {
    x: page.x,
    y: top,
    width: page.width,
    height: bottom - top,
  };
  const tab = currentTabPage(session);
  const current = currentWindowId(session);
  const rects = layoutRects(tab.layout, windowArea);
  const right = windowArea.x + windowArea.width;
  const windows = windowsOf(tab.layout).map((window): WindowFrame => {
    const r = rects.get(window) as Rect;
    const edge = r.x + r.width >= right;
    const width = Math.max(0, r.width - (edge ? 0 : SEPARATOR_WIDTH));
    const statusHeight = Math.min(STATUS_LINE_HEIGHT, r.height);
    return {
      window,
      editor: { x: r.x, y: r.y, width, height: r.height - statusHeight },
      status: {
        x: r.x,
        y: r.y + r.height - statusHeight,
        width,
        height: statusHeight,
      },
      ...(edge
        ? {}
        : {
            separator: {
              x: r.x + width,
              y: r.y,
              width: r.width - width,
              height: r.height,
            },
          }),
      current: window === current,
    };
  });
  return {
    page,
    ...(tabs
      ? {
          tabLine: {
            x: page.x,
            y: page.y,
            width: page.width,
            height: TAB_LINE_HEIGHT,
          },
        }
      : {}),
    windowArea,
    windows,
    commandLine: {
      x: page.x,
      y: bottom,
      width: page.width,
      height: page.y + page.height - bottom,
    },
  };
}

/** One label of the tab line. */
export interface TabLineItem {
  readonly index: number;
  readonly label: string;
  /** Windows in the tab page, shown when more than one (Vim's tab label). */
  readonly windows: number;
  /** Some window of the tab page shows a modified buffer. */
  readonly modified: boolean;
  readonly current: boolean;
}

/** The tab line, or `undefined` with one tab page ('showtabline' 1). */
export function tabLineItems(
  session: Session,
): readonly TabLineItem[] | undefined {
  if (session.tabPages.length < 2) return undefined;
  return session.tabPages.map((tab, index) => {
    const windows = windowsOf(tab.layout);
    return {
      index,
      label: tabLabel(session, tab),
      windows: windows.length,
      modified: windows.some(
        (w) => bufferOf(session, windowOf(session, w).buffer).modified,
      ),
      current: index === session.currentTab,
    };
  });
}

/** What a window's engine says about itself, for its status line. */
export interface WindowState {
  readonly mode: Mode;
  readonly cursors: number;
  /** The primary cursor, 1-based. */
  readonly line: number;
  readonly column: number;
}

export interface StatusLine {
  readonly name: string;
  readonly flags: readonly string[];
  /** Empty in normal mode. */
  readonly mode: string;
  readonly cursors?: string;
  readonly position: string;
}

const MODE_NAMES: Readonly<Record<Mode, string>> = {
  normal: "",
  insert: "INSERT",
  replace: "REPLACE",
  visual: "VISUAL",
  visualLine: "VISUAL LINE",
  visualBlock: "VISUAL BLOCK",
};

/** A window's status line: the buffer name, `[+]` `[RO]` `[conflict]`, the mode, the cursors, line:col. */
export function statusLine(
  session: Session,
  window: WindowId,
  state: WindowState,
): StatusLine {
  const entry = bufferOf(session, windowOf(session, window).buffer);
  const flags = [
    ...(entry.modified ? ["[+]"] : []),
    ...(entry.readOnly === true ? ["[RO]"] : []),
    ...(entry.conflict ? ["[conflict]"] : []),
  ];
  return {
    name: bufferName(session, entry),
    flags,
    mode: MODE_NAMES[state.mode],
    ...(state.cursors > 1
      ? { cursors: `${String(state.cursors)} cursors` }
      : {}),
    position: `${String(state.line)}:${String(state.column)}`,
  };
}
