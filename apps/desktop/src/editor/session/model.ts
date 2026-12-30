/**
 * The session: the pure model of the whole Editor of one Workspace
 * (`docs/editor.md` "Buffers, windows, tab pages").
 */

import type { ListBufferOptions } from "../../../../../packages/extension-api/devhub";
import {
  isWrittenKind,
  type StoredSession,
} from "../../model/editorSessionFile";
import type { NameEnv } from "../core/fileNames";
import type { LineSpan } from "../core/lineSpans";
import type { EditorError } from "../../model/vimErrors";
import type { PageId } from "../../model/ids";
import { tidyPath } from "../../model/pathNames";
import type { StoredList, StoredBuffer } from "../../model/editorSessionFile";
import {
  type BufferId,
  oneCaret,
  type CursorPlaces,
  type Pos,
} from "../core/types";
import {
  bufferTitle,
  unsavedRefusal,
  type UnsavedCode,
} from "../../model/editorSession";
import type { TextEncoding } from "../../model/textEncoding";

/** A buffer modified in DevHub whose file changed on disk too. */
export interface Conflict {
  readonly diskHash: string;
}

export type ListContent = StoredList & ListBufferOptions;

export interface BufferText {
  /**
   * Its text is not its file's, now: the changes would be lost with the buffer.
   */
  readonly modified: boolean;
}

export interface BufferEntry
  extends Pick<
    StoredBuffer,
    "kind" | "file" | "listed" | "lastCursor" | "previewOf"
  > {
  readonly number: BufferId;
  /**
   * Its file's own path, as last read, where `file` is another path to it (a
   * link, another case).
   */
  readonly real?: string;
  /** Other paths opened that turned out to be its file (`joinBuffer`). */
  readonly links?: readonly string[];
  /** It has a text model. Every buffer some window shows is loaded. */
  readonly loaded: boolean;
  /** Given once made, gone with the step that unloads the buffer. */
  readonly text?: BufferText;
  /** A write of its text is queued or under way (`WaitingCommand`). */
  readonly writing?: boolean;
  /** Vim's 'nomodifiable'. */
  readonly readOnly?: boolean;
  readonly conflict?: Conflict;
  /** Of kind "list" alone. */
  readonly list?: ListContent;
}

export interface Win {
  readonly id: PageId;
  /** What a person calls it (`editor:3`). */
  readonly number: number;
  readonly buffer: BufferId;
  /** `#`, `CTRL-^`: the buffer this window showed before. */
  readonly alternate?: BufferId;
  /** As the page last noted them (`noteCursors`), for `cursorsFor`. */
  readonly cursorsByBuffer: ReadonlyMap<BufferId, CursorPlaces>;
}

export interface Session {
  /** The Workspace's folder: Vim's cwd. */
  readonly root: string;
  readonly buffers: ReadonlyMap<BufferId, BufferEntry>;
  readonly windows: ReadonlyMap<PageId, Win>;
  /** The window of the tree's focused place; none while no window is. */
  readonly current?: PageId;
  /** Never lowered. */
  readonly next: StoredSession["next"];
}

