/**
 * Where everything on the Editor page goes (`docs/editor.md` "Buffers,
 * windows, tab pages", "The chrome"): pure, from the session and the page's size, so the one
 * layout owner inside the page is this function and `layoutRects`.
 *
 * Laid as VS Code lays its editor area: the tab strip on top (one tab per
 * tab page; drawn by `editor.show_tab_line`, `tabLineShown`), the current tab page's windows as `layoutRects` lays
 * them, and the status bar along the bottom. With two or more windows in
 * the tab page each has a slim title above it (its file, as a breadcrumb)
 * and a one-pixel separator on its right unless it is at the area's right
 * edge; a lone window has neither. The command input, the notifications
 * and the panel float over the windows (`Chrome.tsx`).
 */

import type { Mode } from "../core/types";
import type { HostsStatus } from "./hosts";
import {
  borders,
  layoutRects,
  type Border,
  type Rect,
} from "../session/layout";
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
import { TAB_STRIP_HEIGHT } from "../../shell/components/tabStrip/metrics";

/** A rectangle of the page as an element's place (`position: absolute`). */
export const box = (
  r: Rect,
): {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
} => ({
  left: r.x,
  top: r.y,
  width: r.width,
  height: r.height,
});

export const WINDOW_TITLE_HEIGHT = 22;
export const STATUS_BAR_HEIGHT = 22;
export const SEPARATOR_WIDTH = 1;
/** How wide a border between windows is to the pointer (a sash): it straddles the line. */
export const SASH_WIDTH = 6;

/** A border between windows the pointer drags to resize them (`Border`), and where it takes the pointer. */
export interface Sash {
  readonly border: Border;
  readonly rect: Rect;
}

export interface WindowFrame {
  readonly window: WindowId;
  /** The Monaco editor. */
  readonly editor: Rect;
  /** Its title above it, when the tab page has more than one window. */
  readonly title?: Rect;
  /** The vertical separator right of it, when a window is there. */
  readonly separator?: Rect;
  readonly current: boolean;
}

export interface PageFrames {
  /** The whole page. */
  readonly page: Rect;
  readonly tabStrip: Rect;
  /** Where the windows are laid (Wave P's file tree takes from the page's left). */
  readonly windowArea: Rect;
  readonly windows: readonly WindowFrame[];
  /** The borders between the current tab page's windows, outermost first. */
  readonly sashes: readonly Sash[];
  readonly statusBar: Rect;
}

/**
 * Whether the tab strip is drawn, as Vim's 'showtabline': 0 never, 1 with two
 * or more tab pages, 2 always. The windows take the strip's row when it is
 * not.
 */
export function tabLineShown(showtabline: number, tabPages: number): boolean {
  return showtabline === 2 || (showtabline === 1 && tabPages >= 2);
}

/**
 * The page's frames in `page` (its own box, or less of it); `showtabline` is
 * the option's value. A hidden strip has height 0.
 */
