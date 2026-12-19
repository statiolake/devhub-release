/**
 * The session: the pure model of the whole editor of one Workspace
 * (`docs/editor.md` "Buffers and windows"). Frozen by F8.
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
 * Every operation is a function `(session, args) → Step`: the session
 * after, the effects the page carries out, and an error (the command fails,
 * with the message), a beep (it fails without one) or a message. What the
 * page can see by comparing two sessions is not an effect: which tab page
 * is current (it makes that page's Monaco editors and disposes the others',
 * keeping their view state), which window is current, the layout, and the
 * buffer each window shows (an engine is bound to one `TextBuffer`, so a
 * window whose buffer changed gets a new engine). An `unloadBuffer` then
 * `loadBuffer` of a buffer some window still shows (`openPath`'s reuse of
 * an empty `[No Name]`) is a new text model under the same number: those
 * windows get new engines too. What it
 * cannot see is: a buffer's text model to make (`loadBuffer`) or to drop
 * (`unloadBuffer`, `wipeBuffer`), a window's engine to make (`openWindow`,
 * with the window it was split from, whose view state the new one copies)
 * or to drop (`closeWindow`), and a buffer's file to write (`writeBuffer`)
 * or read again (`reloadBuffer`), which F10 adds.
 */

import type { BufferId, CursorPlaces, Pos } from "../core/types";
import { bufferTitle } from "../../model/editorSession";
import type { TextEncoding } from "../../model/textEncoding";

export type BufferNumber = BufferId;
export type WindowId = number;

/** A buffer modified in DevHub whose file changed on disk too (F10's W12). */
export interface Conflict {
  /** The hash of the disk version it conflicts with. */
  readonly diskHash: string;
}

/**
 * A list's own (`kind: "list"`, P2's result list): its name and its text
 * (`<CR>` on a line opens it in the Editor window last used). It is kept
 * in the session, so a list survives `:restart` as it was made.
 */
export interface ListContent {
  readonly title: string;
  readonly text: string;
  /** An extension's list buffer (`editor.listBuffer`): its text's language. */
  readonly language?: string;
  /** An extension's list buffer: a window on its last line stays there as text is appended. */
  readonly follow?: boolean;
  /**
   * A command's output buffer (`output.ts`): the command that made it
   * (`:ls`, `:lsp info`), one buffer per command, its text replaced at
   * each run.
   */
  readonly output?: string;
  /** An output about one buffer (`:lsp info`'s): that buffer, whose state it follows. */
  readonly about?: BufferNumber;
}

export interface BufferEntry {
  readonly number: BufferNumber;
  /**
   * `list`: a buffer of no file whose text is made with it (`ListContent`),
   * read-only, shown by its title. `preview`: the Markdown preview (`docs/editor.md` "Markdown preview"),
   * read-only, drawn by the page from the window it is bound to (`previewOf`).
   * `lspTrace`: the LSP trace (`docs/editor-extensions.md` "The LSP
   * trace"), read-only, drawn by the page from the hosts' records.
   * `files`: the file tree (`fileTree.ts`), drawn by the page.
   */
  readonly kind:
    | "file"
    | "untitled"
    | "list"
    | "preview"
    | "lspTrace"
    | "files";
  /**
   * A file's absolute path, normalised (`normalisePath`): on the
   * Workspace's machine, or in its container with `on`.
   */
  readonly path?: string;
  /**
   * `toolchain`: a **container file** (`container-workspaces.md` "Path
   * mapping"), read, written and polled through the Workspace's toolchain:
   * `FileRef.on`. Absent: the machine's, as every other file is.
   */
  readonly on?: "toolchain";
  /**
   * A `preview`: the Editor window it is bound to, whose Markdown buffer
   * it draws (`session/preview.ts`). It belongs to no buffer.
   */
  readonly previewOf?: WindowId;
  /** In the buffer list (`:ls`); `:bd` unlists. */
  readonly listed: boolean;
  /** It has a text model. Every buffer some window shows is loaded. */
  readonly loaded: boolean;
  readonly modified: boolean;
  /**
   * A write of its text is queued or under way (`:w`, `:sav`): `modified`
   * is about to clear once it lands. Set by the page's live session. A quit
   * that finds it waits for the write (`quitAfterWrites`).
   */
  readonly writing?: boolean;
  /** Not modifiable (`-` in `:ls`). */
  readonly readOnly?: boolean;
  readonly conflict?: Conflict;
  /** The primary cursor, last known (`:ls`'s `line N`, where a new window starts). */
  readonly lastCursor?: Pos;
  /** A list's title, text and window (`kind: "list"` alone). */
  readonly list?: ListContent;
}