export type SessionEffect =
  /** Its file read, or an empty text. */
  | { readonly type: "loadBuffer"; readonly buffer: BufferId }
  /** `discard`: it was modified, and its changes are dropped. */
  | {
      readonly type: "unloadBuffer";
      readonly buffer: BufferId;
      readonly discard: boolean;
    }
  /** After its unload: what is kept for it goes. */
  | { readonly type: "wipeBuffer"; readonly buffer: BufferId }
  /**
   * `from`: the window it was split from, whose view state the new one copies.
   */
  | {
      readonly type: "openWindow";
      readonly window: PageId;
      readonly from?: PageId;
    }
  | { readonly type: "closeWindow"; readonly window: PageId }
  /** `pane …`'s words. */
  | { readonly type: "pane"; readonly words: readonly string[] }
  /**
   * Unless `force`, main first checks the hash the buffer was read at (`E949`).
   */
  | {
      readonly type: "writeBuffer";
      readonly buffer: BufferId;
      readonly force: boolean;
    }
  /**
   * `at` in `buffer` was opened (a link, a search result, a definition), in
   * `window` or in one still to be made: it is shown with lines around it
   * (`Reveal`, `"place"`), the text from it to `to` selected, the cursor at its
   * start. A window whose engine goes on (it showed the buffer already) does
   * not read `cursorsByBuffer` again.
   */
  | {
      readonly type: "placeCursor";
      readonly buffer: BufferId;
      readonly window?: PageId;
      readonly at: Pos;
      readonly to?: Pos;
    }
  /** As one undo step: the changes are one `u` away. */
  | ({ readonly type: "reloadBuffer" } & FileReload)
  /** An output run again: the buffer's model takes `list.text`. */
  | { readonly type: "listText"; readonly buffer: BufferId }
  /**
   * What `BufferFiles.writeElsewhere` carries out. No `spans`: all of it, as
   * `:w` writes it. An append is checked against what it read. `rename`: the
   * buffer takes `path` as its file and is saved.
   */
  | {
      readonly type: "writeFile";
      readonly buffer: BufferId;
      readonly path: string;
      readonly spans?: readonly LineSpan[];
      readonly append: boolean;
      readonly force: boolean;
      readonly rename: boolean;
    }
  /**
   * `:r`: below each line of `after` (0 is above the first), as one undo step,
   * the cursors on the first line of each insertion.
   */
  | {
      readonly type: "readFileInto";
      readonly buffer: BufferId;
      readonly path: string;
      readonly after: readonly number[];
    }
  /** It comes after the writes it waits for (`session/afterWrites.ts`). */
  | { readonly type: "afterWrites"; readonly then: WaitingCommand }
  /** `:restart`, last of a step's effects (`docs/editor.md` "Hot exit"). */
  | { readonly type: "restartEditor" };

/** What lets go of a buffer's text, or takes its file's over it; `force` as the command had it (`!`). */
export type WaitingCommand = { readonly force: boolean } & (
  | { readonly kind: "closeWindow"; readonly window: PageId }
  | { readonly kind: "closeAll" }
  | {
      readonly kind: "delete";
      readonly buffer: BufferId;
      readonly wipe: boolean;
    }
  | ({ readonly kind: "reload" } & FileReload)
);

export interface FileReload {
  readonly buffer: BufferId;
  /** `:reopen`: read in this encoding, not the one found. */
  readonly encoding?: TextEncoding;
}

export interface UnsavedLoss {
  readonly buffer: BufferId;
  /** The buffer closed, or its file read again over them. */
  readonly by: "close" | "reopen";
}

export interface SessionStep {
  readonly session: Session;
  readonly effects: readonly SessionEffect[];
  /** The command fails with it. `session` and `effects` still apply. */
  readonly error?: EditorError;
  /** With `error` (`failedUnsaved`). */
  readonly unsaved?: UnsavedLoss;
  /** The command fails with no message (Vim's beep). */
  readonly beep?: boolean;
}

// ---- steps ------------------------------------------------------------------------

export function ok(
  session: Session,
  effects: readonly SessionEffect[] = [],
): SessionStep {
  return { session, effects };
}

export function failed(session: Session, error: EditorError): SessionStep {
  return { session, effects: [], error };
}

/**
 * `unsaved` says which buffer, so the page can ask (`page/lineOwner.ts`) and
 * save that one.
 */
export function failedUnsaved(
  session: Session,
  buffer: BufferId,
  by: UnsavedLoss["by"],
  code: UnsavedCode = "E37",
): SessionStep {
  const name = bufferName(session, bufferOf(session, buffer));
  return {
    ...failed(session, unsavedRefusal(name, code)),
    unsaved: { buffer, by },
  };
}

export function afterWrites(
  session: Session,
  then: WaitingCommand,
): SessionStep {
  return ok(session, [{ type: "afterWrites", then }]);
}

