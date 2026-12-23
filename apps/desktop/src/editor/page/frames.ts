/**
 * What the Editor's chrome says of a window (`docs/editor.md` "The
 * chrome"): its status line — one per window, under its editor in the
 * window's frame at its place (`editorWindows.ts`) — the current one's the
 * whole status bar, with the file's language, indent and line ends.
 */

import { GIT_STATE_WORDS, type GitFileState } from "../../model/gitChanges";
import type { FileStatusMark } from "./bufferFiles";
import { MODE_NAMES } from "../core/modeNames";
import type { Mode } from "../core/types";
import type { HostsStatus } from "./hostStanding";
import {
  bufferName,
  bufferOf,
  windowOf,
  type BufferEntry,
  type Session,
  type WindowId,
  isModified,
} from "../session/model";

/** What a window's engine says about itself, for its status line. */
export interface WindowState {
  readonly mode: Mode;
  readonly cursors: number;
  /** The primary cursor, 1-based. */
  readonly line: number;
  readonly column: number;
  /** How many rows it has, where a row is a thing of its own (a list's, the file tree's). */
  readonly rows?: number;
  /** Compared with the disk (`diskDiff.ts`), the side the cursor is on. */
  readonly compared?: "disk" | "editor";
}

const COMPARED_WORDS = {
  disk: "差分: ディスク側",
  editor: "差分: エディタ側",
} as const;

/**
 * What a buffer's window can truly say of itself: a `text` a person writes
 * has an encoding, an indent and a language; a list or a trace is lines to
 * go through, in the Editor's modes; what is drawn over its editor has none
 * of it: `rows` to go through (the file tree), or a `page` to read (a
 * Markdown preview), of whose hidden editor nothing is said.
 */
const SAYS: Readonly<
  Record<BufferEntry["kind"], "text" | "lines" | "rows" | "page">
> = {
  file: "text",
  untitled: "text",
  list: "lines",
  lspTrace: "lines",
  files: "rows",
  preview: "page",
};

/** Whether `entry` is a text a person writes: what the status bar says of a text is said of it. */
export const isText = (entry: BufferEntry): boolean =>
  SAYS[entry.kind] === "text";

export interface StatusLine {
  /**
   * The buffer's name (`src/a.ts`, `[No Name]`); a container file's is its
   * path after the container's name (`api:/usr/lib/x.rs`).
   */
  readonly name: string;
  readonly modified: boolean;
  /** What else is true of it, in words: `読み取り専用`, `コンテナ`. */
  readonly flags: readonly string[];
  /** What stands about its file (`競合`): an item of its own, which brings its answers up. */
  readonly file?: FileStatusMark;
  /** The mode's name (`Normal`, `Insert`, `Visual Line`); none: what it draws has no modes, and its name stands there. */
  readonly mode?: string;
  /** `3 cursors`, with more than one. */
  readonly cursors?: string;
  /** Where the caret is: `4 行、2 列` of a text, `3/42` of the rows of a list or of the file tree. */
  readonly position?: string;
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
  return entry.file?.on === "toolchain"
    ? `${container ?? "container"}:${entry.file.path}`
    : bufferName(session, entry);
}

/** What a window's status line says of it: its buffer, its mode, its cursors. */
export function statusLine(
  session: Session,
  window: WindowId,
  state: WindowState,
  /** The attached container's name (`api`), for a container file's marks; `container` until it is known. */
  container?: string,
  /** What stands about its buffer's file (`BufferFiles.mark`). */
  file?: FileStatusMark,
  /** How git has its file (`GitMarks.stateOf`): a merge's conflict is said. */
  git?: GitFileState,
): StatusLine {
  const entry = bufferOf(session, windowOf(session, window).buffer);
  const kind = SAYS[entry.kind];
  const inContainer = entry.file?.on === "toolchain";
  const flags = [
    // Said where one could have expected to write.
    ...(entry.readOnly === true && kind === "text" ? ["読み取り専用"] : []),
    ...(inContainer ? ["コンテナ"] : []),
    ...(git === "conflict" ? [GIT_STATE_WORDS.conflict] : []),
    ...(state.compared === undefined ? [] : [COMPARED_WORDS[state.compared]]),
  ];
  return {
    name: shownName(session, entry, container),
    modified: isModified(entry),
    flags,
    ...(file === undefined ? {} : { file }),
    ...(kind === "rows" || kind === "page"
      ? {}
      : { mode: MODE_NAMES[state.mode] }),
    ...(state.cursors > 1
      ? { cursors: `カーソル ${String(state.cursors)} 個` }
      : {}),
    ...(kind === "text"
      ? { position: `${String(state.line)} 行、${String(state.column)} 列` }
      : kind === "page" || state.rows === undefined || state.rows === 0
        ? {}
        : { position: `${String(state.line)}/${String(state.rows)}` }),
  };
}

/** A search's matches, as the status bar counts them: which one the cursor is at, of how many (`12/24`). */
export interface SearchCount {
  readonly pattern: string;
  readonly index: number;
  readonly total: number;
}

/** What is true of a text alone (`isText`). */
export interface TextFacts {
  /** The language's name (`TypeScript`, `Plain Text`). */
  readonly language: string;
  /** `Spaces: 2` or `Tab Size: 4`. */
  readonly indent: string;
  /** `UTF-8`. */
  readonly encoding: string;
  /** `LF` or `CRLF`. */
  readonly eol: string;
}

/** What the status bar's 未信頼 says, and the folder its press asks about (`EditorBridge.askFolderTrust`). */
export interface UntrustedStatus {
  readonly reason: string;
  readonly folder: string | null;
}

/** What the status bar says besides the current window's `StatusLine` (VS Code's right-hand items). */
export interface StatusBar extends StatusLine, Partial<TextFacts> {
  /** `Recording @q` while a macro is recorded. */
  readonly recording?: string;
  /** While a search is on: the cursor's match among all of them (`activeSearchCount`, the file tree's `searchCount`). */
  readonly search?: SearchCount;
  /** `rust-analyzer: 定義` while a command has waited for it `--wait-after`. */
  readonly waiting?: string;
  /** Something waits for a folder's trust, and why: the Workspace's own (`null`), or the one the buffer's file is in. */
  readonly untrusted?: UntrustedStatus;
  /** A large file (Monaco's large-file mode): what is turned off for it, as VS Code says. */
  readonly largeFile?: { readonly label: string; readonly detail: string };
  /** The language servers that take the buffer's language, and their states (`HostsStatus`). */
  readonly servers?: HostsStatus["servers"];
  /** The server DevHub can add for the language, which has none (`HostsStatus`). */
  readonly addable?: string;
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
