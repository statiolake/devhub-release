/**
 * The session: the pure model of the whole editor of one Workspace
 * (`docs/editor.md` "Buffers, windows, tab pages"). Frozen by F8.
 *
 * Buffers are numbered from 1 and a number is never given again (not after
 * `:bw`, not after `:qa`). Windows live in `windows`; each tab page's
 * layout tree places some of them, and every window is in exactly one tab
 * page's layout. The current window is the current tab page's `current`.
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

import { windowsOf as windowsInOrder, type LayoutNode } from "./layout";
import type { BufferId, CursorPlaces, Pos } from "../core/types";

export type BufferNumber = BufferId;
export type WindowId = number;
export type TabId = number;

/** A buffer modified in DevHub whose file changed on disk too (F10's W12). */
export interface Conflict {
  /** The hash of the disk version it conflicts with. */
  readonly diskHash: string;
}

/**
 * A list's own (`kind: "list"`, P2's result list): its name, its text, and
 * the window it was sent from (where `<CR>` on a line opens it). It is kept
 * in the session, so a list survives `:restart` as it was made.
 */
export interface ListContent {
  readonly title: string;
  readonly text: string;
  readonly from?: WindowId;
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

/**
 * An extension's page shown as a buffer (`kind: "page"`): the extension
 * by its repository and the page's title (the manifest's, kept so `:ls` and
 * a restart name it before the part answers). Its `ui` part draws it.
 */
export interface PageContent {
  readonly extension: string;
  readonly title: string;
}

export interface BufferEntry {
  readonly number: BufferNumber;
  /**
   * `list`: a buffer of no file whose text is made with it (`ListContent`),
   * read-only, shown by its title. `page`: an extension's page
   * (`PageContent`), read-only, drawn by its `ui` part, not by Monaco.
   * `preview`: the Markdown preview (`docs/editor.md` "Markdown preview"),
   * read-only, drawn by the page from the Markdown buffer it follows.
   * `lspTrace`: the LSP trace (`docs/editor-extensions.md` "The LSP
   * trace"), read-only, drawn by the page from the hosts' records.
   */
  readonly kind: "file" | "untitled" | "page" | "list" | "preview" | "lspTrace";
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
  /** The extension and title of a page (`kind: "page"` alone). */
  readonly page?: PageContent;
}

export interface TabPage {
  readonly id: TabId;
  readonly layout: LayoutNode;
  readonly current: WindowId;
  /** `CTRL-W p`'s window. */
  readonly previous?: WindowId;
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
  readonly windows: ReadonlyMap<WindowId, Win>;
  readonly tabPages: readonly TabPage[];
  /** The index of the current tab page. */
  readonly currentTab: number;
  /** The next numbers to give: never lowered. */
  readonly next: {
    readonly buffer: BufferNumber;
    readonly window: WindowId;
    readonly tab: TabId;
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
  | { readonly type: "reloadBuffer"; readonly buffer: BufferNumber }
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

export function currentTabPage(session: Session): TabPage {
  return session.tabPages[session.currentTab];
}

export function currentWindowId(session: Session): WindowId {
  return currentTabPage(session).current;
}

export function windowOf(session: Session, window: WindowId): Win {
  const win = session.windows.get(window);
  if (!win) throw new Error(`session: there is no window ${String(window)}`);
  return win;
}

export function currentWindow(session: Session): Win {
  return windowOf(session, currentWindowId(session));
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

/** The windows of one tab page, in Vim's order. */
export function tabWindows(tab: TabPage): WindowId[] {
  return windowsInOrder(tab.layout);
}

/** The index of the tab page `window` is in. */
export function tabIndexOf(session: Session, window: WindowId): number {
  const index = session.tabPages.findIndex((t) =>
    windowsInOrder(t.layout).includes(window),
  );
  if (index < 0) {
    throw new Error(`session: window ${String(window)} is in no tab page`);
  }
  return index;
}

/** The windows that show `buffer`, in every tab page: the current tab page's first, each in Vim's order. */
export function windowsShowing(
  session: Session,
  buffer: BufferNumber,
): WindowId[] {
  const order = [
    session.currentTab,
    ...session.tabPages
      .map((_, i) => i)
      .filter((i) => i !== session.currentTab),
  ];
  return order.flatMap((i) =>
    windowsInOrder(session.tabPages[i].layout).filter(
      (w) => windowOf(session, w).buffer === buffer,
    ),
  );
}

/** Some window of some tab page shows it (`a` in `:ls`). */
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

/** The name Vim gives a buffer without a file. */
export const NO_NAME = "[無名]";

/** The Markdown preview's name (`:ls`, its tab and window title). */
export const PREVIEW_NAME = "Markdown プレビュー";
export const LSP_TRACE_NAME = "LSP トレース";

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

/** How a container file is named: `:e container:/etc/hosts`, and its buffer's name. */
export const CONTAINER_PREFIX = "container:";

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

/**
 * The name `:ls` shows and `:b {name}` matches: a file relative to the root
 * when it is under it; a container file as `:e` takes it,
 * `container:/etc/hosts`.
 */
export function bufferName(session: Session, entry: BufferEntry): string {
  if (entry.list !== undefined) return entry.list.title;
  if (entry.page !== undefined) return entry.page.title;
  if (entry.kind === "preview") return PREVIEW_NAME;
  if (entry.kind === "lspTrace") return LSP_TRACE_NAME;
  if (entry.path === undefined) return NO_NAME;
  if (entry.on === "toolchain") return `${CONTAINER_PREFIX}${entry.path}`;
  const root = normalisePath("/", session.root);
  const prefix = root === "/" ? "/" : `${root}/`;
  return entry.path.startsWith(prefix)
    ? entry.path.slice(prefix.length)
    : entry.path;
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

export function withTab(
  session: Session,
  index: number,
  tab: TabPage,
): Session {
  const tabPages = session.tabPages.map((t, i) => (i === index ? tab : t));
  return { ...session, tabPages };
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

/** A new window entry showing `buffer` (not yet in any layout). */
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
 * A session with one tab page and one window on an empty untitled buffer:
 * the start, and what `:qa` returns to (`quitAll`). `next` carries on from
 * `after`, so no number is given twice.
 */
export function emptySession(root: string, after?: Session["next"]): Step {
  const next = after ?? { buffer: 1, window: 1, tab: 1 };
  const buffer = next.buffer;
  const window = next.window;
  const session: Session = {
    root,
    buffers: new Map([
      [
        buffer,
        {
          number: buffer,
          kind: "untitled",
          listed: true,
          loaded: true,
          modified: false,
        },
      ],
    ]),
    windows: new Map([
      [window, { id: window, buffer, cursorsByBuffer: new Map() }],
    ]),
    tabPages: [
      { id: next.tab, layout: { kind: "window", window }, current: window },
    ],
    currentTab: 0,
    next: { buffer: buffer + 1, window: window + 1, tab: next.tab + 1 },
  };
  return ok(session, [
    { type: "loadBuffer", buffer },
    { type: "openWindow", window },
  ]);
}
