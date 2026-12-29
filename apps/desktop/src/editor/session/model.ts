/**
 * The session: the pure model of the whole editor of one Workspace
 * (`docs/editor.md` "Buffers, windows, tab pages").
 *
 * Buffers are numbered from 1 and a number is never given again (not after
 * `:bw`, not after `:qa`). Windows live in `windows`. Where a window is,
 * and which one has the keyboard, is the Workspace's layout tree's
 * (`docs/decisions/layout.md`, step 4): each window is the subject of one
 * place of the tree, owned by it, and the session's `current` is the
 * window of the focused place, as the tree last said. A step that wants a
 * window made, closed or moved says so with a `pane` effect, a pane
 * command the page sends; the tree makes the window through the Editor's
 * port (`openWindow`) and ends it through it (`closeWindows`).
 *
 * Every operation is a function `(session, args) → SessionStep`: the session
 * after, the effects the page carries out, and an error (the command fails,
 * with the message) or a beep (it fails without one). What the
 * page can see by comparing two sessions is not an effect: which tab page
 * is current (it makes that page's Monaco editors and disposes the others',
 * keeping their view state), which window is current, the layout, and the
 * buffer each window shows (an engine is bound to one `TextBuffer`, so a
 * window whose buffer changed gets a new engine). An `unloadBuffer` then
 * `loadBuffer` of a buffer some window still shows (`openPath`'s reuse of
 * an empty `[無名]`) is a new text model under the same number: those
 * windows get new engines too. What it
 * cannot see is: a buffer's text model to make (`loadBuffer`) or to drop
 * (`unloadBuffer`, `wipeBuffer`), a window's engine to make (`openWindow`,
 * with the window it was split from, whose view state the new one copies)
 * or to drop (`closeWindow`), and a buffer's file to write (`writeBuffer`)
 * or read again (`reloadBuffer`).
 */

import {
  isWrittenKind,
  type StoredSession,
} from "../../model/editorSessionFile";
import type { LineSpan } from "../core/lineSpans";
import type { EditorError } from "../../model/vimErrors";
import type { WindowId } from "../../model/editorIds";
import { tidyPath } from "../../model/pathNames";
import type {
  StoredList,
  StoredBuffer,
  ListDrawn,
} from "../../model/editorSessionFile";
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

export type { WindowId };

/** A buffer modified in DevHub whose file changed on disk too. */
export interface Conflict {
  /** The hash of the disk version it conflicts with. */
  readonly diskHash: string;
}

/**
 * A list's own (`kind: "list"`, P2's result list): its name and its text
 * (`<CR>` on a line opens it in the Editor window last used). It is kept
 * in the session, so a list survives `:restart` as it was made.
 */
export type ListContent = StoredList & ListDrawn;

/** A loaded buffer's text, as the session asks it. */
export interface BufferText {
  /** The person's changes would be lost with the buffer: its text is not its file's, now. */
  readonly modified: boolean;
}

export interface BufferEntry
  extends Pick<
    StoredBuffer,
    "kind" | "file" | "listed" | "lastCursor" | "previewOf"
  > {
  readonly number: BufferId;
  /** Its file's own path, where `file` reaches it by a link or another case (`EditorFileReadWire`), as last read. */
  readonly real?: string;
  /** Other paths opened that turned out to be its file (`joinBuffer`): they mean this buffer. */
  readonly links?: readonly string[];
  /** It has a text model. Every buffer some window shows is loaded. */
  readonly loaded: boolean;
  /**
   * The text the page made for it (`Loaded`), asked whether it is its
   * file's (`isModified`): given once made, gone with the step that unloads
   * the buffer.
   */
  readonly text?: BufferText;
  /**
   * A write of its text is queued or under way (`:w`, `:sav`, `:w {file}`).
   * Set by the page's live session. What lets go of the text, or takes the
   * file's over it, waits for the write (`WaitingCommand`): one that fails
   * leaves the text here alone.
   */
  readonly writing?: boolean;
  /** Not modifiable (`-` in `:ls`). */
  readonly readOnly?: boolean;
  readonly conflict?: Conflict;
  /** A list's title, text and window (`kind: "list"` alone). */
  readonly list?: ListContent;
}

