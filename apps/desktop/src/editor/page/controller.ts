/**
 * The Editor page's controller (`docs/editor.md` "Buffers, windows, tab
 * pages", "The view: Monaco"): the session, one text model per loaded
 * buffer, and one Monaco editor with its engine per window of the current
 * tab page, laid out from `layoutRects` (`frames.ts`).
 *
 * - **The session** is a `SessionStore` every engine is given
 *   (`createEngine({ session })`). A step's effects are queued while the
 *   command that applied it is still running and carried out once its
 *   engine call returns (`settle`): a window closed or rebuilt mid-command
 *   would otherwise lose its editor under the engine still using it.
 * - **One store per Workspace's editor, shared by every engine**
 *   (`createEngine({ shared })`): the registers, the options and the
 *   feature state (`defineState`). Engine-scope state (file marks, the last
 *   search, the last `f`, macros, `lastVisual`) is the editor's, not a
 *   window's: a second window, or a window's new engine after its buffer
 *   changed, sees the same; buffer-scope state stays per buffer, by its
 *   number. The editor's too (`EditorHub`): `.`'s last change, `".`, the
 *   macro being recorded, and the buffer changes, which the hooks hear
 *   once per buffer however many windows show it. What stays per engine is
 *   the engine's own (the pending keys, the mode, the cursors).
 * - **An engine exists while its window's editor does**: for the current
 *   tab page's windows. Leaving a tab page notes each window's cursors and
 *   view state and disposes its editor and engine; coming back makes them
 *   again from the session (`cursorsFor`) and restores the view state.
 *   `openWindow { from }` starts the new window with the view state of the
 *   one it was split from.
 * - **A window gets a new engine** when the buffer it shows changes, and
 *   when its buffer is unloaded and loaded again in one step (a new text
 *   model under the same number: `loaded.gen`).
 * - **After every command** the window's cursors are noted
 *   (`noteCursors`) and every buffer's modified flag set from its model
 *   (`setModified`: the alternative version id against the one it was
 *   loaded at, so undoing back to it clears `[+]`).
 * - **Keys fed after a step that changes the current window** (a macro's
 *   `<C-w>j` then `dd`, `:normal`, the rest of an ex line `:sp | s/a/b/`)
 *   go on in the new current window's engine (`elsewhere`): the session
 *   is carried out there and then, mid-command, so a new window has its
 *   engine; the editors and models it leaves are disposed only once the
 *   outermost command is done (the engines on the call stack still use
 *   them). A window whose file is still being read takes none: the rest
 *   fails, said so, rather than run on a text the read replaces.
 *
 * - **Files** (F10, `files.ts`): a file buffer's model starts empty and
 *   takes the file's text when main's read answers (`setValue`, so its undo
 *   starts there), and its windows get new engines at the session's
 *   cursors. Keys typed meanwhile wait for it. `writeBuffer` sends the text
 *   with the hash it was read at; a change on disk is carried out by the
 *   external-change policy (`externalChange`): a reload as one undo step
 *   with every window's cursors carried through, W12's conflict, E211.
 *   Main is told the files to follow and the modified buffers' names.
 *   E3's `writeFile` (`:w {file}`, `:w >>`, `:[range]w`, `:sav`) reads the
 *   target first (`E13` when it is there and not forced; an append is its
 *   text and the lines, written at the hash read) and only `rename` makes
 *   the buffer that file, saved; `readFileInto` (`:r`) inserts the file's
 *   lines as one undo step, the cursors on the first of each. `~` is the
 *   machine's home (`EditorStartWire.home`, `machineHome`).
 */

import { builtinRegistry } from "../core/builtins";
import type { CompletionSource, DirectoryEntry } from "../core/cmdlineComplete";
import {
  appendText,
  fileLines,
  machineHome,
  insertLines,
  rangeText,
  relativeTo,
} from "../core/fileNames";
import { cursorsThrough, reload } from "../core/reload";
import { clampPos } from "../core/cursors";
import type { Engine, Message } from "../core/engine";
import {
  cmdlineEnv,
  createEngine,
  EditorHub,
  StateStore,
  type Services,
  type ServicesHandoff,
  type SharedServices,
} from "../core/execute";
import type { CmdlineEnv, CmdlineKind } from "../core/cmdline";
import {
  endIncsearch,
  followScroll,
  showIncsearch,
  type HighlightHost,
} from "../core/actions/highlight";
import { OptionStore } from "../core/optionStore";
import { RegisterStore, type ClipboardPort } from "../core/registers";
import { lastSearch } from "../core/search";
import type { CursorPlaces, Key, TextEdit } from "../core/types";
import type { Disposable, ContentChange } from "../core/buffer";
import type {
  CommandContext,
  Question,
  ShellHost,
  ShellOutcome,
  ShellRequest,
} from "../core/context";
import {
  endSubstitutePreview,
  showSubstitutePreview,
  substituteLinePreview,
} from "../core/ex/commands/substitute";
import { MonacoBuffer } from "../monaco/buffer";
import type { InputTarget } from "../monaco/input";
import { monaco } from "../monaco/load";
import { listenMouse } from "../monaco/mouse";
import { editorOptions, sizeClass, windowOptions } from "../monaco/options";
import { MonacoView } from "../monaco/view";
import {
  listBuffers,
  setModified,
  noteCursors,
  updateBuffer,
} from "../session/buffers";
import { SessionStore, type WindowGeometry } from "../session/host";
import type { Direction, Rect } from "../session/layout";
import {
  bufferName,
  bufferOf,
  currentTabPage,
  currentWindow,
  currentWindowId,
  cursorsFor,
  tabWindows,
  type BufferEntry,
  ok,
  type BufferNumber,
  type Effect,
  type Session,
  type Step,
  type WindowId,
  withBuffer,
} from "../session/model";
import { parseSession, serializeSession } from "../session/persist";
import { quitAll } from "../session/quit";
import { goToTab, tabClose } from "../session/tabs";
import { closeWindow, goToWindow } from "../session/windows";
import type {
  EditorFileChangeWire,
  EditorFileReadWire,
  EditorListingWire,
  EditorFileWriteWire,
  EditorFileWrittenWire,
  EditorBackupWire,
  EditorHotExitBufferWire,
  QuickPickRequestWire,
  EditorStartWire,
  EditorThemeWire,
} from "../../ipc/contract";
import {
  conflictMessage,
  externalChange,
  goneMessage,
  loadingFile,
  refusedMessage,
  reloadedMessage,
  Told,
  unwritable,
  writeFailedMessage,
  writtenMessage,
  E949,
  type FileState,
} from "./files";
import {
  pageFrames,
  SEPARATOR_WIDTH,
  WINDOW_TITLE_HEIGHT,
  statusLine,
  tabLineItems,
} from "./frames";
import {
  backupDelayMs,
  hotExitBackup,
  keptBackup,
  placeHotExit,
  restoreFile,
} from "./hotExit";
import { COMMAND_LINE_INPUT } from "./CommandLine";
import { MessageCenter } from "./messages";
import type { PageFrames, StatusBar, StatusLine, TabLineItem } from "./frames";

export const THEME_NAME = "devhub-editor";

/** What the controller needs of the bridge. */
export interface EditorPagePorts {
  saveSession(session: string): void;
  readClipboard(): Promise<string>;
  writeClipboard(text: string): Promise<void>;
  /** `:!` and its kin, on the Workspace's machine (main's `editorHost/shell.ts`). */
  runShell(
    id: number,
    requests: readonly ShellRequest[],
  ): Promise<ShellOutcome>;
  cancelShell(id: number): void;
  /** `large`: even past the large-file confirmation limit (the person said yes). */
  readFile(path: string, large?: boolean): Promise<EditorFileReadWire>;
  /** A question in DevHub's quick pick: the row's index, or -1 when cancelled. */
  ask(request: QuickPickRequestWire): Promise<number | string>;
  writeFile(request: EditorFileWriteWire): Promise<EditorFileWrittenWire>;
  watchFiles(paths: readonly string[]): void;
  tellModified(names: readonly string[]): void;
  /** Hot exit: keep this modified buffer as it is now (`hotExit.ts`). */
  backup(backup: EditorBackupWire): void;
  /** Hot exit: buffer `number` no longer needs keeping. */
  discardBackup(number: BufferNumber): void;
  /** A directory's entries on the Workspace's machine (`<Tab>` completion of file names). */
  listDirectory(path: string): Promise<EditorListingWire>;
}

/** A buffer's text model. */
interface Loaded {
  readonly number: BufferNumber;
  /** A new one once its file is read (`retext`): Monaco decides a model's large-file mode when it makes it. */
  model: monaco.editor.ITextModel;
  /** Which model this is under its number: a new one after unload+load, and once its file is read. */
  gen: number;
  /** The alternative version id the text was read or written at (`DELETED`: never equal). */
  savedAlt: number;
  /** A file buffer's disk version (`files.ts`); none for an untitled one. */
  file?: FileState;
}

/**
 * The saved alternative version of a buffer whose saved text no version of
 * its model is: its file was deleted (E211), or it was made again from a
 * text it was not saved at (`:r` past the large-file threshold). It is
 * modified until written.
 */
const DELETED = -1;

/** A window of the current tab page, on screen. */
export interface Mounted {
  readonly window: WindowId;
  readonly buffer: BufferNumber;
  readonly gen: number;
  readonly host: HTMLDivElement;
  readonly editor: monaco.editor.IStandaloneCodeEditor;
  readonly view: MonacoView;
  readonly engine: Engine;
  readonly services: Services;
  readonly lines: EngineBuffer;
  readonly model: monaco.editor.ITextModel;
  readonly disposables: monaco.IDisposable[];
}

/** A window's view state, kept while it has no editor. */
interface KeptView {
  readonly buffer: BufferNumber;
  readonly gen: number;
  readonly state: monaco.editor.ICodeEditorViewState | null;
}

