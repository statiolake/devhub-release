/**
 * The Editor page's controller (`docs/editor.md` "Buffers, windows, tab
 * pages", "The view: Monaco"): the session, one text model per loaded
 * buffer, and one Monaco editor with its engine per window whose place the
 * layout tree draws (its slot, `setSlot`), and the current one.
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
 * - **An engine exists while its window's editor does**: for the windows
 *   whose places are drawn, and the current one. A place no longer drawn
 *   (its tab left) notes its window's cursors and view state and disposes
 *   its editor and engine; drawn again, they are made again from the
 *   session (`cursorsFor`) and the view state restored.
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

import { hostPlatform } from "../../model/keyNotation";
import type { EditorSettingKey } from "../../model/editorSettings";
import type { FileValues } from "../../model/settingLayers";
import { sourceLabel, sourceWords } from "../../model/settingCommands";
import type { TextBuffer } from "../core/buffer";
import { builtinRegistry } from "../core/builtins";
import {
  candidatesAt,
  type CompletionKind,
  completionSite,
  extensionKey,
  extensionNeeded,
  listingNeeded,
  type CompletionSource,
  type DirectoryEntry,
} from "../core/cmdlineComplete";
import {
  whoRuns,
  type Completions,
  type LineAnswer,
} from "../../model/commandLine";
import { commandLineTable } from "../../model/commandLineEntries";
import { pageCommandId } from "../../model/commands";
import type { CommandLineEntryWire } from "../../ipc/contract";
import {
  editorCommandNames,
  fileTreeLine,
  NOT_OVER_THE_TREE,
} from "./lineCompletion";
import { commandHistory, commandTyped } from "./commandHistory";
import type { LineContext, OpenLine } from "./CommandLine";
import { searchHistory } from "../core/search";
import { pushHistory } from "../../model/lineHistory";
import type { Registry } from "../core/registry";
import type { Keymap } from "../core/parser";
import type { BoundCommands } from "../core/execute";
import { personKeymap, personProblems, onPersonBindings } from "./personKeymap";
import {
  appendText,
  fileLines,
  machineHome,
  insertLines,
  rangeText,
  relativeTo,
} from "../core/fileNames";
import { cursorsThrough, reload } from "../core/reload";
import { clampPos, isVisual, mapPos } from "../core/cursors";
import type { Engine } from "../core/engine";
import {
  cmdlineEnv,
  createEngine,
  EditorHub,
  StateStore,
  type DevHubLines,
  type Services,
  type ServicesHandoff,
  type SharedServices,
} from "../core/execute";
import type { CmdlineEnv, CmdlineKind } from "../core/cmdline";
import {
  activeSearchCount,
  endIncsearch,
  followScroll,
  type HighlightHost,
} from "../core/actions/highlight";
import { OptionStore } from "../core/optionStore";
import type { Clock } from "../core/pending";
import { RegisterStore, type ClipboardPort } from "../core/registers";
import { lastSearch } from "../core/search";
import {
  comparePos,
  type CursorPlaces,
  type Key,
  type Pos,
  type TextEdit,
} from "../core/types";
import type { Disposable, ContentChange } from "../core/buffer";
import type {
  CommandContext,
  LspInfoView,
  Question,
  ShellHost,
  ShellOutcome,
  ShellRequest,
} from "../core/context";
import {
  noFloats,
  type Floats,
  noPickers,
  noPrompts,
  type Pending,
  type Prompts,
  type Pickers,
  noLanguageFeatures,
  type Diagnostic,
  type WorkspaceEdit,
} from "../core/languageFeatures";
import {
  filetypeBinding,
  languageFacts,
  languageForPath,
  monacoLanguages,
} from "../monaco/languageConfig";
import {
  endSubstitutePreview,
  showSubstitutePreview,
  substituteLinePreview,
} from "../core/ex/commands/substitute";
import { MonacoBuffer } from "../monaco/buffer";
import { remoteWords } from "../../shell/failure";
import type { InputTarget } from "../monaco/input";
import { monaco } from "../monaco/load";
import { THEME_NAME } from "../monaco/theme";
import { listenMouse } from "../monaco/mouse";
import { editMenu } from "./editMenu";
import {
  editorOptions,
  fontOptions,
  sizeClass,
  windowOptions,
} from "../monaco/options";
import { MonacoView } from "../monaco/view";
import {
  addBuffer,
  appendList,
  listBuffers,
  setModified,
  noteCursors,
  updateBuffer,
} from "../session/buffers";
import { SessionStore } from "../session/host";
import type { LayoutRect as Rect } from "../../model/windowLayout";
import {
  currentWindowIfAny,
  bufferName,
  bufferOf,
  fileRefOf,
  machinePath,
  isFailed,
  cursorsFor,
  type BufferEntry,
  ok,
  type BufferNumber,
  type Effect,
  type Session,
  type Step,
  type WindowId,
  withBuffer,
  ensureLoaded,
} from "../session/model";
import { parseSession, serializeSession } from "../session/persist";
import { quitAll } from "../session/quit";
import {
  closeWindow,
  closeWindows,
  goToWindow,
  openWindow,
} from "../session/windows";
import { NO_TABS, type TreeTabs } from "../session/treeTabs";
import type {
  EditorDecodingWire,
  EditorFileChangeWire,
  EditorFileReadWire,
  EditorListingWire,
  EditorNoticeWire,
  EditorPathDoneWire,
  EditorFileWriteWire,
  FileRef,
  EditorFileWrittenWire,
  EditorBackupWire,
  EditorHotExitBufferWire,
  QuickPickRequestWire,
  EditorStartWire,
  EditorViewWire,
  EditorLocalSettingsWire,
  EditorSettingsWire,
  EditorThemeWire,
  ContextMenuRequestWire,
  EditorWindowWire,
} from "../../ipc/contract";
import {
  encodingLabel,
  takesBom,
  type FallbackEncoding,
  type TextEncoding,
} from "../../model/textEncoding";
import {
  AMBIGUOUS_DETAIL,
  ambiguousSummary,
  CHANGED_DETAIL,
  changedSummary,
  CONFLICT_DETAIL,
  conflictKey,
  conflictSummary,
  encodingKey,
  externalChange,
  fileKey,
  fileOfKey,
  GONE_DETAIL,
  goneKey,
  goneSummary,
  loadingFile,
  readFailedSummary,
  readKey,
  refusedSummary,
  Told,
  unwritable,
  writeFailedSummary,
  writeKey,
  writtenText,
  bufferText,
  type FileState,
} from "./files";
import { paneLabel, shownName, statusLine } from "./frames";
import {
  backupDelayMs,
  hotExitBackup,
  keptBackup,
  placeHotExit,
  restoreFile,
} from "./hotExit";
import { LINE_EDITOR } from "./lineEditor";
import { inCommandLine, lineLayer } from "./lineLayer";
import { graphemes } from "../core/text";
import { previewLineSearch } from "./lineSearch";
import { MessageCenter, type CommandOutput } from "./messages";
import { outputBuffer, refreshOutput, showOutput } from "../session/output";
import { LSP_INFO, lspInfoText } from "../core/lspInfo";
import { EditorNotices, errorNotice, type EditorNotice } from "./notices";
import { feedbackOf, unsavedAnswers, type Origin } from "./feedback";
import { ServerFailures } from "./serverFailures";
import {
  asFileText,
  PageHosts,
  type HostDocSource,
  type HostDocument,
} from "./hosts";
import { EditApplier, type EditTarget } from "./workspaceEdit";
import { filesBuffer, filesWindow, withFilesBuffer } from "../session/fileTree";
import type { FileTreeCommandId } from "../../model/fileTreeCommands";
import { editorWindowOf, fileBufferAt } from "../session/open";
import { movedBuffers } from "./fileTree/model";
import {
  lspHost,
  pageServerPorts,
  type ServersTarget,
} from "./languageServers";
import { ExtensionDiagnostics, statusCounts } from "./diagnostics";
import { DecorationSync, MarkerSync, WindowDiagnostics } from "./markers";
import type { DiagnosticDrawing } from "../core/options/diagnosticopt";
import { ExtensionEditor, type ExtensionEditorTarget } from "./extensionEditor";
import { LanguageActivation } from "./languageActivation";
import { hostLanguageFeatures } from "./languageFeatures";
import { registerCompletion, windowMenu, type LateEdits } from "./completion";
import { registerInline, windowInline } from "./inline";
import { windowSignature } from "./signature";
import {
  registerSemanticTokens,
  type SemanticTokensProvider,
} from "./semanticTokens";
import type { SearchCount, StatusBar, StatusLine } from "./frames";
import type { FloatPorts } from "./Float";
import { floatParts, type FloatPart } from "./floatParts";
import {
  extensionCommandEntries,
  extensionInfoText,
  extensionLogText,
} from "./extensionPage/editorPages";
import { PageSurface } from "./extensionPage/surface";
import { LspTraceStore } from "./lspTrace/store";
import { lspWords } from "../core/ex/commands/lsp";
import type { ActiveEditorWire } from "../../ipc/extensionBroker";
import type { JsonValue, RpcPeer } from "../../ipc/extensionHost";
import { hasKeys, watchFocus } from "../../shell/window/paneKeys";
import type { PageNotice } from "../../shell/pageNotices/registry";
import { mayTakeFocus } from "../../shell/window/keyboard";

/** The notice of the person's bindings the Editor cannot use (`setKeybindings`). */
const KEYBINDINGS_NOTICE = "keybindings";

/** What the controller needs of the bridge. */
export interface EditorPagePorts {
  saveSession(session: string): void;
  /**
   * An error or a warning, to DevHub's notices (`notices.ts`): the
   * Editor's own (`E…` on what the person typed, a file it could not
   * open), a language server's or an extension's. A buffer's file facts
   * (a file that changed on disk, a write that failed) are its window's
   * page notices instead (`declareNotices`). Only what is not an error
   * stays in the status bar (`say`).
   */
  report(notice: EditorNoticeWire): void;
  /** The fact `key` no longer holds. */
  resolve(key: string): void;
  /**
   * The whole set of `window`'s page notices from its buffers' files
   * (`syncFileNotices`), replacing the last (`[]` resolves them): the
   * trouble of that page, its page notices (`docs/page-notices.md`).
   */
  declareNotices(window: WindowId, notices: readonly PageNotice[]): void;
  readClipboard(): Promise<string>;
  writeClipboard(text: string): Promise<void>;
  /** A right-click's menu (`editMenu.ts`), native: the id chosen, if any. */
  showMenu(request: ContextMenuRequestWire): Promise<string | undefined>;
  /** `:!` and its kin, on the Workspace's machine (main's `editorHost/shell.ts`). */
  runShell(
    id: number,
    requests: readonly ShellRequest[],
  ): Promise<ShellOutcome>;
  cancelShell(id: number): void;
  /** A web page a server asked to show: in this Workspace's browser, as a clicked link (main's `openLink`). */
  openLink(url: string): Promise<void>;
  /** `:setglobal`, `:setlanguage`: a run-time value (`null`: dropped), global or that language's, told to main for every page. */
  setRunSetting(
    key: string,
    value: boolean | number | string | null,
    language: string | null,
  ): void;
  /** `--persist`: a setting written to its file (`null`: removed), its language's section for a language; rejects with why not. */
  persistSetting(
    key: string,
    value: boolean | number | string | null,
    language: string | null,
  ): Promise<void>;
  /**
   * Run a command a binding of the person's names (`model/keybindings.ts`):
   * DevHub's, an extension's or their own; rejects with what went wrong.
   */
  runBoundCommand(command: string, args: readonly string[]): Promise<void>;
  /** DevHub's commands for the command line, those that would do nothing now disabled (`commandLineEntries`). */
  commandLineEntries(): Promise<readonly CommandLineEntryWire[]>;
  /**
   * A command line naming DevHub's command, read and run by main through
   * the path its key takes: why it was refused (or its `--help`), or nothing.
   */
  runCommandLine(line: string): Promise<LineAnswer | null>;
  /**
   * A file of the Workspace, on its machine or a container file, its
   * bytes taken as text as `decoding` says (`decoding()`).
   * `large`: even past the large-file confirmation limit (the person said yes).
   */
  readFile(
    file: FileRef,
    decoding: EditorDecodingWire,
    large?: boolean,
  ): Promise<EditorFileReadWire>;
  /** The attached container's name (`api`), for a container file's marks; `null` with none. */
  containerName(): Promise<string | null>;
  /** A question in DevHub's quick pick: the row's index, or -1 when cancelled. */
  ask(request: QuickPickRequestWire): Promise<number | string>;
  writeFile(request: EditorFileWriteWire): Promise<EditorFileWrittenWire>;
  watchFiles(files: readonly FileRef[]): void;
  tellModified(names: readonly string[]): void;
  /** Hot exit: keep this modified buffer as it is now (`hotExit.ts`). */
  backup(backup: EditorBackupWire): void;
  /** Hot exit: buffer `number` no longer needs keeping. */
  discardBackup(number: BufferNumber): void;
  /** A directory's entries on the Workspace's machine (`<Tab>` completion of file names). */
  listDirectory(path: string): Promise<EditorListingWire>;
  /** The extension hosts' next request after a drop (`reconnectExtensionHosts`). */
  reconnectHosts(): void;
  /** Make an empty file or a folder (`EditorFiles.create`): the edit applier's file operations. */
  createPath(path: string, directory: boolean): Promise<EditorPathDoneWire>;
  renamePath(from: string, to: string): Promise<EditorPathDoneWire>;
  /** Delete a file or a folder and everything in it. */
  removePath(path: string): Promise<EditorPathDoneWire>;
  /**
   * A pane command of the Workspace's tree (a step's `pane` effect):
   * settled once the tree has answered and its reading has reached the
   * page; `byKey`: a key asked for it, so a locked tab's refusal is its mark.
   */
  runPane(words: readonly string[], byKey: boolean): Promise<void>;
  /** The windows, for the tree's port (`EditorBridge.tellEditorWindows`), whenever they change. */
  tellWindows(windows: readonly EditorWindowWire[]): void;
  /**
   * Hear the keys, pastes and compositions on a window's frame, as on the
   * page (`listenInput`): a window is drawn at its place, outside the page.
   */
  listenFrame(frame: HTMLElement): Disposable;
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

/** The engines' clock (`CreateEngine.clock`): a wait's deadline and busy status. */
const PAGE_CLOCK: Clock = {
  after: (ms, f) => {
    const id = setTimeout(f, ms);
    return () => {
      clearTimeout(id);
    };
  },
};

/** A window with its editor and engine: its place drawn, or current (`reconcile`). */
export interface Mounted {
  readonly window: WindowId;
  readonly buffer: BufferNumber;
  readonly gen: number;
  /** The window as drawn: its editor's host, moved into its place's slot. */
  readonly frame: HTMLDivElement;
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

/**
 * What the page's chrome draws: each window's status line (in its frame),
 * the message line and a question over the current window, the command
 * input and the float.
 */
export interface Chrome {
  /** The windows drawn at their places, each with its status line. */
  readonly windows: readonly WindowChrome[];
  /** The current window's editor in the page, while it is drawn. */
  readonly area: Rect | undefined;
  /** The whole page: the tree's area, where a float may go. */
  readonly page: Rect;
  /** The command line the current engine waits for, by its first character. */
  readonly awaited: ":" | "/" | "?" | undefined;
  /** What that command line starts with (`'<,'>`, or the line that failed, opened again). */
  readonly lineStart: string;
  /**
   * Under the command line's field (`docs/editor.md` "Feedback"): why the
   * line typed failed, or what a search line finds (`3/17`, `0/0`).
   * `error`: drawn as a validation message.
   */
  readonly lineNote: LineNote | undefined;
  /** Which command line this is: a new one (one opened again too) is a new input. */
  readonly lineSerial: number;
  /** What the current engine asks (`:s///c`), shown as a notification while it waits. */
  readonly question: Question | undefined;
  /** The float, while one is open (`openFloat`). */
  readonly float: FloatShown | undefined;
}

/** A window drawn at its place, for its status line. */
export interface WindowChrome {
  readonly window: WindowId;
  readonly current: boolean;
  /** The current window's is the whole status bar; another's its own line. */
  readonly status: StatusLine | StatusBar;
}

/** What a command line's field says under it (`Chrome.lineNote`). */
export interface LineNote {
  readonly text: string;
  readonly error: boolean;
}

/** What opens a float (`EditorController.openFloat`). */
export interface FloatRequest {
  /** The text it is about: it sits at this position of the current window. */
  readonly at: Pos;
  readonly parts: readonly FloatPart[];
  /** Above the position (a hover, the default) or below it. */
  readonly prefer?: "above" | "below";
  /** It stays while the text and the cursor change (signature help while typing). */
  readonly follows?: boolean;
}

/** An open float as the page draws it. */
export interface FloatShown {
  readonly parts: readonly FloatPart[];
  /** The text cell it is about, in the page's pixels. */
  readonly anchor: Rect;
  readonly prefer: "above" | "below";
  readonly focused: boolean;
}

/** The open float: where it was opened and what closes it. */
interface OpenFloat {
  readonly request: FloatRequest;
  readonly m: Mounted;
  /** What the window was when it opened: an edit or a move of the cursor closes it. */
  readonly version: number;
  readonly head: Pos;
  focused: boolean;
  readonly scroll: monaco.IDisposable;
}

/** The language of a file, by its name; plain text without one. */
function languageFor(entry: BufferEntry): string {
  return entry.list?.language ?? languageForPath(entry.path);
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
  label: "大きなファイル",
  detail:
    "エディタの応答性を保つため、この大きなファイルでは構文ハイライト、折り返し、折りたたみをオフにしています。",
};

/** The current window, if the session has one yet. */
/** The window with the keyboard, if any: none once the last one closed, until the tree makes one. */
const currentWindowOf = (session: Session) =>
  session.current === undefined
    ? undefined
    : session.windows.get(session.current);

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

/** A line's candidate's kind as LSP names it: the completion menu's icon. */
const LINE_KINDS: Readonly<Record<CompletionKind, string>> = {
  command: "function",
  option: "property",
  file: "file",
  directory: "folder",
  buffer: "file",
  extension: "value",
  encoding: "enum",
};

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
  /**
   * Each window's view as the page this one replaces went (`start.views`):
   * taken by the window when it first mounts on the same buffer.
   */
  private readonly restoredViews = new Map<
    WindowId,
    { readonly buffer: BufferNumber; readonly state: unknown }
  >();
  /**
   * This Editor's port to the UI host's broker for its extensions'
   * commands (`:{Ex}`, their completion, info and log). Their pages are
   * panes of their own (`shell/pageHost/PageHostPages.tsx`), never the Editor's.
   */
  readonly extensions = (() => {
    const surface = new PageSurface();
    surface.say = (said) => {
      this.report({
        summary: said.summary,
        ...(said.level === "info" ? { level: "info" as const } : {}),
      });
    };
    return surface;
  })();
  private readonly registry: Registry;
  /** The keymap with the person's bindings (`personKeymap.ts`), every engine's. */
  private readonly keymap: Keymap;
  /** DevHub's commands as the person's bindings run them, in this Editor's Workspace. */
  private readonly boundCommands: BoundCommands;