export interface Win {
  readonly id: WindowId;
  readonly buffer: BufferId;
  /** `#`, `CTRL-^`: the buffer this window showed before. A split starts with its window's. */
  readonly alternate?: BufferId;
  /**
   * Where the cursors were in each buffer this window showed, as the page
   * last noted them (`noteCursors`). A window coming back to a buffer
   * starts there (`cursorsFor`).
   */
  readonly cursorsByBuffer: ReadonlyMap<BufferId, CursorPlaces>;
}

export interface Session {
  /** The Workspace's folder: Vim's cwd, which `:ls` names files relative to. */
  readonly root: string;
  readonly buffers: ReadonlyMap<BufferId, BufferEntry>;
  /** Every window, each the subject of one place of the layout tree. */
  readonly windows: ReadonlyMap<WindowId, Win>;
  /** The window of the tree's focused place; none while no window is. */
  readonly current?: WindowId;
  /** The next numbers to give: never lowered. */
  readonly next: StoredSession["next"];
}

export type SessionEffect =
  /** Make the buffer's text model: read its file, or an empty one. */
  | { readonly type: "loadBuffer"; readonly buffer: BufferId }
  /** Dispose the buffer's text model; `discard`: it was modified, and its changes are dropped. */
  | {
      readonly type: "unloadBuffer";
      readonly buffer: BufferId;
      readonly discard: boolean;
    }
  /** The buffer is gone from the session (after its unload): drop what is kept for it. */
  | { readonly type: "wipeBuffer"; readonly buffer: BufferId }
  /** A new window: make its engine. `from`: the window it was split from (copy its view state). */
  | {
      readonly type: "openWindow";
      readonly window: WindowId;
      readonly from?: WindowId;
    }
  /** The window is gone: dispose its engine and editor. */
  | { readonly type: "closeWindow"; readonly window: WindowId }
  /**
   * A pane command for the Workspace's layout tree (`pane …`'s words), for
   * what a window's place does: a window made beside the current one, a
   * place closed, the keyboard moved. The page sends it and holds the keys
   * that follow until the tree's reading carries its result.
   */
  | { readonly type: "pane"; readonly words: readonly string[] }
  /**
   * Write the buffer to its file (`:w`): main checks the hash the
   * buffer was read at first (`E949`), unless `force` (`:w!`). The page
   * says how it went once main answers.
   */
  | {
      readonly type: "writeBuffer";
      readonly buffer: BufferId;
      readonly force: boolean;
    }
  /**
   * `at` in `buffer` was opened (a link, a search result, a definition), in
   * `window`, or in one still to be made: it is shown with lines around it
   * (`WindowView.reveal`, `"place"`). A window whose engine goes on (it
   * showed the buffer already) does not read `cursorsByBuffer` again, so the
   * page puts its cursor there. With `to`, the text from `at` to it is
   * selected, the cursor at its start.
   */
  | {
      readonly type: "placeCursor";
      readonly buffer: BufferId;
      readonly window?: WindowId;
      readonly at: Pos;
      readonly to?: Pos;
    }
  /** Take the file's text from disk again (`:e!`): one undo step, the changes one `u` away. */
  | ({ readonly type: "reloadBuffer" } & FileReload)
  /** A list buffer's text was replaced (`list.text`, an output run again): its model takes it. */
  | { readonly type: "listText"; readonly buffer: BufferId }
  /**
   * Write the buffer's lines to `path` (E3: `:w {file}`, `:w >>`,
   * `:[range]w`, `:sav`): `spans` of it (none: all, as `:w` writes it),
   * appended to the file when `append`. A file that is there is not
   * overwritten without `force` (`E13`); an append is checked against what
   * it read. `rename`: the buffer takes `path` as its file and is saved
   * (`:sav`, `:w {file}` of an untitled buffer). Without `rename` the buffer
   * is neither saved nor changed.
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
   * Read the file `path` into the buffer below each line of `after`
   * (`:r`; 0 is above the first line), as one undo step, the cursors on the
   * first line of each insertion. A file that cannot be read says so (E484).
   */
  | {
      readonly type: "readFileInto";
      readonly buffer: BufferId;
      readonly path: string;
      readonly after: readonly number[];
    }
  /**
   * A command that found a write of its buffers' text under way (`:wq`,
   * `:wqa`, `ZZ`, `:w | q`, `:w | bd`, `:w | e!`): once those have landed, it
   * is given as things are then (`session/afterWrites.ts`). If one failed it
   * does not happen: the write has said why. The effect comes after the
   * writes it waits for.
   */
  | { readonly type: "afterWrites"; readonly then: WaitingCommand }
  /**
   * `:restart`: reload the Editor page, last of a step's
   * effects. The page sends what it has not sent yet as it goes, and main
   * gives the reloaded page the session and the modified buffers
   * (`editor.md` "Hot exit").
   */
  | { readonly type: "restartEditor" };