/**
 * The `TextBuffer` one engine is given: the buffer's model, with the
 * engine's content listener ended when the engine is (an engine has no
 * `dispose`; its listener would otherwise outlive it on a model that does).
 */
class EngineBuffer extends MonacoBuffer {
  private readonly listeners: Disposable[] = [];

  override onDidChangeContent(
    listener: (change: ContentChange) => void,
  ): Disposable {
    const subscription = super.onDidChangeContent(listener);
    this.listeners.push(subscription);
    return subscription;
  }

  dispose(): void {
    for (const one of this.listeners.splice(0)) one.dispose();
  }
}

/** What the page's chrome draws: the frames, the tab strip, the window titles, the status bar, the command input. */
export interface Chrome {
  readonly frames: PageFrames;
  /** Each window's, for its title (with splits). */
  readonly status: ReadonlyMap<WindowId, StatusLine>;
  /** The current window's, with the file's language, indent and line ends. */
  readonly statusBar: StatusBar | undefined;
  readonly tabs: readonly TabLineItem[];
  /** The command line the current engine waits for, by its first character. */
  readonly awaited: ":" | "/" | "?" | undefined;
  /** What that command line starts with (`'<,'>`). */
  readonly lineStart: string;
  /** The one-line message shown (`messages.ts`). */
  readonly message: Message | undefined;
  /** The panel's message (a listing, an output), while it is open. */
  readonly pager: Message | undefined;
  /** What the current engine asks (`:s///c`), shown as a notification while it waits. */
  readonly question: Question | undefined;
}

/** The language of a file, by its name; plain text without one. */
function languageFor(entry: BufferEntry): string {
  return languageForPath(entry.path);
}

/** The language of the file at `path` (the picker's preview too). */
export function languageForPath(path: string | undefined): string {
  if (path === undefined) return "plaintext";
  const name = path.slice(path.lastIndexOf("/") + 1).toLowerCase();
  for (const language of monaco.languages.getLanguages()) {
    if (
      language.extensions?.some((ext) => name.endsWith(ext.toLowerCase())) ||
      language.filenames?.some((file) => file.toLowerCase() === name)
    ) {
      return language.id;
    }
  }
  return "plaintext";
}

/** Whether Monaco made `model` in its large-file mode (`docs/editor.md` "Large files"). */
/** The size class of a text (`sizeClass`), its lines counted. */
function textClass(text: string): "large" | "simple" | "advanced" {
  let lines = 1;
  for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1))
    lines++;
  return sizeClass(lines, text.length);
}

function isLargeModel(model: monaco.editor.ITextModel): boolean {
  return (
    model as unknown as { isTooLargeForTokenization(): boolean }
  ).isTooLargeForTokenization();
}

/** The status bar's note on a large file: what is off, as VS Code's notification says it. */
const LARGE_FILE_NOTE = {
  label: "Large File",
  detail:
    "Syntax highlighting, wrapping and folding are turned off for this large file to keep the Editor responsive.",
};

/** The current window, if the session has one yet. */
const currentWindowOf = (session: Session) =>
  session.windows.get(currentWindowId(session));

const places = (set: CursorPlaces): CursorPlaces => ({
  cursors: set.cursors.map((c) => ({ head: c.head, anchor: c.anchor })),
  primary: set.primary,
});

/** The buffers a write of is queued or under way, whose `modified` it is about to clear. */
function writtenBuffers(
  queue: readonly Effect[],
  inflight: ReadonlyMap<unknown, BufferNumber>,
): ReadonlySet<BufferNumber> {
  const set = new Set<BufferNumber>(inflight.values());
  for (const e of queue) {
    if (e.type === "writeBuffer" || (e.type === "writeFile" && e.rename)) {
      set.add(e.buffer);
    }
  }
  return set;
}

export class EditorController {
  readonly store: SessionStore;
  /** Every effect waiting for the running command to end. */
  private readonly queue: Effect[] = [];
  /** The writes under way, by buffer: what a quit after them waits for. */
  private readonly inflight = new Map<Promise<boolean>, BufferNumber>();
  private readonly models = new Map<BufferNumber, Loaded>();
  private generation = 0;
  private readonly mounted = new Map<WindowId, Mounted>();
  private readonly kept = new Map<WindowId, KeptView>();
  private readonly registry = builtinRegistry();
  private readonly shared: SharedServices;
  private readonly listeners = new Set<() => void>();
  private chromeNow: Chrome | undefined;
  private size: Rect;
  private theme: EditorThemeWire;
  /** The command running (outermost). */
  private running: { m: Mounted } | undefined;
  /** The engines the running command's fed keys went on in (`elsewhere`). */
  private readonly handedTo = new Set<Mounted>();
  /** Left mid-command (`elsewhere`): unmounted and disposed once the command is done. */
  private readonly later: {
    unmount: Mounted[];
    dispose: Loaded[];
    restart: boolean;
  } = { unmount: [], dispose: [], restart: false };
  private depth = 0;
  private savedSession: string | undefined;
  private saveTimer: ReturnType<typeof setTimeout> | undefined;
  /** The system clipboard as the page keeps its copy (`ClipboardPort.read` is synchronous). */
  private clipboardText = "";
  private clipboardSeq = 0;
  /** Changes to a model made outside an engine call: none may happen. */
  outsideChanges = 0;
  /** IME (and drop) commits given to an engine. */
  commits = 0;
  private inside = 0;
  composing = false;
  /** The message row and the pager. */
  readonly messages = new MessageCenter();
  /** Where the current window was scrolled when a search line opened (`<Esc>` goes back). */
  private lineScroll: { top: number; left: number } | undefined;
  /** Inputs that came while the current window's file was being read: given once it is. */
  private readonly held: (() => void)[] = [];
  private giving = false;
  private readonly watched: Told;
  private readonly modifiedNames: Told;
  /** Hot exit's kept buffers not restored yet, by the buffer each restores (`hotExit.ts`). */
  private readonly restores = new Map<BufferNumber, EditorHotExitBufferWire>();
  /** What the modified buffers were when hot exit was last sent: their versions, not their texts. */
  /** What main keeps of each buffer number (`backupKey`; `kept:N`: record N as it was kept). */
  private readonly backedUp = new Map<BufferNumber, string>();
  /** The backups waiting their delay (`backupDelayMs`), by buffer, with the key they will send. */
  private readonly backupDue = new Map<
    BufferNumber,
    { readonly key: string; readonly timer: ReturnType<typeof setTimeout> }
  >();

  constructor(
    private readonly windowsEl: HTMLElement,
    start: EditorStartWire,
    theme: EditorThemeWire,
    private readonly ports: EditorPagePorts,
  ) {
    this.theme = theme;
    // The page gaining or losing the focus (another pane, the window): the
    // current window's caret is filled or hollow (`syncActive`).
    const frame = windowsEl.ownerDocument.defaultView;
    for (const type of ["focus", "blur"]) {
      frame?.addEventListener(type, () => {
        this.syncActive();
      });
    }
    this.size = { x: 0, y: 0, width: 0, height: 0 };
    this.watched = new Told((paths) => {
      this.ports.watchFiles(paths);
    });
    this.modifiedNames = new Told((names) => {
      this.ports.tellModified(names);
    });
    const clipboard: ClipboardPort = {
      read: () => this.clipboardText,
      write: (text) => {
        this.clipboardText = text;
        this.clipboardSeq += 1;
        void this.ports.writeClipboard(text).then(() => {
          this.refreshClipboard();
        });
      },
    };
    const state = new StateStore();
    state.set(machineHome, 0, start.home);
    const hub = new EditorHub();
    // A change no command made (an IME commit Monaco typed, a reload) is
    // the current window's, when it shows the buffer.
    hub.fallback = (buffer) => {
      const m = this.mounted.get(currentWindowId(this.store.state));
      return m?.buffer === buffer ? m.engine : undefined;
    };
    // `bomb`: the file's, as it was read (`FileState.bom`).
    const options = new OptionStore(this.registry);
    options.provide("bomb", (buffer) => this.models.get(buffer.id)?.file?.bom);
    this.shared = {
      hub,
      registers: new RegisterStore(clipboard, {
        // `"/`: the last search, which is the editor's (engine-scope state
        // in the shared store).
        lastSearch: () =>
          state.get(lastSearch, currentWindowOf(this.store.state)?.buffer ?? 0)
            ?.pattern,
        lastInserted: () => hub.engines.lastInserted,
        fileName: () => {
          const s = this.store.state;
          const entry = bufferOf(
            s,
            (s.windows.get(currentWindowId(s)) ?? { buffer: 0 }).buffer,
          );
          return entry.path === undefined ? undefined : bufferName(s, entry);
        },
      }),
      options,
      state,
    };
    const parsed: Step = parseSession(start.session, start.root);
    // Hot exit: the kept buffers placed in the session, loaded, restored as
    // their models are made (untitled) or their files read.
    const kept = placeHotExit(parsed.session, start.hotExit ?? []);
    for (const record of start.hotExit ?? [])
      this.backedUp.set(record.number, `kept:${String(record.number)}`);
    for (const [number, record] of kept.placed)
      this.restores.set(number, record);
    const initial: Step = ok(kept.step.session, [
      ...parsed.effects,
      ...kept.step.effects,
    ]);
    // `[editor.options]`: what the options refuse is said, the rest applies.
    const refused = this.shared.options
      .startup(start.options)
      .map((text) => `[editor.options] ${text}`);
    if (refused.length === 1) {
      this.messages.shown = { text: refused[0], error: true };
    } else if (refused.length > 1) {
      this.messages.pager = { text: refused.join("\n"), error: true };
    }
    this.store = new SessionStore(
      initial,
      (effects) => {
        this.queue.push(...effects);
      },
      {
        // A command reads each buffer's modified state as its text has it
        // now (`:s/a/b/ | x`, `… | qa`), not as the last command left it.
        live: (session) => this.liveModified(session),
        geometry: () => this.geometry(),
        pastEdge: (direction) => this.pastEdge(direction),
      },
    );
    this.savedSession = start.session;
    const current = () => this.current();
    this.target = {
      get mode() {
        return current().engine.mode;
      },
      get awaitsChar() {
        return current().engine.awaitsChar;
      },
      handleKey: (key: Key) => {
        // The command line or the pager lost the focus (a click into a
        // window): the key is theirs, which take the focus back.
        const waiting = this.shellWaiting();
        if (waiting) {
          // Windows share buffers: while a shell command runs nothing is typed.
          if (key === "<C-c>")
            this.run(waiting, () => waiting.engine.interrupt());
          return;
        }
        // A question (`:s///c`) takes every key until it is answered.
        const asking = this.asking();
        if (asking) {
          this.run(asking, () => {
            asking.engine.handleKey(key);
          });
          return;
        }
        if (this.giveBackFocus()) return;
        if (this.holding(() => this.target.handleKey(key))) return;
        // An error's notification goes with the next key, as VS Code's
        // toasts go with Esc: it lies over the text (decision 9).
        if (this.messages.shown?.error === true) {
          this.messages.shown = undefined;
          this.chromeNow = undefined;
        }
        const m = current();
        this.run(m, () => {
          m.engine.handleKey(key);
        });
      },
      handleCommit: (text: string) => {
        if (this.shellWaiting() || this.asking()) return;
        if (this.giveBackFocus()) return;
        if (this.holding(() => this.target.handleCommit(text))) return;
        this.commits += 1;
        const m = current();
        this.run(m, () => {
          m.engine.handleCommit(text);
        });
      },
    };
    // As after a command: restored untitled buffers are modified.
    this.afterCommand(undefined);
    this.refreshClipboard();
  }