export interface Win {
  readonly id: WindowId;
  readonly buffer: BufferNumber;
  /** `#`, `CTRL-^`: the buffer this window showed before. A split starts with its window's. */
  readonly alternate?: BufferNumber;
  /**
   * Where the cursors were in each buffer this window showed, as the page
   * last noted them (`noteCursors`). A window coming back to a buffer
   * starts there (`cursorsFor`).
   */
  readonly cursorsByBuffer: ReadonlyMap<BufferNumber, CursorPlaces>;
}

export interface Session {
  /** The Workspace's folder: Vim's cwd, which `:ls` names files relative to. */
  readonly root: string;
  readonly buffers: ReadonlyMap<BufferNumber, BufferEntry>;
  /** Every window, each the subject of one place of the layout tree. */
  readonly windows: ReadonlyMap<WindowId, Win>;
  /** The window of the tree's focused place; none while no window is. */
  readonly current?: WindowId;
  /** The next numbers to give: never lowered. */
  readonly next: {
    readonly buffer: BufferNumber;
    readonly window: WindowId;
  };
}

export type Effect =
  /** Make the buffer's text model: read its file, or an empty one. */
  | { readonly type: "loadBuffer"; readonly buffer: BufferNumber }
  /** Dispose the buffer's text model; `discard`: it was modified, and its changes are dropped. */
  | {
      readonly type: "unloadBuffer";
      readonly buffer: BufferNumber;
      readonly discard: boolean;
    }
  /** The buffer is gone from the session (after its unload): drop what is kept for it. */
  | { readonly type: "wipeBuffer"; readonly buffer: BufferNumber }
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
   * Write the buffer to its file (F10, `:w`): main checks the hash the
   * buffer was read at first (`E949`), unless `force` (`:w!`). The page
   * says how it went once main answers.
   */
  | {
      readonly type: "writeBuffer";
      readonly buffer: BufferNumber;
      readonly force: boolean;
    }
  /**
   * Put the window's cursor at `at` in the buffer it shows (`openPath`'s
   * `at`): a window whose engine goes on (it showed the buffer already)
   * does not read `cursorsByBuffer` again, so the page places it.
   */
  | {
      readonly type: "placeCursor";
      readonly window: WindowId;
      readonly at: Pos;
    }
  /** Take the file's text from disk again (F10, E3's `:e!`): one undo step, the changes one `u` away. */
  | {
      readonly type: "reloadBuffer";
      readonly buffer: BufferNumber;
      /** `:reopen`: read in this encoding, not the one found. */
      readonly encoding?: TextEncoding;
    }
  /** A list buffer's text was replaced (`list.text`, an output run again): its model takes it. */
  | { readonly type: "listText"; readonly buffer: BufferNumber }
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
      readonly buffer: BufferNumber;
      readonly path: string;
      readonly spans?: readonly {
        readonly start: number;
        readonly end: number;
      }[];
      readonly append: boolean;
      readonly force: boolean;
      readonly rename: boolean;
    }
  /**
   * Read the file `path` into the buffer below each line of `after` (E3's
   * `:r`; 0 is above the first line), as one undo step, the cursors on the
   * first line of each insertion. A file that cannot be read says so (E484).
   */
  | {
      readonly type: "readFileInto";
      readonly buffer: BufferNumber;
      readonly path: string;
      readonly after: readonly number[];
    }
  /**
   * A quit that waited for the writes before it in the same command line
   * (`:wq`, `:wqa`, `:xa`, `ZZ`, `:w | q`): once every write in flight has
   * landed, `:q` of `window` (`all` false) or `:qa`, as they are then,
   * `force` as the command had it. If a write failed, it does not happen:
   * the write has said why. The effect comes after the writes it waits for.
   */
  | {
      readonly type: "quitAfterWrites";
      readonly all: boolean;
      readonly window?: WindowId;
      readonly force: boolean;
    }
  /**
   * `:restart`: reload the Editor page, last of a step's
   * effects. The page sends what it has not sent yet as it goes, and main
   * gives the reloaded page the session and the modified buffers
   * (`editor.md` "Hot exit").
   */
  | { readonly type: "restartEditor" };