export function pageFrames(
  session: Session,
  page: Rect,
  showtabline: number,
): PageFrames {
  const stripHeight = tabLineShown(showtabline, session.tabPages.length)
    ? Math.min(TAB_STRIP_HEIGHT, page.height)
    : 0;
  const top = page.y + stripHeight;
  const bottom = Math.max(top, page.y + page.height - STATUS_BAR_HEIGHT);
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
  const ids = windowsOf(tab.layout);
  const titled = ids.length > 1;
  const windows = ids.map((window): WindowFrame => {
    const r = rects.get(window) as Rect;
    const edge = r.x + r.width >= right;
    const width = Math.max(0, r.width - (edge ? 0 : SEPARATOR_WIDTH));
    const titleHeight = titled ? Math.min(WINDOW_TITLE_HEIGHT, r.height) : 0;
    return {
      window,
      editor: {
        x: r.x,
        y: r.y + titleHeight,
        width,
        height: r.height - titleHeight,
      },
      ...(titled
        ? { title: { x: r.x, y: r.y, width, height: titleHeight } }
        : {}),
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
  const half = SASH_WIDTH / 2;
  const sashes = borders(tab.layout, windowArea).map(
    (border): Sash => ({
      border,
      rect:
        border.axis === "row"
          ? {
              x: border.at - half,
              y: border.from,
              width: SASH_WIDTH,
              height: border.to - border.from,
            }
          : {
              x: border.from,
              y: border.at - half,
              width: border.to - border.from,
              height: SASH_WIDTH,
            },
    }),
  );
  return {
    page,
    tabStrip: { x: page.x, y: page.y, width: page.width, height: stripHeight },
    windowArea,
    windows,
    sashes,
    statusBar: {
      x: page.x,
      y: bottom,
      width: page.width,
      height: page.y + page.height - bottom,
    },
  };
}

/** One tab of the tab strip: a tab page. */
export interface TabLineItem {
  readonly index: number;
  /** The tab page's id: the tab's identity while tabs move. */
  readonly id: number;
  /** Its current window's buffer, as the session names it (`src/a.ts`). */
  readonly label: string;
  /** Windows in the tab page. */
  readonly windows: number;
  /** Some window of the tab page shows a modified buffer. */
  readonly modified: boolean;
  readonly current: boolean;
  /** Its current window shows a container file: `[container]`. */
  readonly container: boolean;
}

/** The tab strip's tabs, one per tab page. */
export function tabLineItems(session: Session): readonly TabLineItem[] {
  return session.tabPages.map((tab, index) => {
    const windows = windowsOf(tab.layout);
    const shown = session.buffers.get(windowOf(session, tab.current).buffer);
    return {
      index,
      id: tab.id,
      container: shown?.on === "toolchain",
      // A container file by its path in the container; marked beside it.
      label:
        shown?.on === "toolchain" && shown.path !== undefined
          ? shown.path
          : tabLabel(session, tab),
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
  /**
   * The buffer's name (`src/a.ts`, `[No Name]`); a container file's is its
   * path after the container's name (`api:/usr/lib/x.rs`).
   */
  readonly name: string;
  readonly modified: boolean;
  /** What else is true of it, in words: `読み取り専用`, `競合` (`CONFLICT_FLAG`), `コンテナ`. */
  readonly flags: readonly string[];
  /** The mode's name (`Normal`, `Insert`, `Visual Line`). */
  readonly mode: string;
  /** `3 cursors`, with more than one. */
  readonly cursors?: string;
  /** `Ln 4, Col 2`. */
  readonly position: string;
}

/** The flag of a buffer in conflict with its file, drawn in the warning role. */
export const CONFLICT_FLAG = "競合";

const MODE_NAMES: Readonly<Record<Mode, string>> = {
  normal: "ノーマル",
  insert: "挿入",
  replace: "置換",
  visual: "ビジュアル",
  visualLine: "ビジュアル 行",
  visualBlock: "ビジュアル 矩形",
};

/** What the status bar and a window's title say of a window: its buffer, its mode, its cursors. */
export function statusLine(
  session: Session,
  window: WindowId,
  state: WindowState,
  /** The attached container's name (`api`), for a container file's marks; `container` until it is known. */
  container?: string,
): StatusLine {
  const entry = bufferOf(session, windowOf(session, window).buffer);
  const inContainer = entry.on === "toolchain" && entry.path !== undefined;
  const flags = [
    ...(entry.readOnly === true ? ["読み取り専用"] : []),
    ...(entry.conflict ? [CONFLICT_FLAG] : []),
    ...(inContainer ? ["コンテナ"] : []),
  ];
  return {
    name: inContainer
      ? `${container ?? "container"}:${entry.path ?? ""}`
      : bufferName(session, entry),
    modified: entry.modified,
    flags,
    mode: MODE_NAMES[state.mode],
    ...(state.cursors > 1
      ? { cursors: `カーソル ${String(state.cursors)} 個` }
      : {}),
    position: `${String(state.line)} 行、${String(state.column)} 列`,
  };
}

/** What the status bar says besides the current window's `StatusLine` (VS Code's right-hand items). */
export interface StatusBar extends StatusLine {
  /** The language's name (`TypeScript`, `Plain Text`). */
  readonly language: string;
  /** `Spaces: 2` or `Tab Size: 4`. */
  readonly indent: string;
  /** `UTF-8`. */
  readonly encoding: string;
  /** `LF` or `CRLF`. */
  readonly eol: string;
  /** `Recording @q` while a macro is recorded. */
  readonly recording?: string;
  /** `rust-analyzer: textDocument/definition` while a command has waited for it 300 ms. */
  readonly waiting?: string;
  /** A large file (Monaco's large-file mode): what is turned off for it, as VS Code says. */
  readonly largeFile?: { readonly label: string; readonly detail: string };
  /** The language servers that take the buffer's language, and their states (`HostsStatus`). */
  readonly servers?: HostsStatus["servers"];
  /** The buffer's errors and warnings from its servers and extensions, as VS Code counts them. */
  readonly diagnostics?: {
    readonly errors: number;
    readonly warnings: number;
    /** Every severity's count in words: the tooltip. */
    readonly detail: string;
  };
  /** A Workspace's extension host, or the UI host, disconnected or down. */
  readonly hosts?: { readonly label: string; readonly detail: string };
}