  /** DevHub's commands for a command line's bindings: this Editor's, for its Workspace. */
  get lineCommands(): BoundCommands {
    return this.boundCommands;
  }
  /** The extensions' ex commands by name: the extension each runs. */
  private readonly extensionCommands: ReadonlyMap<string, string>;
  private readonly shared: SharedServices;
  private readonly listeners = new Set<() => void>();
  private chromeNow: Chrome | undefined;
  private theme: EditorThemeWire;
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
  /** The errors and warnings that are not a page's own, as DevHub's notices. */
  readonly notices = new EditorNotices({
    report: (notice) => {
      this.ports.report(notice);
    },
    resolve: (key) => {
      this.ports.resolve(key);
    },
  });
  /**
   * The reads and writes that failed, by their key (`readKey`, `writeKey`):
   * facts of their buffer until it is read or written, said with the
   * buffer's other file facts (`syncFileNotices`).
   */
  private readonly fileFailures = new Map<
    string,
    { readonly buffer: BufferNumber; readonly notice: PageNotice }
  >();
  /** What each window's page notices last said (`syncFileNotices`), and the set itself. */
  private readonly fileNoticesSaid = new Map<
    WindowId,
    { readonly words: string; readonly notices: readonly PageNotice[] }
  >();
  /** What the command running came from: its error is said there (`feedback.ts`). */
  private origin: Origin = "keys";
  /** The command line running, as typed. */
  private originLine = "";
  /** A command line that failed: opened again with it, and why (`handleLine`). */
  private failedLine:
    | { readonly text: string; readonly why: string }
    | undefined;
  private lineNote: LineNote | undefined;
  private lineText: string | undefined;
  private lineSerial = 0;
  /**
   * The command line open here, from the key that opened it until it is
   * run (`handleLine`) or cancelled (`cancelLine`): its kind and the text
   * it opened with. It owns the keys (`keepLine`, `toLine`).
   */
  private typing:
    | { readonly kind: CmdlineKind; readonly start: string }
    | undefined;
  /** The open line, once it is drawn (`lineOpened`): it takes a key that came to a window, and says what is typed in it. */
  private openLine: OpenLine | undefined;
  /** Keys for the open line that came before it was drawn: given to it when it is. */
  private readonly lineKeys: Key[] = [];
  /** The status bar's message and the panel. */
  readonly messages = new MessageCenter();
  /** The page's ends of the extension hosts, and the documents sent to them. */
  readonly hosts: PageHosts;
  /** The page's copy of the hosts' LSP traces, and the level it asks (`lspTrace/store.ts`). */
  readonly lspTrace: LspTraceStore;
  /** The page's semantic tokens provider. */
  private readonly semantic: SemanticTokensProvider;
  /** The edit applier: a language server's `WorkspaceEdit`. */
  readonly edits: EditApplier;
  /** Who waits for a buffer's file to be read (`EditTarget.load`). */
  private readonly reads = new Map<
    BufferNumber,
    { resolve(): void; reject(error: Error): void }[]
  >();
  /** Each model as the hosts hear it, made once. */
  /** An extension's diagnostics (`editor.diagnostics`); the servers' are the hosts'. */
  readonly extensionDiagnostics = new ExtensionDiagnostics(() => {
    this.changed();
  });
  private readonly markers = new MarkerSync();
  private readonly windowDiagnostics = new WindowDiagnostics();
  private readonly decorations = new DecorationSync();
  /** A Workspace's `editor` for extensions: the broker's `editor/*`. */
  readonly extensionEditor: ExtensionEditor;
  /** Extensions' `language:<id>`: each language the Editor has a file buffer of, to the broker. */
  private readonly languageActivation = new LanguageActivation((text) => {
    this.reportRaw("拡張機能を開始できませんでした。", text);
  });
  /** A language server's failing request, said once while it fails. */
  private readonly serverFailures = new ServerFailures((text) => {
    this.reportRaw("言語サーバーが要求に応えられませんでした。", text);
  });
  private readonly hostSources = new WeakMap<
    monaco.editor.ITextModel,
    HostDocSource
  >();
  private syncingHosts = false;
  /** The OS asks for reduced motion: scrolls never animate (`scrollanimation`). */
  private reducedMotion: boolean;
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

  /** This page's Workspace (`EditorSettingsWire.workspaces`). */
  private readonly workspace: string;

