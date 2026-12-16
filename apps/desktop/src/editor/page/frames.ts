/**
 * What the Editor's chrome says of a window (`docs/editor.md` "The
 * chrome"): its status line — one per window, under its editor in the
 * window's frame at its place (`controller.ts`) — the current one's the
 * whole status bar, with the file's language, indent and line ends.
 */

import type { Mode } from "../core/types";
import type { HostsStatus } from "./hosts";
import type { LayoutRect as Rect } from "../../model/windowLayout";
import {
  bufferName,
  bufferOf,
  windowOf,
  type BufferEntry,
  type Session,
  type WindowId,
} from "../session/model";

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

/**
 * What the tree calls a window's place, in its tab and its title: the
 * buffer's name; a container file's, its path after `[コンテナ]` (CW6).
 */
export function paneLabel(session: Session, window: WindowId): string {
  const entry = bufferOf(session, windowOf(session, window).buffer);
  const inContainer = entry.on === "toolchain" && entry.path !== undefined;
  return inContainer ? `[コンテナ] ${entry.path}` : bufferName(session, entry);
}

/**
 * A buffer's name as the window says it, in its path line and its status:
 * the buffer's name; a container file's, its path after the attached
 * container's name (`api:/usr/lib/x.rs`), `container` until it is known.
 */
export function shownName(
  session: Session,
  entry: BufferEntry,
  container?: string,
): string {
  return entry.on === "toolchain" && entry.path !== undefined
    ? `${container ?? "container"}:${entry.path}`
    : bufferName(session, entry);
}

/** What a window's status line says of it: its buffer, its mode, its cursors. */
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
    name: shownName(session, entry, container),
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
/** A search's matches, as the status bar counts them: which one the cursor is at, of how many (`12/24`). */
export interface SearchCount {
  readonly pattern: string;
  readonly index: number;
  readonly total: number;
}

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
  /** While a search is on: the cursor's match among all of them (`activeSearchCount`, the file tree's `searchCount`). */
  readonly search?: SearchCount;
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