export function beep(session: Session): SessionStep {
  return { session, effects: [], beep: true };
}

/** The effects of both. Stops at a failed step. */
export function andThen(
  step: SessionStep,
  next: (session: Session) => SessionStep,
): SessionStep {
  if (isFailed(step)) return step;
  const after = next(step.session);
  return { ...after, effects: [...step.effects, ...after.effects] };
}

export function isFailed(step: SessionStep): boolean {
  return step.error !== undefined || step.beep === true;
}

// ---- reading ----------------------------------------------------------------------

export function currentWindowId(session: Session): PageId {
  const current = session.current;
  if (current === undefined || !session.windows.has(current))
    throw new Error("session: no window has the keyboard");
  return current;
}

/** The selector of its place. */
export function paneOf(window: PageId): string {
  return `editor:${window}`;
}

export function pane(...words: string[]): SessionEffect {
  return { type: "pane", words };
}

export function windowOf(session: Session, window: PageId): Win {
  const win = session.windows.get(window);
  if (!win) throw new Error(`session: there is no window ${window}`);
  return win;
}

export function currentWindow(session: Session): Win {
  return windowOf(session, currentWindowId(session));
}

/** None before the page has read the tree, or with no Editor place. */
export function currentWindowIfAny(session: Session): Win | undefined {
  return session.current === undefined
    ? undefined
    : session.windows.get(session.current);
}

export function bufferOf(session: Session, buffer: BufferId): BufferEntry {
  const entry = session.buffers.get(buffer);
  if (!entry) throw new Error(`session: there is no buffer ${String(buffer)}`);
  return entry;
}

/** The one the keys go to. */
export function windowShowing(
  session: Session,
  buffer: BufferId | undefined,
): PageId | undefined {
  return buffer === undefined ? undefined : windowsShowing(session, buffer)[0];
}

export function bufferIn(session: Session, window: PageId): BufferEntry {
  return bufferOf(session, windowOf(session, window).buffer);
}

export function currentBuffer(session: Session): BufferEntry {
  return bufferIn(session, currentWindowId(session));
}

/** The current one first, then the others as they were made. */
export function windowsShowing(session: Session, buffer: BufferId): PageId[] {
  const shows = [...session.windows.values()]
    .filter((win) => win.buffer === buffer)
    .map((win) => win.id);
  const current = session.current;
  return current !== undefined && shows.includes(current)
    ? [current, ...shows.filter((one) => one !== current)]
    : shows;
}

export function isShown(session: Session, buffer: BufferId): boolean {
  for (const win of session.windows.values()) {
    if (win.buffer === buffer) return true;
  }
  return false;
}

/**
 * Where it last had them there, else where the buffer's cursor was last known,
 * else `undefined` (1:1). The page clamps them to the text: a file may have
 * changed.
 */
export function cursorsFor(
  session: Session,
  window: PageId,
): CursorPlaces | undefined {
  const win = windowOf(session, window);
  const kept = win.cursorsByBuffer.get(win.buffer);
  if (kept) return kept;
  const last = session.buffers.get(win.buffer)?.lastCursor;
  return last && oneCaret(last);
}

export function withCursorsIn(
  win: Win,
  buffer: BufferId,
  cursors: CursorPlaces,
): Win {
  return {
    ...win,
    cursorsByBuffer: new Map(win.cursorsByBuffer).set(buffer, cursors),
  };
}

// ---- names --------------------------------------------------------------------------

/**
 * For what has no meaning for a container file (the tree, extensions,
 * `--wait`).
 */
export function machinePath(
  entry: BufferEntry | undefined,
): string | undefined {
  return entry?.file?.on === "machine" ? entry.file.path : undefined;
}

export function bufferName(session: Session, entry: BufferEntry): string {
  return bufferTitle(entry, tidyPath(session.root));
}

