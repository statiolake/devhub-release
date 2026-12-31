/**
 * What the Editor's chrome says of a window (`docs/editor.md` "The chrome:
 * status lines, command input, messages").
 */

import type { SearchCount } from "../core/search";
import { GIT_STATE_WORDS, type GitFileState } from "../../model/gitChanges";
import type { FileStatusMark } from "./bufferFiles";
import {
  isDrawnKind,
  isWrittenKind,
  type DrawnKind,
} from "../../model/editorSessionFile";
import { MODE_NAMES } from "../core/modeNames";
import type { Mode } from "../core/types";
import type { HostsStatus } from "./hostStanding";
import type { ProgramRefused } from "../../ipc/extensionHost";
import {
  bufferName,
  type BufferEntry,
  type Session,
  isModified,
  bufferIn,
} from "../session/model";
import type { PageId } from "../../model/ids";

export interface WindowState {
  readonly mode: Mode;
  readonly cursors: number;
  /** The primary cursor, 1-based. */
  readonly line: number;
  readonly column: number;
  /** Only where a row is a thing of its own (a list's, the file tree's). */
  readonly rows?: number;
  /** The side of the comparison with the disk (`diskDiff.ts`) the cursor is on. */
  readonly compared?: "disk" | "editor";
}

const COMPARED_WORDS = {
  disk: "差分: ディスク側",
  editor: "差分: エディタ側",
} as const;

/**
 * What a buffer's window can truly say of itself: a `text` a person writes
 * has an encoding, an indent and a language; a list is `lines` to go
 * through, in the Editor's modes; what is drawn over its editor has none
 * of it (`isDrawnKind`): `rows` to go through (the file tree), or a `page`
 * to read (a Markdown preview, the LSP trace), of whose hidden editor
 * nothing is said.
 */
const SAYS: Readonly<Record<DrawnKind, "rows" | "page">> = {
  lspTrace: "page",
  files: "rows",
  preview: "page",
};

export interface StatusLine {
  readonly name: string;
  readonly modified: boolean;
  readonly flags: readonly string[];
  /**
   * What stands about its file is an item of its own, which brings its answers
   * up.
   */
  readonly file?: FileStatusMark;
  /** Absent when what it draws has no modes: its name stands there. */
  readonly mode?: string;
  /** `3 cursors`, with more than one. */
  readonly cursors?: string;
  /** `4 行、2 列` of a text, `3/42` of the rows of a list or of the file tree. */
  readonly position?: string;
}

/** A buffer's name in its window's path line and its status. */
export function shownName(
  session: Session,
  entry: BufferEntry,
  container?: string,
): string {
  return entry.file?.on === "toolchain" && container !== undefined
    ? `${container}:${entry.file.path}`
    : bufferName(session, entry);
}

export function statusLine(
  session: Session,
  windowId: PageId,
  state: WindowState,
  /** `container` until it is known. */
  container?: string,
  file?: FileStatusMark,
  git?: GitFileState,
): StatusLine {
  const entry = bufferIn(session, windowId);
  const kind = isWrittenKind(entry.kind)
    ? "text"
    : isDrawnKind(entry.kind)
      ? SAYS[entry.kind]
      : "lines";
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

/** What is true of a text alone (`isWrittenKind`). */
export interface TextFacts {
  readonly language: string;
  /** `Spaces: 2` or `Tab Size: 4`. */
  readonly indent: string;
  readonly encoding: string;
  readonly eol: string;
}

/** An item of the status bar that only says something, and its tooltip. */
export interface StatusNote {
  readonly label: string;
  readonly detail: string;
}

/** `folder` is the one its press asks about (`EditorBridge.askFolderTrust`). */
export type UntrustedStatus = Omit<
  Extract<ProgramRefused, { readonly kind: "untrusted" }>,
  "kind"
>;

/** VS Code's right-hand items, beside the current window's `StatusLine`. */
export interface StatusBarFacts extends StatusLine, Partial<TextFacts> {
  readonly recording?: string;
  readonly search?: SearchCount;
  /** `rust-analyzer: 定義` while a command has waited for it `--wait-after`. */
  readonly waiting?: string;
  /**
   * What waits for a folder's trust: the Workspace's own (`null`), or the one
   * the buffer's file is in.
   */
  readonly untrusted?: UntrustedStatus;
  /** What is turned off for a large file, as VS Code says. */
  readonly largeFile?: StatusNote;
  readonly servers?: HostsStatus["servers"];
  readonly addable?: string;
  readonly diagnostics?: {
    readonly errors: number;
    readonly warnings: number;
    /** Every severity's count in words: the tooltip. */
    readonly detail: string;
  };
  readonly hosts?: HostsStatus["hosts"];
}