  constructor(
    private readonly windowsEl: HTMLElement,
    /** What the page draws in the float layer: its question, float and pickers (`mount.tsx`). */
    private readonly floatsEl: HTMLElement,
    start: EditorStartWire,
    theme: EditorThemeWire,
    private readonly ports: EditorPagePorts,
  ) {
    this.theme = theme;
    this.workspace = start.workspace;
    this.registry = builtinRegistry(hostPlatform()).with(
      extensionCommandEntries(this.extensions, start.commands, (repository) =>
        this.ports.runBoundCommand(pageCommandId(repository), []),
      ),
    );
    this.keymap = personKeymap(this.registry);
    this.sayKeybindingProblems();
    onPersonBindings(() => {
      this.sayKeybindingProblems();
    });
    this.boundCommands = {
      run: (command, args) => ({
        server: "DevHub",
        what: command,
        settled: this.ports.runBoundCommand(command, args),
        cancel: () => undefined,
      }),
    };
    this.extensionCommands = new Map(
      start.commands.map((one) => [one.ex, one.repository]),
    );
    // Semantic tokens: the servers of the buffer a window shows in
    // that model, never one in Monaco's large-file mode.
    this.semantic = registerSemanticTokens({
      features: (model) => {
        if (isLargeModel(model)) return undefined;
        for (const m of this.mounted.values())
          if (m.model === model) return m.services.language?.features;
        return undefined;
      },
      failures: this.serverFailures,
    });
    this.hosts = new PageHosts({
      reconnect: () => {
        this.ports.reconnectHosts();
      },
      anomaly: (text) => {
        this.reportRaw("拡張機能との通信で問題が起きました。", text);
      },
      report: (notice) => {
        this.report(notice);
      },
      changed: () => {
        this.semantic.refresh();
        this.refreshLspInfo();
        this.changed();
      },
      ui: (rpc) => {
        this.uiRpc = rpc;
        this.toldActive = undefined;
        this.extensions.connect(rpc);
        this.extensionEditor.connect(rpc);
        this.languageActivation.connect(rpc);
        this.tellActive();
      },
      servers: pageServerPorts(this.serversTarget()),
      traceEntries: (host, streams) => {
        this.lspTrace.entries(host, streams);
      },
      traceConnected: (host) => {
        this.lspTrace.connected(host);
      },
      documentChanged: (_doc, file, version, changes) => {
        this.extensionEditor.documentChanged(file, version, changes);
        this.tellActive();
      },
    });
    this.lspTrace = new LspTraceStore(this.hosts, (failure) => {
      this.report({
        summary: "LSP トレースを読み取れませんでした。",
        technical: failure instanceof Error ? failure.message : String(failure),
      });
    });
    this.edits = new EditApplier(this.editTarget());
    this.extensionEditor = new ExtensionEditor(this.extensionEditorTarget());
    // The one completion provider: the servers of the buffer a
    // window shows in that model.
    registerCompletion({
      features: (model) => {
        for (const m of this.mounted.values())
          if (m.model === model) return m.services.language?.features;
        return undefined;
      },
      failures: this.serverFailures,
    });
    // The one inline completions provider: the servers of the buffer
    // a window shows in that model, their items' events back to them.
    const mountedOf = (model: monaco.editor.ITextModel) => {
      for (const m of this.mounted.values()) if (m.model === model) return m;
      return undefined;
    };
    registerInline({
      features: (model) => mountedOf(model)?.services.language?.features,
      indent: (model) => {
        const options = model.getOptions();
        return {
          tabSize: options.indentSize,
          insertSpaces: options.insertSpaces,
        };
      },
      event: (model, item, event) => {
        const m = mountedOf(model);
        if (m === undefined || item.server === undefined) return;
        this.hosts.inlineEvent(m.buffer, item.server, {
          ...event,
          item: item.source as JsonValue,
        });
      },
      failures: this.serverFailures,
    });
    // The keys moving (to another pane, a command line, the window going
    // to the background): the current window's caret is filled or hollow
    // (`syncActive`).
    watchFocus(windowsEl.ownerDocument, () => {
      this.syncActive();
    });
    const frame = windowsEl.ownerDocument.defaultView;
    // The OS's reduce-motion: no scroll animates while it is on
    // (`applyWindowOptions`), followed as it changes.
    const motion = frame?.matchMedia?.("(prefers-reduced-motion: reduce)");
    this.reducedMotion = motion?.matches ?? false;
    motion?.addEventListener("change", (e) => {
      this.reducedMotion = e.matches;
      for (const m of this.mounted.values()) {
        this.applyWindowOptions(m);
        this.drawWindowDiagnostics(m);
      }
    });
    this.slotSizes = new ResizeObserver(() => {
      this.layout();
      this.redraw();
    });
    this.watched = new Told((keys) => {
      this.ports.watchFiles(keys.map(fileOfKey));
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
      const m = this.currentMounted();
      return m?.buffer === buffer ? m.engine : undefined;
    };
    // `bomb`: the file's, as it was read (`FileState.bom`).
    const options = new OptionStore(this.registry);
    options.provide(
      "editor.bom",
      (buffer) => this.models.get(buffer.id)?.file?.bom,
    );
    // `editor.language`: the text model's language, `:set editor.language` its `setModelLanguage`.
    options.bind(
      "editor.language",
      filetypeBinding((buffer) => this.models.get(buffer.id)?.model),
    );
    // `editor.encoding`: the file's, as it was read (`FileState.encoding`);
    // `:set editor.encoding shift_jis` changes what it is next written in.
    options.bind("editor.encoding", {
      get: (buffer) => this.models.get(buffer.id)?.file?.encoding ?? "utf-8",
      set: (buffer, value) => {
        const loaded = this.models.get(buffer.id);
        const file = loaded?.file;
        if (loaded === undefined || file === undefined)
          return "E: editor.encoding はファイルの設定です: このバッファにはファイルがありません";
        // Another encoding is a change the file does not have yet: the
        // buffer is modified until it is written (`:up`, a quit, hot exit).
        if (file.encoding !== value) loaded.savedAlt = DELETED;
        file.encoding = value as TextEncoding;
        // A legacy encoding has no BOM to write.
        if (!takesBom(file.encoding)) file.bom = false;
        // The person chose: the fallback's choice is no longer to be said.
        if (file.ambiguous !== undefined) {
          file.ambiguous = undefined;
          this.syncFileNotices();
        }
        this.statusChanged();
        return undefined;
      },
    });
    // `editor.end_of_line`: the file's, as it was read (`FileState.eol`); `:set editor.end_of_line false`
    // changes how it is written, as in Vim.
    options.bind("editor.end_of_line", {
      get: (buffer) => this.models.get(buffer.id)?.file?.eol ?? true,
      set: (buffer, value) => {
        const file = this.models.get(buffer.id)?.file;
        if (file === undefined)
          return "E: editor.end_of_line はファイルの設定です: このバッファにはファイルがありません";
        file.eol = value as boolean;
        return undefined;
      },
    });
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
            (currentWindowOf(s) ?? { buffer: 0 }).buffer,
          );
          return entry.path === undefined ? undefined : bufferName(s, entry);
        },
      }),
      options,
      state,
    };
    this.refreshEntries();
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
    // The buffers' and windows' own settings, as the page before this one
    // left them; what is refused now is said.
    if (start.settings !== undefined) {
      // An extension's setting is declared when main's layers come.
      const refused = this.shared.options.restoreLocals(start.settings, true);
      if (refused.length > 0)
        this.report({
          summary:
            "前のページのバッファとウィンドウの設定の一部を戻せませんでした",
          detail: refused.join("\n"),
        });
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
        pane: (words) => this.sendPane(words),
        tabs: () => this.tree,
      },
    );
    this.savedSession = start.session;
    for (const view of start.views ?? [])
      this.restoredViews.set(view.window, view);
    const current = () => this.current();
    this.target = {
      get mode() {
        return current().engine.mode;
      },
      get awaitsChar() {
        return current().engine.awaitsChar;
      },
      handleKey: (key: Key) => {
        // The command line lost the focus (a click into a window): the
        // key is its, which takes the focus back.
        const waiting = this.shellWaiting();
        if (waiting) {
          // Windows share buffers: while a command waits its engine has the
          // keys, page-wide: CTRL-C cancels; the others are dropped (the
          // shell's) or held until the answer (a language server's).
          this.run(waiting, () => {
            waiting.engine.handleKey(key);
          });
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
        if (this.toLine([key])) return;
        if (this.holding(() => this.target.handleKey(key))) return;
        const m = current();
        this.run(m, () => {
          m.engine.handleKey(key);
        });
      },
      handleCommit: (text: string) => {
        const waiting = this.shellWaiting();
        if (waiting) {
          this.run(waiting, () => {
            waiting.engine.handleCommit(text);
          });
          return;
        }
        if (this.asking()) return;
        if (this.toLine(graphemes(text).map((g) => g.text))) return;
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
  /** The current window's editor, if it has one now. */
  currentMounted(): Mounted | undefined {
    const current = this.store.state.current;
    return current === undefined ? undefined : this.mounted.get(current);
  }

  current(): Mounted {
    const m = this.currentMounted();
    if (!m) throw new Error("the editor page has no current window on screen");
    return m;
  }

  /** The text model of a loaded buffer (the picker's preview shows it). */
  modelOf(buffer: BufferNumber): monaco.editor.ITextModel | undefined {
    return this.models.get(buffer)?.model;
  }

  /** The editor font the windows are drawn in. */
  get editorFont(): {
    readonly fontFamily: string;
    readonly fontSize: number;
    readonly lineHeight: number;
  } {
    return {
      fontFamily: this.theme.fontFamily,
      fontSize: this.theme.fontSize,
      lineHeight: this.theme.lineHeight,
    };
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
    this.lineClosed();
    const m = this.current();
    const kind = m.engine.awaitedLine;
    if (kind === "/" || kind === "?") endIncsearch(this.highlightHost(m));
    if (kind === ":") endSubstitutePreview(this.highlightHost(m));
    this.lineScroll = undefined;
    this.lineSerial += 1;
    this.lineNote = undefined;
    this.lineText = undefined;
    this.failedLine = undefined;
    this.origin = kind ?? "keys";
    this.originLine = line;
    try {
      this.run(m, () => {
        m.engine.handleLine(line);
      });
    } finally {
      this.origin = "keys";
    }
    const failed = this.failedLine;
    this.failedLine = undefined;
    if (failed !== undefined && kind !== undefined)
      this.reopenLine(kind, failed);
  }

  /**
   * What a command line opened in this Editor is given (`CommandLine.tsx`):
   * this Editor, DevHub's commands now and the Editor's, the lines of its
   * kind typed before, its registers and settings.
   */
  lineContext(kind: CmdlineKind): LineContext {
    return {
      target: this,
      entries: () =>
        kind === ":" ? this.refreshEntries() : Promise.resolve([]),
      editorCommands: editorCommandNames(
        this.registry,
        isVisual(this.currentMounted()?.engine.mode ?? "normal")
          ? "visual"
          : "normal",
        this.overTree(),
      ),
      history: this.cmdlineEnv().history(kind),
      cancel: () => undefined,
      commands: this.boundCommands,
      shared: this.lineServices(),
    };
  }

  /** DevHub's commands as the command line last named them: who runs a line (`devhubLines`). */
  private entries: readonly CommandLineEntryWire[] = [];

  /** DevHub's commands now, asked of main and kept for the lines run after. */
  private refreshEntries(): Promise<readonly CommandLineEntryWire[]> {
    const asked = this.ports.commandLineEntries();
    asked.then(
      (entries) => {
        this.entries = entries;
      },
      () => undefined,
    );
    return asked;
  }

  /**
   * Who runs a line this Editor is given, however it came (typed, `@:`, a
   * mapping, `:normal`): a line naming DevHub's command is DevHub's
   * (`whoRuns`, over the one table), any other the Editor's.
   */
  private readonly devhubLines: DevHubLines = {
    owns: (line) =>
      fileTreeLine(line) !== undefined ||
      whoRuns(
        commandLineTable(this.entries, {
          commands: editorCommandNames(this.registry),
          here: true,
        }),
        line,
        true,
      ).kind === "devhub",
    run: (line) => {
      const tree = fileTreeLine(line);
      if (tree === undefined) this.runDevHubLine(line);
      else this.runTreeLine(line, tree);
    },
  };

  /**
   * A line naming the file tree's command (`files:<id>`): the tree runs it
   * on its cursor row, as its key would (`mount.tsx` sets `treeCommand`).
   * A refusal opens the line again with why, as DevHub's do.
   */
  private runTreeLine(
    line: string,
    { id, rest }: NonNullable<ReturnType<typeof fileTreeLine>>,
  ): void {
    const why =
      rest === ""
        ? this.overTree()
          ? this.treeCommand(id)
          : NOT_OVER_THE_TREE
        : `files:${id} は引数を取りません`;
    if (why === undefined) return;
    void Promise.resolve().then(() => {
      this.reopenLine(":", { text: line, why });
    });
  }

  /** The current window is the file tree's: a line opened there is over the tree. */
  private overTree(): boolean {
    const s = this.store.state;
    return s.current === filesWindow(s);
  }

  /**
   * A line naming DevHub's command: main runs it through the path its key
   * takes. A refusal opens the line again with what was typed and why, as
   * a failed ex line does; a command's usage (`--help`) is its output
   * buffer, as the Editor's own commands' is.
   */
  private runDevHubLine(line: string): void {
    this.ports
      .runCommandLine(line)
      .then((answer) => {
        if (answer === null) return;
        if (answer.kind === "refused") {
          this.reopenLine(":", { text: line, why: answer.why });
          return;
        }
        // From outside a command, as `showExtension`'s: settled after.
        this.showOutput(
          { command: answer.command, text: answer.text },
          this.current().buffer,
        );
        this.afterCommand(undefined);
      })
      .catch((failure: unknown) => {
        this.reportRaw("コマンドを実行できませんでした。", failure);
      });
  }

  /**
   * `<D-q>:` with the keys in this Editor: the command line, opened as `:`
   * opens it (a count, a visual selection's `'<,'>`), so the two keys are
   * one here; from insert mode as `<C-o>:`, one command and back to insert.
   * A line open already keeps the keys.
   */
  openCommandLine(): void {
    if (this.giveBackFocus()) return;
    const mode = this.current().engine.mode;
    if (mode === "insert" || mode === "replace") this.target.handleKey("<C-o>");
    this.target.handleKey(":");
  }

  /**
   * The Editor's own completion of a line one of its commands reads
   * (`core/cmdlineComplete.ts`): files, buffers, settings, an extension's
   * words. The directory a file word needs is listed, and an extension's
   * command asked, before the items are given; what was listed is kept for
   * the line's life.
   */
  lineCompletion(): (text: string, caret: number) => Promise<Completions> {
    const listings = new Map<string, readonly DirectoryEntry[]>();
    const answers = new Map<string, readonly string[]>();
    const source = () => this.completionSource(listings, answers);
    return async (text, caret) => {
      const site = completionSite(text, caret, source().registry);
      if (site === undefined) return { from: caret, to: caret, items: [] };
      const asked = extensionNeeded(site);
      if (asked !== undefined) {
        const key = extensionKey(asked.command, asked.before);
        if (!answers.has(key))
          answers.set(
            key,
            await this.completeForExtension(asked.command, asked.before),
          );
      }
      const directory = listingNeeded(site, source().names);
      if (directory !== undefined && !listings.has(directory))
        listings.set(directory, await this.listForCompletion(directory));
      return {
        from: site.from,
        to: caret,
        items: candidatesAt(site, source()).map((one) => ({
          insert: one.text,
          label: one.label,
          kind: LINE_KINDS[one.kind],
          ...(one.detail === undefined ? {} : { detail: one.detail }),
          ...(one.signature === undefined ? {} : { signature: one.signature }),
          ...(one.description === undefined
            ? {}
            : { description: one.description }),
        })),
      };
    };
  }

  /**
   * A command line that failed opens again holding what was typed, and why
   * under it, as a quick input keeps its text with a validation message
   * (`docs/editor.md` "Feedback"). Only from normal mode: a line that left
   * the window in another mode is not typed again.
   */
  private reopenLine(
    kind: CmdlineKind,
    failed: { readonly text: string; readonly why: string },
  ): void {
    const m = this.currentMounted();
    if (m === undefined || m.engine.mode !== "normal") return;
    this.run(m, () => {
      m.engine.handleKey(kind);
    });
    if (m.engine.awaitedLine !== kind) return;
    this.lineSerial += 1;
    this.lineText = failed.text;
    this.lineNote = { text: failed.why, error: true };
    this.changed();
  }

  /** The command line's text was edited: a failure said under it is about another text now. */
  lineEdited(): void {
    if (
      this.lineNote?.error !== true ||
      this.current().engine.awaitedLine !== ":"
    )
      return;
    this.lineNote = undefined;
    this.redraw();
  }

  /**
   * An error a command said, where it belongs (`feedback.ts`): nothing, the
   * command line, the cursor, or a notice whose buttons answer an unsaved
   * close.
   */
  private sayError(text: string, m: Mounted): void {
    const said = feedbackOf(text, this.origin);
    switch (said.kind) {
      case "none":
        return;
      case "line":
        this.failedLine = { text: this.originLine, why: said.text };
        return;
      case "cursor":
        this.sayAtCursor(m, said.text);
        return;
      case "unsaved": {
        const typed = this.origin === ":" ? this.originLine : "q";
        const answers = unsavedAnswers(typed);
        const verb = /^\s*e(d(it?)?)?\b/u.test(typed) ? "開き直す" : "閉じる";
        this.askUnsaved({
          names: this.nameOf(m.buffer),
          detail: said.text,
          verb,
          save: () => {
            this.runLine(answers.save);
          },
          discard: () => {
            this.runLine(answers.discard);
          },
        });
        return;
      }
    }
  }

  /**
   * The unsaved-changes question (`feedback.ts`, class 4), the one prompt
   * for every close that would lose changes, by the keys or by the pointer:
   * a notice that stays, its buttons 保存して{verb} / 破棄して{verb}.
   */
  private askUnsaved(question: {
    readonly key?: string;
    readonly names: string;
    readonly detail: string;
    readonly verb: string;
    readonly save: () => void;
    readonly discard: () => void;
  }): void {
    this.report({
      ...(question.key === undefined ? {} : { key: question.key }),
      summary: `${question.names} に保存していない変更があります`,
      detail: question.detail,
      actions: [
        { label: `保存して${question.verb}`, run: question.save },
        { label: `破棄して${question.verb}`, run: question.discard },
      ],
    });
  }

  /** What a key could not do, said at the cursor, as VS Code says "No definition found". */
  private sayAtCursor(m: Mounted, text: string): void {
    if (this.store.state.current !== m.window) return;
    const set = m.engine.cursors;
    const at = set.cursors[set.primary].head;
    if (m.editor.getScrolledVisiblePosition(at) === null) return;
    this.openFloat({
      at,
      parts: [{ kind: "markdown", text: escapeMarkdown(text) }],
    });
  }

  /**
   * A server's word in the status bar was clicked: the command its part
   * declared (`statusCommand`, `ext:<owner/repo>:<id>`), run as a key
   * bound to it is; its failure said as a command's.
   */
  runStatusCommand(command: string): void {
    this.ports.runBoundCommand(command, []).catch((failure: unknown) => {
      this.reportRaw("コマンドを実行できませんでした。", failure);
    });
  }

  /** An ex command line, as if typed after `:` (a notice's answer). */
  runLine(line: string): void {
    if (this.current().engine.mode !== "normal") this.target.handleKey("<Esc>");
    this.target.handleKey(":");
    if (this.current().engine.awaitedLine !== ":") return;
    this.handleLine(line);
  }

  /** Whether `node` is this Editor's: its page, what it draws in the float layer, or a window's frame at its place. */
  owns(node: Node): boolean {
    return (
      this.windowsEl.parentElement?.contains(node) === true ||
      this.floatsEl.contains(node) ||
      [...this.mounted.values()].some((m) => m.frame.contains(node))
    );
  }

  /** Whether `element` holds this Editor's page or one of its windows' frames (a place's region). */
  drawnIn(element: Element): boolean {
    const page = this.windowsEl.parentElement;
    return (
      (page !== null && element.contains(page)) ||
      [...this.mounted.values()].some((m) => element.contains(m.frame))
    );
  }

  /** A click in this Editor (`owns`) keeps the line: its next key gives the line the keys back (`giveBackFocus`). */
  keepsLineAt(element: Element): boolean {
    return this.owns(element);
  }

  lineOpen(): boolean {
    return this.current().engine.awaitedLine !== undefined;
  }

  cancelLine(): void {
    this.lineClosed();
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
    this.lineNote = undefined;
    this.lineText = undefined;
    this.run(m, () => {
      m.engine.cancelLine();
    });
  }

  /**
   * While a command line is typed, the keys are its: its element takes
   * the focus again. False when none is.
   */
  private giveBackFocus(): boolean {
    return this.toLine([]);
  }

  /**
   * While a command line is open the keys are its (`docs/keybindings.md`
   * "It owns the keys"): `keys` that came to a window go into the line,
   * which takes the focus back, or wait for it to be drawn; never to the
   * buffer. False when no line is open.
   */
  private toLine(keys: readonly Key[]): boolean {
    if (
      this.typing === undefined &&
      this.current().engine.awaitedLine === undefined
    )
      return false;
    const line = this.openLine;
    if (line === undefined) {
      this.lineKeys.push(...keys);
      return true;
    }
    for (const key of keys) line.take(key);
    if (keys.length === 0)
      lineLayer(this.windowsEl.ownerDocument)
        .querySelector<HTMLElement>(`.${LINE_EDITOR} textarea`)
        ?.focus();
    return true;
  }

  /**
   * The open line's engine is the current window's, whatever happened
   * under it: a view's cursors set (an open's position, a reload, an edit
   * from outside), which leaves an engine's line, or another engine made
   * current (a late open, a window shown again). Opened again there as its
   * key opens it, its text kept (`typing.start`, and the line drawn stays,
   * as its serial does). A line opened by a key is noted here.
   */
  private keepLine(): void {
    const m = this.currentMounted();
    if (m === undefined) return;
    const awaited = m.engine.awaitedLine;
    const typing = this.typing;
    if (typing === undefined) {
      if (awaited !== undefined)
        this.typing = {
          kind: awaited,
          start: this.lineText ?? m.engine.lineStart,
        };
      return;
    }
    if (awaited === typing.kind) return;
    if (this.asking() === undefined && this.shellWaiting() === undefined)
      this.run(m, () => {
        const engine = m.engine;
        if (engine.awaitedLine !== undefined) engine.cancelLine();
        if (engine.mode === "insert" || engine.mode === "replace")
          engine.handleKey("<C-o>");
        else if (engine.pending) engine.handleKey("<Esc>");
        engine.handleKey(typing.kind);
      });
    if (m.engine.awaitedLine === typing.kind) return;
    // Nothing to type it in: closed, and said. What was typed is kept as
    // the newest line of its kind's history, for `<Up>` in the next line;
    // its keys went nowhere else.
    const typed = this.typedInLine(typing.start);
    this.lineClosed();
    this.lineText = undefined;
    this.lineNote = undefined;
    this.lineSerial += 1;
    if (typed !== "") {
      if (typing.kind === ":") commandTyped(typed);
      else
        m.services.state.set(
          searchHistory,
          m.lines.id,
          pushHistory(m.services.state.get(searchHistory, m.lines.id), typed),
        );
    }
    const name = this.nameOf(m.buffer);
    this.report(
      errorNotice(
        typed === ""
          ? `${typing.kind} の行は ${name} で開き直せないため閉じました`
          : `${typing.kind} の行は ${name} で開き直せないため閉じました。入力した「${typed}」は履歴に残しました（${typing.kind} のあと <Up> で戻せます）`,
      ),
    );
    // The keys back to the window, as a line closed gives them.
    this.focus();
  }

  /**
   * What is typed in the open line: its text once it is drawn, else what
   * it opened with and the characters held for it.
   */
  private typedInLine(start: string): string {
    if (this.openLine !== undefined) return this.openLine.text;
    const held = this.lineKeys.filter(
      (key) => !key.startsWith("<") || key === "<",
    );
    return start + held.join("");
  }

  /** The line is run or left: the keys are the windows' again. */
  private lineClosed(): void {
    this.typing = undefined;
    this.openLine = undefined;
    this.lineKeys.length = 0;
  }

  /**
   * A command line opened: where the window was, for `<Esc>` after an
   * incsearch scrolled it; `line` takes the keys that come to a window
   * while it is open. The keys that came before it was drawn go in now.
   */
  lineOpened(line: OpenLine): () => void {
    const m = this.current();
    this.lineScroll = {
      // Where a running scroll animation ends, not where it is drawn.
      top: m.view.geometry.targetScrollTop(),
      left: m.editor.getScrollLeft(),
    };
    this.openLine = line;
    for (const key of this.lineKeys.splice(0)) line.take(key);
    return () => {
      if (this.openLine === line) this.openLine = undefined;
    };
  }

  /**
   * What a command line opened here shares with the Editor: its registers
   * (`<C-r>`) and its settings; its own state and its own engines.
   */
  lineServices(): SharedServices {
    return {
      registers: this.shared.registers,
      options: this.shared.options,
      state: new StateStore(),
      hub: new EditorHub(),
    };
  }

  /** What the command line reads: the histories and the registers (`cmdline.ts`). */
  cmdlineEnv(): CmdlineEnv {
    return cmdlineEnv({ ...this.shared, commandHistory }, this.current().lines);
  }

  /** What `:` line completion reads (`core/cmdlineComplete.ts`); `listings` are the directories listed so far. */
  completionSource(
    listings: ReadonlyMap<string, readonly DirectoryEntry[]>,
    answers: ReadonlyMap<string, readonly string[]> = new Map(),
  ): CompletionSource {
    const state = this.store.state;
    const win = currentWindowIfAny(state);
    // `%` of a container file is `container:/…`, as the file commands read it.
    const pathOf = (n: number): string | undefined => {
      const entry = state.buffers.get(n);
      if (entry?.path === undefined) return undefined;
      return entry.on === "toolchain" ? bufferName(state, entry) : entry.path;
    };
    return {
      registry: this.registry,
      settings: () => this.shared.options.list(),
      resolve: (name) => {
        const m = this.current();
        return this.shared.options.resolve(name, m.lines, m.window);
      },
      names: {
        root: state.root,
        home: this.shared.state.get(machineHome, 0),
        current: win === undefined ? undefined : pathOf(win.buffer),
        alternate:
          win?.alternate === undefined ? undefined : pathOf(win.alternate),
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
      extension: (command, before) =>
        answers.get(extensionKey(command, before)),
    };
  }

  /** What an extension's command completes after `before` (its part may start for it); none on a failure, which is said. */
  async completeForExtension(
    command: string,
    before: readonly string[],
  ): Promise<readonly string[]> {
    // `:lsp`'s own: its subcommands, then the hosts' servers.
    if (command === "lsp") return lspWords(before, this.hosts.serverNames());
    const repository = this.extensionCommands.get(command);
    if (repository === undefined) return [];
    try {
      return await this.extensions.complete(repository, before);
    } catch (failure: unknown) {
      this.reportRaw("補完の候補を取得できませんでした。", failure);
      return [];
    }
  }

  /** A directory's entries for completion; a directory that cannot be listed has none. */
  async listForCompletion(
    directory: string,
  ): Promise<readonly DirectoryEntry[]> {
    const listing = await this.ports.listDirectory(directory);
    return listing.kind === "entries" ? listing.entries : [];
  }

  /** `editor.incremental_search` and `editor.incremental_command`: the command line's text changed. */
  previewSearch(kind: CmdlineKind, text: string): void {
    const m = this.current();
    if (kind === ":") {
      this.previewCommand(m, text);
      return;
    }
    const set = m.engine.cursors;
    this.lineNote = previewLineSearch(
      this.highlightHost(m),
      (pos) => {
        m.view.reveal(pos, "centerIfOutside");
      },
      kind,
      text,
      set.cursors[set.primary].head,
    );
    this.redraw();
  }

  /**
   * `editor.incremental_command`: a `:s` typed so far shows what it would replace, in the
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
      output: () => undefined,
      error: () => undefined,
      fail: () => undefined,
      language: languageFacts(m.model.getLanguageId()),
      features: noLanguageFeatures,
      floats: noFloats,
      pickers: noPickers,
      prompts: noPrompts,
    };
    const preview = substituteLinePreview(ctx, text, this.registry);
    if (preview) showSubstitutePreview(host, preview.spans, preview.args);
    else endSubstitutePreview(host);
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
      // A container file has no machine path for `%` to name.
      fileOf: (id) => machinePath(this.store.state.buffers.get(id)),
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

  /** The window whose engine waits for the shell or a result: input is its, page-wide. */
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
    try {
      return f();
    } finally {
      this.depth -= 1;
      this.inside -= 1;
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

  /**
   * Settled once buffer `buffer`'s file is read (or refused, or the buffer
   * unloaded): at once for a buffer with no read under way. Something said
   * at a window's cursor waits for it (`drops.ts`): the text arriving would
   * close a float opened before.
   */
  whenRead(buffer: BufferNumber): Promise<void> {
    const loaded = this.models.get(buffer);
    if (loaded === undefined || loaded.file?.status !== "loading")
      return Promise.resolve();
    return new Promise((settle) => {
      const waiting = this.reads.get(buffer) ?? [];
      waiting.push({
        resolve: settle,
        reject: () => {
          settle();
        },
      });
      this.reads.set(buffer, waiting);
    });
  }

  /** Apply a step from outside a command (a click into another window, the probe). */
  /** Settled once the tree has answered its pane command, if it sent one. */
  apply(step: Step): Promise<void> {
    const answered = this.outsideAnswer(this.store.apply(step));
    this.afterCommand(undefined);
    return answered;
  }

  /**
   * The tree's answer to a pane command a step sent from outside a command
   * (a click, a notice's button, a write that landed): no key waits for
   * it, and a refusal is said as a command's error is. Settled either way.
   */
  private outsideAnswer(answer: Pending<void> | undefined): Promise<void> {
    if (answer === undefined) return Promise.resolve();
    return answer.settled.catch((error: unknown) => {
      this.stepFailed(error instanceof Error ? error.message : String(error));
      this.changed();
    });
  }

  /**
   * A step asked for from outside the keys (the Markdown preview's toggle,
   * from the command line or a chord): applied, or its error said as a
   * command's is.
   */
  runStep(step: Step): Promise<void> {
    if (isFailed(step)) {
      this.stepFailed(step.error ?? "実行できませんでした");
      this.changed();
      return Promise.resolve();
    }
    return this.apply(step);
  }

  private afterCommand(m: Mounted | undefined): void {
    this.tellActive();
    const ran = m ? [m, ...this.handedTo] : [...this.handedTo];
    this.handedTo.clear();
    for (const one of ran) {
      this.messages.note(one.engine);
      const error = this.messages.takeError();
      if (error !== undefined) this.sayError(error, one);
      const output = this.messages.takeOutput();
      if (output !== undefined) this.showOutput(output, one.buffer);
      const info = this.messages.takeInfo();
      if (info !== undefined) this.say(info);
      this.showQuestion(one);
      this.noteCursorsOf(one);
    }
    this.store.update((now) => this.liveModified(now));
    this.checkFloat();
    this.settle();
  }

  /**
   * A command's output of more than one line: its output buffer, below
   * the current window, the focus where it was (`session/output.ts`).
   * `about`: the buffer the command ran in.
   */
  private showOutput(output: CommandOutput, about: BufferNumber): void {
    const step = showOutput(this.store.state, {
      command: output.command,
      text: output.text,
      about,
    });
    if (isFailed(step)) {
      this.stepFailed(step.error ?? "出力を表示できませんでした");
      return;
    }
    this.outsideAnswer(this.store.apply(step));
  }

  /** A `refreshLspInfo` is waiting for the turn to end. */
  private lspInfoQueued = false;

  /**
   * `:lsp info`'s output buffer, while there is one, says what the hosts
   * say now of the buffer it is about: after whatever changed, once, when
   * the turn ends (a change can come in the middle of carrying out a step).
   */
  private refreshLspInfo(): void {
    if (this.lspInfoQueued) return;
    this.lspInfoQueued = true;
    queueMicrotask(() => {
      this.lspInfoQueued = false;
      const s = this.store.state;
      const buffer = outputBuffer(s, LSP_INFO);
      if (buffer === undefined) return;
      const about = s.buffers.get(buffer)?.list?.about;
      if (about === undefined || !s.buffers.has(about)) return;
      const step = refreshOutput(s, LSP_INFO, lspInfoText(this.lspInfo(about)));
      if (step.session === s) return;
      this.store.apply(step);
      // Outside a command: its `listText` is carried out here.
      this.settle();
    });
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
    const id = s.current;
    const fresh = (m: Mounted | undefined): m is Mounted => {
      const win = m && s.windows.get(m.window);
      return (
        m !== undefined &&
        win !== undefined &&
        win.buffer === m.buffer &&
        this.models.get(m.buffer)?.gen === m.gen
      );
    };
    let m = id === undefined ? undefined : this.mounted.get(id);
    if (m === from && fresh(m)) return undefined;
    if (!fresh(m) || this.queue.length > 0) {
      // A split starts where `from`'s cursors are now.
      this.noteCursorsOf(from);
      this.settle();
      m = this.currentMounted();
    }
    if (m === undefined || m === from) return undefined;
    if (this.models.get(m.buffer)?.file?.status === "loading") {
      return {
        error: `E: "${this.nameOf(m.buffer)}" はまだ読み込み中です: 残りのキーは実行しません`,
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

  // ---- the tree: its tabs, and where each window is drawn ------------------------------

  /** The Workspace's tree as the page last heard it (`SessionHost.tabs`). */
  private tree: TreeTabs = NO_TABS;
  /** Each window's slot, while its place is drawn (`window/slots.ts`). */
  private readonly slots = new Map<WindowId, HTMLElement>();
  /** A slot resized: its window's editor laid out again. */
  private readonly slotSizes: ResizeObserver;

  /**
   * The tree read again: its tabs (`:tabs`, `gt`), and the window whose
   * place has the keyboard in the tab on screen is current. A place of
   * another kind with the keyboard leaves the current window as it was.
   */
  setTree(tree: TreeTabs): void {
    this.tree = tree;
    const tab = tree.tabs[tree.active];
    const place = tab?.panes.find((one) => one.id === tab.focused);
    const s = this.store.state;
    const window = place?.of === "editor" ? Number(place.page) : undefined;
    if (window !== undefined && s.windows.has(window) && s.current !== window) {
      this.apply(goToWindow(s, window, { place: false }));
      return;
    }
    if (s.current === undefined) {
      // The current window closed: the tree's next editor window is.
      const next = this.treeWindows().find((one) => s.windows.has(one));
      if (next !== undefined) {
        this.apply(goToWindow(s, next, { place: false }));
        return;
      }
    }
    this.changed();
  }

  /** The tree's tabs as the page last heard them. */
  tabs(): TreeTabs {
    return this.tree;
  }

  /**
   * The last window current that showed a file or an untitled buffer:
   * where a file opened from outside a window's commands goes
   * (`openOutside`). `session.current` is the one fact of
   * which window has the keys (none while a pane that is not an Editor
   * window has them); this keeps only the one before, which the session
   * forgets when the tree, a list or a preview becomes current.
   */
  private textCurrent: WindowId | undefined;

  /**
   * The Editor window last used, in the tab on screen
   * (`TreeEditor.textWindow`): the one current last that shows a file or an
   * untitled buffer — back past the tree, a list, a preview and any pane
   * that is not an Editor window (a browser, a terminal) — else the tab's
   * first such window. A file opened from outside a window's commands (the
   * tree, a result list, a preview's link, a server, main's opens:
   * `openOutside`) never opens in a tab the person is not looking at.
   */
  textWindow(): WindowId | undefined {
    const s = this.store.state;
    const { tabs, active } = this.tree;
    const here = new Set(
      (tabs[active]?.panes ?? [])
        .filter((one) => one.of === "editor")
        .map((one) => Number(one.page)),
    );
    const text = (window: WindowId | undefined) =>
      editorWindowOf(s, window) !== undefined;
    if (text(s.current)) this.textCurrent = s.current;
    const before = this.textCurrent;
    if (before !== undefined && text(before) && here.has(before)) return before;
    return [...here].find(text);
  }

  /** Whether the page has the keys: the current window's frame has the focus. */
  hasKeys(): boolean {
    const m = this.currentMounted();
    return m !== undefined && hasKeys(m.frame);
  }

  /** The windows of the tree's places, the tab on screen's first. */
  private treeWindows(): WindowId[] {
    const { tabs, active } = this.tree;
    const order = [tabs[active], ...tabs.filter((_, i) => i !== active)];
    return order.flatMap((tab) =>
      (tab?.panes ?? [])
        .filter((one) => one.of === "editor")
        .map((one) => Number(one.page)),
    );
  }

  /** Window `window`'s place was drawn (its slot) or went (undefined). */
  setSlot(window: WindowId, element: HTMLElement | undefined): void {
    const old = this.slots.get(window);
    if (old === element) return;
    if (old !== undefined) this.slotSizes.unobserve(old);
    if (element === undefined) this.slots.delete(window);
    else {
      this.slots.set(window, element);
      this.slotSizes.observe(element);
    }
    if (this.depth > 0) return;
    this.reconcile(new Set());
    this.layout();
    this.syncActive();
    this.changed();
  }

  // ---- the tree's asks: a window made for a place, windows ended with theirs ----------

  /**
   * A window for a place the tree is making (`EditorPaneAskWire` open):
   * on `buffer`, else `from`'s, else a new empty one. Its number is the
   * place's subject.
   */
  openWindowFor(args: {
    readonly buffer?: BufferNumber | "new" | "files";
    readonly from?: WindowId;
    /** A file by its path: its buffer, the cursor at its line and column. */
    readonly file?: {
      readonly path: string;
      readonly line?: number;
      readonly column?: number;
    };
  }): WindowId {
    // The file tree's buffer: the session's one, made when first asked for.
    // A file's: the one it has, else a new one, the cursor where asked.
    const files =
      args.buffer === "files"
        ? withFilesBuffer(this.store.state)
        : args.file !== undefined
          ? fileBufferAt(this.store.state, args.file)
          : undefined;
    const s = files?.session ?? this.store.state;
    const buffer = files?.buffer ?? (args.buffer as BufferNumber | "new");
    if (buffer !== undefined && buffer !== "new" && !s.buffers.has(buffer))
      throw new Error(`バッファ ${String(buffer)} はありません`);
    if (args.from !== undefined && !s.windows.has(args.from))
      throw new Error(`ウィンドウ ${String(args.from)} はありません`);
    const made = openWindow(s, {
      ...(buffer === undefined ? {} : { buffer }),
      ...(args.from === undefined ? {} : { from: args.from }),
    });
    this.apply(made.step);
    return made.window;
  }

  /**
   * The tree closed these windows' places (`EditorPaneAskWire` close): they
   * go; with `force`, a modified buffer no window shows any more drops its
   * changes.
   */
  closeWindowsFor(windows: readonly WindowId[], force: boolean): void {
    this.apply(closeWindows(this.store.state, windows, force));
  }

  /** The windows as the tree's port reads them (`EditorWindowWire`): each with its buffer's label. */
  windowsWire(): readonly EditorWindowWire[] {
    const s = this.store.state;
    return [...s.windows.values()].map((win) => {
      const entry = bufferOf(s, win.buffer);
      return {
        id: String(win.id),
        label: paneLabel(s, win.id),
        buffer: win.buffer,
        ...(entry.modified ? { modified: true as const } : {}),
        ...(entry.kind === "files" ? { files: true as const } : {}),
        // Where its file lives: a terminal opened from the window starts there.
        ...(entry.path === undefined
          ? {}
          : {
              context: {
                cwd: entry.path.slice(0, entry.path.lastIndexOf("/")) || "/",
                ...(entry.on === "toolchain"
                  ? { container: true as const }
                  : {}),
              },
            }),
      };
    });
  }

  /** What the tree's port was last told of the windows (`reportWindows`). */
  private windowsTold = "";

  /** The windows to the tree's port, whenever they or their labels changed. */
  reportWindows(): void {
    const windows = this.windowsWire();
    const told = JSON.stringify(windows);
    if (told === this.windowsTold) return;
    this.windowsTold = told;
    this.ports.tellWindows(windows);
  }

  /** Send a step's pane command to the tree: settled once it has answered. */
  private sendPane(words: readonly string[]): Pending<void> {
    return {
      server: "DevHub",
      what: `pane ${words[0] ?? ""}`,
      settled: this.ports
        .runPane(words, this.origin === "keys")
        .catch((error: unknown) => {
          throw new Error(remoteWords(error));
        }),
      cancel: () => undefined,
    };
  }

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
          for (const one of this.reads.get(effect.buffer) ?? [])
            one.reject(new Error("it was unloaded before it was read"));
          this.reads.delete(effect.buffer);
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
          this.readFileAgain(effect.buffer, effect.encoding);
          break;
        case "listText":
          this.replaceListText(effect.buffer);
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
    this.textWindow();
    this.reportWindows();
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
   * command line has it, nor from another pane (`mayTakeKeys`): this runs
   * after every step, a write landing while a terminal has the keys too.
   */
  private followFocus(): void {
    // The file tree or a picker has the keys (FT1, P1): nothing takes them from it.
    if (this.keysElsewhere()) return;
    // A command line has them, this Editor's or the document's (opened
    // before this Editor was drawn, say): they are its (`docs/keybindings.md`
    // "It owns the keys").
    if (inCommandLine(this.windowsEl.ownerDocument.activeElement)) return;
    const m = this.currentMounted();
    if (!m || this.typing !== undefined || m.engine.awaitedLine !== undefined)
      return;
    if (!m.editor.hasTextFocus() && this.mayTakeKeys(m)) m.editor.focus();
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

  /**
   * A text model for buffer `number`: its language (`language`, else the
   * file name's), the startup options, the count of outside changes.
   */
  private newModel(
    number: BufferNumber,
    text: string,
    entry: BufferEntry,
    language = languageFor(entry),
  ): monaco.editor.ITextModel {
    const model = monaco.editor.createModel(text, language);
    const buffer = new MonacoBuffer(number, model);
    this.shared.options.attach(buffer);
    // A new language (`:set editor.language`, a rename): the values looked
    // up by it, in the model's own indent options too.
    model.onDidChangeLanguage(() => {
      this.shared.options.attach(buffer);
    });
    model.onWillDispose(() => {
      this.shared.options.detach(buffer);
    });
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
   * (a file's indentation is not detected: `:set` decides it) and its
   * language (a `:set editor.language` holds over a reload), and its undo
   * starts at this text. The windows on it start again (`gen`), and the old
   * model goes once they have let go of it.
   */
  private retext(loaded: Loaded, text: string): void {
    const old = loaded.model;
    const entry = bufferOf(this.store.state, loaded.number);
    const o = old.getOptions();
    this.outside(() => {
      loaded.model = this.newModel(
        loaded.number,
        text,
        entry,
        old.getLanguageId(),
      );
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
    // The windows whose places are drawn, and the current one wherever it
    // is: its engine takes the keys a command line or a notice sends.
    const wanted = [...s.windows.keys()].filter(
      (id) => this.slots.has(id) || id === s.current,
    );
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
    const doc = this.windowsEl.ownerDocument;
    const frame = doc.createElement("div");
    frame.className = "devhub-editor-frame devhub-editor-page";
    frame.dataset.window = String(window);
    // The keyboard placed on its place goes on to its editor
    // (`window/keyboard.ts`).
    frame.tabIndex = -1;
    frame.dataset["focusHome"] = "";
    const host = doc.createElement("div");
    host.className = "devhub-editor-window";
    host.dataset.window = String(window);
    // The path line, the window's first line: what the window shows.
    const path = doc.createElement("div");
    path.className = "devhub-editor-path";
    frame.append(path, host);
    // Laid out before it is created: the engine shows its cursors and
    // reveals the primary as it starts, and an editor of 0x0 renders none
    // of it until something else changes (a new window had no caret).
    const size = this.placeFrame(window, frame);
    const editor = monaco.editor.create(host, {
      ...editorOptions(loaded.model),
      dimension: size,
      model: loaded.model,
      theme: THEME_NAME,
      ...fontOptions(this.theme),
    });
    const kept = this.kept.get(window);
    const restored = this.restoredViews.get(window);
    let restoredState: monaco.editor.ICodeEditorViewState | undefined;
    if (kept && kept.buffer === win.buffer && kept.gen === loaded.gen) {
      editor.restoreViewState(kept.state);
    } else if (restored && restored.buffer === win.buffer) {
      restoredState = restored.state as monaco.editor.ICodeEditorViewState;
      editor.restoreViewState(restoredState);
    }
    this.kept.delete(window);
    this.restoredViews.delete(window);
    const view = new MonacoView(editor);
    const lines = new EngineBuffer(win.buffer, loaded.model);
    // Monaco's suggest widget: a press on a row is `<C-y>`.
    const menu = windowMenu(
      editor,
      () => {
        this.target.handleKey("<C-y>");
      },
      (model, late) => {
        this.lateCompletionEdits(win.buffer, model, late);
      },
    );
    // Ghost text: an accepted item's command goes back to its server.
    const inline = windowInline(editor, {
      command: (_model, item) => {
        if (item.server === undefined || item.command === undefined) return;
        try {
          const pending = this.hosts.request(win.buffer, "executeCommand", {
            server: item.server,
            command: item.command,
          });
          pending.settled.catch((error: unknown) => {
            this.report({
              summary: `言語サーバー ${pending.server} のコマンドを実行できませんでした。`,
              technical: error instanceof Error ? error.message : String(error),
            });
          });
        } catch (error) {
          this.report({
            summary: `言語サーバー ${item.server} のコマンドを実行できませんでした。`,
            technical: error instanceof Error ? error.message : String(error),
          });
        }
      },
    });
    const self: { m?: Mounted } = {};
    const pathOf = () => machinePath(this.store.state.buffers.get(win.buffer));
    const features = hostLanguageFeatures(
      this.hosts,
      win.buffer,
      () => this.diagnosticsOf(win.buffer),
      {
        any: () => this.extensionEditor.hasHovers(pathOf()),
        at: (pos) => this.extensionEditor.hoversAt(pathOf(), pos),
      },
    );
    const floats: Floats = {
      open: ({ at, markdown, prefer, follows }) => {
        this.openFloat({
          at,
          parts: floatParts(markdown),
          ...(prefer === undefined ? {} : { prefer }),
          ...(follows === undefined ? {} : { follows }),
        });
      },
      focus: () => this.focusFloat(),
      close: () => {
        this.closeFloat();
      },
    };
    // Signature help: the servers and the float, asked by typing.
    const signature = windowSignature({
      features,
      floats,
      language: () => loaded.model.getLanguageId(),
      cursor: () => {
        const set = self.m?.engine.cursors;
        if (!set) throw new Error("signature help asked before the window");
        return set.cursors[set.primary].head;
      },
      // An answer to the key ("no signature help here"), not a failure.
      report: (text) => {
        this.say(text);
      },
      failures: this.serverFailures,
    });
    const { engine, services } = createEngine({
      buffer: lines,
      view,
      registry: this.registry,
      keymap: this.keymap,
      commands: this.boundCommands,
      settings: {
        setRun: (name, value, language) => {
          this.ports.setRunSetting(name, value ?? null, language ?? null);
        },
        persist: (name, value, language) =>
          this.ports.persistSetting(name, value ?? null, language ?? null),
      },
      shared: this.shared,
      devhub: this.devhubLines,
      commandHistory,
      session: this.store,
      shell: this.shellHost(() => this.mounted.get(window)),
      lsp: lspHost(this.hosts, this.serversTarget(), this.lspTrace),
      cursors: this.startCursors(window, lines),
      window,
      elsewhere: () => (self.m ? this.elsewhere(self.m) : undefined),
      // A wait's deadline and busy status, and its answer, come later: as
      // an engine call of this window's, unless its engine is gone.
      clock: PAGE_CLOCK,
      wake: (f) => {
        const now = self.m;
        if (!now || this.mounted.get(window) !== now) return;
        this.run(now, f);
        // Keys typed meanwhile that the window it left current could not
        // take (`gd` into a file being read): as typed, F10 holding them.
        for (const input of now.engine.leftHeld()) {
          if ("key" in input) this.target.handleKey(input.key);
          else this.target.handleCommit(input.commit);
        }
      },
      // The hosts' servers, the page's float, the suggest widget and the ghost text.
      language: {
        languages: monacoLanguages,
        features,
        edits: {
          apply: (edit, here) =>
            this.edits.applyHere(edit, here, (rest) => {
              // After the command: loading a file applies a session step.
              queueMicrotask(() => {
                void this.applyWorkspaceEdit(rest).then((failure) => {
                  if (failure !== undefined)
                    this.reportRaw("編集を適用できませんでした。", failure);
                });
              });
            }),
        },
        floats,
        pickers: {
          symbols: (symbols) => {
            this.pickers.symbols(symbols);
          },
          open: (kind) => this.pickers.open(kind),
        },
        prompts: this.prompts,
        inline,
        menu,
        signature,
      },
    });
    const m: Mounted = {
      window,
      buffer: win.buffer,
      gen: loaded.gen,
      frame,
      host,
      editor,
      view,
      engine,
      services,
      lines,
      model: loaded.model,
      disposables: [menu, this.ports.listenFrame(frame)],
    };
    frame.addEventListener("focus", () => {
      this.focusFrame(window);
    });
    // While a question or a shell waits for a key, a press in a window
    // moves the keyboard nowhere: the tree does not hear it on the place
    // (`PageApp`), as no other window becomes current here.
    frame.addEventListener("mousedown", (event) => {
      if (this.waitsForKey()) event.stopPropagation();
    });
    if (restoredState !== undefined)
      m.disposables.push(keepRestoredScroll(editor, restoredState));
    m.disposables.push(
      // `editor.highlight_search` draws the lines on screen: a scroll may show others.
      editor.onDidScrollChange((e) => {
        if (e.scrollTopChanged && this.mounted.get(window) === m)
          followScroll(this.highlightHost(m));
      }),
      // A click into another window makes it current first, so the
      // selection it makes is reported to that window's engine.
      editor.onMouseDown(() => {
        // While a question waits no other window becomes current.
        if (this.asking()) return;
        // The tree hears the press on its place (`PageApp`).
        if (this.store.state.current !== window && !this.giveBackFocus()) {
          this.apply(goToWindow(this.store.state, window, { place: false }));
        }
      }),
      listenMouse(editor, lines, (reported, unit) => {
        // A click while a line is typed moves nothing.
        if (this.giveBackFocus()) {
          view.showCursors(engine.cursors, engine.mode);
          return;
        }
        this.run(m, () => {
          engine.handleViewCursors(reported, unit);
        });
      }),
      // A right-click: the edit menu (`editMenu.ts`), Vim's 'mousemodel'
      // `popup_setpos`: outside the selection the cursor goes there first.
      editor.onContextMenu((e) => {
        if (this.asking() || this.giveBackFocus()) return;
        const at = {
          x: e.event.browserEvent.clientX,
          y: e.event.browserEvent.clientY,
        };
        // Where the pointer is, not the event's target: a right-click's
        // target can be Monaco's input under it, at the cursor.
        const hit = editor.getTargetAtClientPoint(at.x, at.y)?.position;
        const pos = hit ? editor.getModel()?.validatePosition(hit) : undefined;
        void this.openEditMenu(window, pos, at);
      }),
    );
    self.m = m;
    this.applyWindowOptions(m);
    this.mounted.set(window, m);
    // Its model now has a window to ask the servers through.
    this.semantic.refresh();
    this.syncActive();
  }

  /**
   * Which window draws the filled caret: the current one, while its pane
   * has the keys (`hasKeys`, the answer a terminal's cursor reads too: not
   * while the file tree, a picker, a command line or another pane has
   * them). The others draw it hollow (`devhub-window-active`,
   * `page/editor.css`).
   */
  syncActive(): void {
    const current = this.store.state.current;
    const elsewhere = this.keysElsewhere();
    for (const m of this.mounted.values()) {
      m.host.classList.toggle(
        "devhub-window-active",
        !elsewhere && m.window === current && hasKeys(m.frame),
      );
    }
  }

  /** What each editor was last given of its window's options (`applyWindowOptions`). */
  private readonly windowOptionsGiven = new WeakMap<Mounted, string>();

  /** The window's options (`core/options/window.ts`) to its editor, when they changed. */
  private applyWindowOptions(m: Mounted): void {
    const get = (name: EditorSettingKey) =>
      this.shared.options.get(name, m.lines, m.window);
    const values = {
      wrap: get("editor.wrap") === true,
      number: get("editor.line_numbers") === true,
      relativenumber: get("editor.relative_line_numbers") === true,
      list: get("editor.show_whitespace") === true,
      cursorline: get("editor.cursor_line") === true,
      scrolloff: Number(get("editor.scroll_off")),
      invisibles: get("editor.mark_invisibles") === true,
      scrollanimation:
        get("editor.scroll_animation") === true && !this.reducedMotion,
    };
    const key = JSON.stringify(values);
    if (this.windowOptionsGiven.get(m) === key) return;
    this.windowOptionsGiven.set(m, key);
    m.editor.updateOptions(windowOptions(values));
    m.view.setInvisibles(
      !values.invisibles && !values.list ? "off" : values.list ? "list" : "on",
    );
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
    // A command of its waiting for an answer ends unanswered.
    m.engine.abandon();
    // One left mid-command (`later`) has its window's new editor in its place.
    if (this.mounted.get(m.window) === m) this.mounted.delete(m.window);
    for (const one of m.disposables) one.dispose();
    m.lines.dispose();
    m.editor.dispose();
    m.frame.remove();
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
  /** The file tree's search, for its window's status bar (`mount.tsx` sets it to the tree's `searchCount`). */
  treeSearch: () => SearchCount | undefined = () => undefined;
  /**
   * The file tree's command run from a line (`files:<id>`; `mount.tsx`
   * sets it to the tree's `lineCommand`): why it did not run, or nothing.
   */
  treeCommand: (id: FileTreeCommandId) => string | undefined = () =>
    "ファイルツリーがありません";

  /** Something the status bar says changed outside the windows (the file tree's search): drawn again. */
  statusChanged(): void {
    this.redraw();
  }

  /**
   * What the status bar says of the search in `m` (`12/24`): the file
   * tree's in its window, the last search's elsewhere; none while a search
   * line is open (the line says it, at its end).
   */
  private searchCountOf(m: Mounted): SearchCount | undefined {
    if (m.buffer === filesBuffer(this.store.state)) return this.treeSearch();
    const line = m.engine.awaitedLine;
    if (line === "/" || line === "?") return undefined;
    const set = m.engine.cursors;
    return activeSearchCount(
      this.highlightHost(m),
      set.cursors[set.primary].head,
    );
  }
  /** The page's pickers (`mount.tsx` sets them). */
  pickers: Pickers = noPickers;

  /** DevHub's quick pick as the core's `Prompts` (`grn`, `gra`): a cancel answers `undefined`. */
  private readonly prompts: Prompts = {
    choose: (request) =>
      this.prompt("quick pick", async () => {
        const answer = await this.ports.ask({
          title: request.title,
          question: request.question,
          rows: request.rows,
        });
        return typeof answer === "number" && answer >= 0 ? answer : undefined;
      }),
    input: (request) =>
      this.prompt("quick pick", async () => {
        const answer = await this.ports.ask({
          title: request.title,
          question: request.question,
          rows: [],
          input: { default: request.default },
        });
        return typeof answer === "string" ? answer : undefined;
      }),
  };

  /** A question to the person as a `Pending`: it starts when waited on, and cannot be taken back. */
  private prompt<T>(what: string, ask: () => Promise<T>): Pending<T> {
    let asked: Promise<T> | undefined;
    return {
      server: "DevHub",
      what,
      get settled() {
        asked ??= ask();
        return asked;
      },
      cancel: () => undefined,
    };
  }

  /** A message in the current window's message line, as a command's. */
  /** What the LSP client's page side needs of the controller (`languageServers.ts`). */
  private serversTarget(): ServersTarget {
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const controller = this;
    return {
      get session() {
        return controller.store.state;
      },
      apply: (step) => {
        this.apply(step);
      },
      textWindow: () => this.textWindow(),
      markJump: (window) => {
        this.markJump(window);
      },
      say: (text) => {
        this.say(text);
      },
      report: (notice) => {
        this.report(notice);
      },
      ask: (request) => this.ports.ask(request),
      focus: () => {
        this.focus();
      },
      applyEdit: (edit) => this.applyWorkspaceEdit(edit),
      openLink: (url) => this.ports.openLink(url),
      extensionDiagnostics: () => this.extensionDiagnostics.files(),
      lspInfo: () => this.lspInfo(),
    };
  }

  /**
   * An extension's info or call log, from the command line: each its
   * command's output buffer (`extension_info:`, `extension_log:`), the
   * focus where it was; a failure is said.
   */
  async showExtension(repository: string, what: "info" | "log"): Promise<void> {
    try {
      if (what === "info") {
        const text = extensionInfoText(await this.extensions.info(repository));
        this.showOutput(
          { command: `extension_info:${repository}`, text },
          this.current().buffer,
        );
        this.afterCommand(undefined);
        return;
      }
      const lines = await this.extensions.log(repository);
      this.showOutput(
        {
          command: `extension_log:${repository}`,
          text: extensionLogText(repository, lines),
        },
        this.current().buffer,
      );
      this.afterCommand(undefined);
    } catch (failure: unknown) {
      this.report({
        summary: "拡張機能のログを表示できませんでした。",
        technical: failure instanceof Error ? failure.message : String(failure),
      });
    }
  }

  /**
   * A file that was not opened: refused for what it is (a directory,
   * binary, too large) is a reply to opening it, DevHub's notice; a read
   * that itself failed (the machine, the connection) of a buffer is a fact
   * of that buffer (`readKey`) until it is read, with 再試行: its page's
   * notice (`syncFileNotices`).
   */
  private sayRefused(
    name: string,
    read: Extract<EditorFileReadWire, { kind: "refused" }>,
    buffer?: BufferNumber,
  ): void {
    if (read.failed === true && buffer !== undefined) {
      this.fileFailures.set(readKey(buffer), {
        buffer,
        notice: {
          key: readKey(buffer),
          level: "error",
          summary: readFailedSummary(name),
          detail: read.reason,
          actions: [
            {
              label: "再試行",
              run: () => {
                this.readFileAgain(buffer);
              },
            },
          ],
        },
      });
      this.syncFileNotices();
      return;
    }
    this.report({
      summary:
        read.failed === true ? readFailedSummary(name) : refusedSummary(name),
      detail: read.reason,
    });
  }

  /** A step asked for outside a command line that failed: nothing when it is no error (`feedback.ts`), else a notice. */
  stepFailed(error: string): void {
    if (feedbackOf(error, "keys").kind === "none") return;
    this.report(errorNotice(error));
  }

  /** What a key in the current window cannot do, said at its cursor (`sayAtCursor`). */
  sayCannot(text: string): void {
    const m = this.currentMounted();
    if (m !== undefined) this.sayAtCursor(m, text);
  }

  /** `:w {file}` onto a file that is there: asked, as Save As asks (上書き). */
  private existsNotice(
    name: string,
    e: Extract<Effect, { type: "writeFile" }>,
  ): EditorNotice {
    return {
      // A question with its answer, not a failure.
      level: "info",
      summary: `${name} は既にあります。`,
      actions: [
        {
          label: "上書き",
          run: () => {
            void this.writeElsewhere({ ...e, force: true, append: false });
          },
        },
      ],
    };
  }

  /**
   * An answer the person asked for, or a result the screen does not
   * show: an info notice, never an error (`report`). What only confirms
   * what the person did and sees is not said at all.
   */
  say(text: string): void {
    this.report({ summary: text, level: "info" });
  }

  /**
   * What the registry leaves out of the person's bindings in the Editor's
   * modes (`personKeymap.ts`): a fact of the document's, which every
   * Editor says alike, so one notice for all of them (a keyed
   * `EditorNotice`), held while there are any.
   */
  private sayKeybindingProblems(): void {
    const problems = personProblems(this.registry);
    if (problems.length === 0) this.notices.resolve(KEYBINDINGS_NOTICE);
    else {
      this.notices.report({
        key: KEYBINDINGS_NOTICE,
        summary: `エディタのキーバインドのうち ${String(problems.length)} 件を使えません。`,
        detail: problems.join("\n"),
      });
    }
  }

  /** A failure or a fact to know: DevHub's notice (`notices.ts`). */
  report(notice: EditorNotice): void {
    this.notices.report(notice);
  }

  /**
   * A failure whose words are the program's own (an exception's, a host's
   * anomaly): said as `what`, in the person's terms, its own words journaled
   * and offered as the copyable detail.
   */
  private reportRaw(what: string, failure: unknown): void {
    this.report({
      summary: what,
      technical: failure instanceof Error ? failure.message : String(failure),
    });
  }

  /** A file buffer's model, still the one `loaded` is (not unloaded meanwhile). */
  private still(loaded: Loaded): boolean {
    return this.models.get(loaded.number) === loaded;
  }

  /**
   * The attached container's name, for a container file's breadcrumb and
   * status (`api:`): asked of main at each container file's read, since a
   * container may be attached or detached while the page lives.
   */
  private containerName: string | undefined;

  private askContainerName(): void {
    void this.ports.containerName().then(
      (name) => {
        const now = name ?? undefined;
        if (now === this.containerName) return;
        this.containerName = now;
        for (const m of this.mounted.values())
          this.writePath(m.window, m.frame);
        this.changed();
      },
      (error: unknown) => {
        console.error("[devhub] the container's name was not told", error);
      },
    );
  }

  /**
   * The additional edits (an import) of a completion item accepted
   * before its resolve answered (`page/completion.ts` `LateEdits`), applied
   * when they come as a server's edit is (`applyWorkspaceEdit`: its own
   * undo step, cursors and marks carried), under VS Code's rule for late
   * edits: refused, and said, when the item's insertion or a change
   * since ended before one of them starts (its range would no longer be
   * where the server meant). A failed resolve is said where it is asked
   * (`page/completion.ts` `resolvedOf`).
   */
  private lateCompletionEdits(
    buffer: BufferNumber,
    model: monaco.editor.ITextModel,
    late: LateEdits,
  ): void {
    let first: Pos | undefined = late.inserted;
    const listening = model.onDidChangeContent((event) => {
      for (const change of event.changes) {
        const end = {
          lineNumber: change.range.endLineNumber,
          column: change.range.endColumn,
        };
        if (first === undefined || comparePos(end, first) < 0) first = end;
      }
    });
    late.edits.then(
      async (edits) => {
        listening.dispose();
        if (edits.length === 0) return;
        const moved = first;
        if (
          model.isDisposed() ||
          (moved !== undefined &&
            edits.some(
              (edit) =>
                comparePos(moved, {
                  lineNumber: edit.range.startLineNumber,
                  column: edit.range.startColumn,
                }) < 0,
            ))
        ) {
          this.report({
            summary: "補完に伴う編集（import など）を適用しませんでした。",
            detail: "補完のあとにバッファが変わったためです。",
          });
          return;
        }
        const failure = await this.applyWorkspaceEdit([
          { file: this.fileOf(buffer), edits },
        ]);
        if (failure !== undefined)
          this.report({
            summary: "補完に伴う編集（import など）を適用できませんでした。",
            technical: `${late.server}: ${failure}`,
          });
      },
      () => {
        listening.dispose();
      },
    );
  }

  /** A file buffer's file: on the machine, or a container file. */
  private fileOf(buffer: BufferNumber): FileRef {
    const file = fileRefOf(bufferOf(this.store.state, buffer));
    if (file === undefined)
      throw new Error(`editor page: buffer ${String(buffer)} has no file`);
    return file;
  }

  /**
   * Read a file buffer's text into its new model. One past the large-file
   * confirmation limit (VS Code's: a file on another machine over 10 MB) is
   * read once the person says so in the quick pick, as VS Code's "Open
   * Anyway"; the buffer is loading meanwhile, so keys wait.
   */
  private readFile(loaded: Loaded, large = false): void {
    const file = this.fileOf(loaded.number);
    if (file.on === "toolchain") this.askContainerName();
    void this.ports.readFile(file, this.decoding(), large).then(
      (read) => {
        if (!this.still(loaded)) return;
        if (read.kind === "large") void this.askLarge(loaded, read.bytes);
        else this.takeRead(loaded, read);
      },
      (error: unknown) => {
        if (this.still(loaded))
          this.takeRead(loaded, {
            kind: "refused",
            reason: String(error),
            failed: true,
          });
      },
    );
  }

  /** A large file: open it anyway, or not (it is then refused, read-only, as a file that is too large). */
  private async askLarge(loaded: Loaded, bytes: number): Promise<void> {
    const name = this.nameOf(loaded.number);
    const size = `${(bytes / 1024 / 1024).toFixed(1)} MB`;
    const answer = await this.ports.ask({
      title: `${name} はとても大きなファイルです (${size})`,
      question:
        "ファイル全体を接続経由で読み込みます。大きなファイルでは一部の機能をオフにします。",
      rows: [
        { label: "それでも開く", english: "Open Anyway" },
        { label: "開かない", english: "Don't Open" },
      ],
    });
    if (!this.still(loaded)) return;
    if (answer === 0) this.readFile(loaded, true);
    else
      this.takeRead(loaded, {
        kind: "refused",
        reason: `大きすぎるため (${size}) 開いていません`,
      });
  }

  private takeRead(
    loaded: Loaded,
    read: Exclude<EditorFileReadWire, { readonly kind: "large" }>,
  ): void {
    const file = loaded.file;
    if (!file) return;
    // A read that came back: a failed one before it no longer holds (one
    // that failed again says so anew, `sayRefused`).
    if (this.fileFailures.delete(readKey(loaded.number)))
      this.syncFileNotices();
    const kept = this.restores.get(loaded.number);
    if (kept !== undefined) {
      this.restores.delete(loaded.number);
      this.restore(loaded, file, kept, read);
      this.readDone(loaded);
      this.afterFiles();
      return;
    }
    const name = this.nameOf(loaded.number);
    switch (read.kind) {
      case "text":
        // Its windows start again at the session's cursors, on the text.
        this.retext(loaded, this.lines(file, read.text));
        file.status = "ready";
        file.base = read.hash;
        file.encoding = read.encoding;
        file.bom = read.bom;
        file.ambiguous = read.ambiguous;
        break;
      case "absent":
        file.status = "ready";
        file.base = null;
        file.eol = true;
        file.empty = true;
        break;
      case "refused":
        file.status = "refused";
        file.reason = read.reason;
        this.store.update((now) =>
          updateBuffer(now, loaded.number, { readOnly: true }),
        );
        this.sayRefused(name, read, loaded.number);
        break;
    }
    this.readDone(loaded);
    this.afterFiles();
  }

  /** Whoever waits for `loaded`'s read (`EditTarget.load`) hears how it went. */
  private readDone(loaded: Loaded): void {
    const waiting = this.reads.get(loaded.number);
    if (waiting === undefined) return;
    this.reads.delete(loaded.number);
    for (const one of waiting) {
      if (loaded.file?.status === "refused")
        one.reject(new Error(loaded.file.reason ?? "it was not opened"));
      else one.resolve();
    }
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
    const action = restoreFile(kept, read);
    file.status = "ready";
    file.encoding = kept.encoding;
    file.bom = kept.bom;
    file.base = kept.base;
    // The kept text is the buffer's lines; how the file ends is the disk's.
    if (read.kind === "text") this.lines(file, read.text);
    switch (action.kind) {
      case "onBase":
        this.retext(loaded, bufferText(action.saved).text);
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
        break;
      case "deleted":
        this.retext(loaded, kept.text);
        loaded.savedAlt = DELETED;
        file.base = null;
        file.gone = true;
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

  /**
   * A file's text as the buffer holds it (`bufferText`): its lines, the
   * final line end off, and how it ended noted in `file` (`editor.end_of_line`).
   */
  private lines(file: FileState, text: string): string {
    const read = bufferText(text);
    file.eol = read.eol;
    file.empty = read.empty;
    return read.text;
  }

  /** The text `:w` writes of `loaded` (`writtenText`: `editor.end_of_line`, `editor.fix_end_of_line`). */
  private written(loaded: Loaded, file: FileState): string {
    return writtenText(
      loaded.model.getValue(),
      loaded.model.getEOL(),
      file,
      this.shared.options.get(
        "editor.fix_end_of_line",
        new MonacoBuffer(loaded.number, loaded.model),
      ) as boolean,
    );
  }

  /** `:w[!]`: the text to main, checked against the hash it was read at. */
  private writeFile(buffer: BufferNumber, force: boolean): Promise<boolean> {
    const loaded = this.models.get(buffer);
    const file = loaded?.file;
    if (!loaded || !file) {
      this.stepFailed("ファイル名がありません");
      return Promise.resolve(false);
    }
    const name = this.nameOf(buffer);
    const why = unwritable(file);
    if (why !== undefined) {
      this.report({ summary: writeFailedSummary(name), detail: why });
      return Promise.resolve(false);
    }
    const text = this.written(loaded, file);
    const alt = loaded.model.getAlternativeVersionId();
    const done = (written: EditorFileWrittenWire): boolean => {
      if (!this.still(loaded)) return false;
      let landed = false;
      switch (written.kind) {
        case "written":
          landed = true;
          file.base = written.hash;
          file.empty = text === "";
          file.gone = undefined;
          loaded.savedAlt = alt;
          this.store.update((now) =>
            updateBuffer(now, buffer, { conflict: undefined }),
          );
          this.fileFailures.delete(writeKey(buffer));
          this.syncFileNotices();
          this.hosts.saved(buffer);
          break;
        case "changed":
          // A reply to the write; the conflict itself, with its remedies,
          // is the buffer's fact (`syncFileNotices`).
          this.report({
            summary: changedSummary(name),
            detail: CHANGED_DETAIL,
          });
          break;
        case "failed":
          this.fileFailures.set(writeKey(buffer), {
            buffer,
            notice: {
              key: writeKey(buffer),
              level: "error",
              summary: writeFailedSummary(name),
              detail: written.reason,
              actions: [
                {
                  label: "再試行",
                  run: () => {
                    void this.tracked(buffer, this.writeFile(buffer, force));
                  },
                },
              ],
            },
          });
          this.syncFileNotices();
          break;
      }
      this.afterFiles();
      return landed;
    };
    return this.ports
      .writeFile({
        file: this.fileOf(buffer),
        text,
        encoding: file.encoding,
        bom: file.bom,
        hash: file.base,
        force,
      })
      .then(done, (error: unknown) =>
        done({ kind: "failed", reason: String(error) }),
      );
  }

  /**
   * How a read takes a file's bytes as text (`EditorDecodingWire`): in
   * `encoding` (`:reopen`), else in the encoding found, with
   * `editor.fallback_encoding` when Shift_JIS and EUC-JP both read it.
   */
  decoding(encoding?: TextEncoding): EditorDecodingWire {
    return {
      fallback: this.shared.options.getGlobal(
        "editor.fallback_encoding",
      ) as FallbackEncoding,
      ...(encoding === undefined ? {} : { encoding }),
    };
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
      if (step.error !== undefined) this.stepFailed(step.error);
    });
  }

  /**
   * `:e!` (E3): the file's text again, as one undo step; the buffer's
   * changes stay one `u` away. `encoding` (`:reopen`): read in it.
   */
  private readFileAgain(buffer: BufferNumber, encoding?: TextEncoding): void {
    const loaded = this.models.get(buffer);
    const file = loaded?.file;
    if (!loaded || !file) {
      this.stepFailed("ファイル名がありません");
      return;
    }
    if (file.status === "loading") return;
    const name = this.nameOf(buffer);
    // A loaded buffer was opened already, large or not.
    void this.ports
      .readFile(this.fileOf(buffer), this.decoding(encoding), true)
      .then((read) => {
        if (!this.still(loaded)) return;
        // As `takeRead`: the read came back, so the failed one before it is over.
        if (this.fileFailures.delete(readKey(buffer))) this.syncFileNotices();
        if (read.kind === "absent") {
          if (file.status === "ready") {
            file.base = null;
            file.gone = true;
            loaded.savedAlt = DELETED;
            this.store.update((now) =>
              updateBuffer(now, buffer, { conflict: undefined }),
            );
          } else {
            this.report({ summary: goneSummary(name) });
          }
        } else if (read.kind === "large") {
          throw new Error("editor page: a read with large came back large");
        } else if (read.kind === "refused") {
          this.sayRefused(name, read, buffer);
        } else {
          const wasRefused = file.status === "refused";
          this.reloadText(loaded, this.lines(file, read.text));
          file.status = "ready";
          file.base = read.hash;
          file.encoding = read.encoding;
          file.bom = read.bom;
          file.gone = undefined;
          file.ambiguous = read.ambiguous;
          this.store.update((now) =>
            updateBuffer(now, buffer, {
              conflict: undefined,
              ...(wasRefused ? { readOnly: undefined } : {}),
            }),
          );
        }
        this.afterFiles();
      });
  }

  /** A followed file changed on disk: the external-change policy (`files.ts`). */
  fileChanged(change: EditorFileChangeWire): void {
    for (const loaded of [...this.models.values()]) {
      const file = loaded.file;
      const entry = this.store.state.buffers.get(loaded.number);
      const ref = entry === undefined ? undefined : fileRefOf(entry);
      if (
        !file ||
        entry === undefined ||
        ref?.path !== change.file.path ||
        ref.on !== change.file.on
      )
        continue;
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
          this.reloadText(loaded, this.lines(file, action.text));
          file.base = action.hash;
          file.encoding = action.encoding;
          file.bom = action.bom;
          file.gone = undefined;
          break;
        case "conflict":
          file.gone = undefined;
          this.store.update((now) =>
            updateBuffer(now, loaded.number, {
              conflict: { diskHash: action.diskHash },
            }),
          );
          break;
        case "deleted":
          // No disk version left to conflict with: the deleted fact only.
          file.base = null;
          file.gone = true;
          loaded.savedAlt = DELETED;
          this.store.update((now) =>
            updateBuffer(now, loaded.number, { conflict: undefined }),
          );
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

  /** What the edit applier carries out an edit on (`workspaceEdit.ts`). */
  private editTarget(): EditTarget {
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const controller = this;
    return {
      get session() {
        return controller.store.state;
      },
      text: (buffer) => {
        const loaded = this.models.get(buffer);
        if (!loaded || loaded.file?.status === "loading") return undefined;
        const entry = this.store.state.buffers.get(buffer);
        const unchangeable =
          loaded.file?.status === "refused"
            ? `開かれていません (${loaded.file.reason ?? "refused"})`
            : entry?.readOnly === true || entry?.list !== undefined
              ? "読み取り専用です"
              : undefined;
        return {
          lines: new MonacoBuffer(buffer, loaded.model),
          ...(unchangeable === undefined ? {} : { unchangeable }),
        };
      },
      load: (path) => {
        const added = addBuffer(this.store.state, path);
        const effects: Effect[] = [];
        const session = ensureLoaded(added.session, added.buffer, effects);
        const read = new Promise<BufferNumber>((resolve, reject) => {
          const loaded = this.models.get(added.buffer);
          if (loaded && loaded.file?.status !== "loading" && !effects.length) {
            if (loaded.file?.status === "refused")
              reject(new Error(loaded.file.reason ?? "it was not opened"));
            else resolve(added.buffer);
            return;
          }
          const waiting = this.reads.get(added.buffer) ?? [];
          waiting.push({
            resolve: () => {
              resolve(added.buffer);
            },
            reject,
          });
          this.reads.set(added.buffer, waiting);
        });
        if (session !== this.store.state) this.apply(ok(session, effects));
        return read;
      },
      edit: (buffer, batches) => {
        this.editBuffer(buffer, batches);
      },
      version: (buffer) => this.hosts.version(buffer),
      list: (path) => this.ports.listDirectory(path),
      create: (path) => this.ports.createPath(path, false),
      rename: (from, to) => this.ports.renamePath(from, to),
      remove: (path) => this.ports.removePath(path),
      moved: (from, to) => {
        const session = movedBuffers(this.store.state, from, to);
        if (session !== this.store.state) this.apply(ok(session));
      },
    };
  }

  /** What an extension's `editor` needs of the page. */
  private extensionEditorTarget(): ExtensionEditorTarget {
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const controller = this;
    return {
      get session() {
        return controller.store.state;
      },
      apply: (step) => {
        this.apply(step);
      },
      text: (buffer) => {
        const loaded = this.models.get(buffer);
        if (!loaded || loaded.file?.status !== "ready") return undefined;
        return {
          // As the hosts have it (`asFileText`): the lines each ended.
          text: loaded.model.getValue() + loaded.model.getEOL(),
          languageId: loaded.model.getLanguageId(),
        };
      },
      version: (buffer) => this.hosts.version(buffer),
      applyEdit: (edit) => this.applyWorkspaceEdit(edit),
      diagnostics: this.extensionDiagnostics,
      appendToList: (buffer, text) => {
        this.appendToList(buffer, text);
      },
      changed: () => {
        this.changed();
      },
      setInBuffer: (buffer, key, value) => {
        const refused = this.shared.options.setIn(key, value, "buffer", buffer);
        if (refused === undefined) this.changed();
        return refused;
      },
    };
  }

  /**
   * A list buffer's text replaced in the session (an output run again,
   * `:lsp info` following its buffer): into its model with no undo step
   * and not modified; each window's cursors stay on their lines, as far as
   * the text reaches.
   */
  private replaceListText(buffer: BufferNumber): void {
    const text = this.store.state.buffers.get(buffer)?.list?.text;
    const loaded = this.models.get(buffer);
    if (text === undefined || !loaded) return;
    const model = loaded.model;
    if (model.getValue() === text) return;
    const on = [...this.mounted.values()].filter(
      (m) => m.model === model && m.gen === loaded.gen,
    );
    const before = new Map(on.map((m) => [m, places(m.engine.cursors)]));
    this.outside(() => {
      model.applyEdits([{ range: model.getFullModelRange(), text }]);
    });
    loaded.savedAlt = model.getAlternativeVersionId();
    const last = model.getLineCount();
    for (const m of on) {
      const was = before.get(m)!;
      const head = was.cursors[was.primary]!.head;
      const lineNumber = Math.min(head.lineNumber, last);
      const at = {
        lineNumber,
        column: Math.min(head.column, model.getLineMaxColumn(lineNumber)),
      };
      // After the effects are carried out: not a command inside another.
      queueMicrotask(() => {
        if (this.mounted.get(m.window) !== m) return;
        this.run(m, () => {
          m.engine.handleViewCursors({
            cursors: [{ head: at, anchor: at }],
            primary: 0,
          });
        });
      });
    }
  }

  /**
   * Text at the end of an extension's list buffer (`listBuffer.append`):
   * into its model with no undo step and not modified; when it follows,
   * each window whose cursor was on the last line goes to the new last line.
   */
  private appendToList(buffer: BufferNumber, text: string): void {
    const entry = this.store.state.buffers.get(buffer);
    this.apply(ok(appendList(this.store.state, buffer, text)));
    const loaded = this.models.get(buffer);
    if (!loaded || text === "") return;
    const model = loaded.model;
    const last = model.getLineCount();
    const on = [...this.mounted.values()].filter(
      (m) =>
        m.model === model &&
        m.gen === loaded.gen &&
        m.engine.cursors.cursors[m.engine.cursors.primary].head.lineNumber ===
          last,
    );
    const end = model.getFullModelRange().getEndPosition();
    this.outside(() => {
      model.applyEdits([
        {
          range: new monaco.Range(
            end.lineNumber,
            end.column,
            end.lineNumber,
            end.column,
          ),
          text,
        },
      ]);
    });
    loaded.savedAlt = model.getAlternativeVersionId();
    if (entry?.list?.follow !== true) return;
    const head = { lineNumber: model.getLineCount(), column: 1 };
    for (const m of on) {
      this.run(m, () => {
        m.engine.handleViewCursors({
          cursors: [{ head, anchor: head }],
          primary: 0,
        });
      });
    }
  }

  /**
   * A language server's edits to a buffer (`EditTarget.edit`): one undo
   * step, every window's cursors on it carried through, as a reload's.
   */
  private editBuffer(
    buffer: BufferNumber,
    batches: readonly (readonly TextEdit[])[],
  ): void {
    const loaded = this.models.get(buffer);
    if (!loaded)
      throw new Error(`editor page: buffer ${String(buffer)} is not loaded`);
    const on = [...this.mounted.values()].filter(
      (m) => m.model === loaded.model && m.gen === loaded.gen,
    );
    const before = new Map(on.map((m) => [m, places(m.engine.cursors)]));
    const origin = { lineNumber: 1, column: 1 };
    const undoTo = on[0]
      ? (before.get(on[0]) as CursorPlaces)
      : { cursors: [{ head: origin, anchor: origin }], primary: 0 };
    const lines = on[0]?.lines ?? new MonacoBuffer(buffer, loaded.model);
    this.outside(() => {
      lines.pushStackElement();
      for (const edits of batches)
        lines.pushEditOperations(undoTo, edits, () => {
          const head = mapPos(undoTo.cursors[undoTo.primary].head, edits).pos;
          return { cursors: [{ head, anchor: head }], primary: 0 };
        });
      lines.pushStackElement();
    });
    for (const [m, set] of before) {
      this.run(m, () => {
        m.engine.handleViewCursors(
          batches.reduce((places, edits) => cursorsThrough(places, edits), set),
        );
      });
    }
    this.store.update((now) => this.liveModified(now));
  }

  /**
   * `workspace/applyEdit` (`languageServers.ts`): the edit on the page's
   * own path, then the page as after a command.
   */
  async applyWorkspaceEdit(edit: WorkspaceEdit): Promise<string | undefined> {
    try {
      return await this.edits.apply(edit);
    } finally {
      this.afterFiles();
    }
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
      this.written(loaded, loaded.file ?? loadingFile()),
    );
    const alt = loaded.model.getAlternativeVersionId();
    const name = relativeTo(this.store.state.root, e.path);
    const stop = (notice: EditorNotice) => {
      this.report(notice);
      this.afterFiles();
    };
    return this.ports
      .readFile({ on: "machine", path: e.path }, this.decoding())
      .then((read): Promise<boolean> | boolean => {
        if (!this.still(loaded)) return false;
        let out = text;
        let hash: string | null = null;
        let encoding = loaded.file?.encoding ?? "utf-8";
        let bom = loaded.file?.bom ?? false;
        if (read.kind === "refused") {
          this.sayRefused(name, read);
          this.afterFiles();
          return false;
        }
        if (read.kind === "text") {
          if (!e.append && !e.force) {
            stop(this.existsNotice(name, e));
            return false;
          }
          hash = read.hash;
          if (e.append) {
            out = appendText(read.text, text);
            encoding = read.encoding;
            bom = read.bom;
          }
        }
        const done = (written: EditorFileWrittenWire): boolean => {
          if (!this.still(loaded)) return false;
          switch (written.kind) {
            case "written":
              if (e.rename) {
                loaded.file = {
                  status: "ready",
                  base: written.hash,
                  encoding,
                  bom,
                  eol: loaded.file?.eol ?? true,
                  empty: out === "",
                };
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
              this.afterFiles();
              return true;
            case "changed":
              stop(
                e.append
                  ? { summary: changedSummary(name), detail: CHANGED_DETAIL }
                  : this.existsNotice(name, e),
              );
              return false;
            case "failed":
              stop({
                summary: writeFailedSummary(name),
                detail: written.reason,
              });
              return false;
          }
        };
        return this.ports
          .writeFile({
            file: { on: "machine", path: e.path },
            text: out,
            encoding,
            bom,
            hash,
            force: e.force,
          })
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
    void this.ports
      .readFile({ on: "machine", path: e.path }, this.decoding(), true)
      .then((read) => {
        if (!this.still(loaded)) return;
        if (read.kind === "absent") {
          this.say(`${name} はありません。`);
        } else if (read.kind === "large") {
          throw new Error("editor page: a read with large came back large");
        } else if (read.kind === "refused") {
          this.sayRefused(name, read);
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
              // What the screen does not show: undo stops here.
              this.say(
                `「${name}」は大きなファイルになりました。ここより前の変更は元に戻せません。`,
              );
              this.afterFiles();
              return;
            }
            this.wrapFor(loaded, text);
            const { edits, before } = this.applyText(loaded, text);
            const here = this.store.state.current;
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
        }
        this.afterFiles();
      });
  }

  /** Tell main which files to follow and which buffers are modified. */
  private tellMain(): void {
    const s = this.store.state;
    const keys: string[] = [];
    for (const loaded of this.models.values()) {
      const entry = s.buffers.get(loaded.number);
      const file = entry === undefined ? undefined : fileRefOf(entry);
      if (loaded.file?.status === "ready" && file !== undefined)
        keys.push(fileKey(file));
    }
    this.watched.set(keys.sort());
    this.modifiedNames.set(
      [...s.buffers.values()]
        .filter((entry) => entry.modified)
        .map((entry) => bufferName(s, entry)),
    );
  }

  // ---- layout, theme, the chrome -----------------------------------------------------

  /** The size a window's editor had when last drawn at a place: a window off screen keeps it. */
  private lastSize = { width: 800, height: 600 };

  /**
   * Window `window`'s frame into its place's slot (else the page's hidden
   * holder: a current window off screen still runs its engine), and the
   * size its editor takes there: the slot's, less the status line.
   */
  private placeFrame(
    window: WindowId,
    frame: HTMLElement,
  ): { readonly width: number; readonly height: number } {
    const slot = this.slots.get(window);
    const parent = slot ?? this.windowsEl;
    if (frame.parentElement !== parent) parent.append(frame);
    frame.toggleAttribute("data-current", this.store.state.current === window);
    this.writePath(window, frame);
    if (slot === undefined) return this.lastSize;
    // The editor's room is its host's: the slot less the path line.
    const host = frame.querySelector(":scope > .devhub-editor-window");
    const size = {
      width: host?.clientWidth ?? 0,
      height: host?.clientHeight ?? 0,
    };
    if (size.width > 0 && size.height > 0) this.lastSize = size;
    return size;
  }

  /**
   * The window's path line: its buffer's name (`shownName`), one part per
   * folder with a chevron between, the last part the name.
   */
  private writePath(window: WindowId, frame: HTMLElement): void {
    const line = frame.querySelector<HTMLElement>(
      ":scope > .devhub-editor-path",
    );
    const s = this.store.state;
    const win = s.windows.get(window);
    if (line === null || win === undefined) return;
    const name = shownName(s, bufferOf(s, win.buffer), this.containerName);
    if (line.dataset["name"] === name) return;
    line.dataset["name"] = name;
    const doc = line.ownerDocument;
    const parts = name.split("/").filter((part) => part !== "");
    const nodes: Node[] = [];
    for (const [index, part] of (parts.length > 0 ? parts : [name]).entries()) {
      if (index > 0) {
        const chevron = doc.createElement("span");
        chevron.className =
          "codicon codicon-chevron-right devhub-editor-path-chevron";
        chevron.setAttribute("aria-hidden", "true");
        nodes.push(chevron);
      }
      const span = doc.createElement("span");
      span.className = "devhub-editor-path-part";
      span.textContent = part;
      nodes.push(span);
    }
    line.title = name;
    line.replaceChildren(...nodes);
  }

  private layout(): void {
    for (const m of this.mounted.values()) {
      const { width, height } = this.placeFrame(m.window, m.frame);
      const now = m.editor.getLayoutInfo();
      if (now.width !== width || now.height !== height) {
        m.editor.layout({ width, height });
      }
    }
  }

  /** Where `element` is in the page (the overlay over the tree's area), in its pixels. */
  private rectIn(element: Element): Rect {
    const page = this.windowsEl.parentElement;
    const at = element.getBoundingClientRect();
    const origin = page?.getBoundingClientRect() ?? { left: 0, top: 0 };
    return {
      x: at.left - origin.left,
      y: at.top - origin.top,
      width: at.width,
      height: at.height,
    };
  }

  /** The keyboard placed on a window's place: it is current, its editor has the keys. */
  private focusFrame(window: WindowId): void {
    const s = this.store.state;
    if (s.current !== window && s.windows.has(window) && !this.asking())
      this.apply(goToWindow(s, window, { place: false }));
    this.focus();
  }

  setTheme(theme: EditorThemeWire): void {
    this.theme = theme;
    for (const m of this.mounted.values()) {
      m.editor.updateOptions(fontOptions(theme));
    }
  }

  /**
   * Put the keys in the current window's editor, where the Editor may
   * (`mayTakeKeys`).
   */
  focus(): void {
    if (this.openFloatState?.focused === true) return;
    // The keys given to the Editor while its line is open are the line's.
    if (this.toLine([])) return;
    const m = this.currentMounted();
    if (m !== undefined && this.mayTakeKeys(m)) m.editor.focus();
  }

  /**
   * Whether the Editor may put the keys in `m`'s editor now: they are its
   * own already (a window, its page's chrome, the command line typed for
   * it), or the window's rule lets `m`'s place take them (`mayTakeFocus`:
   * from inside its region, or from nowhere into the region the keyboard
   * is placed on). Never from another pane: where the keys go between
   * panes is the tree's focused pane, said by main's placement or by the
   * person's press, and the Editor's `session.current` is not that — it
   * stays on its window while a terminal beside it has the keys. A step
   * the Editor carries out by itself (a write or a read landing, a file
   * changed on disk) once took them back from the terminal just clicked,
   * and the tree followed the theft (`PageApp`'s focus).
   */
  private mayTakeKeys(m: Mounted): boolean {
    const active = this.windowsEl.ownerDocument.activeElement;
    if (active !== null && (this.owns(active) || inCommandLine(active)))
      return true;
    return mayTakeFocus(m.frame);
  }

  /** Only the chrome changed (a command line's note): drawn again. */
  private redraw(): void {
    this.chromeNow = undefined;
    for (const listener of [...this.listeners]) listener();
  }

  private changed(): void {
    this.keepLine();
    this.lspTrace.setSetting(
      this.shared.options.getGlobal("editor.lsp_trace") === true,
    );
    this.syncFileNotices();
    // The hosts first: `ui.active`'s version is theirs.
    this.syncHosts();
    this.tellActive();
    this.syncMarkers();
    this.chromeNow = undefined;
    for (const listener of [...this.listeners]) listener();
    this.scheduleSave();
  }

  /**
   * The buffers' file facts as page notices (`files.ts`,
   * `docs/page-notices.md`), each one notice while it holds: a conflict
   * (the file changed on disk and the buffer too, with 再読み込み and
   * 上書き保存), a file gone from disk (with 保存, which writes it back),
   * and a read or a write that failed (said where it failed, with 再試行)
   * until the buffer is read or written. A buffer unloaded takes its facts
   * with it.
   *
   * They are the trouble of the page that shows the buffer: each window
   * drawn in its place says its own buffer's. A buffer no such window shows
   * (hidden, `:wa` over buffers not on screen) is said by the Editor's
   * current window, else its first: the page the person reaches the buffer
   * from. Never a toast. With no window drawn they wait for one.
   */
  private syncFileNotices(): void {
    const s = this.store.state;
    const facts = new Map<BufferNumber, PageNotice[]>();
    const say = (buffer: BufferNumber, notice: PageNotice) => {
      const said = facts.get(buffer) ?? [];
      said.push(notice);
      facts.set(buffer, said);
    };
    const holding = new Set<string>();
    for (const loaded of this.models.values()) {
      const file = loaded.file;
      const entry = s.buffers.get(loaded.number);
      if (file === undefined || entry === undefined) continue;
      const n = loaded.number;
      const name = bufferName(s, entry);
      if (entry.conflict !== undefined)
        say(n, {
          key: conflictKey(n),
          level: "error",
          summary: conflictSummary(name),
          detail: CONFLICT_DETAIL,
          actions: [
            {
              label: "再読み込み",
              run: () => {
                this.readFileAgain(n);
              },
            },
            {
              label: "上書き保存",
              run: () => {
                void this.tracked(n, this.writeFile(n, true));
              },
            },
          ],
        });
      else if (file.gone === true)
        say(n, {
          key: goneKey(n),
          level: "error",
          summary: goneSummary(name),
          detail: GONE_DETAIL,
          actions: [
            {
              label: "保存",
              run: () => {
                void this.tracked(n, this.writeFile(n, false));
              },
            },
          ],
        });
      const other = file.ambiguous;
      if (other !== undefined)
        say(n, {
          key: encodingKey(n),
          level: "info",
          summary: ambiguousSummary(name, file.encoding, other),
          detail: AMBIGUOUS_DETAIL,
          actions: [
            {
              label: `${encodingLabel(other)} で開き直す`,
              run: () => {
                this.readFileAgain(n, other);
              },
            },
          ],
          close: () => {
            file.ambiguous = undefined;
            this.syncFileNotices();
          },
        });
      // A failed read or write holds while its buffer is loaded, until the
      // buffer is read (`takeRead`, `readFileAgain`) or written.
      holding.add(readKey(n));
      holding.add(writeKey(n));
    }
    for (const [key, failure] of [...this.fileFailures]) {
      if (!holding.has(key)) this.fileFailures.delete(key);
      else say(failure.buffer, failure.notice);
    }
    // The windows drawn in their places (a slot is its page's, which hosts
    // its notices): a window the tree has not given its place yet says
    // nothing, as a page not on screen.
    const windows = [...s.windows.values()].filter((one) =>
      this.slots.has(one.id),
    );
    const home = windows.find((one) => one.id === s.current) ?? windows[0];
    const shown = new Set(windows.map((one) => one.buffer));
    const now = new Map<WindowId, PageNotice[]>();
    for (const window of windows)
      now.set(window.id, [...(facts.get(window.buffer) ?? [])]);
    if (home !== undefined)
      for (const [buffer, notices] of facts)
        if (!shown.has(buffer)) now.get(home.id)?.push(...notices);
    for (const window of [...this.fileNoticesSaid.keys()])
      if (!now.has(window)) {
        this.fileNoticesSaid.delete(window);
        this.ports.declareNotices(window, []);
      }
    for (const [window, notices] of now) {
      const words = JSON.stringify(
        notices.map((one) => [
          one.key,
          one.summary,
          one.detail,
          one.actions?.map((action) => action.label),
        ]),
      );
      const before = this.fileNoticesSaid.get(window);
      if (before?.words === words) continue;
      if (notices.length === 0 && before === undefined) continue;
      if (notices.length === 0) this.fileNoticesSaid.delete(window);
      else this.fileNoticesSaid.set(window, { words, notices });
      this.ports.declareNotices(window, notices);
    }
  }

  /** Each window's page notices from its buffers' files, as last declared (the probe's). */
  fileNotices(): ReadonlyMap<WindowId, readonly PageNotice[]> {
    return new Map(
      [...this.fileNoticesSaid].map(([window, said]) => [window, said.notices]),
    );
  }

  /** The Editor stopping: its windows' page notices go with it. */
  endFileNotices(): void {
    for (const window of [...this.fileNoticesSaid.keys()])
      this.ports.declareNotices(window, []);
    this.fileNoticesSaid.clear();
  }

  private uiRpc: RpcPeer | undefined;
  /** What the broker was last told of the current window (`ui.active`). */
  private toldActive: string | undefined;

  /**
   * The current window's file, language, version, cursors and mode, to the
   * broker whenever they differ from what it was last told; `null` when the
   * window shows no file (a list, a page, an untitled buffer).
   */
  private tellActive(): void {
    const rpc = this.uiRpc;
    if (rpc === undefined) return;
    const s = this.store.state;
    const m = s.current === undefined ? undefined : this.mounted.get(s.current);
    const entry = m === undefined ? undefined : s.buffers.get(m.buffer);
    let active: ActiveEditorWire | null = null;
    const path = machinePath(entry);
    // An extension's `ui.active` is a machine file: a container file is none.
    if (m !== undefined && entry?.kind === "file" && path !== undefined) {
      const mode = m.engine.mode;
      active = {
        file: path,
        languageId: m.model.getLanguageId(),
        // The hosts' version (`PageHosts.version`), the one `editor.edit`
        // is checked against; 0 for a buffer they do not have (large file).
        version: this.hosts.version(m.buffer) ?? 0,
        selections: m.engine.cursors.cursors.map((c) => {
          const [a, b] = [c.anchor, c.head].sort(
            (x, y) => x.lineNumber - y.lineNumber || x.column - y.column,
          );
          return {
            startLineNumber: a?.lineNumber ?? 1,
            startColumn: a?.column ?? 1,
            endLineNumber: b?.lineNumber ?? 1,
            endColumn: b?.column ?? 1,
          };
        }),
        mode:
          m.engine.awaitedLine !== undefined
            ? "cmdline"
            : mode === "visualLine" || mode === "visualBlock"
              ? "visual"
              : mode,
        settings: this.extensionSettingsIn(m.buffer, m.window),
      };
    }
    const told = JSON.stringify(active);
    if (told === this.toldActive) return;
    this.toldActive = told;
    rpc.notify("ui/active", { active });
  }

  /**
   * Every extension's setting in effect in buffer `buffer` (shown in
   * `window`), with where it comes from in the API's English words
   * (`sourceWords`, not the person's `sourceLabel`): each extension reads
   * its own (`ui.active`).
   */
  /**
   * A server's gate (`enabledBy`) in buffer `buffer`: `undefined` while it
   * is `true` (or not declared yet: no extension's settings have come),
   * else where it is set `false`, in the words `:set` shows the person.
   */
  private gateOff(key: string, buffer: BufferNumber): string | undefined {
    if (this.shared.options.find(key) === undefined) return undefined;
    const resolved = this.shared.options.resolveIn(key, buffer);
    if (resolved === undefined || resolved.value !== false) return undefined;
    return sourceLabel(resolved.source, key, resolved.language);
  }

  private extensionSettingsIn(
    buffer: BufferNumber,
    window: WindowId,
  ): ActiveEditorWire["settings"] {
    const out: Record<
      string,
      { value: boolean | number | string; from: string }
    > = {};
    for (const setting of this.shared.options.extensionSettings()) {
      const resolved = this.shared.options.resolveIn(
        setting.name,
        buffer,
        window,
      );
      if (resolved !== undefined)
        out[setting.name] = {
          value: resolved.value,
          from: sourceWords(resolved.source, setting.name, resolved.language),
        };
    }
    return out;
  }

  /**
   * Why buffer `number` is not given to the hosts (`syncHosts`), in words
   * `:lsp info` and the status item say beside each server of its
   * language; `undefined`: it is given.
   */
  private unsent(number: BufferNumber): string | undefined {
    const entry = this.store.state.buffers.get(number);
    if (entry === undefined || fileRefOf(entry) === undefined)
      return "このバッファはファイルではないため、言語サーバーは読めません";
    const loaded = this.models.get(number);
    if (loaded === undefined || loaded.file?.status !== "ready")
      return "ファイルをまだ読み込んでいません";
    if (isLargeModel(loaded.model))
      return "ファイルが大きいため (Monaco の大きなファイルのモード)、言語サーバーに渡していません";
    return undefined;
  }

  /** `:lsp info` for the current window's buffer (`LspHost.info`). */
  private lspInfo(buffer = this.current().buffer): LspInfoView {
    const m = [...this.mounted.values()].find((one) => one.buffer === buffer);
    const language =
      m?.model.getLanguageId() ??
      this.models.get(buffer)?.model.getLanguageId() ??
      "plaintext";
    return {
      buffer: bufferName(this.store.state, bufferOf(this.store.state, buffer)),
      ...this.hosts.view(buffer, language, this.unsent(buffer)),
    };
  }

  /**
   * Tell the hosts which buffers they may have (`PageHosts.documents`): a
   * file's, read, not in Monaco's large-file mode. Never a `list` or `page`
   * buffer, nor an untitled one, which no server can name. Their
   * languages go to the broker as `language:<id>` (`LanguageActivation`).
   */
  private syncHosts(): void {
    if (this.syncingHosts) return;
    this.syncingHosts = true;
    try {
      const s = this.store.state;
      const docs: HostDocument[] = [];
      for (const loaded of this.models.values()) {
        const entry = s.buffers.get(loaded.number);
        const file = entry === undefined ? undefined : fileRefOf(entry);
        if (file === undefined || this.unsent(loaded.number) !== undefined)
          continue;
        let source = this.hostSources.get(loaded.model);
        if (source === undefined) {
          source = asFileText(new MonacoBuffer(loaded.number, loaded.model));
          this.hostSources.set(loaded.model, source);
        }
        docs.push({
          doc: loaded.number,
          // A container file is the server's own path (`convert.ts`).
          file,
          language: loaded.model.getLanguageId(),
          source,
          offBy: (key) => this.gateOff(key, loaded.number),
        });
      }
      this.hosts.documents(docs);
      this.languageActivation.languages(docs.map((doc) => doc.language));
    } finally {
      this.syncingHosts = false;
    }
  }

  private computeChrome(): Chrome {
    const s = this.store.state;
    const windows: WindowChrome[] = [];
    for (const m of this.mounted.values()) {
      if (!this.slots.has(m.window)) continue;
      const set = m.engine.cursors;
      const primary = set.cursors[set.primary].head;
      const line = statusLine(
        s,
        m.window,
        {
          mode: m.engine.mode,
          cursors: set.cursors.length,
          line: primary.lineNumber,
          column: primary.column,
        },
        this.containerName,
      );
      const current = m.window === s.current;
      windows.push({
        window: m.window,
        current,
        status: current ? this.statusBar(m, line) : line,
      });
    }
    const current = this.currentMounted();
    const page = this.windowsEl.parentElement;
    return {
      windows,
      area:
        current !== undefined && this.slots.has(current.window)
          ? this.rectIn(current.host)
          : undefined,
      page: {
        x: 0,
        y: 0,
        width: page?.clientWidth ?? 0,
        height: page?.clientHeight ?? 0,
      },
      awaited: this.typing?.kind ?? current?.engine.awaitedLine,
      lineStart:
        this.lineText ?? this.typing?.start ?? current?.engine.lineStart ?? "",
      lineNote: this.lineNote,
      lineSerial: this.lineSerial,
      question: current?.engine.question,
      float: this.floatShown(),
    };
  }

  /** The open float with its anchor in the page, or none when its window is not drawn. */
  private floatShown(): FloatShown | undefined {
    const open = this.openFloatState;
    if (open === undefined || !this.slots.has(open.m.window)) return undefined;
    const at = open.m.editor.getScrolledVisiblePosition(open.request.at);
    if (at === null) return undefined;
    const editor = this.rectIn(open.m.host);
    const fonts = open.m.editor.getOption(monaco.editor.EditorOption.fontInfo);
    return {
      parts: open.request.parts,
      anchor: {
        x: editor.x + at.left,
        y: editor.y + at.top,
        width: Math.ceil(fonts.typicalHalfwidthCharacterWidth),
        height: at.height,
      },
      prefer: open.request.prefer ?? "above",
      focused: open.focused,
    };
  }

  private openFloatState: OpenFloat | undefined;

  /** What a float asks of the page: the system clipboard (as `"+y` writes it), and a failure to report. */
  readonly floatPorts: FloatPorts = {
    writeClipboard: async (text) => {
      this.clipboardText = text;
      this.clipboardSeq += 1;
      await this.ports.writeClipboard(text);
      this.refreshClipboard();
    },
    // Thrown outside any handler, so it reaches the page's root failure handler.
    reportFailure: (error) => {
      queueMicrotask(() => {
        throw error;
      });
    },
  };

  /**
   * Open a float at a position of the current window (`K`'s hover, a
   * diagnostic, signature help), unfocused: the editor keeps the keys. It
   * replaces an open one, and closes by itself when the window changes, the
   * buffer is edited, the cursor moves or the window scrolls (`closeFloat`).
   */
  openFloat(request: FloatRequest): void {
    this.closeFloat();
    const m = this.current();
    if (m.editor.getScrolledVisiblePosition(request.at) === null)
      throw new Error(
        `a float at ${String(request.at.lineNumber)}:${String(request.at.column)} was asked for where the window shows no text`,
      );
    const scroll = m.editor.onDidScrollChange((event) => {
      if (event.scrollTopChanged || event.scrollLeftChanged) this.closeFloat();
    });
    this.openFloatState = {
      request,
      m,
      version: m.model.getVersionId(),
      head: m.engine.cursors.cursors[m.engine.cursors.primary].head,
      focused: false,
      scroll,
    };
    this.changed();
  }

  /** Give the open float the keys (`K` again): false when none is open. */
  focusFloat(): boolean {
    const open = this.openFloatState;
    if (open === undefined) return false;
    open.focused = true;
    this.changed();
    return true;
  }

  /** Close the float, if one is open; the keys go back to the editor. */
  closeFloat(): void {
    const open = this.openFloatState;
    if (open === undefined) return;
    this.openFloatState = undefined;
    open.scroll.dispose();
    this.changed();
    if (open.focused) this.focus();
  }

  /** After a command: a float stays only while its window, text and cursor are as they were. */
  private checkFloat(): void {
    const open = this.openFloatState;
    if (open === undefined) return;
    const set = open.m.engine.cursors;
    const head = set.cursors[set.primary].head;
    if (
      this.mounted.get(open.m.window) !== open.m ||
      this.store.state.current !== open.m.window ||
      (open.request.follows !== true &&
        (open.m.model.getVersionId() !== open.version ||
          comparePos(head, open.head) !== 0))
    )
      this.closeFloat();
  }

  /** The status bar: the current window's state and its file's language, indent, line ends. */
  private statusBar(m: Mounted, status: StatusLine): StatusBar {
    const { options } = this.shared;
    const spaces = options.get("editor.insert_spaces", m.lines) === true;
    const width = options.get(
      spaces ? "editor.indent_width" : "editor.tab_width",
      m.lines,
    );
    const id = m.model.getLanguageId();
    const language = monaco.languages
      .getLanguages()
      .find((one) => one.id === id);
    const recording = m.engine.recording;
    const waiting = this.shellWaiting()?.engine.waitingFor;
    const search = this.searchCountOf(m);
    return {
      ...status,
      language:
        id === "plaintext"
          ? "プレーンテキスト"
          : (language?.aliases?.[0] ?? id),
      indent: `${spaces ? "スペース" : "タブ幅"}: ${String(width)}`,
      encoding: encodingLabel(
        this.models.get(m.buffer)?.file?.encoding ?? "utf-8",
      ),
      eol: m.model.getEOL() === "\r\n" ? "CRLF" : "LF",
      ...(recording === undefined ? {} : { recording: `記録中 @${recording}` }),
      ...(search === undefined ? {} : { search }),
      ...(waiting?.busy === true
        ? { waiting: `${waiting.server}: ${waiting.what}` }
        : {}),
      ...(isLargeModel(m.model) ? { largeFile: LARGE_FILE_NOTE } : {}),
      ...statusCounts(this.diagnosticsOf(m.buffer)),
      ...this.hosts.status(id, m.buffer, this.unsent(m.buffer)),
    };
  }

  /** A buffer's diagnostics: its servers' joined with the extensions' of its file. */
  private diagnosticsOf(buffer: BufferNumber): readonly Diagnostic[] {
    return this.extensionDiagnostics.join(
      this.hosts.diagnostics(buffer),
      machinePath(this.store.state.buffers.get(buffer)),
    );
  }

  /** `editor.diagnostics.*` in `buffer` (and `window`): what to draw. */
  private diagnosticDrawing(
    buffer: TextBuffer,
    window?: WindowId,
  ): DiagnosticDrawing {
    const get = (key: EditorSettingKey) =>
      this.shared.options.get(key, buffer, window);
    return {
      underline: get("editor.diagnostics.underline") === true,
      signs: get("editor.diagnostics.signs") === true,
      virtualText: get(
        "editor.diagnostics.virtual_text",
      ) as DiagnosticDrawing["virtualText"],
    };
  }

  /** A window's signs and virtual text, at its primary cursor's line. */
  private drawWindowDiagnostics(m: Mounted): void {
    const set = m.engine.cursors;
    this.windowDiagnostics.set(m.editor, {
      drawing: this.diagnosticDrawing(m.lines, m.window),
      list: this.diagnosticsOf(m.buffer),
      cursorLine: set.cursors[set.primary]!.head.lineNumber,
    });
  }

  /** Each model's markers follow its buffer's diagnostics, and each window's signs and virtual text. */
  private syncMarkers(): void {
    for (const m of this.mounted.values()) this.drawWindowDiagnostics(m);
    for (const loaded of this.models.values()) {
      const { underline } = this.diagnosticDrawing(
        new MonacoBuffer(loaded.number, loaded.model),
      );
      this.markers.set(
        loaded.model,
        underline ? this.diagnosticsOf(loaded.number) : [],
      );
      this.decorations.set(
        loaded.model,
        this.extensionEditor.decorationsOf(
          machinePath(this.store.state.buffers.get(loaded.number)),
        ),
      );
    }
  }

  /** The edit menu at `at` (this page's coordinates), after a right-click at `pos` in `window`. */
  private async openEditMenu(
    window: WindowId,
    pos: Pos | undefined,
    at: { readonly x: number; readonly y: number },
  ): Promise<void> {
    const m = this.mounted.get(window);
    if (!m) return;
    const set = m.engine.cursors;
    if (
      pos !== undefined &&
      !set.cursors.some((c) => {
        const [from, to] =
          comparePos(c.anchor, c.head) <= 0
            ? [c.anchor, c.head]
            : [c.head, c.anchor];
        return comparePos(from, pos) <= 0 && comparePos(pos, to) <= 0;
      })
    ) {
      this.run(m, () => {
        m.engine.handleViewCursors({
          cursors: [{ anchor: pos, head: pos }],
          primary: 0,
        });
      });
    }
    const entry = this.store.state.buffers.get(m.buffer);
    const items = editMenu({
      mode: m.engine.mode,
      modifiable: entry?.readOnly !== true,
      provides: (feature) =>
        m.services.language?.features?.provides(feature) ?? false,
    });
    const chosen = await this.ports.showMenu({
      items: items.map(({ id, label, enabled, separatorBefore }) => ({
        id,
        label,
        ...(enabled ? {} : { enabled: false as const }),
        ...(separatorBefore === true ? { separatorBefore } : {}),
      })),
      at,
    });
    const item = items.find((one) => one.id === chosen);
    if (!item || this.mounted.get(window) !== m) return;
    if (this.current() !== m) this.goToWindowOf(window);
    // A paste reads the system clipboard first: the page's copy can lag it.
    if (item.id === "paste") {
      const seq = (this.clipboardSeq += 1);
      const text = await this.ports.readClipboard();
      if (seq === this.clipboardSeq) this.clipboardText = text;
    }
    for (const key of item.keys) this.target.handleKey(key);
  }

  /**
   * A window chosen by the pointer (its edit menu, a press on a preview):
   * it is current, as a click into its text makes it. The tree hears the
   * press on its place (`PageApp`).
   */
  goToWindowOf(window: WindowId): void {
    if (this.asking() || this.giveBackFocus()) return;
    if (this.store.state.current !== window) {
      this.apply(goToWindow(this.store.state, window, { place: false }));
    }
    this.focus();
  }

  /**
   * Each window's view (scroll, and the cursor the session also has), for
   * the page that replaces this one: the shown windows', the hidden ones
   * kept, and those not mounted since this page was made.
   */
  /** The buffers' and windows' own setting values, for the page made again (`editorFlushed`). */
  settingLocals(): EditorLocalSettingsWire {
    return this.shared.options.locals();
  }

  /**
   * The settings' global layers from main (the file's, the run-time
   * ones): every window is drawn again with them; what the page's own
   * checks refuse is said.
   */
  setSettingLayers(layers: EditorSettingsWire): void {
    // The extensions' settings from this Workspace's tree, over the
    // person's: one fact per key, so this Workspace's values replace them.
    const own = layers.workspaces[this.workspace];
    const file =
      own === undefined
        ? layers.file
        : {
            global: { ...layers.file.global, ...own.global },
            languages: mergeLanguages(layers.file.languages, own.languages),
          };
    const refused = this.shared.options.setLayers({
      declarations: layers.declarations,
      file,
      run: layers.run,
    });
    if (refused.length > 0)
      this.report({
        summary: "エディタの設定の一部を適用できませんでした",
        detail: refused.join("\n"),
      });
    this.changed();
  }

  viewStates(): EditorViewWire[] {
    const views = new Map<WindowId, EditorViewWire>();
    for (const [window, restored] of this.restoredViews)
      views.set(window, { window, ...restored });
    for (const [window, kept] of this.kept)
      if (kept.state !== null)
        views.set(window, { window, buffer: kept.buffer, state: kept.state });
    for (const [window, m] of this.mounted) {
      const state = viewStateNow(m.editor);
      if (state !== null)
        views.set(window, { window, buffer: m.buffer, state });
    }
    return [...views.values()];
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
      if (
        entry === undefined ||
        entry.kind === "list" ||
        entry.kind === "preview" ||
        entry.kind === "lspTrace" ||
        entry.kind === "files"
      )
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
      entry.on,
      loaded.file?.base,
      loaded.file?.encoding,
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

/**
 * A window's view state as it is drawn now. Monaco's `saveViewState` takes
 * the scroll from where a smooth scroll is headed, which the engine's own
 * scrolling (scrolloff, its animation) can leave behind: the first line
 * drawn and how far it is scrolled past are read from the scroll now.
 */
function viewStateNow(
  editor: monaco.editor.IStandaloneCodeEditor,
): monaco.editor.ICodeEditorViewState | null {
  const state = editor.saveViewState();
  const first = editor.getVisibleRanges()[0]?.startLineNumber;
  if (state === null || first === undefined) return state;
  return {
    ...state,
    viewState: {
      ...state.viewState,
      firstPosition: { lineNumber: first, column: 1 },
      firstPositionDeltaTop:
        editor.getTopForLineNumber(first) - editor.getScrollTop(),
    },
  };
}

/**
 * A view restored from the page this one replaced is in lines (its first
 * line and how far past it), but Monaco keeps the scroll in pixels, and a
 * window is made before its lines have their height (the fonts measured,
 * the theme's size): each time the content's height changes, the same
 * lines are put back at the top, until the window is scrolled otherwise.
 */
function keepRestoredScroll(
  editor: monaco.editor.IStandaloneCodeEditor,
  state: monaco.editor.ICodeEditorViewState,
): monaco.IDisposable {
  const { firstPosition, firstPositionDeltaTop } = state.viewState;
  let expected = editor.getScrollTop();
  const anchor = editor.onDidContentSizeChange((event) => {
    if (!event.contentHeightChanged) return;
    editor.setScrollTop(
      editor.getTopForLineNumber(firstPosition.lineNumber) -
        firstPositionDeltaTop,
      monaco.editor.ScrollType.Immediate,
    );
    expected = editor.getScrollTop();
  });
  // A scroll not of the content's height changing: the window's own.
  const scrolled = editor.onDidScrollChange((event) => {
    if (event.scrollHeightChanged || event.scrollTop === expected) return;
    anchor.dispose();
    scrolled.dispose();
  });
  return {
    dispose: () => {
      anchor.dispose();
      scrolled.dispose();
    },
  };
}

/** Text as Markdown that shows it as it is (a float draws Markdown). */
function escapeMarkdown(text: string): string {
  return text.replace(/[\\`*_[\]<>#|~]/gu, (c) => `\\${c}`);
}

/** Two layers' language sections, `over`'s values replacing `under`'s key by key. */
function mergeLanguages(
  under: FileValues["languages"],
  over: FileValues["languages"],
): FileValues["languages"] {
  const out: Record<string, Record<string, boolean | number | string>> = {};
  for (const [language, values] of Object.entries(under))
    out[language] = { ...values };
  for (const [language, values] of Object.entries(over))
    out[language] = { ...(out[language] ?? {}), ...values };
  return out;
}