/** As `:e` takes it. */
function namedInCommand(
  session: Session,
  number: BufferId,
): string | undefined {
  const entry = session.buffers.get(number);
  return entry?.file?.on === "toolchain"
    ? bufferName(session, entry)
    : machinePath(entry);
}

export function namesOf(session: Session, home: string | undefined): NameEnv {
  const win = currentWindowIfAny(session);
  const pathOf = (buffer: BufferId | undefined) =>
    buffer === undefined ? undefined : namedInCommand(session, buffer);
  return {
    root: session.root,
    home,
    current: pathOf(win?.buffer),
    alternate: pathOf(win?.alternate),
    ofBuffer: pathOf,
  };
}

/** One with no text has no changes. */
export function isModified(entry: BufferEntry): boolean {
  return entry.text?.modified === true;
}

export function isLoaded(session: Session, buffer: BufferId): boolean {
  return session.buffers.get(buffer)?.loaded === true;
}

export function isChangeable(session: Session, buffer: BufferId): boolean {
  return session.buffers.get(buffer)?.readOnly !== true;
}

/** Nobody has written in it: one to take, not to keep. */
export function isBlankUntitled(entry: BufferEntry): boolean {
  return entry.kind === "untitled" && !isModified(entry);
}

// ---- changing (for the operations of this folder) -----------------------------------

export function withBuffer(session: Session, entry: BufferEntry): Session {
  const buffers = new Map(session.buffers);
  buffers.set(entry.number, entry);
  return { ...session, buffers };
}

export function withWindow(session: Session, win: Win): Session {
  const windows = new Map(session.windows);
  windows.set(win.id, win);
  return { ...session, windows };
}

export function ensureLoaded(
  session: Session,
  buffer: BufferId,
  effects: SessionEffect[],
): Session {
  const entry = bufferOf(session, buffer);
  if (entry.loaded) return session;
  effects.push({ type: "loadBuffer", buffer });
  return withBuffer(session, { ...entry, loaded: true });
}

/**
 * What was known of its file as it was read goes too (a conflict with the disk,
 * a file that was not opened, where a link led): loaded again, it is read anew.
 */
export function unloaded(
  session: Session,
  buffer: BufferId,
  effects: SessionEffect[],
): Session {
  const entry = bufferOf(session, buffer);
  if (!entry.loaded) return session;
  effects.push({ type: "unloadBuffer", buffer, discard: isModified(entry) });
  return withBuffer(session, {
    ...entry,
    loaded: false,
    text: undefined,
    conflict: undefined,
    readOnly: changeableBy(entry.kind).readOnly,
    real: undefined,
    links: undefined,
  });
}

/** Found there, or made. */
export interface WithBuffer {
  readonly session: Session;
  readonly buffer: BufferId;
}

/** One that is never written is read-only from the start. */
export const changeableBy = (
  kind: BufferEntry["kind"],
): Pick<BufferEntry, "readOnly"> =>
  isWrittenKind(kind) ? {} : { readOnly: true };

export function addEntry(
  session: Session,
  entry: Omit<
    BufferEntry,
    "number" | "loaded" | "text" | "listed" | "readOnly"
  > &
    Partial<Pick<BufferEntry, "listed">>,
): WithBuffer {
  const number = session.next.buffer;
  const added = withBuffer(session, {
    listed: true,
    ...changeableBy(entry.kind),
    ...entry,
    number,
    loaded: false,
  });
  return {
    session: { ...added, next: { ...added.next, buffer: number + 1 } },
    buffer: number,
  };
}

export function addWindow(session: Session, win: Omit<Win, "number">): Session {
  const number = session.next.window;
  const added = withWindow(session, { ...win, number });
  return { ...added, next: { ...added.next, window: number + 1 } };
}

// ---- the empty editor ---------------------------------------------------------------

/**
 * A window comes with the first place the tree makes for one (`openWindow`).
 */
export function emptySession(root: string): SessionStep {
  return ok({
    root,
    buffers: new Map(),
    windows: new Map(),
    next: { buffer: 1, window: 1 },
  });
}