export interface Step {
  readonly session: Session;
  readonly effects: readonly Effect[];
  /** The command fails with this message (`E37: …`). `session` and `effects` still apply. */
  readonly error?: string;
  /** The command fails with no message (Vim's beep). */
  readonly beep?: boolean;
  /** A message to show; the command does not fail. */
  readonly message?: string;
}

// ---- steps ------------------------------------------------------------------------

export function ok(session: Session, effects: readonly Effect[] = []): Step {
  return { session, effects };
}

/** Nothing changes, and the command fails with `error`. */
export function failed(session: Session, error: string): Step {
  return { session, effects: [], error };
}

/** Nothing changes, and the command fails with no message. */
export function beep(session: Session): Step {
  return { session, effects: [], beep: true };
}

/** `step`, then `next` on its session, the effects of both; stops at a failed step. */
export function andThen(step: Step, next: (session: Session) => Step): Step {
  if (isFailed(step)) return step;
  const after = next(step.session);
  return {
    ...after,
    effects: [...step.effects, ...after.effects],
    message: after.message ?? step.message,
  };
}

export function isFailed(step: Step): boolean {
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
export function pane(...words: string[]): Effect {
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

export function bufferOf(session: Session, buffer: BufferNumber): BufferEntry {
  const entry = session.buffers.get(buffer);
  if (!entry) throw new Error(`session: there is no buffer ${String(buffer)}`);
  return entry;
}

/** The current window's buffer (`%`). */
export function currentBuffer(session: Session): BufferEntry {
  return bufferOf(session, currentWindow(session).buffer);
}

/** The windows that show `buffer`: the current one first, then the others as they were made. */
export function windowsShowing(
  session: Session,
  buffer: BufferNumber,
): WindowId[] {
  const shows = [...session.windows.values()]
    .filter((win) => win.buffer === buffer)
    .map((win) => win.id);
  const current = session.current;
  return current !== undefined && shows.includes(current)
    ? [current, ...shows.filter((one) => one !== current)]
    : shows;
}

/** Some window shows it (`a` in `:ls`). */
export function isShown(session: Session, buffer: BufferNumber): boolean {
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
  return last && { cursors: [{ head: last, anchor: last }], primary: 0 };
}

// ---- names --------------------------------------------------------------------------

/** `path` absolute (relative ones are from `root`), with `.` `..` and doubled `/` gone. */
export function normalisePath(root: string, path: string): string {
  const full = path.startsWith("/") ? path : `${root}/${path}`;
  const parts: string[] = [];
  for (const part of full.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") parts.pop();
    else parts.push(part);
  }
  return `/${parts.join("/")}`;
}

/** A file buffer's `FileRef`: its side and its path. */
export function fileRefOf(
  entry: BufferEntry,
): { readonly on: "machine" | "toolchain"; readonly path: string } | undefined {
  if (entry.kind !== "file" || entry.path === undefined) return undefined;
  return { on: entry.on ?? "machine", path: entry.path };
}

/** A file buffer's path when it is the machine's: what has no meaning for a container file (the tree, extensions, `--wait`). */
export function machinePath(
  entry: BufferEntry | undefined,
): string | undefined {
  return entry?.on === undefined ? entry?.path : undefined;
}

/** A buffer's name (`bufferTitle`, the one rule main reads kept windows by). */
export function bufferName(session: Session, entry: BufferEntry): string {
  return bufferTitle(entry, normalisePath("/", session.root));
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
  buffer: BufferNumber,
  effects: Effect[],
): Session {
  const entry = bufferOf(session, buffer);
  if (entry.loaded) return session;
  effects.push({ type: "loadBuffer", buffer });
  return withBuffer(session, { ...entry, loaded: true });
}

/** A new buffer entry, numbered; not loaded. */
export function addEntry(
  session: Session,
  entry: Omit<BufferEntry, "number" | "loaded" | "modified" | "listed"> &
    Partial<Pick<BufferEntry, "listed">>,
): { readonly session: Session; readonly buffer: BufferNumber } {
  const number = session.next.buffer;
  const added = withBuffer(session, {
    listed: true,
    ...entry,
    number,
    loaded: false,
    modified: false,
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
export function emptySession(root: string, after?: Session["next"]): Step {
  return ok({
    root,
    buffers: new Map(),
    windows: new Map(),
    next: after ?? { buffer: 1, window: 1 },
  });
}