  // ---- what the page reads -----------------------------------------------------

  get session(): Session {
    return this.store.state;
  }

  /** The current window's editor and engine. */
  current(): Mounted {
    const m = this.mounted.get(currentWindowId(this.store.state));
    if (!m) throw new Error("the editor page has no current window on screen");
    return m;
  }

  /** The text model of a loaded buffer (the picker's preview shows it). */
  modelOf(buffer: BufferNumber): monaco.editor.ITextModel | undefined {
    return this.models.get(buffer)?.model;
  }

  /** The editor font the windows are drawn in. */
  get editorFont(): { readonly fontFamily: string; readonly fontSize: number } {
    return { fontFamily: this.theme.fontFamily, fontSize: this.theme.fontSize };
  }

  mountedWindows(): ReadonlyMap<WindowId, Mounted> {
    return this.mounted;
  }

  chrome(): Chrome {
    this.chromeNow ??= this.computeChrome();
    return this.chromeNow;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  clipboard(): string {
    return this.clipboardText;
  }

  // ---- input ----------------------------------------------------------------------

  /** What the page's listeners drive: the current window's engine. */
  readonly target: InputTarget;

  handleLine(line: string): void {
    const m = this.current();
    const kind = m.engine.awaitedLine;
    if (kind === "/" || kind === "?") endIncsearch(this.highlightHost(m));
    if (kind === ":") endSubstitutePreview(this.highlightHost(m));
    this.lineScroll = undefined;
    if (kind !== undefined && line !== "") {
      this.messages.expectEcho(`${kind}${line}`);
    }
    this.run(m, () => {
      m.engine.handleLine(line);
    });
  }

  cancelLine(): void {
    const m = this.current();
    const kind = m.engine.awaitedLine;
    if (kind === "/" || kind === "?") {
      endIncsearch(this.highlightHost(m));
      if (this.lineScroll) {
        m.editor.setScrollPosition({
          scrollTop: this.lineScroll.top,
          scrollLeft: this.lineScroll.left,
        });
      }
    }
    if (kind === ":") endSubstitutePreview(this.highlightHost(m));
    this.lineScroll = undefined;
    this.run(m, () => {
      m.engine.cancelLine();
    });
  }

  /**
   * While a command line is typed or the pager is open, the keys are
   * theirs: their element takes the focus again. False when neither is.
   */
  private giveBackFocus(): boolean {
    if (
      this.current().engine.awaitedLine === undefined &&
      this.messages.pager === undefined
    )
      return false;
    this.windowsEl.ownerDocument
      .querySelector<HTMLElement>(`.${COMMAND_LINE_INPUT}`)
      ?.focus();
    return true;
  }

  /** A command line opened: where the window was, for `<Esc>` after an incsearch scrolled it. */
  lineOpened(): void {
    const m = this.current();
    this.lineScroll = {
      top: m.editor.getScrollTop(),
      left: m.editor.getScrollLeft(),
    };
  }

  /** What the command line reads: the histories and the registers (`cmdline.ts`). */
  cmdlineEnv(): CmdlineEnv {
    return cmdlineEnv(this.shared, this.current().lines);
  }

  /** What `:` line completion reads (`core/cmdlineComplete.ts`); `listings` are the directories listed so far. */
  completionSource(
    listings: ReadonlyMap<string, readonly DirectoryEntry[]>,
  ): CompletionSource {
    const state = this.store.state;
    const win = currentWindow(state);
    const pathOf = (n: number): string | undefined =>
      state.buffers.get(n)?.path;
    return {
      registry: this.registry,
      names: {
        root: state.root,
        home: this.shared.state.get(machineHome, 0),
        current: pathOf(win.buffer),
        alternate:
          win.alternate === undefined ? undefined : pathOf(win.alternate),
        ofBuffer: pathOf,
      },
      buffers: () =>
        listBuffers(state)
          .filter((entry) => entry.path !== undefined)
          .map((entry) => ({
            number: entry.number,
            name: bufferName(state, entry),
          })),
      listing: (directory) => listings.get(directory),
    };
  }

  /** A directory's entries for completion; a directory that cannot be listed has none. */
  async listForCompletion(
    directory: string,
  ): Promise<readonly DirectoryEntry[]> {
    const listing = await this.ports.listDirectory(directory);
    return listing.kind === "entries" ? listing.entries : [];
  }

  /** 'incsearch' and 'inccommand': the command line's text changed. */
  previewSearch(kind: CmdlineKind, text: string): void {
    const m = this.current();
    if (kind === ":") {
      this.previewCommand(m, text);
      return;
    }
    const set = m.engine.cursors;
    const start = showIncsearch(
      this.highlightHost(m),
      text,
      kind,
      set.cursors[set.primary].head,
    );
    if (start) m.view.reveal(start, "centerIfOutside");
  }

  /**
   * 'inccommand': a `:s` typed so far shows what it would replace, in the
   * spans its range has now; anything else shows nothing. Reading the line
   * changes nothing: a pattern address does not become the last search,
   * and its errors are not said.
   */
  private previewCommand(m: Mounted, text: string): void {
    const host = this.highlightHost(m);
    const { options, state } = this.shared;
    const ctx: CommandContext = {
      buffer: m.lines,
      view: m.view,
      mode: m.engine.mode,
      cursors: m.engine.cursors,
      count: undefined,
      register: undefined,
      chars: [],
      line: text,
      option: (ref) => options.get(ref.name, m.lines, m.window) as never,
      get: (ref) => state.get(ref, m.lines.id),
      set: () => undefined,
      message: () => undefined,
      table: () => undefined,
      output: () => undefined,
      error: () => undefined,
      fail: () => undefined,
    };
    const preview = substituteLinePreview(ctx, text, this.registry);
    if (preview) showSubstitutePreview(host, preview.spans, preview.args);
    else endSubstitutePreview(host);
  }

  /** The pager closed; `then` is a key for the editor (`:` from the pager). */
  closePager(then?: Key): void {
    this.messages.closePager();
    this.changed();
    this.focus();
    if (then !== undefined) this.target.handleKey(then);
  }

  private highlightHost(m: Mounted): HighlightHost {
    const { options, state } = this.shared;
    return {
      buffer: m.lines,
      view: m.view,
      option: (ref) => options.get(ref.name, m.lines, m.window) as never,
      get: (ref) => state.get(ref, m.lines.id),
      set: (ref, value) => {
        state.set(ref, m.lines.id, value);
      },
    };
  }

  /** A paste's text: the clipboard as the engine reads it. */
  pasted(text: string): void {
    this.clipboardText = text;
    this.clipboardSeq += 1;
    // The event's data can lag the system clipboard on X11 (it is read
    // asynchronously there): the system's, read again, is the truth.
    this.refreshClipboard();
  }

  /** Read the system clipboard again (the page got the focus, a write ended). */
  refreshClipboard(): void {
    const seq = (this.clipboardSeq += 1);
    void this.ports.readClipboard().then((text) => {
      if (seq === this.clipboardSeq) this.clipboardText = text;
    });
  }

  private shellSeq = 0;

  /** The shell of one window's engine: main runs it; the answer is a command of that engine. */
  private shellHost(mountedNow: () => Mounted | undefined): ShellHost {
    return {
      cwd: this.store.state.root,
      fileOf: (id) => {
        const s = this.store.state;
        return s.buffers.get(id)?.path;
      },
      start: (requests, done) => {
        const id = (this.shellSeq += 1);
        void this.ports.runShell(id, requests).then(
          (outcome) => this.answered(mountedNow(), done, outcome),
          (error: unknown) =>
            this.answered(mountedNow(), done, {
              error: `E: ${error instanceof Error ? error.message : String(error)}`,
            }),
        );
        return {
          cancel: () => {
            this.ports.cancelShell(id);
          },
        };
      },
    };
  }

  /** A shell answer for `m`'s engine: a command of its own, unless its window is gone. */
  private answered(
    m: Mounted | undefined,
    done: (outcome: ShellOutcome) => void,
    outcome: ShellOutcome,
  ): void {
    if (m === undefined) return;
    this.run(m, () => {
      done(outcome);
    });
  }

  /** The window whose engine waits for the shell: input is its (CTRL-C) or dropped, page-wide. */
  private shellWaiting(): Mounted | undefined {
    for (const m of this.mounted.values()) if (m.engine.waiting) return m;
    return undefined;
  }

  /**
   * A question (`:s///c`) or a shell command waits: the next key is the
   * editor's, whatever else has the focus (the file tree, `<C-b>`).
   */
  waitsForKey(): boolean {
    return this.asking() !== undefined || this.shellWaiting() !== undefined;
  }

  /** The window whose engine asks a question (`:s///c`): it has the keys, page-wide. */
  private asking(): Mounted | undefined {
    for (const m of this.mounted.values()) {
      if (m.engine.question !== undefined) return m;
    }
    return undefined;
  }

  /** The windows whose question's match is highlighted. */
  private readonly questionLit = new WeakSet<Mounted>();

  /** Highlight what `m`'s question asks about, or no longer. */
  private showQuestion(m: Mounted): void {
    const range = m.engine.question?.range;
    if (range !== undefined) {
      m.view.setHighlights("incsearch", [range]);
      this.questionLit.add(m);
    } else if (this.questionLit.has(m)) {
      m.view.setHighlights("incsearch", []);
      this.questionLit.delete(m);
    }
  }

  /** Run `f` as one engine call of `m`'s: what follows a command follows it. */
  run<T>(m: Mounted, f: () => T): T {
    if (this.depth > 0) return f();
    this.depth += 1;
    this.inside += 1;
    this.running = { m };
    try {
      return f();
    } finally {
      this.depth -= 1;
      this.inside -= 1;
      this.running = undefined;
      this.afterCommand(m);
    }
  }

  /** Something outside the engines changes a model (the probe's `setValue`). */
  outside<T>(f: () => T): T {
    this.inside += 1;
    try {
      return f();
    } finally {
      this.inside -= 1;
    }
  }

  /** Apply a step from outside a command (a click into another window, the probe). */
  apply(step: Step): void {
    this.store.apply(step);
    this.afterCommand(undefined);
  }

  private afterCommand(m: Mounted | undefined): void {
    const ran = m ? [m, ...this.handedTo] : [...this.handedTo];
    this.handedTo.clear();
    for (const one of ran) {
      this.messages.note(one.engine);
      this.showQuestion(one);
      this.noteCursorsOf(one);
    }
    this.store.update((now) => this.liveModified(now));
    this.settle();
  }

  /** `m`'s cursors to the session, while its window still shows its buffer. */
  private noteCursorsOf(m: Mounted): void {
    if (this.mounted.get(m.window) !== m) return;
    const win = this.store.state.windows.get(m.window);
    if (win === undefined || win.buffer !== m.buffer) return;
    this.store.update((now) =>
      noteCursors(now, m.window, places(m.engine.cursors)),
    );
  }

  /**
   * Fed keys or an ex line of `from`'s go on after a command (`Handoff`):
   * undefined while its window is current with it; else the session is
   * carried out now (a split's window gets its engine, a window that came
   * to show another buffer a new one) and the current window's engine
   * takes the rest, unless its file is still being read.
   */
  private elsewhere(from: Mounted): ServicesHandoff {
    const s = this.store.state;
    const id = currentWindowId(s);
    const fresh = (m: Mounted | undefined): m is Mounted => {
      const win = m && s.windows.get(m.window);
      return (
        m !== undefined &&
        win !== undefined &&
        win.buffer === m.buffer &&
        this.models.get(m.buffer)?.gen === m.gen
      );
    };
    let m = this.mounted.get(id);
    if (m === from && fresh(m)) return undefined;
    if (!fresh(m) || this.queue.length > 0) {
      // A split starts where `from`'s cursors are now.
      this.noteCursorsOf(from);
      this.settle();
      m = this.mounted.get(currentWindowId(this.store.state));
    }
    if (m === undefined || m === from) return undefined;
    if (this.models.get(m.buffer)?.file?.status === "loading") {
      return {
        error: `E: "${this.nameOf(m.buffer)}" is still being read: the rest of the keys do not run`,
      };
    }
    this.handedTo.add(m);
    return { core: m.engine, services: m.services };
  }

  /** `session` with each loaded buffer's `modified` as its model has it. */
  private liveModified(session: Session): Session {
    let s = session;
    for (const loaded of this.models.values()) {
      // A buffer a step unloaded keeps its model until `settle` disposes
      // it: its changes are dropped, it is not modified.
      if (s.buffers.get(loaded.number)?.loaded !== true) continue;
      const modified =
        loaded.model.getAlternativeVersionId() !== loaded.savedAlt;
      s = setModified(s, loaded.number, modified);
      const writing = writtenBuffers(this.queue, this.inflight).has(
        loaded.number,
      );
      if ((s.buffers.get(loaded.number)?.writing ?? false) !== writing) {
        s = updateBuffer(s, loaded.number, { writing: writing || undefined });
      }
    }
    return s;
  }

  /** The windows' area and the current editor's line and cell (`SessionHost.geometry`). */
  private geometry(): WindowGeometry {
    const frames = pageFrames(this.store.state, this.size);
    // The editor of the command running: a split it made has none yet.
    // Every editor has the same font.
    const m = this.running?.m ?? this.current();
    return {
      area: frames.windowArea,
      lineHeight: m.editor.getOption(monaco.editor.EditorOption.lineHeight),
      cellWidth: m.view.cellWidth(),
      frame: { height: WINDOW_TITLE_HEIGHT, width: SEPARATOR_WIDTH },
    };
  }

  /**
   * `CTRL-W h j k l` found no window that way (`SessionHost.pastEdge`):
   * at the left edge an open file tree (FT1) takes the focus, once the
   * command is done (`settle`), and this says true; else it is a beep.
   */
  private pastEdge(direction: Direction): boolean {
    if (direction !== "left" || this.leftOfWindows?.open !== true) return false;
    this.toLeftOfWindows = true;
    return true;
  }

  /** What is left of the windows (the file tree, FT1): past the left edge, it takes the keys. */
  leftOfWindows: { readonly open: boolean; takeFocus(): boolean } | undefined;
  private toLeftOfWindows = false;

  // ---- carrying out the session ------------------------------------------------------

  /** Carry out the queued effects, make the editors match the session, and tell the chrome. */
  private settle(): void {
    const drop: Loaded[] = [];
    const closed = new Set<WindowId>();
    let restart = false;
    const writes: Promise<boolean>[] = [];
    const placements: Extract<Effect, { type: "placeCursor" }>[] = [];
    for (const effect of this.queue.splice(0)) {
      switch (effect.type) {
        case "loadBuffer": {
          if (this.models.has(effect.buffer)) {
            throw new Error(
              `editor page: buffer ${String(effect.buffer)} is loaded already`,
            );
          }
          const loaded = this.makeModel(effect.buffer);
          this.models.set(effect.buffer, loaded);
          if (loaded.file) this.readFile(loaded);
          break;
        }
        case "unloadBuffer": {
          const old = this.models.get(effect.buffer);
          if (old) {
            drop.push(old);
            this.models.delete(effect.buffer);
          }
          break;
        }
        case "wipeBuffer":
          for (const [w, kept] of this.kept) {
            if (kept.buffer === effect.buffer) this.kept.delete(w);
          }
          break;
        case "openWindow": {
          if (effect.from === undefined) break;
          this.shared.options.copyWindow(effect.from, effect.window);
          const from = this.mounted.get(effect.from);
          const state = from
            ? {
                buffer: from.buffer,
                gen: from.gen,
                state: from.editor.saveViewState(),
              }
            : this.kept.get(effect.from);
          if (state) this.kept.set(effect.window, state);
          break;
        }
        case "closeWindow":
          this.kept.delete(effect.window);
          closed.add(effect.window);
          break;
        case "writeBuffer":
          writes.push(
            this.tracked(
              effect.buffer,
              this.writeFile(effect.buffer, effect.force),
            ),
          );
          break;
        case "reloadBuffer":
          this.readFileAgain(effect.buffer);
          break;
        case "writeFile":
          writes.push(
            effect.rename
              ? this.tracked(effect.buffer, this.writeElsewhere(effect))
              : this.writeElsewhere(effect),
          );
          break;
        case "quitAfterWrites":
          this.quitAfter([...this.inflight.keys(), ...writes], effect);
          break;
        case "readFileInto":
          this.readInto(effect);
          break;
        case "restartEditor":
          restart = true;
          break;
        case "placeCursor":
          placements.push(effect);
          break;
      }
    }
    this.reconcile(closed);
    this.syncActive();
    for (const m of this.mounted.values()) this.applyWindowOptions(m);
    if (this.depth > 0) {
      // Mid-command (`elsewhere`): the engines on the call stack still use them.
      this.later.dispose.push(...drop);
      this.later.restart ||= restart;
      restart = false;
    } else {
      for (const old of this.later.unmount.splice(0)) this.unmount(old);
      for (const old of [...this.later.dispose.splice(0), ...drop])
        old.model.dispose();
      restart ||= this.later.restart;
      this.later.restart = false;
    }
    this.layout();
    this.followFocus();
    if (this.toLeftOfWindows) {
      this.toLeftOfWindows = false;
      this.leftOfWindows?.takeFocus();
    }
    this.tellMain();
    this.changed();
    for (const placement of placements) this.placeCursor(placement);
    // `:restart`, last: the page sends what it has not sent on `pagehide`,
    // and main gives the reloaded page the session and the kept buffers.
    if (restart) this.windowsEl.ownerDocument.defaultView?.location.reload();
  }

  /**
   * The keys follow the current window: after a step that changed it (`gt`,
   * `CTRL-W w`, a window closed) its editor takes the focus, so an IME
   * composition types where the engine that hears it is. Not while the
   * command line has it.
   */
  private followFocus(): void {
    // The file tree or a picker has the keys (FT1, P1): nothing takes them from it.
    if (this.keysElsewhere()) return;
    const m = this.mounted.get(currentWindowId(this.store.state));
    if (
      !m ||
      m.engine.awaitedLine !== undefined ||
      this.messages.pager !== undefined
    )
      return;
    if (!m.editor.hasTextFocus()) m.editor.focus();
  }

  private makeModel(number: BufferNumber): Loaded {
    const entry = bufferOf(this.store.state, number);
    // A file's text comes when main has read it (`readFile`); a list's is
    // its own (`ListContent`).
    const model = this.newModel(number, entry.list?.text ?? "", entry);
    this.generation += 1;
    const loaded: Loaded = {
      number,
      model,
      gen: this.generation,
      savedAlt: model.getAlternativeVersionId(),
      ...(entry.kind === "file" && entry.path !== undefined
        ? { file: loadingFile() }
        : {}),
    };
    const kept = this.restores.get(number);
    if (kept !== undefined && entry.kind === "untitled") {
      // Hot exit: its empty text, the kept one on top as one undo step.
      this.restores.delete(number);
      this.keptOnTop(loaded, kept.text);
      this.restored(loaded, entry, kept);
    }
    return loaded;
  }

  /**
   * Whether `text` takes a new model rather than the least edits to this
   * one: only when it crosses Monaco's large-file threshold, either way
   * (the mode is decided when Monaco makes a model: `isTooLargeForTokenization`),
   * and the buffer has its saved text (unmodified, or its file refused),
   * so its undo has nothing of the person's to lose. Otherwise the reload
   * is the least edits, one undo step, cursors and marks kept; a modified
   * buffer's changes stay one `u` away.
   */
  private retextInstead(loaded: Loaded, text: string): boolean {
    const model = loaded.model;
    const unmodified = model.getAlternativeVersionId() === loaded.savedAlt;
    if (!unmodified && loaded.file?.status !== "refused") return false;
    return isLargeModel(model) !== (textClass(text) === "large");
  }

  /**
   * The windows on `loaded` wrap as a text of `text`'s size is wrapped
   * (`wrappingFor`), before the text becomes it: a buffer grown past the
   * DOM's measure is wrapped by count, so its new lines are not measured.
   */
  private wrapFor(loaded: Loaded, text: string): void {
    const want = textClass(text) === "advanced" ? "advanced" : "simple";
    for (const m of this.mounted.values())
      if (
        m.model === loaded.model &&
        m.editor.getOption(monaco.editor.EditorOption.wrappingStrategy) !== want
      )
        m.editor.updateOptions({ wrappingStrategy: want });
  }

  /** A text model for buffer `number`: its language, the startup options, the count of outside changes. */
  private newModel(
    number: BufferNumber,
    text: string,
    entry: BufferEntry,
  ): monaco.editor.ITextModel {
    const model = monaco.editor.createModel(text, languageFor(entry));
    this.shared.options.applyStartup(new MonacoBuffer(number, model));
    model.onDidChangeContent(() => {
      if (this.inside === 0 && !this.composing) this.outsideChanges += 1;
    });
    return model;
  }

  /**
   * A file buffer's text, as it is read: a new model made from it, not
   * `setValue` on the empty one, since Monaco decides a model's large-file
   * mode (no tokens, no wrapping, no folding: `isTooLargeForTokenization`)
   * only when it makes it. The new model keeps the old one's indent options
   * (a file's indentation is not detected: `:set` decides it), and its undo
   * starts at this text. The windows on it start again (`gen`), and the old
   * model goes once they have let go of it.
   */
  private retext(loaded: Loaded, text: string): void {
    const old = loaded.model;
    const entry = bufferOf(this.store.state, loaded.number);
    const o = old.getOptions();
    this.outside(() => {
      loaded.model = this.newModel(loaded.number, text, entry);
      loaded.model.updateOptions({
        tabSize: o.tabSize,
        indentSize: o.indentSize,
        insertSpaces: o.insertSpaces,
      });
    });
    loaded.savedAlt = loaded.model.getAlternativeVersionId();
    this.generation += 1;
    loaded.gen = this.generation;
    this.later.dispose.push({ ...loaded, model: old });
  }

  private reconcile(closed: ReadonlySet<WindowId>): void {
    const s = this.store.state;
    const wanted = tabWindows(currentTabPage(s));
    for (const [id, m] of [...this.mounted]) {
      const win = s.windows.get(id);
      const loaded = win && this.models.get(win.buffer);
      const same =
        win !== undefined &&
        win.buffer === m.buffer &&
        loaded !== undefined &&
        loaded.gen === m.gen;
      if (same && wanted.includes(id)) continue;
      if (same && !closed.has(id)) {
        this.kept.set(id, {
          buffer: m.buffer,
          gen: m.gen,
          state: m.editor.saveViewState(),
        });
      }
      if (this.depth > 0) {
        this.mounted.delete(m.window);
        this.later.unmount.push(m);
      } else {
        this.unmount(m);
      }
    }
    for (const id of wanted) {
      if (!this.mounted.has(id)) this.mount(id);
    }
  }

  private mount(window: WindowId): void {
    const s = this.store.state;
    const win = s.windows.get(window);
    if (!win) throw new Error(`editor page: no window ${String(window)}`);
    const loaded = this.models.get(win.buffer);
    if (!loaded) {
      throw new Error(
        `editor page: window ${String(window)} shows buffer ${String(win.buffer)}, which is not loaded`,
      );
    }
    const host = this.windowsEl.ownerDocument.createElement("div");
    host.className = "devhub-editor-window";
    host.dataset.window = String(window);
    this.windowsEl.append(host);
    // Laid out before it is created: the engine shows its cursors and
    // reveals the primary as it starts, and an editor of 0x0 renders none
    // of it until something else changes (a new window had no caret).
    const frame = pageFrames(s, this.size).windows.find(
      (f) => f.window === window,
    );
    if (frame) this.place(host, frame.editor);
    const editor = monaco.editor.create(host, {
      ...editorOptions(loaded.model),
      ...(frame
        ? {
            dimension: {
              width: frame.editor.width,
              height: frame.editor.height,
            },
          }
        : {}),
      model: loaded.model,
      theme: THEME_NAME,
      fontFamily: this.theme.fontFamily,
      fontSize: this.theme.fontSize,
    });
    const kept = this.kept.get(window);
    if (kept && kept.buffer === win.buffer && kept.gen === loaded.gen) {
      editor.restoreViewState(kept.state);
    }
    this.kept.delete(window);
    const view = new MonacoView(editor);
    const lines = new EngineBuffer(win.buffer, loaded.model);
    const self: { m?: Mounted } = {};
    const { engine, services } = createEngine({
      buffer: lines,
      view,
      registry: this.registry,
      shared: this.shared,
      session: this.store,
      shell: this.shellHost(() => this.mounted.get(window)),
      cursors: this.startCursors(window, lines),
      window,
      elsewhere: () => (self.m ? this.elsewhere(self.m) : undefined),
    });
    const m: Mounted = {
      window,
      buffer: win.buffer,
      gen: loaded.gen,
      host,
      editor,
      view,
      engine,
      services,
      lines,
      model: loaded.model,
      disposables: [],
    };
    m.disposables.push(
      // 'hlsearch' draws the lines on screen: a scroll may show others.
      editor.onDidScrollChange((e) => {
        if (e.scrollTopChanged && this.mounted.get(window) === m)
          followScroll(this.highlightHost(m));
      }),
      // A click into another window makes it current first, so the
      // selection it makes is reported to that window's engine.
      editor.onMouseDown(() => {
        // While a question waits no other window becomes current.
        if (this.asking()) return;
        if (
          currentWindowId(this.store.state) !== window &&
          !this.giveBackFocus()
        ) {
          this.apply(goToWindow(this.store.state, window));
        }
      }),
      listenMouse(editor, lines, (reported) => {
        // A click while a line is typed or the pager is open moves nothing.
        if (this.giveBackFocus()) {
          view.showCursors(engine.cursors, engine.mode);
          return;
        }
        this.run(m, () => {
          engine.handleViewCursors(reported);
        });
      }),
    );
    self.m = m;
    this.applyWindowOptions(m);
    this.mounted.set(window, m);
    this.syncActive();
  }

  /**
   * Which window draws the filled caret: the current one, while this page
   * has the keys (not the file tree, a picker or another pane). The others
   * draw it hollow (`devhub-window-active`, `page/editor.css`).
   */
  syncActive(): void {
    const current = currentWindowId(this.store.state);
    const page =
      this.windowsEl.ownerDocument.hasFocus() && !this.keysElsewhere();
    for (const m of this.mounted.values()) {
      m.host.classList.toggle(
        "devhub-window-active",
        page && m.window === current,
      );
    }
  }

  /** What each editor was last given of its window's options (`applyWindowOptions`). */
  private readonly windowOptionsGiven = new WeakMap<Mounted, string>();

  /** The window's options (`core/options/window.ts`) to its editor, when they changed. */
  private applyWindowOptions(m: Mounted): void {
    const get = (name: string) =>
      this.shared.options.get(name, m.lines, m.window);
    const values = {
      wrap: get("wrap") === true,
      number: get("number") === true,
      relativenumber: get("relativenumber") === true,
      list: get("list") === true,
      cursorline: get("cursorline") === true,
      scrolloff: Number(get("scrolloff")),
    };
    const key = JSON.stringify(values);
    if (this.windowOptionsGiven.get(m) === key) return;
    this.windowOptionsGiven.set(m, key);
    m.editor.updateOptions(windowOptions(values));
  }

  /**
   * `openPath`'s `at` in a window that kept its engine (it showed the
   * buffer already): the cursor goes there. A window whose file is still
   * being read starts there anyway, at the session's cursors, once it is.
   */
  private placeCursor(e: Extract<Effect, { type: "placeCursor" }>): void {
    const m = this.mounted.get(e.window);
    const win = this.store.state.windows.get(e.window);
    if (!m || win?.buffer !== m.buffer) return;
    const loaded = this.models.get(m.buffer);
    if (loaded?.gen !== m.gen || loaded.file?.status === "loading") return;
    const at = clampPos(m.lines, e.at, "normal");
    this.run(m, () => {
      m.engine.handleViewCursors({
        cursors: [{ head: at, anchor: at }],
        primary: 0,
      });
    });
  }

  /**
   * An open from outside a command (a picker, the file tree, the result
   * list) is a jump: `window`'s engine hears it from its primary cursor, so
   * `CTRL-O` there comes back (Vim's setpcmark).
   */
  markJump(window: WindowId): void {
    const m = this.mounted.get(window);
    if (!m) return;
    const set = m.engine.cursors;
    this.run(m, () => {
      m.engine.emit({ type: "jump", from: set.cursors[set.primary].head });
    });
  }

  /** The cursors a window starts with, clamped to its text (a file may have changed). */
  private startCursors(
    window: WindowId,
    lines: EngineBuffer,
  ): CursorPlaces | undefined {
    const kept = cursorsFor(this.store.state, window);
    if (!kept) return undefined;
    const cursors = kept.cursors.map((c) => ({
      head: clampPos(lines, c.head, "normal"),
      anchor: clampPos(lines, c.anchor, "normal"),
    }));
    const heads = new Set(
      cursors.map(
        (c) => `${String(c.head.lineNumber)}:${String(c.head.column)}`,
      ),
    );
    // Clamped onto each other: the primary alone.
    return heads.size === cursors.length
      ? { cursors, primary: kept.primary }
      : { cursors: [cursors[kept.primary]], primary: 0 };
  }

  private unmount(m: Mounted): void {
    // One left mid-command (`later`) has its window's new editor in its place.
    if (this.mounted.get(m.window) === m) this.mounted.delete(m.window);
    for (const one of m.disposables) one.dispose();
    m.lines.dispose();
    m.editor.dispose();
    m.host.remove();
  }

  // ---- files (F10) ---------------------------------------------------------------------

  /** Whether the current window's file is being read. */
  private reading(): boolean {
    const win = currentWindowOf(this.store.state);
    return (win && this.models.get(win.buffer))?.file?.status === "loading";
  }

  /** Hold `input` while the current window's file is being read, or behind inputs held before it; true when held. */
  private holding(input: () => void): boolean {
    if (this.giving) return false;
    const reading = this.reading();
    if (!reading && this.held.length === 0) return false;
    this.held.push(input);
    if (!reading) this.giveHeld();
    return true;
  }

  /** Give the held inputs, in order, until one makes a window current whose file is being read. */
  private giveHeld(): void {
    if (this.giving) return;
    this.giving = true;
    try {
      while (this.held.length > 0 && !this.reading()) this.held.shift()?.();
    } finally {
      this.giving = false;
    }
  }

  /** What changed outside a command (a file read, written, changed on disk): as after one. */
  private afterFiles(): void {
    this.afterCommand(undefined);
    this.giveHeld();
  }

  private nameOf(buffer: BufferNumber): string {
    const s = this.store.state;
    return bufferName(s, bufferOf(s, buffer));
  }

  /** Whether something beside the windows has the keys (the file tree, a picker): the focus stays there. */
  keysElsewhere: () => boolean = () => false;

  /** A message in the current window's message line, as a command's. */
  say(text: string, error: boolean): void {
    const m = this.mounted.get(currentWindowId(this.store.state));
    if (!m) return;
    m.engine.setMessage({ text, error });
    this.messages.note(m.engine);
    this.chromeNow = undefined;
  }

  /** A file buffer's model, still the one `loaded` is (not unloaded meanwhile). */
  private still(loaded: Loaded): boolean {
    return this.models.get(loaded.number) === loaded;
  }

  private pathOf(buffer: BufferNumber): string {
    const path = bufferOf(this.store.state, buffer).path;
    if (path === undefined)
      throw new Error(`editor page: buffer ${String(buffer)} has no file`);
    return path;
  }

  /**
   * Read a file buffer's text into its new model. One past the large-file
   * confirmation limit (VS Code's: a file on another machine over 10 MB) is
   * read once the person says so in the quick pick, as VS Code's "Open
   * Anyway"; the buffer is loading meanwhile, so keys wait.
   */
  private readFile(loaded: Loaded, large = false): void {
    void this.ports.readFile(this.pathOf(loaded.number), large).then(
      (read) => {
        if (!this.still(loaded)) return;
        if (read.kind === "large") void this.askLarge(loaded, read.bytes);
        else this.takeRead(loaded, read);
      },
      (error: unknown) => {
        if (this.still(loaded))
          this.takeRead(loaded, { kind: "refused", reason: String(error) });
      },
    );
  }

  /** A large file: open it anyway, or not (it is then refused, read-only, as a file that is too large). */
  private async askLarge(loaded: Loaded, bytes: number): Promise<void> {
    const name = this.nameOf(loaded.number);
    const size = `${(bytes / 1024 / 1024).toFixed(1)} MB`;
    const answer = await this.ports.ask({
      title: `${name} is very large (${size})`,
      question:
        "The whole file is read over the connection. Some features are turned off for a large file.",
      rows: [{ label: "Open Anyway" }, { label: "Don't Open" }],
    });
    if (!this.still(loaded)) return;
    if (answer === 0) this.readFile(loaded, true);
    else
      this.takeRead(loaded, {
        kind: "refused",
        reason: `very large (${size}), not opened`,
      });
  }

  private takeRead(
    loaded: Loaded,
    read: Exclude<EditorFileReadWire, { readonly kind: "large" }>,
  ): void {
    const file = loaded.file;
    if (!file) return;
    const kept = this.restores.get(loaded.number);
    if (kept !== undefined) {
      this.restores.delete(loaded.number);
      this.restore(loaded, file, kept, read);
      this.afterFiles();
      return;
    }
    const name = this.nameOf(loaded.number);
    switch (read.kind) {
      case "text":
        // Its windows start again at the session's cursors, on the text.
        this.retext(loaded, read.text);
        file.status = "ready";
        file.base = read.hash;
        file.bom = read.bom;
        break;
      case "absent":
        file.status = "ready";
        file.base = null;
        this.say(`"${name}" [New]`, false);
        break;
      case "refused":
        file.status = "refused";
        file.reason = read.reason;
        this.store.update((now) =>
          updateBuffer(now, loaded.number, { readOnly: true }),
        );
        this.say(refusedMessage(name, read.reason), true);
        break;
    }
    this.afterFiles();
  }

  /**
   * Hot exit: a kept file buffer back, once its file is read. Its base is
   * the hash it was kept with, and the read goes through the
   * external-change policy (`restoreFile`): at its base, the disk's text is
   * the saved one and the kept text one undo step on; changed meanwhile,
   * W12's conflict; deleted, E211. Then the kept text is where undo starts.
   */
  private restore(
    loaded: Loaded,
    file: FileState,
    kept: EditorHotExitBufferWire,
    read: EditorFileReadWire,
  ): void {
    const name = this.nameOf(loaded.number);
    const action = restoreFile(kept, read);
    file.status = "ready";
    file.bom = kept.bom;
    file.base = kept.base;
    switch (action.kind) {
      case "onBase":
        this.retext(loaded, action.saved);
        this.keptOnTop(loaded, kept.text);
        break;
      case "conflict":
        this.retext(loaded, kept.text);
        loaded.savedAlt = DELETED;
        this.store.update((now) =>
          updateBuffer(now, loaded.number, {
            conflict: { diskHash: action.diskHash },
          }),
        );
        this.say(conflictMessage(name), true);
        break;
      case "deleted":
        this.retext(loaded, kept.text);
        loaded.savedAlt = DELETED;
        file.base = null;
        this.say(goneMessage(name), true);
        break;
    }
    // Its windows start again at the session's cursors, on the text
    // (`retext`).
    this.restored(loaded, bufferOf(this.store.state, loaded.number), kept);
  }

  /**
   * A kept buffer is back: when it is the buffer it was kept from and as it
   * was kept (its text, its base), main's backup of it stands, and nothing
   * is sent for it until it changes.
   */
  private restored(
    loaded: Loaded,
    entry: BufferEntry,
    kept: EditorHotExitBufferWire,
  ): void {
    if (
      kept.number === loaded.number &&
      (loaded.file?.base ?? null) === kept.base
    )
      this.backedUp.set(loaded.number, this.backupKey(loaded, entry));
  }

  /** `text` over the model's, as one undo step of the least line edits: `u` gives the saved text back. */
  private keptOnTop(loaded: Loaded, text: string): void {
    const origin = { lineNumber: 1, column: 1 };
    this.outside(() => {
      reload(new MonacoBuffer(loaded.number, loaded.model), text, {
        cursors: [{ head: origin, anchor: origin }],
        primary: 0,
      });
    });
  }

  /** `:w[!]`: the text to main, checked against the hash it was read at. */
  private writeFile(buffer: BufferNumber, force: boolean): Promise<boolean> {
    const loaded = this.models.get(buffer);
    const file = loaded?.file;
    if (!loaded || !file) {
      this.say("E32: No file name", true);
      return Promise.resolve(false);
    }
    const why = unwritable(file);
    if (why !== undefined) {
      this.say(why, true);
      return Promise.resolve(false);
    }
    const text = loaded.model.getValue();
    const alt = loaded.model.getAlternativeVersionId();
    const name = this.nameOf(buffer);
    const done = (written: EditorFileWrittenWire): boolean => {
      if (!this.still(loaded)) return false;
      let landed = false;
      switch (written.kind) {
        case "written":
          landed = true;
          file.base = written.hash;
          loaded.savedAlt = alt;
          this.store.update((now) =>
            updateBuffer(now, buffer, { conflict: undefined }),
          );
          this.say(writtenMessage(name, written, text), false);
          break;
        case "changed":
          this.say(E949, true);
          break;
        case "failed":
          this.say(writeFailedMessage(written.reason), true);
          break;
      }
      this.afterFiles();
      return landed;
    };
    return this.ports
      .writeFile({
        path: this.pathOf(buffer),
        text,
        bom: file.bom,
        hash: file.base,
        force,
      })
      .then(done, (error: unknown) =>
        done({ kind: "failed", reason: String(error) }),
      );
  }

  /** Note `write` as under way for `buffer` until it lands. */
  private tracked(
    buffer: BufferNumber,
    write: Promise<boolean>,
  ): Promise<boolean> {
    this.inflight.set(write, buffer);
    void write.finally(() => {
      this.inflight.delete(write);
    });
    return write;
  }

  /**
   * A quit that waited for the writes before it (`quitAfterWrites`): once
   * they have all landed, the quit as the session then has it. A write that
   * failed has said so, and nothing quits.
   */
  private quitAfter(
    writes: readonly Promise<boolean>[],
    effect: Extract<Effect, { type: "quitAfterWrites" }>,
  ): void {
    void Promise.all(writes).then((landed) => {
      if (!landed.every(Boolean)) return;
      const now = this.store.state;
      if (!effect.all && !(effect.window && now.windows.has(effect.window))) {
        return;
      }
      const step = effect.all
        ? quitAll(now, { force: effect.force })
        : closeWindow(now, { window: effect.window, force: effect.force });
      this.apply(step);
      if (step.error !== undefined) this.say(step.error, true);
    });
  }

  /** `:e!` (E3): the file's text again, as one undo step; the buffer's changes stay one `u` away. */
  private readFileAgain(buffer: BufferNumber): void {
    const loaded = this.models.get(buffer);
    const file = loaded?.file;
    if (!loaded || !file) {
      this.say("E32: No file name", true);
      return;
    }
    if (file.status === "loading") return;
    const name = this.nameOf(buffer);
    // A loaded buffer was opened already, large or not.
    void this.ports.readFile(this.pathOf(buffer), true).then((read) => {
      if (!this.still(loaded)) return;
      if (read.kind === "absent") {
        this.say(goneMessage(name), true);
      } else if (read.kind === "large") {
        throw new Error("editor page: a read with large came back large");
      } else if (read.kind === "refused") {
        this.say(refusedMessage(name, read.reason), true);
      } else {
        const wasRefused = file.status === "refused";
        this.reloadText(loaded, read.text);
        file.status = "ready";
        file.base = read.hash;
        file.bom = read.bom;
        this.store.update((now) =>
          updateBuffer(now, buffer, {
            conflict: undefined,
            ...(wasRefused ? { readOnly: undefined } : {}),
          }),
        );
        this.say(reloadedMessage(name), false);
      }
      this.afterFiles();
    });
  }

  /** A followed file changed on disk: the external-change policy (`files.ts`). */
  fileChanged(change: EditorFileChangeWire): void {
    for (const loaded of [...this.models.values()]) {
      const file = loaded.file;
      const entry = this.store.state.buffers.get(loaded.number);
      if (!file || entry?.path !== change.path) continue;
      const name = this.nameOf(loaded.number);
      const action = externalChange(
        file,
        {
          modified: loaded.model.getAlternativeVersionId() !== loaded.savedAlt,
          conflict: entry.conflict !== undefined,
        },
        change.read,
      );
      switch (action.kind) {
        case "none":
          break;
        case "settled":
          this.store.update((now) =>
            updateBuffer(now, loaded.number, { conflict: undefined }),
          );
          break;
        case "reload":
          this.reloadText(loaded, action.text);
          file.base = action.hash;
          file.bom = action.bom;
          this.say(reloadedMessage(name), false);
          break;
        case "conflict":
          this.store.update((now) =>
            updateBuffer(now, loaded.number, {
              conflict: { diskHash: action.diskHash },
            }),
          );
          this.say(conflictMessage(name), true);
          break;
        case "deleted":
          file.base = null;
          loaded.savedAlt = DELETED;
          this.say(goneMessage(name), true);
          break;
      }
    }
    this.afterFiles();
  }

  /**
   * Make `loaded`'s text `text` as one undo step of the least line edits
   * (`core/reload.ts`) and every window's cursors on it carried through;
   * the edits, and each window's cursors before them.
   */
  private applyText(
    loaded: Loaded,
    text: string,
  ): {
    readonly edits: readonly TextEdit[];
    readonly before: ReadonlyMap<Mounted, CursorPlaces>;
  } {
    const on = [...this.mounted.values()].filter(
      (m) => m.model === loaded.model && m.gen === loaded.gen,
    );
    const before = new Map(on.map((m) => [m, places(m.engine.cursors)]));
    const origin = { lineNumber: 1, column: 1 };
    const undoTo = on[0]
      ? (before.get(on[0]) as CursorPlaces)
      : { cursors: [{ head: origin, anchor: origin }], primary: 0 };
    let edits: readonly TextEdit[] = [];
    this.outside(() => {
      edits = reload(
        on[0]?.lines ?? new MonacoBuffer(loaded.number, loaded.model),
        text,
        undoTo,
      );
    });
    return { edits, before };
  }

  /** A file's new text (`applyText`), the buffer unmodified at it. */
  private reloadText(loaded: Loaded, text: string): void {
    if (this.retextInstead(loaded, text)) {
      this.retext(loaded, text);
      return;
    }
    this.wrapFor(loaded, text);
    const { edits, before } = this.applyText(loaded, text);
    loaded.savedAlt = loaded.model.getAlternativeVersionId();
    if (edits.length === 0) return;
    for (const [m, set] of before) {
      this.run(m, () => {
        m.engine.handleViewCursors(cursorsThrough(set, edits));
      });
    }
  }

  /**
   * `:w {file}`, `:w >>`, `:[range]w`, `:sav` (E3): the lines to `path`.
   * The file is read first: one that is there is not overwritten without
   * `force` (E13), and an append is the file's text and the lines, written
   * at the hash read (E949 when it changed meanwhile). Only `rename` makes
   * the buffer that file and saved; otherwise the buffer is left as it is.
   */
  private writeElsewhere(
    e: Extract<Effect, { type: "writeFile" }>,
  ): Promise<boolean> {
    const loaded = this.models.get(e.buffer);
    if (!loaded) return Promise.resolve(false);
    const text = rangeText(
      loaded.model.getLinesContent(),
      loaded.model.getEOL(),
      e.spans,
    );
    const alt = loaded.model.getAlternativeVersionId();
    const name = relativeTo(this.store.state.root, e.path);
    const stop = (message: string) => {
      this.say(message, true);
      this.afterFiles();
    };
    return this.ports
      .readFile(e.path)
      .then((read): Promise<boolean> | boolean => {
        if (!this.still(loaded)) return false;
        let out = text;
        let hash: string | null = null;
        let bom = loaded.file?.bom ?? false;
        if (read.kind === "refused") {
          stop(refusedMessage(name, read.reason));
          return false;
        }
        if (read.kind === "text") {
          if (!e.append && !e.force) {
            stop("E13: File exists (add ! to override)");
            return false;
          }
          hash = read.hash;
          if (e.append) {
            out = appendText(read.text, text);
            bom = read.bom;
          }
        }
        const done = (written: EditorFileWrittenWire): boolean => {
          if (!this.still(loaded)) return false;
          switch (written.kind) {
            case "written":
              if (e.rename) {
                loaded.file = { status: "ready", base: written.hash, bom };
                loaded.savedAlt = alt;
                this.store.update((now) =>
                  withBuffer(now, {
                    ...bufferOf(now, e.buffer),
                    kind: "file",
                    path: e.path,
                    readOnly: undefined,
                    conflict: undefined,
                  }),
                );
                this.tellMain();
              }
              this.say(writtenMessage(name, written, out), false);
              this.afterFiles();
              return true;
            case "changed":
              stop(e.append ? E949 : "E13: File exists (add ! to override)");
              return false;
            case "failed":
              stop(writeFailedMessage(written.reason));
              return false;
          }
        };
        return this.ports
          .writeFile({ path: e.path, text: out, bom, hash, force: e.force })
          .then(done, (error: unknown) =>
            done({ kind: "failed", reason: String(error) }),
          );
      });
  }

  /** `:r {file}` (E3): its lines below each line of `after`, one undo step, the cursors on the first of each. */
  private readInto(e: Extract<Effect, { type: "readFileInto" }>): void {
    const loaded = this.models.get(e.buffer);
    if (!loaded) return;
    const name = relativeTo(this.store.state.root, e.path);
    void this.ports.readFile(e.path, true).then((read) => {
      if (!this.still(loaded)) return;
      if (read.kind === "absent") {
        this.say(`E484: Can't open file ${name}`, true);
      } else if (read.kind === "large") {
        throw new Error("editor page: a read with large came back large");
      } else if (read.kind === "refused") {
        this.say(refusedMessage(name, read.reason), true);
      } else {
        const file = fileLines(read.text);
        if (file.length > 0) {
          const inserted = insertLines(
            loaded.model.getLinesContent(),
            e.after,
            file,
          );
          const text = inserted.lines.join(loaded.model.getEOL());
          if (!isLargeModel(loaded.model) && textClass(text) === "large") {
            // Past Monaco's large-file threshold: a new model, in its
            // large-file mode. Its undo starts here (`u` cannot go back
            // across it), and it is modified until written.
            this.retext(loaded, text);
            loaded.savedAlt = DELETED;
            // Said once its windows are on the new model.
            this.afterFiles();
            this.say(
              `"${name}" ${String(file.length)}L, ${String(read.text.length)}B; a large file now: undo starts here`,
              false,
            );
            this.afterFiles();
            return;
          }
          this.wrapFor(loaded, text);
          const { edits, before } = this.applyText(loaded, text);
          const here = currentWindowId(this.store.state);
          for (const [m, set] of before) {
            this.run(m, () => {
              if (m.window !== here) {
                m.engine.handleViewCursors(cursorsThrough(set, edits));
                return;
              }
              const cursors = inserted.first.map((line) => {
                const text = inserted.lines[line - 1];
                const column = (/^\s*/u.exec(text)?.[0].length ?? 0) + 1;
                const pos = { lineNumber: line, column };
                return { head: pos, anchor: pos };
              });
              m.engine.handleViewCursors({
                cursors,
                primary: cursors.length - 1,
              });
            });
          }
        }
        this.say(
          `"${name}" ${String(file.length)}L, ${String(read.text.length)}B`,
          false,
        );
      }
      this.afterFiles();
    });
  }

  /** Tell main which files to follow and which buffers are modified. */
  private tellMain(): void {
    const s = this.store.state;
    const paths: string[] = [];
    for (const loaded of this.models.values()) {
      const path = s.buffers.get(loaded.number)?.path;
      if (loaded.file?.status === "ready" && path !== undefined)
        paths.push(path);
    }
    this.watched.set(paths.sort());
    this.modifiedNames.set(
      [...s.buffers.values()]
        .filter((entry) => entry.modified)
        .map((entry) => bufferName(s, entry)),
    );
  }

  // ---- layout, theme, the chrome -----------------------------------------------------

  resize(size: Rect): void {
    this.size = size;
    this.layout();
    this.changed();
  }

  private layout(): void {
    const frames = pageFrames(this.store.state, this.size);
    for (const frame of frames.windows) {
      const m = this.mounted.get(frame.window);
      if (!m) continue;
      const { width, height } = frame.editor;
      this.place(m.host, frame.editor);
      const now = m.editor.getLayoutInfo();
      if (now.width !== width || now.height !== height) {
        m.editor.layout({ width, height });
      }
    }
  }

  /** A window's host where its frame puts it. */
  private place(host: HTMLElement, at: Rect): void {
    Object.assign(host.style, {
      left: `${String(at.x)}px`,
      top: `${String(at.y)}px`,
      width: `${String(at.width)}px`,
      height: `${String(at.height)}px`,
    });
  }

  setTheme(theme: EditorThemeWire): void {
    this.theme = theme;
    for (const m of this.mounted.values()) {
      m.editor.updateOptions({
        fontFamily: theme.fontFamily,
        fontSize: theme.fontSize,
      });
    }
  }

  /** Put the keys in the current window's editor (not while the pager is open: it has them). */
  focus(): void {
    if (this.messages.pager !== undefined) return;
    this.current().editor.focus();
  }

  private changed(): void {
    this.chromeNow = undefined;
    for (const listener of [...this.listeners]) listener();
    this.scheduleSave();
  }

  private computeChrome(): Chrome {
    const s = this.store.state;
    const frames = pageFrames(s, this.size);
    const status = new Map<WindowId, StatusLine>();
    for (const frame of frames.windows) {
      const m = this.mounted.get(frame.window);
      if (!m) continue;
      const set = m.engine.cursors;
      const primary = set.cursors[set.primary].head;
      status.set(
        frame.window,
        statusLine(s, frame.window, {
          mode: m.engine.mode,
          cursors: set.cursors.length,
          line: primary.lineNumber,
          column: primary.column,
        }),
      );
    }
    const current = this.mounted.get(currentWindowId(s));
    const here = current && status.get(current.window);
    return {
      frames,
      status,
      statusBar: current && here ? this.statusBar(current, here) : undefined,
      tabs: tabLineItems(s),
      awaited: current?.engine.awaitedLine,
      lineStart: current?.engine.lineStart ?? "",
      message: this.messages.shown,
      pager: this.messages.pager,
      question: current?.engine.question,
    };
  }

  /** The status bar: the current window's state and its file's language, indent, line ends. */
  private statusBar(m: Mounted, status: StatusLine): StatusBar {
    const { options } = this.shared;
    const spaces = options.get("expandtab", m.lines) === true;
    const width = options.get(spaces ? "shiftwidth" : "tabstop", m.lines);
    const id = m.model.getLanguageId();
    const language = monaco.languages
      .getLanguages()
      .find((one) => one.id === id);
    const recording = m.engine.recording;
    return {
      ...status,
      language:
        id === "plaintext" ? "Plain Text" : (language?.aliases?.[0] ?? id),
      indent: `${spaces ? "Spaces" : "Tab Size"}: ${String(width)}`,
      encoding: "UTF-8",
      eol: m.model.getEOL() === "\r\n" ? "CRLF" : "LF",
      ...(recording === undefined
        ? {}
        : { recording: `Recording @${recording}` }),
      ...(isLargeModel(m.model) ? { largeFile: LARGE_FILE_NOTE } : {}),
    };
  }

  /** A tab of the tab strip pressed: its tab page is current, as `{N}gt` makes it. */
  goToTabPage(index: number): void {
    if (this.asking() || this.giveBackFocus()) return;
    if (index !== this.store.state.currentTab) {
      this.apply(goToTab(this.store.state, index));
    }
    this.focus();
  }

  /** A tab's close button pressed: `:tabclose {N}`. */
  closeTabPage(index: number): void {
    if (this.asking() || this.giveBackFocus()) return;
    const step = tabClose(this.store.state, { index });
    if (step.error !== undefined) this.say(step.error, true);
    else this.apply(step);
    this.focus();
  }

  /** A window's title pressed: it is current, as a click into its text makes it. */
  goToWindowOf(window: WindowId): void {
    if (this.asking() || this.giveBackFocus()) return;
    if (currentWindowId(this.store.state) !== window) {
      this.apply(goToWindow(this.store.state, window));
    }
    this.focus();
  }

  /** Send the session and every backup now, if they changed (the page is going away). */
  flushSave(): void {
    if (this.saveTimer !== undefined) clearTimeout(this.saveTimer);
    this.saveTimer = undefined;
    this.save(true);
  }

  private save(now = false): void {
    this.saveHotExit(now);
    const text = serializeSession(this.store.state);
    if (text === this.savedSession) return;
    this.savedSession = text;
    this.ports.saveSession(text);
  }

  /**
   * Hot exit, as VS Code's working-copy backups: each modified buffer to
   * main when it changed (by its model's version: a cursor move alone sends
   * nothing; the record's cursor is a fallback), `backupDelayMs` after its
   * last change, or at once when the page goes (`now`); a buffer no longer
   * modified is discarded there. Only the buffer that changed is read, as
   * its snapshot's chunks. A kept buffer not restored yet (its file still
   * being read) stays as it was kept, so a page reloaded again meanwhile
   * loses nothing; one placed in another buffer than its own is sent as
   * that buffer's, and its own number discarded.
   */
  private saveHotExit(now: boolean): void {
    const s = this.store.state;
    const wanted = new Set<BufferNumber>();
    for (const loaded of this.models.values()) {
      const entry = s.buffers.get(loaded.number);
      if (entry === undefined || entry.kind === "page" || entry.kind === "list")
        continue;
      const n = loaded.number;
      const pending = this.restores.get(n);
      if (pending !== undefined) {
        wanted.add(n);
        const key = `kept:${String(pending.number)}`;
        if (this.backedUp.get(n) === key) continue;
        this.ports.backup(keptBackup(pending, n));
        this.backedUp.set(n, key);
        continue;
      }
      if (loaded.model.getAlternativeVersionId() === loaded.savedAlt) continue;
      wanted.add(n);
      const key = this.backupKey(loaded, entry);
      const due = this.backupDue.get(n);
      if (this.backedUp.get(n) === key) {
        if (due !== undefined) clearTimeout(due.timer);
        this.backupDue.delete(n);
        continue;
      }
      if (now) {
        this.backupNow(n);
        continue;
      }
      if (due?.key === key) continue;
      if (due !== undefined) clearTimeout(due.timer);
      this.backupDue.set(n, {
        key,
        timer: setTimeout(() => {
          this.backupDue.delete(n);
          this.backupNow(n);
        }, backupDelayMs(loaded.model.getValueLength())),
      });
    }
    for (const [n, due] of [...this.backupDue])
      if (!wanted.has(n)) {
        clearTimeout(due.timer);
        this.backupDue.delete(n);
      }
    for (const n of [...this.backedUp.keys()])
      if (!wanted.has(n)) {
        this.ports.discardBackup(n);
        this.backedUp.delete(n);
      }
  }

  /** What a modified buffer's backup is of: its model and version, its path, its base and BOM. */
  private backupKey(loaded: Loaded, entry: BufferEntry): string {
    return JSON.stringify([
      loaded.gen,
      loaded.model.getVersionId(),
      entry.path,
      loaded.file?.base,
      loaded.file?.bom,
    ]);
  }

  /** Send buffer `n`'s backup now, if it is still modified and changed since the last. */
  private backupNow(n: BufferNumber): void {
    const loaded = this.models.get(n);
    const entry = this.store.state.buffers.get(n);
    if (
      loaded === undefined ||
      entry === undefined ||
      this.restores.has(n) ||
      loaded.model.getAlternativeVersionId() === loaded.savedAlt
    )
      return;
    const key = this.backupKey(loaded, entry);
    if (this.backedUp.get(n) === key) return;
    const snapshot = loaded.model.createSnapshot();
    const chunks: string[] = [];
    for (let chunk = snapshot.read(); chunk !== null; chunk = snapshot.read())
      chunks.push(chunk);
    const cursor = entry.lastCursor ?? { lineNumber: 1, column: 1 };
    this.ports.backup(hotExitBackup(entry, chunks, loaded.file, cursor));
    this.backedUp.set(n, key);
  }

  private scheduleSave(): void {
    if (this.saveTimer !== undefined) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = undefined;
      this.save();
    }, 300);
  }
}