/** What lets go of a buffer's text, or takes its file's over it; `force` as the command had it (`!`). */
export type WaitingCommand = { readonly force: boolean } & (
  | { readonly kind: "closeWindow"; readonly window: WindowId }
  | { readonly kind: "closeAll" }
  | {
      readonly kind: "delete";
      readonly buffer: BufferId;
      readonly wipe: boolean;
    }
  | ({ readonly kind: "reload" } & FileReload)
);

/** A buffer's file read again. */
export interface FileReload {
  readonly buffer: BufferId;
  /** `:reopen`: read in this encoding, not the one found. */
  readonly encoding?: TextEncoding;
}

/** Unsaved changes a command would lose: whose, and by what. */
export interface UnsavedLoss {
  readonly buffer: BufferId;
  /** The buffer closed, or its file read again over them. */
  readonly by: "close" | "reopen";
}

export interface SessionStep {
  readonly session: Session;
  readonly effects: readonly SessionEffect[];
  /** The command fails with this message (`E37`). `session` and `effects` still apply. */
  readonly error?: EditorError;
  /** With `error`: the unsaved changes the command would lose (`failedUnsaved`). */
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

/** Nothing changes, and the command fails with `error`. */
export function failed(session: Session, error: EditorError): SessionStep {
  return { session, effects: [], error };
}

/**
 * Nothing changes: the command would lose `buffer`'s unsaved changes. It
 * says which buffer, so the page can ask, its buttons the answers
 * (`page/lineOwner.ts`), and save that one.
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

/** Nothing changes yet: `then` is given once the writes under way have landed. */
export function afterWrites(
  session: Session,
  then: WaitingCommand,
): SessionStep {
  return ok(session, [{ type: "afterWrites", then }]);
}

/** Nothing changes, and the command fails with no message. */
export function beep(session: Session): SessionStep {
  return { session, effects: [], beep: true };
}

/** `step`, then `next` on its session, the effects of both; stops at a failed step. */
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

export function currentWindowId(session: Session): WindowId {
  const current = session.current;
  if (current === undefined || !session.windows.has(current))
    throw new Error("session: no window has the keyboard");
  return current;
}

/** The selector of `window`'s place, for a `pane` effect's words. */
export function paneOf(window: WindowId): string {
  return `editor:${String(window)}`;
}

/** A `pane` effect. */
export function pane(...words: string[]): SessionEffect {
  return { type: "pane", words };
}

export function windowOf(session: Session, window: WindowId): Win {
  const win = session.windows.get(window);
  if (!win) throw new Error(`session: there is no window ${String(window)}`);
  return win;
}

export function currentWindow(session: Session): Win {
  return windowOf(session, currentWindowId(session));
}

/** The window with the keyboard, if any has it (none before the page reads the tree, or with no Editor place). */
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

/** The window that shows `buffer` the keys go to: the current one when it does, else the first that does. */
export function windowShowing(
  session: Session,
  buffer: BufferId | undefined,
): WindowId | undefined {
  return buffer === undefined ? undefined : windowsShowing(session, buffer)[0];
}

/** The current window's buffer (`%`). */
export function currentBuffer(session: Session): BufferEntry {
  return bufferOf(session, currentWindow(session).buffer);
}

/** The windows that show `buffer`: the current one first, then the others as they were made. */
export function windowsShowing(session: Session, buffer: BufferId): WindowId[] {
  const shows = [...session.windows.values()]
    .filter((win) => win.buffer === buffer)
    .map((win) => win.id);
  const current = session.current;
  return current !== undefined && shows.includes(current)
    ? [current, ...shows.filter((one) => one !== current)]
    : shows;
}

/** Some window shows it (`a` in `:ls`). */
export function isShown(session: Session, buffer: BufferId): boolean {
  for (const win of session.windows.values()) {
    if (win.buffer === buffer) return true;
  }
  return false;
}

/**
 * The cursors `window` starts with in its buffer: where it last had them
 * there, else where the buffer's cursor was last known, else `undefined`
 * (1:1). The page clamps them to the text (a file may have changed).
 */
export function cursorsFor(
  session: Session,
  window: WindowId,
): CursorPlaces | undefined {
  const win = windowOf(session, window);
  const kept = win.cursorsByBuffer.get(win.buffer);
  if (kept) return kept;
  const last = session.buffers.get(win.buffer)?.lastCursor;
  return last && oneCaret(last);
}

/** `win` with `cursors` as where it comes back to in `buffer`. */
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

/** A file buffer's path when it is the machine's: what has no meaning for a container file (the tree, extensions, `--wait`). */
export function machinePath(
  entry: BufferEntry | undefined,
): string | undefined {
  return entry?.file?.on === "machine" ? entry.file.path : undefined;
}

/** A buffer's name (`bufferTitle`, the one rule main reads kept windows by). */
export function bufferName(session: Session, entry: BufferEntry): string {
  return bufferTitle(entry, tidyPath(session.root));
}

/**
 * How a command line names buffer `number`'s file (`%`, `#`): its path; a
 * container file's as `:e` takes it, `container:/…`.
 */
export function namedInCommand(
  session: Session,
  number: BufferId,
): string | undefined {
  const entry = session.buffers.get(number);
  return entry?.file?.on === "toolchain"
    ? bufferName(session, entry)
    : machinePath(entry);
}

/** The buffer's text is not its file's, as its text is now; one with no text has no changes. */
export function isModified(entry: BufferEntry): boolean {
  return entry.text?.modified === true;
}

/** Whether `buffer` is there and has a text model. */
export function isLoaded(session: Session, buffer: BufferId): boolean {
  return session.buffers.get(buffer)?.loaded === true;
}

/** Whether the person may change `buffer`'s text (Vim's 'modifiable'). */
export function isChangeable(session: Session, buffer: BufferId): boolean {
  return session.buffers.get(buffer)?.readOnly !== true;
}

/** An untitled buffer nobody has written in: one to take, not to keep. */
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

/** `buffer` loaded, with the effect that loads it when it was not. */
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
 * `buffer` with no text any more, with the effect that drops it. What was
 * known of its file as it was read goes too (a conflict with the disk, a file
 * that was not opened, where a link led): loaded again, it is read anew.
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

/** A session, and the buffer of it that was asked for: found there, or made. */
export interface WithBuffer {
  readonly session: Session;
  readonly buffer: BufferId;
}

/** Whether a buffer of `kind` may be changed: one that is never written is read-only from the start. */
export const changeableBy = (
  kind: BufferEntry["kind"],
): Pick<BufferEntry, "readOnly"> =>
  isWrittenKind(kind) ? {} : { readOnly: true };

/** A new buffer entry, numbered; not loaded. */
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

/** A new window entry showing `buffer` (not yet any place's). */
export function addWindow(
  session: Session,
  win: Omit<Win, "id">,
): { readonly session: Session; readonly window: WindowId } {
  const id = session.next.window;
  const added = withWindow(session, { ...win, id });
  return {
    session: { ...added, next: { ...added.next, window: id + 1 } },
    window: id,
  };
}

// ---- the empty editor ---------------------------------------------------------------

/**
 * A session with no buffer and no window: the start, and what `:qa` leaves
 * (`quitAll`). A window comes with the first place the tree makes for one
 * (`openWindow`). `next` carries on from `after`, so no number is given
 * twice.
 */
export function emptySession(
  root: string,
  after?: Session["next"],
): SessionStep {
  return ok({
    root,
    buffers: new Map(),
    windows: new Map(),
    next: after ?? { buffer: 1, window: 1 },
  });
}
