/**
 * The Editor page's controller (`docs/editor.md` "Buffers, windows, tab
 * pages", "The view: Monaco"): the session, and what follows each command.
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
 * - **The windows as they are drawn** are `editorWindows.ts`: an editor and
 *   its engine each, made and gone with their places. How an engine is wired
 *   to the page is here (`engineOn`). `openWindow { from }` starts the new
 *   window with the view of the one it was split from (`windowViews.ts`).
 * - **After every command** the window's cursors are noted
 *   (`noteCursors`). Whether a buffer is modified nothing sets: the session
 *   has each loaded buffer's text (`Loaded`) and asks it (`isModified`), so
 *   undoing back to the saved text clears `[+]`.
 * - **Keys fed after a step that changes the current window** (a macro's
 *   `<C-w>j` then `dd`, `:normal`, the rest of an ex line `:sp | s/a/b/`)
 *   go on in the new current window's engine (`elsewhere`): the session
 *   is carried out there and then, mid-command, so a new window has its
 *   engine; the editors and models it leaves are disposed only once the
 *   outermost command is done (the engines on the call stack still use
 *   them). A window whose file is still being read takes none: the rest
 *   fails, said so, rather than run on a text the read replaces.
 * - **The buffers' text models** are `bufferTexts.ts`: one per loaded
 *   buffer, and what changes one from outside the engines.
 * - **The command line** of the Editor is `lineOwner.ts`: while one is open
 *   it is given every key first.
 * - **The buffers' files** are `bufferFiles.ts`: read, written and followed
 *   on the disk. What is typed at a file being read waits for its text in
 *   `heldTyping.ts`.
 * - **What outlives the page** (the session, the modified buffers' backups)
 *   is `editorPersistence.ts`, told after every change (`changed`).
 */

import { withOwnBuffer } from "../session/ownBuffers";
import type { Decoding } from "../../model/textEncoding";
import { failureStack, failureText } from "../../model/failure";
import type { ShellOutcome, ShellRequest } from "../../model/shellRequest";
import { machineFile, type FileRef } from "../../model/workspaceFile";
import { ESCAPE_KEYS, keyChar } from "../core/keys";
import { acceptCompletion } from "../core/insert/completion";
import type { KeyedEntry } from "../core/keymapTables";
import { Listeners } from "../../model/listeners";
import type { JsonValue } from "../../model/jsonValue";
import type { GitBaseWire } from "../../ipc/editorGit";
import { DiskDiff, type DiskDiffTarget } from "./diskDiff/diskDiff";
import { GitMarks, type GitMarksTarget } from "./gitMarks";
import { hostPlatform } from "../../model/keyNotation";
import {
  type LocalValues,
  layered,
  type SettingValue,
} from "../../model/settingLayers";
import { builtinRegistry } from "../core/builtins";
import { showPageCommand } from "../../model/commands";
import type { LineAnswer, CommandDeclaration } from "../../model/commandLine";
import { commandHistory } from "./commandHistory";
import {
  EditorWindows,
  type EditorWindowsTarget,
  type Mounted,
  type WindowEditor,
} from "./editorWindows";
import { WindowPlaces, type WindowPlacesTarget } from "./windowPlaces";
import { WindowViews } from "./windowViews";
import { LineOwner, type LineOwnerTarget } from "./lineOwner";
import { HeldTyping, type HeldTypingTarget } from "./heldTyping";
import { BufferFiles, type BufferFilesTarget } from "./bufferFiles";
import {
  hearRead,
  STILL_READING,
  unwritable,
  type UnopenedFile,
} from "./files";
import { BufferTexts, type BufferTextsTarget } from "./bufferTexts";
import { isLargeModel } from "./loaded";
import {
  EditorPersistence,
  type EditorPersistenceTarget,
} from "./editorPersistence";
import type { Registry } from "../core/registry";
import type { Keymap } from "../core/parser";
import {
  keysOf,
  personKeymap,
  personProblems,
  onPersonBindings,
} from "./personKeymap";
import { machineHome } from "../core/fileNames";
import { clampPos } from "../core/cursors";
import { cmdlineEnv, createEngine } from "../core/createEngine";
import {
  type BoundCommands,
  EditorHub,
  lineServicesOf,
  StateStore,
  type ServicesHandoff,
  type SharedServices,
} from "../core/services";
import type { CmdlineEnv } from "../core/cmdline";
import {
  followScroll,
  highlightHost,
  type HighlightHost,
} from "../core/actions/highlight";
import { OptionStore } from "../core/optionStore";
import type { EngineClock } from "../core/pending";
import { SYSTEM_CLOCK } from "../../model/clock";
import { RegisterStore } from "../core/registers";
import { lastSearch } from "../core/search";
import {
  isTyping,
  comparePos,
  type CursorPlaces,
  type Key,
  type Pos,
  oneCaret,
  order,
  placesOf,
} from "../core/types";
import type { Disposable } from "../core/buffer";
import type { ShellHost } from "../core/context";
import type { WorkspaceEdit } from "../../model/languageRequests";
import {
  type Floats,
  noPickers,
  type PendingAnswer,
  type Prompts,
  type PickerPort,
} from "../core/languageFeatures";
import { monacoLanguages } from "../monaco/languageConfig";
import { MonacoBuffer, type EngineBuffer } from "../monaco/buffer";
import { failureWords, worded } from "../../shell/failure";
import { waitAfterMs } from "../../shell/motion";
import type { InputTarget } from "../monaco/input";
import { monaco } from "../monaco/load";
import { listenMouse } from "../monaco/mouse";
import { editMenu } from "./editMenu";
import { guiPaste } from "../core/actions/gui";
import {
  addBuffer,
  appendList,
  bufferOfFile,
  noteCursors,
  updateBuffer,
  writeOwnFile,
  movedBuffers,
  unsavedAt,
} from "../session/buffers";
import { SessionStore } from "../session/host";
import type { LayoutRect } from "../../model/geometry";
import {
  bufferName,
  bufferOf,
  machinePath,
  isFailed,
  currentWindowIfAny,
  windowOf,
  andThen,
  cursorsFor,
  ok,
  type BufferNumber,
  type SessionEffect,
  type Session,
  type SessionStep,
  type WindowId,
  ensureLoaded,
  isModified,
} from "../session/model";
import { closeWindows, goToWindow, openWindow } from "../session/windows";
import type { QuickPickRequestWire } from "../../ipc/quickPick";
import type { EditorBackupWire } from "../../ipc/editorHotExit";
import type {
  EditorFileReadWire,
  EditorListingWire,
  EditorPathDoneWire,
  EditorFileWriteWire,
  EditorFileWrittenWire,
} from "../../ipc/editorFiles";
import type {
  EditorNoticeWire,
  EditorStartWire,
  EditorSettingsWire,
  EditorThemeWire,
  EditorWindowWire,
} from "../../ipc/editor";
import type { EditorFileAt } from "../../model/editorFileAt";
import type { ContextMenu } from "../../ipc/contextMenu";
import { inCommandLine } from "./lineLayer";
import { graphemes } from "../core/text";
import { MessageCenter, type CommandOutput } from "./messages";
import { outputBuffer, refreshOutput, showOutput } from "../session/output";
import { LSP_INFO, lspInfoText } from "../core/lspInfo";
import { EditorNotices, errorNotice } from "./notices";
import type { Notice } from "../../model/notice";
import { feedbackOf } from "./feedback";
import { ServerFailures } from "./serverFailures";
import { asFileText, PageHosts } from "./hosts";
import { HostDocuments, type HostDocumentsTarget } from "./hostDocuments";
import { EditApplier, type EditTarget } from "./workspaceEdit";
import type { FileTreeCommandId } from "../../model/fileTreeCommands";
import { fileBufferAt } from "../session/open";
import {
  lspHost,
  pageServerPorts,
  type ServersTarget,
} from "./languageServers";
import { ExtensionDiagnostics } from "./diagnostics";
import {
  DiagnosticsDrawn,
  type DiagnosticsDrawnTarget,
} from "./diagnosticsDrawn";
import { ExtensionEditor, type ExtensionEditorTarget } from "./extensionEditor";
import { LanguageActivation } from "./languageActivation";
import { hostLanguageFeatures } from "./languageFeatures";
import { applyLateEdits, registerCompletion, windowMenu } from "./completion";
import { registerInline, windowInline } from "./inline";
import { windowSignature } from "./signature";
import {
  registerSemanticTokens,
  type SemanticTokensProvider,
} from "./semanticTokens";
import type { FloatPorts } from "./Float";
import { floatParts } from "./floatParts";
import {
  PageChrome,
  type PageChromeTarget,
  type TreeStatus,
} from "./pageChrome";
import { PageClipboard } from "./pageClipboard";
import { PageFloat, type PageFloatTarget } from "./pageFloat";
import {
  extensionCommandEntries,
  extensionInfoText,
  extensionLogText,
} from "./extensionPage/editorPages";
import { PageSurface } from "./extensionPage/surface";
import { LspTraceStore } from "./lspTrace/store";
import { hasKeys, watchFocus } from "../../shell/window/paneKeys";
import type { PageNotice } from "../../shell/pageNotices/registry";
import { mayTakeFocus } from "../../shell/window/keyboard";
import { Refusal } from "../../model/refusal";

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
  showMenu(request: ContextMenu): Promise<string | undefined>;
  /** `:!` and its kin, on the Workspace's machine (main's `editorHost/shell.ts`). */
  runShell(
    id: number,
    requests: readonly ShellRequest[],
  ): Promise<ShellOutcome>;
  cancelShell(id: number): void;
  /** A web page a server asked to show: in this Workspace's browser, as a clicked link (main's `openLink`). */
  openLink(url: string): Promise<void>;
  /** `:setglobal`, `:setlanguage`: a run-time value (`null`: dropped), global or that language's, set by main for every page: the `runRevision` that has it; rejects with why not. */
  setRunSetting(
    key: string,
    value: SettingValue | null,
    language: string | null,
  ): Promise<number>;
  /** `--persist`: a setting written to its file (`null`: removed), its language's section for a language; rejects with why not. */
  persistSetting(
    key: string,
    value: SettingValue | null,
    language: string | null,
  ): Promise<void>;
  /**
   * Run a command a binding of the person's names (`model/keybindings.ts`):
   * DevHub's, an extension's or their own; rejects with what went wrong.
   */
  runBoundCommand(command: string, args: readonly string[]): Promise<void>;
  /** Put to the person whether this Workspace's folder (`null`), or another a server waits for, is trusted, on the trust sheet. */
  askFolderTrust(folder: string | null): Promise<void>;
  /** Settings, at the language server to add for `language`. */
  addLanguageServer(language: string): Promise<void>;
  /** DevHub's commands for the command line, those that would do nothing now disabled (`commandLineEntries`). */
  commandLineEntries(): Promise<readonly CommandDeclaration[]>;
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
    decoding: Decoding,
    large?: boolean,
  ): Promise<EditorFileReadWire>;
  /** The attached container's name (`api`), for a container file's marks; `null` with none. */
  containerName(): Promise<string | null>;
  /** A question in DevHub's quick pick: the row's index, or -1 when cancelled. */
  ask(request: QuickPickRequestWire): Promise<number | string>;
  writeFile(request: EditorFileWriteWire): Promise<EditorFileWrittenWire>;
  watchFiles(files: readonly FileRef[]): void;
  /** Whether anything shown here is git's to say something of (`gitMarks.ts`). */
  followGit(follow: boolean): void;
  /** A file as git's index has it. */
  readGitBase(path: string): Promise<GitBaseWire>;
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

/** The engines' clock (`CreateEngine.clock`): a wait's deadline and busy status. */
const PAGE_CLOCK: EngineClock = {
  after: SYSTEM_CLOCK.after,
  get waitAfterMs() {
    return waitAfterMs();
  },
};

/** A place opened in a buffer (the `placeCursor` effect). */
type PlaceOpened = Extract<SessionEffect, { type: "placeCursor" }>;

export class EditorController {
  readonly store: SessionStore;
  /** Every effect waiting for the running command to end. */
  private readonly queue: SessionEffect[] = [];
  /** By buffer, the place opened in it that no window has shown yet. */
  private readonly opened = new Map<BufferNumber, PlaceOpened>();
  /** Places a window's new engine started at whose text is still to be selected. */
  private readonly selecting: [WindowId, PlaceOpened][] = [];
  /** The buffers' text models, and what changes them from outside the engines. */
  readonly texts: BufferTexts;
  /** The layout tree's places of the windows. */
  readonly places: WindowPlaces;
  /** The windows as they are drawn: each its editor and its engine. */
  readonly windows: EditorWindows;
  /** Where each window is scrolled while it has no editor. */
  readonly views: WindowViews;
  /**
   * This Editor's port to the UI host's broker for its extensions'
   * commands (`:{Ex}`, their completion, info and log). Their pages are
   * panes of their own (`shell/pageHost/PageHostPages.tsx`), never the Editor's.
   */
  readonly extensions = (() => {
    const surface = new PageSurface();
    surface.say = (said) => {
      this.report(said);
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
  private readonly listeners = new Listeners<() => void>();
  /** What the page's chrome draws. */
  readonly chrome: PageChrome;
  /** The engines the running command's fed keys went on in (`elsewhere`). */
  private readonly handedTo = new Set<Mounted>();
  /** `:restart` was asked for mid-command: the page is made again once the command is done. */
  private restartLater = false;
  private depth = 0;
  /** IME (and drop) commits given to an engine. */
  commits = 0;
  /** The errors and warnings that are not a page's own, as DevHub's notices. */
  readonly notices = new EditorNotices({
    report: (notice) => {
      this.ports.report(notice);
    },
    resolve: (key) => {
      this.ports.resolve(key);
    },
  });
  /** The system clipboard, as the engines read and write it. */
  readonly clipboard: PageClipboard;
  /** The float over the current window, while one is open. */
  readonly float: PageFloat;
  /** The buffers' files: reading them, writing them, and what is said when that fails. */
  readonly files: BufferFiles;
  /** What outlives this page: the session saved, and the modified buffers' backups. */
  readonly persistence: EditorPersistence;
  /** The command line of this Editor: what is typed in it, and who has the keys while it is open. */
  readonly line: LineOwner;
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
  /** An extension's diagnostics (`editor.diagnostics`); the servers' are the hosts'. */
  readonly extensionDiagnostics = new ExtensionDiagnostics(() => {
    this.changed();
  });
  private readonly diagnostics: DiagnosticsDrawn;
  /** What git says of the files shown (`gitMarks.ts`). */
  readonly git: GitMarks;
  /** A file changed under unsaved changes, compared with them. */
  readonly diskDiff: DiskDiff;
  /** A Workspace's `editor` for extensions: the broker's `editor/*`. */
  readonly extensionEditor: ExtensionEditor;
  /** A language server's failing request, said once while it fails. */
  private readonly serverFailures = new ServerFailures((text) => {
    this.reportRaw("言語サーバーが要求に応えられませんでした。", text);
  });
  /** The buffers the hosts have, and the one the broker is told the person is in. */
  private readonly documents: HostDocuments;
  /** What is typed at a file still being read. */
  private readonly held: HeldTyping;

  /** What this Workspace goes without for want of its folder's trust, and why (`EditorSettingsWire.untrusted`). */
  private untrusted: string | undefined;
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
    this.workspace = start.workspace;
    this.views = new WindowViews(start.views);
    this.registry = builtinRegistry(hostPlatform()).with(
      extensionCommandEntries(this.extensions, start.commands, (repository) =>
        this.ports.runBoundCommand(showPageCommand(repository), []),
      ),
    );
    this.keymap = personKeymap(this.registry);
    this.held = new HeldTyping(this.heldTarget(), {
      registry: this.registry,
      keymap: this.keymap,
      option: (name) => {
        const m = this.current();
        return this.shared.options.get(name, m.lines, m.window);
      },
      devhubLine: (line) => this.line.devhubLines.owns(line),
    });
    this.sayKeybindingProblems();
    onPersonBindings(() => {
      this.sayKeybindingProblems();
    });
    this.boundCommands = {
      run: (command, args) => ({
        server: "DevHub",
        what: command,
        settled: worded(this.ports.runBoundCommand(command, args)),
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
        return this.windows.showing(model)?.services.language?.features;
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
        this.documents.connect(rpc);
        this.extensions.connect(rpc);
        this.extensionEditor.connect(rpc);
        this.documents.connected(rpc);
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
        this.documents.tellActive();
      },
    });
    this.lspTrace = new LspTraceStore(this.hosts, (failure) => {
      this.report({
        summary: "LSP トレースを読み込めませんでした。",
        technical: failureText(failure),
      });
    });
    this.edits = new EditApplier(this.editTarget());
    this.extensionEditor = new ExtensionEditor(this.extensionEditorTarget());
    // The one completion provider: the servers of the buffer a
    // window shows in that model.
    registerCompletion({
      features: (model) =>
        this.windows.showing(model)?.services.language?.features,
      failures: this.serverFailures,
    });
    // The one inline completions provider: the servers of the buffer
    // a window shows in that model, their items' events back to them.
    registerInline({
      features: (model) =>
        this.windows.showing(model)?.services.language?.features,
      indent: (model) => {
        const options = model.getOptions();
        return {
          tabSize: options.indentSize,
          insertSpaces: options.insertSpaces,
        };
      },
      event: (model, item, event) => {
        const m = this.windows.showing(model);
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
      this.windows.syncActive();
    });
    this.clipboard = new PageClipboard(this.ports);
    const state = new StateStore();
    state.set(machineHome, 0, start.home);
    const hub = new EditorHub();
    // A change no command made (an IME commit Monaco typed, a reload) is
    // the current window's, when it shows the buffer.
    hub.fallback = (buffer) => {
      const m = this.windows.current;
      return m?.buffer === buffer ? m.engine : undefined;
    };
    const options = new OptionStore(this.registry, {
      setRun: (name, value, language) =>
        worded(this.ports.setRunSetting(name, value ?? null, language ?? null)),
      persist: (name, value, language) =>
        worded(
          this.ports.persistSetting(name, value ?? null, language ?? null),
        ),
      answered: (refused) => {
        if (refused !== undefined)
          this.report({
            summary: "この実行のあいだの設定を変えられませんでした",
            detail: refused,
          });
        this.changed();
      },
    });
    this.texts = new BufferTexts(this.textsTarget(options));
    this.windows = new EditorWindows(
      windowsEl,
      theme,
      this.views,
      this.windowsTarget(options),
    );
    this.places = new WindowPlaces(this.placesTarget());
    this.documents = new HostDocuments(this.documentsTarget());
    this.diagnostics = new DiagnosticsDrawn(this.diagnosticsTarget());
    this.git = new GitMarks(this.gitTarget());
    this.shared = {
      hub,
      registers: new RegisterStore(this.clipboard, {
        // `"/`: the last search, which is the editor's (engine-scope state
        // in the shared store).
        lastSearch: () =>
          state.get(
            lastSearch,
            currentWindowIfAny(this.store.state)?.buffer ?? 0,
          )?.pattern,
        lastInserted: () => hub.engines.lastInserted,
        fileName: () => {
          const s = this.store.state;
          const entry = bufferOf(
            s,
            (currentWindowIfAny(s) ?? { buffer: 0 }).buffer,
          );
          return entry.file === undefined ? undefined : bufferName(s, entry);
        },
      }),
      options,
      state,
    };
    this.float = new PageFloat(this.floatTarget());
    this.line = new LineOwner(this.lineTarget());
    this.files = new BufferFiles(this.filesTarget());
    this.diskDiff = new DiskDiff(this.diskDiffTarget());
    this.chrome = new PageChrome(this.chromeTarget());
    this.persistence = new EditorPersistence(this.persistenceTarget(), start);
    // The buffers' and windows' own settings, as the page before this one
    // left them; what is refused now is said.
    if (start.settings !== undefined) {
      // An extension's setting is declared when main's layers come.
      const refused = this.shared.options.restoreLocals(start.settings, true);
      if (refused.length > 0)
        this.report({
          summary: "前のページのバッファとペーンの設定の一部を戻せませんでした",
          detail: refused.join("\n"),
        });
    }
    this.store = new SessionStore(
      this.persistence.initial,
      (effects) => {
        this.queue.push(...effects);
      },
      {
        // A command reads the writes under way as they are now (`:w | qa`).
        live: (session) => this.liveWrites(session),
        pane: (words) => this.sendPane(words),
        tabs: () => this.places.tabs(),
      },
    );
    const current = () => this.current();
    this.target = {
      get mode() {
        return current().engine.mode;
      },
      get awaitsChar() {
        return current().engine.awaitsChar;
      },
      handleKey: (key: Key) => {
        if (ESCAPE_KEYS.includes(key)) this.float.close();
        // The command line lost the focus (a click into a window): the
        // key is its, which takes the focus back.
        const waiting = this.windows.waiting();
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
        const asking = this.windows.asking();
        if (asking) {
          this.run(asking, () => {
            asking.engine.handleKey(key);
          });
          return;
        }
        if (this.line.toLine([key])) return;
        if (this.held.typed({ key })) return;
        const m = current();
        this.run(m, () => {
          m.engine.handleKey(key);
        });
      },
      handleCommit: (text: string) => {
        const waiting = this.windows.waiting();
        if (waiting) {
          this.run(waiting, () => {
            waiting.engine.handleCommit(text);
          });
          return;
        }
        if (this.windows.asking()) return;
        if (this.line.toLine(graphemes(text).map((g) => g.text))) return;
        if (this.held.typed({ commit: text })) return;
        this.commits += 1;
        const m = current();
        this.run(m, () => {
          m.engine.handleCommit(text);
        });
      },
    };
    // As after a command: the restored windows' cursors are noted, and the chrome told.
    this.afterCommand(undefined);
    void this.clipboard.refresh();
  }

  // ---- what the page reads -----------------------------------------------------

  get session(): Session {
    return this.store.state;
  }

  /** The current window's editor and engine. */
  current(): Mounted {
    const m = this.windows.current;
    if (!m) throw new Error("the editor page has no current window on screen");
    return m;
  }

  /**
   * Whether buffer `buffer`'s file is still being read. Its model is an
   * empty stand-in until then: nothing draws it (`UnreadWindows.tsx`),
   * and nothing is typed in it or run on it (`heldTyping.ts`, `elsewhere`).
   */
  beingRead(buffer: BufferNumber): boolean {
    return this.texts.models.get(buffer)?.file?.status === "loading";
  }

  /** Why buffer `buffer`'s file was not opened, and the way on; its model stays the empty stand-in. */
  unopened(buffer: BufferNumber): UnopenedFile | undefined {
    return this.files.unopened(buffer);
  }

  /** Whether the person is asked first whether to read buffer `buffer`'s file: it is not being read. */
  askedToRead(buffer: BufferNumber): boolean {
    return this.texts.models.get(buffer)?.file?.asking === true;
  }

  /** The text model of a loaded buffer, once its file is read (a preview shows it). */
  modelOf(buffer: BufferNumber): monaco.editor.ITextModel | undefined {
    const loaded = this.texts.models.get(buffer);
    return loaded?.file === undefined || loaded.file.status === "ready"
      ? loaded?.model
      : undefined;
  }

  /** What buffer `buffer` has to show once its file is read: its model, or why it was not opened; nothing when it is not loaded. */
  async whenShown(
    buffer: BufferNumber,
  ): Promise<monaco.editor.ITextModel | UnopenedFile | undefined> {
    await this.files.whenRead(buffer);
    return this.modelOf(buffer) ?? this.unopened(buffer);
  }

  subscribe(listener: () => void): () => void {
    return this.listeners.add(listener);
  }

  // ---- input ----------------------------------------------------------------------

  /** What the page's listeners drive: the current window's engine. */
  readonly target: InputTarget;

  /** The status bar's 未信頼 was pressed: the person is asked whether its folder is trusted. */
  askFolderTrust(folder: string | null): void {
    this.ports.askFolderTrust(folder).catch((failure: unknown) => {
      this.reportRaw("フォルダを信頼するかを確認できませんでした。", failure);
    });
  }

  /**
   * A server's word in the status bar was clicked: the command its part
   * declared (`statusCommand`, `ext:<owner/repo>:<id>`), run as a key
   * bound to it is; its failure said as a command's.
   */
  runStatusCommand(command: string): void {
    this.ports.runBoundCommand(command, []).catch((failure: unknown) => {
      this.commandFailed(failure);
    });
  }

  /** A command another owner runs (a line, a bound one) failed. */
  commandFailed(failure: unknown): void {
    this.reportRaw("コマンドを実行できませんでした。", failure);
  }

  /** Whether `node` is this Editor's: its page, what it draws in the float layer, or a window's frame at its place. */
  owns(node: Node): boolean {
    return (
      this.windowsEl.parentElement?.contains(node) === true ||
      this.floatsEl.contains(node) ||
      [...this.windows.mounted.values()].some((m) => m.frame.contains(node))
    );
  }

  /** Whether `element` holds this Editor's page or one of its windows' frames (a place's region). */
  drawnIn(element: Element): boolean {
    const page = this.windowsEl.parentElement;
    return (
      (page !== null && element.contains(page)) ||
      [...this.windows.mounted.values()].some((m) => element.contains(m.frame))
    );
  }

  /**
   * What a command line opened here shares with the Editor: its registers
   * (`<C-r>`) and its settings; its own state and its own engines.
   */
  lineServices(): SharedServices {
    return lineServicesOf(this.shared);
  }

  /** What the command line reads: the histories and the registers (`cmdline.ts`). */
  cmdlineEnv(): CmdlineEnv {
    return cmdlineEnv({ ...this.shared, commandHistory }, this.current().lines);
  }

  private highlightHost(m: Mounted): HighlightHost {
    return highlightHost(m.services, m.lines, m.view);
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
              error: `E: ${failureWords(error)}`,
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

  /**
   * A question (`:s///c`) or a shell command waits: the next key is the
   * editor's, whatever else has the focus (the file tree).
   */
  waitsForKey(): boolean {
    return (
      this.windows.asking() !== undefined ||
      this.windows.waiting() !== undefined
    );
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
    try {
      return this.texts.changing(f);
    } finally {
      this.depth -= 1;
      this.afterCommand(m);
    }
  }

  /** Settled once buffer `buffer`'s file is read (`BufferFiles.whenRead`). */
  whenRead(buffer: BufferNumber): Promise<void> {
    return this.files.whenRead(buffer);
  }

  /**
   * Apply a step from outside a command (a click into another window, the
   * probe). Settled once the tree has answered its pane command, if it sent
   * one.
   */
  apply(step: SessionStep): Promise<void> {
    const answered = this.outsideAnswer(this.store.apply(step));
    this.afterCommand(undefined);
    return answered;
  }

  /**
   * The tree's answer to a pane command a step sent from outside a command
   * (a click, a notice's button, a write that landed): no key waits for
   * it, and a refusal is said as a command's error is. Settled either way.
   */
  private outsideAnswer(
    answer: PendingAnswer<void> | undefined,
  ): Promise<void> {
    if (answer === undefined) return Promise.resolve();
    return answer.settled.catch((error: unknown) => {
      this.stepFailed(failureWords(error));
    });
  }

  /**
   * A step asked for from outside the keys (the Markdown preview's toggle,
   * from the command line or a chord): applied, or its error said as a
   * command's is.
   */
  runStep(step: SessionStep): Promise<void> {
    if (isFailed(step)) {
      this.stepFailed(step.error ?? "実行できませんでした");
      return Promise.resolve();
    }
    return this.apply(step);
  }

  private afterCommand(m: Mounted | undefined): void {
    this.documents.tellActive();
    const ran = m ? [m, ...this.handedTo] : [...this.handedTo];
    this.handedTo.clear();
    for (const one of ran) {
      this.messages.note(one.engine);
      const error = this.messages.takeError();
      if (error !== undefined) this.line.sayError(error, one);
      const output = this.messages.takeOutput();
      if (output !== undefined) this.showOutput(output, one.buffer);
      const info = this.messages.takeInfo();
      if (info !== undefined) this.say(info);
      this.showQuestion(one);
      this.noteCursorsOf(one);
    }
    this.float.check();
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

  /** `showOutput` from outside a command: settled after. */
  private showOutputNow(output: CommandOutput, about: BufferNumber): void {
    this.showOutput(output, about);
    this.afterCommand(undefined);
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
      const step = refreshOutput(
        s,
        LSP_INFO,
        lspInfoText(this.documents.info(about)),
      );
      if (step.session === s) return;
      this.store.apply(step);
      // Outside a command: its `listText` is carried out here.
      this.settle();
    });
  }

  /**
   * `m`'s cursors to the session, while its window still shows its buffer.
   * Those on a file being read, or not opened, are of its stand-in: the
   * session's stay the ones it starts at.
   */
  private noteCursorsOf(m: Mounted): void {
    if (this.windows.mounted.get(m.window) !== m) return;
    if (this.modelOf(m.buffer) === undefined) return;
    const win = this.store.state.windows.get(m.window);
    if (win === undefined || win.buffer !== m.buffer) return;
    this.store.update((now) =>
      noteCursors(now, m.window, placesOf(m.engine.cursors)),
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
        this.texts.models.get(m.buffer)?.gen === m.gen
      );
    };
    let m = id === undefined ? undefined : this.windows.mounted.get(id);
    if (m === from && fresh(m)) return undefined;
    if (!fresh(m) || this.queue.length > 0) {
      // A split starts where `from`'s cursors are now.
      this.noteCursorsOf(from);
      this.settle();
      m = this.windows.current;
    }
    if (m === undefined || m === from) return undefined;
    if (this.beingRead(m.buffer)) {
      return {
        error: `E: "${this.nameOf(m.buffer)}" は${STILL_READING}: 残りのキーは実行しません`,
      };
    }
    this.handedTo.add(m);
    return { core: m.engine, services: m.services };
  }

  /** `session` with which loaded buffers' writes are queued or under way. */
  private liveWrites(session: Session): Session {
    let s = session;
    for (const loaded of this.texts.models.values()) {
      // A buffer a step unloaded keeps its model until `settle` disposes it.
      if (s.buffers.get(loaded.number)?.loaded !== true) continue;
      const writing = this.files.writing(this.queue).has(loaded.number);
      if ((s.buffers.get(loaded.number)?.writing ?? false) !== writing) {
        s = updateBuffer(s, loaded.number, { writing: writing || undefined });
      }
    }
    return s;
  }

  // ---- the tree: its tabs, and where each window is drawn ------------------------------

  /** The Editor window last used, in the tab on screen (`WindowPlaces.textWindow`). */
  textWindow(): WindowId | undefined {
    return this.places.textWindow();
  }

  /** Whether the page has the keys: the current window's frame has the focus. */
  hasKeys(): boolean {
    const m = this.windows.current;
    return m !== undefined && hasKeys(m.frame);
  }

  /** Window `window`'s place was drawn (its slot) or went (undefined). */
  setSlot(window: WindowId, element: HTMLElement | undefined): void {
    if (!this.windows.setSlot(window, element) || this.depth > 0) return;
    this.windows.reconcile(new Set());
    this.windows.layout();
    this.windows.syncActive();
    this.changed();
    this.selectArrived();
  }

  // ---- the tree's asks: a window made for a place, windows ended with theirs ----------

  /** The keys that run an action, a motion or an alias in normal mode now, for a hint. */
  keysOf(kind: "action" | "motion" | "alias", id: string): readonly string[] {
    return keysOf(this.registry, kind, id);
  }

  /**
   * What `entry` does in the current window, whatever keys the person has
   * for it: for what the page asks of the Editor and nobody typed. Nothing
   * while a command, a question or a line has the keys.
   */
  act(entry: KeyedEntry): void {
    if (this.windows.waiting() || this.windows.asking()) return;
    const m = this.current();
    this.run(m, () => {
      m.engine.act(entry);
    });
  }

  /**
   * A window for a place the tree is making (`EditorPaneAskWire` open):
   * on `buffer`, else `from`'s, else a new empty one. Its number is the
   * place's subject.
   */
  openWindowFor(args: {
    readonly buffer?: BufferNumber | "new" | "files";
    readonly from?: WindowId;
    /** A file: its buffer, the cursor where asked. */
    readonly file?: EditorFileAt;
  }): WindowId {
    // The file tree's buffer: the session's one, made when first asked for.
    // A file's: the one it has, else a new one, the cursor where asked.
    const files: ReturnType<typeof fileBufferAt> | undefined =
      args.buffer === "files"
        ? withOwnBuffer(this.store.state, "files")
        : args.file !== undefined
          ? fileBufferAt(this.store.state, args.file)
          : undefined;
    const s = files?.session ?? this.store.state;
    const buffer = files?.buffer ?? (args.buffer as BufferNumber | "new");
    if (buffer !== undefined && buffer !== "new" && !s.buffers.has(buffer))
      throw new Refusal(`バッファ ${String(buffer)} はありません`);
    if (args.from !== undefined && !s.windows.has(args.from))
      throw new Refusal(`ペーン ${String(args.from)} はありません`);
    const made = openWindow(s, {
      ...(buffer === undefined ? {} : { buffer }),
      ...(args.from === undefined ? {} : { from: args.from }),
    });
    const place: SessionEffect[] =
      files?.at === undefined
        ? []
        : [
            {
              type: "placeCursor",
              buffer: files.buffer,
              window: made.window,
              at: files.at,
              ...(files.to === undefined ? {} : { to: files.to }),
            },
          ];
    this.apply(andThen(made.step, (now) => ok(now, place)));
    return made.window;
  }

  /**
   * `:w` of what these windows show, or of every buffer where none are
   * named (`EditorPaneAskWire` save): the name of the first that was not
   * written, whose reason is said here.
   */
  async saveFor(
    windows: readonly WindowId[] | undefined,
  ): Promise<string | undefined> {
    const s = this.store.state;
    const buffers =
      windows === undefined
        ? [...s.buffers.keys()]
        : new Set(windows.map((one) => windowOf(s, one).buffer));
    for (const buffer of buffers)
      if (
        isModified(bufferOf(this.store.state, buffer)) &&
        !(await this.saveBuffer(buffer))
      )
        return this.nameOf(buffer);
    return undefined;
  }

  /**
   * The tree closed these windows' places (`EditorPaneAskWire` close): they
   * go; with `force`, a modified buffer no window shows any more drops its
   * changes.
   */
  closeWindowsFor(windows: readonly WindowId[], force: boolean): void {
    this.apply(closeWindows(this.store.state, windows, force));
  }

  /** Send a step's pane command to the tree: settled once it has answered. */
  private sendPane(words: readonly string[]): PendingAnswer<void> {
    return {
      server: "DevHub",
      what: `pane ${words[0] ?? ""}`,
      settled: worded(this.ports.runPane(words, this.line.fromKeys)),
      cancel: () => undefined,
    };
  }

  // ---- carrying out the session ------------------------------------------------------

  /** Carry out the queued effects, make the editors match the session, and tell the chrome. */
  private settle(): void {
    this.held.follow();
    const closed = new Set<WindowId>();
    let restart = false;
    const writes: Promise<boolean>[] = [];
    const placements: PlaceOpened[] = [];
    for (const effect of this.queue.splice(0)) {
      switch (effect.type) {
        case "loadBuffer": {
          const loaded = this.texts.load(effect.buffer);
          this.store.update((now) =>
            updateBuffer(now, effect.buffer, { text: loaded }),
          );
          this.persistence.restoreUntitled(
            loaded,
            bufferOf(this.store.state, effect.buffer),
          );
          if (loaded.file) this.files.readFile(loaded);
          break;
        }
        case "unloadBuffer":
          this.texts.unload(effect.buffer);
          this.opened.delete(effect.buffer);
          this.files.unloaded(effect.buffer);
          this.persistence.unloaded(effect.buffer);
          break;
        case "wipeBuffer":
          this.views.wiped(effect.buffer);
          break;
        case "openWindow": {
          if (effect.from === undefined) break;
          this.shared.options.copyWindow(effect.from, effect.window);
          this.views.copy(
            effect.from,
            effect.window,
            this.windows.mounted.get(effect.from),
          );
          break;
        }
        case "closeWindow":
          this.views.closed(effect.window);
          closed.add(effect.window);
          break;
        case "writeBuffer":
          writes.push(
            this.files.tracked(
              effect.buffer,
              this.files.writeFile(effect.buffer, effect.force),
            ),
          );
          break;
        case "reloadBuffer":
          this.files.readFileAgain(effect.buffer, effect.encoding);
          break;
        case "listText":
          this.texts.replaceListText(effect.buffer);
          break;
        case "writeFile":
          writes.push(
            effect.rename
              ? this.files.tracked(
                  effect.buffer,
                  this.files.writeElsewhere(effect),
                )
              : this.files.writeElsewhere(effect),
          );
          break;
        case "quitAfterWrites":
          this.files.quitAfter(writes, effect);
          break;
        case "readFileInto":
          this.files.readInto(effect);
          break;
        case "restartEditor":
          restart = true;
          break;
        case "placeCursor":
          this.opened.set(effect.buffer, effect);
          placements.push(effect);
          break;
      }
    }
    this.windows.reconcile(closed);
    this.windows.syncActive();
    for (const m of this.windows.mounted.values()) this.windows.applyOptions(m);
    if (this.depth > 0) {
      // Mid-command (`elsewhere`): the engines on the call stack still use them.
      this.restartLater ||= restart;
      restart = false;
    } else {
      this.windows.unmountLeft();
      this.texts.disposeLeft();
      restart ||= this.restartLater;
      this.restartLater = false;
    }
    this.windows.layout();
    this.followFocus();
    this.places.textWindow();
    this.places.report();
    this.files.tellMain();
    this.changed();
    for (const placement of placements) this.placeCursor(placement);
    this.selectArrived();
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
    // The file tree or a picker has the keys: nothing takes them from it.
    if (this.keysElsewhere()) return;
    // A command line has them, this Editor's or the document's (opened
    // before this Editor was drawn, say): they are its (`docs/keybindings.md`
    // "It owns the keys").
    if (inCommandLine(this.windowsEl.ownerDocument.activeElement)) return;
    const m = this.windows.current;
    if (!m || this.line.openOver(m)) return;
    if (!m.editor.hasTextFocus() && this.mayTakeKeys(m)) m.editor.focus();
  }

  /** The engine of `on`'s window (`EditorWindowsTarget.engine`): what the page gives it. */
  private engineOn(
    on: WindowEditor,
    now: () => Mounted | undefined,
  ): Pick<Mounted, "engine" | "services" | "disposables"> {
    const { window, buffer, editor, view, lines, model } = on;
    const cursors = this.startCursors(window, lines);
    // Monaco's suggest widget: a press on a row takes it.
    const menu = windowMenu(
      editor,
      () => {
        this.act(acceptCompletion);
      },
      (edited, late) => {
        applyLateEdits(edited, late, {
          apply: (edits) =>
            this.applyWorkspaceEdit([
              {
                file: this.files.fileOf(buffer),
                // They were found to be for the text as it is now.
                version: this.hosts.version(buffer),
                edits,
              },
            ]),
          report: (notice) => {
            this.report(notice);
          },
        });
      },
    );
    // Ghost text: an accepted item's command goes back to its server.
    const inline = windowInline(editor, {
      command: (_model, item) => {
        if (item.server === undefined || item.command === undefined) return;
        try {
          const pending = this.hosts.request(buffer, "executeCommand", {
            server: item.server,
            command: item.command,
          });
          pending.settled.catch((error: unknown) => {
            this.report({
              summary: `言語サーバー ${pending.server} のコマンドを実行できませんでした。`,
              technical: failureText(error),
            });
          });
        } catch (error) {
          this.report({
            summary: `言語サーバー ${item.server} のコマンドを実行できませんでした。`,
            technical: failureText(error),
          });
        }
      },
    });
    const pathOf = () => machinePath(this.store.state.buffers.get(buffer));
    const features = hostLanguageFeatures(
      this.hosts,
      buffer,
      () => this.diagnostics.of(buffer),
      {
        any: () => this.extensionEditor.hasHovers(pathOf()),
        at: (pos) => this.extensionEditor.hoversAt(pathOf(), pos),
      },
    );
    const floats: Floats = {
      open: ({ at, markdown, prefer, follows, about }) => {
        this.float.open({
          at,
          parts: floatParts(markdown),
          ...(prefer === undefined ? {} : { prefer }),
          ...(follows === undefined ? {} : { follows }),
          ...(about === undefined ? {} : { about }),
        });
      },
      focus: (...about) => this.float.focus(about),
      close: () => {
        this.float.close();
      },
    };
    // Signature help: the servers and the float, asked by typing.
    const signature = windowSignature({
      features,
      floats,
      language: () => model.getLanguageId(),
      cursor: () => {
        const set = now()?.engine.cursors;
        if (!set) throw new Error("signature help asked before the window");
        return set.cursors[set.primary].head;
      },
      // An answer to the key ("no signature help here"), not a failure.
      report: (text) => {
        this.sayCannot(text);
      },
      failures: this.serverFailures,
    });
    const { engine, services } = createEngine({
      buffer: lines,
      view,
      registry: this.registry,
      keymap: this.keymap,
      commands: this.boundCommands,
      shared: this.shared,
      devhub: this.line.devhubLines,
      commandHistory,
      session: this.store,
      shell: this.shellHost(() => this.windows.mounted.get(window)),
      lsp: lspHost(
        this.hosts,
        this.serversTarget(),
        this.lspTrace,
        (language) => worded(this.ports.addLanguageServer(language)),
      ),
      gitLines: { changes: () => this.git.changesOf(lines.id) },
      cursors,
      arriving: this.arrivesAt(window, lines, cursors),
      window,
      elsewhere: () => {
        const m = now();
        return m && this.elsewhere(m);
      },
      // A wait's deadline and busy status, and its answer, come later: as
      // an engine call of this window's, unless its engine is gone.
      clock: PAGE_CLOCK,
      wake: (f) => {
        const m = now();
        if (!m || this.windows.mounted.get(window) !== m) return;
        this.run(m, f);
        // Keys typed meanwhile that the window it left current could not
        // take (`gd` into a file being read): as typed there (`HeldTyping.typed`).
        for (const input of m.engine.leftHeld()) {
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
    return { engine, services, disposables: [menu] };
  }

  /** A window is there (`EditorWindowsTarget.opened`): what the keyboard and the pointer do on it. */
  private windowOpened(m: Mounted): void {
    const { window, frame, editor, view, engine, lines } = m;
    frame.addEventListener("focus", () => {
      this.focusFrame(window);
    });
    // While a question or a shell waits for a key, a press in a window
    // moves the keyboard nowhere: the tree does not hear it on the place
    // (`PageApp`), as no other window becomes current here.
    frame.addEventListener("mousedown", (event) => {
      if (this.waitsForKey()) event.stopPropagation();
    });
    m.disposables.push(
      this.ports.listenFrame(frame),
      // `editor.highlight_search` draws the lines on screen: a scroll may show others.
      editor.onDidScrollChange((e) => {
        if (e.scrollTopChanged && this.windows.mounted.get(window) === m)
          followScroll(this.highlightHost(m));
      }),
      // A click into another window makes it current first, so the
      // selection it makes is reported to that window's engine.
      editor.onMouseDown(() => {
        // While a question waits no other window becomes current.
        if (this.windows.asking()) return;
        // The tree hears the press on its place (`PageApp`).
        if (this.store.state.current !== window && !this.line.giveBackFocus()) {
          this.apply(goToWindow(this.store.state, window, { place: false }));
        }
      }),
      listenMouse(editor, lines, (reported, unit) => {
        // A click while a line is typed moves nothing.
        if (this.line.giveBackFocus()) {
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
        if (this.windows.asking() || this.line.giveBackFocus()) return;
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
    // Its model now has a window to ask the servers through.
    this.semantic.refresh();
  }

  /**
   * A place opened in a window that kept its engine (it showed the buffer
   * already): the cursor goes there. A window made for it, or whose file is
   * still being read, starts there once it is made (`arrivesAt`).
   */
  private placeCursor(e: PlaceOpened): void {
    const m = e.window && this.windows.mounted.get(e.window);
    const win = e.window && this.store.state.windows.get(e.window);
    if (!m || !win || win.buffer !== m.buffer) return;
    const loaded = this.texts.models.get(m.buffer);
    if (loaded?.gen !== m.gen || loaded.file?.status === "loading") return;
    this.opened.delete(e.buffer);
    this.placeIn(m, e);
  }

  /**
   * `m`'s cursor at the place opened; with a `to`, the text to it selected as
   * a drag back to the place would (visual mode), whole lines as `V` does.
   */
  private placeIn(m: Mounted, { at, to }: PlaceOpened): void {
    const head = clampPos(m.lines, at, "normal");
    const anchor = to === undefined ? head : clampPos(m.lines, to, "normal");
    const lines =
      to !== undefined &&
      at.column === 1 &&
      to.column >= m.lines.getLineMaxColumn(anchor.lineNumber);
    this.run(m, () => {
      m.engine.arrive();
      m.engine.handleViewCursors(
        { cursors: [{ head, anchor }], primary: 0 },
        lines ? "line" : "char",
      );
    });
  }

  /** Select what the engines made since then started at (`arrivesAt`). */
  private selectArrived(): void {
    if (this.depth > 0) return;
    for (const [window, place] of this.selecting.splice(0)) {
      const m = this.windows.mounted.get(window);
      if (m?.buffer === place.buffer) this.placeIn(m, place);
    }
  }

  /** Whether an engine made for `window`, at `cursors`, starts at a place opened: it is shown as one. */
  private arrivesAt(
    window: WindowId,
    lines: EngineBuffer,
    cursors: CursorPlaces | undefined,
  ): boolean {
    const place = this.opened.get(lines.id);
    if (
      place === undefined ||
      cursors === undefined ||
      (place.window !== undefined && place.window !== window) ||
      this.texts.models.get(lines.id)?.file?.status === "loading" ||
      comparePos(
        cursors.cursors[cursors.primary].head,
        clampPos(lines, place.at, "normal"),
      ) !== 0
    )
      return false;
    this.opened.delete(lines.id);
    if (place.to !== undefined) this.selecting.push([window, place]);
    return true;
  }

  /**
   * An open from outside a command (a picker, the file tree, the result
   * list) is a jump: `window`'s engine hears it from its primary cursor, so
   * `CTRL-O` there comes back (Vim's setpcmark).
   */
  markJump(window: WindowId): void {
    const m = this.windows.mounted.get(window);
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

  // ---- files ---------------------------------------------------------------------------

  /** What changed outside a command (a file read, written, changed on disk): as after one. */
  private afterFiles(): void {
    this.afterCommand(undefined);
    this.held.fileAnswered();
  }

  /** `:w` of `buffer`, whichever window is current: whether it was written; why not is said. */
  private saveBuffer(buffer: BufferNumber): Promise<boolean> {
    const step = writeOwnFile(this.store.state, buffer, false);
    if (step.error !== undefined) {
      this.stepFailed(step.error);
      return Promise.resolve(false);
    }
    return this.files.tracked(buffer, this.files.writeFile(buffer, false));
  }

  private nameOf(buffer: BufferNumber): string {
    const s = this.store.state;
    return bufferName(s, bufferOf(s, buffer));
  }

  /** Whether something beside the windows has the keys (the file tree, a picker): the focus stays there. */
  keysElsewhere: () => boolean = () => false;
  /** The file tree's search, for its window's status bar (`mount.tsx` sets it to the tree's `searchCount`). */
  treeStatus: () => TreeStatus = () => ({ place: { line: 0, rows: 0 } });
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

  /** The page's pickers (`mount.tsx` sets them). */
  pickers: PickerPort = noPickers;

  /** DevHub's quick pick as the core's `Prompts` (`rename`'s name, `codeAction`'s actions): a cancel answers `undefined`. */
  private readonly prompts: Prompts = {
    choose: (request) =>
      this.prompt("quick pick", async () => {
        const answer = await this.ports.ask({
          title: request.title,
          question: request.question,
          rows: request.rows,
          own: true,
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
          own: true,
        });
        return typeof answer === "string" ? answer : undefined;
      }),
  };

  /** A question to the person as a `PendingAnswer`: it starts when waited on, and cannot be taken back. */
  private prompt<T>(what: string, ask: () => Promise<T>): PendingAnswer<T> {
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
      runStep: (step) => {
        this.runStep(step);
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
      lspInfo: () => this.documents.info(this.current().buffer),
    };
  }

  /** What the buffers' files need of the controller (`bufferFiles.ts`). */
  private filesTarget(): BufferFilesTarget {
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const controller = this;
    return {
      get session() {
        return controller.store.state;
      },
      texts: this.texts,
      get mounted() {
        return controller.windows.mounted;
      },
      options: this.shared.options,
      ports: this.ports,
      drawn: (window) => this.windows.drawn(window),
      inView: (window) =>
        this.places.onScreen(window) && this.windows.visible(window),
      currentBuffer: () => this.windows.current?.buffer,
      sayCannot: (text) => {
        this.sayCannot(text);
      },
      update: (change) => {
        this.store.update(change);
      },
      runStep: (step) => {
        this.runStep(step);
      },
      run: (m, f) => this.run(m, f),
      restoreKept: (loaded, file, read) =>
        this.persistence.restoreKept(loaded, file, read),
      keeps: (buffer) => this.persistence.keeps(buffer),
      join: (buffer, into, step) => {
        const place = this.opened.get(buffer);
        this.runStep(
          place === undefined
            ? step
            : andThen(step, (s) => ok(s, [{ ...place, buffer: into }])),
        );
      },
      askContainerName: () => {
        this.askContainerName();
      },
      compare: (buffer) => {
        void this.diskDiff.show(buffer).catch((error: unknown) => {
          this.stepFailed(failureWords(error));
        });
      },
      nameOf: (buffer) => this.nameOf(buffer),
      saved: (buffer) => {
        this.hosts.saved(buffer);
      },
      say: (text) => {
        this.say(text);
      },
      report: (notice) => {
        this.report(notice);
      },
      stepFailed: (error) => {
        this.stepFailed(error);
      },
      statusChanged: () => {
        this.statusChanged();
      },
      afterFiles: () => {
        this.afterFiles();
      },
    };
  }

  /** What the comparison with the disk needs of the controller (`diskDiff.ts`). */
  private diskDiffTarget(): DiskDiffTarget {
    const session = () => this.store.state;
    return {
      get session() {
        return session();
      },
      files: this.files,
      commands: this.boundCommands,
      ask: (request) => this.ports.ask(request),
      say: this.extensions.say,
      writeClipboard: (text) => this.clipboard.put(text),
      modelOf: (buffer) => this.modelOf(buffer),
      nameOf: (buffer) => this.nameOf(buffer),
      runStep: (step) => this.runStep(step),
      toNormal: () => {
        this.float.close();
        if (this.target.mode !== "normal") this.target.handleKey("<Esc>");
      },
      statusChanged: () => {
        this.statusChanged();
      },
      focus: () => {
        this.focus();
      },
    };
  }

  /** What the persistence needs of the controller (`editorPersistence.ts`). */
  private persistenceTarget(): EditorPersistenceTarget {
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const controller = this;
    return {
      get session() {
        return controller.store.state;
      },
      texts: this.texts,
      ports: this.ports,
      update: (change) => {
        this.store.update(change);
      },
    };
  }

  /** What the texts need of the controller (`bufferTexts.ts`). */
  private textsTarget(options: OptionStore): BufferTextsTarget {
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const controller = this;
    return {
      get session() {
        return controller.store.state;
      },
      options,
      get mounted() {
        return controller.windows.mounted;
      },
      keeps: (number) => this.persistence.keeps(number),
      run: (m, f) => this.run(m, f),
    };
  }

  /** What the windows need of the controller (`editorWindows.ts`). */
  private windowsTarget(options: OptionStore): EditorWindowsTarget {
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const controller = this;
    return {
      get session() {
        return controller.store.state;
      },
      texts: this.texts,
      options,
      get running() {
        return controller.depth > 0;
      },
      keysElsewhere: () => this.keysElsewhere(),
      engine: (on, now) => this.engineOn(on, now),
      opened: (m) => {
        this.windowOpened(m);
      },
      resized: () => {
        this.redraw();
      },
    };
  }

  /** What the hosts' documents need of the controller (`hostDocuments.ts`). */
  private documentsTarget(): HostDocumentsTarget {
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const controller = this;
    return {
      get session() {
        return controller.store.state;
      },
      get options() {
        return controller.shared.options;
      },
      texts: this.texts,
      windows: this.windows,
      hosts: this.hosts,
      // Extensions' `language:<id>`: each language the Editor has a file buffer of, to the broker.
      activation: new LanguageActivation((text) => {
        this.reportRaw("拡張機能を開始できませんでした。", text);
      }),
    };
  }

  /** What the diagnostics are read from and drawn on (`diagnosticsDrawn.ts`). */
  private diagnosticsTarget(): DiagnosticsDrawnTarget {
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const controller = this;
    return {
      get session() {
        return controller.store.state;
      },
      get options() {
        return controller.shared.options;
      },
      texts: this.texts,
      windows: this.windows,
      hosts: this.hosts,
      extensions: this.extensionDiagnostics,
      extensionEditor: this.extensionEditor,
    };
  }

  /** What git's marks are drawn on (`gitMarks.ts`). */
  private gitTarget(): GitMarksTarget {
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const controller = this;
    return {
      get session() {
        return controller.store.state;
      },
      texts: this.texts,
      windows: this.windows,
      ports: this.ports,
      changed: () => {
        this.redraw();
      },
    };
  }

  /** What the page's chrome is read off (`pageChrome.ts`). */
  private chromeTarget(): PageChromeTarget {
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const controller = this;
    return {
      get session() {
        return controller.store.state;
      },
      options: this.shared.options,
      texts: this.texts,
      files: this.files,
      windows: this.windows,
      hosts: this.hosts,
      documents: this.documents,
      diagnostics: this.diagnostics,
      git: this.git,
      diskDiff: this.diskDiff,
      line: this.line,
      float: this.float,
      get untrusted() {
        return controller.untrusted;
      },
      get page() {
        return controller.windowsEl.parentElement;
      },
      rectIn: (element) => this.rectIn(element),
      highlightHost: (m) => this.highlightHost(m),
      tree: () => this.treeStatus(),
    };
  }

  /** What the windows' places need of the controller (`windowPlaces.ts`). */
  private placesTarget(): WindowPlacesTarget {
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const controller = this;
    return {
      get session() {
        return controller.store.state;
      },
      ports: this.ports,
      apply: (step) => {
        this.apply(step);
      },
      changed: () => {
        this.changed();
      },
    };
  }

  /** What the held typing needs of the controller (`heldTyping.ts`). */
  private heldTarget(): HeldTypingTarget {
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const controller = this;
    return {
      get session() {
        return controller.store.state;
      },
      beingRead: (buffer) => this.beingRead(buffer),
      notOpened: (buffer) => this.unopened(buffer) !== undefined,
      current: () => this.current(),
      lineOpen: () => {
        const m = this.windows.current;
        return m !== undefined && this.line.openOver(m);
      },
      run: (m, f) => this.run(m, f),
      outside: (f) => this.texts.changing(f),
      handleKey: (key) => {
        this.target.handleKey(key);
      },
      handleCommit: (text) => {
        this.target.handleCommit(text);
      },
      handleLine: (line) => {
        this.line.handleLine(line);
      },
      say: (text) => {
        this.say(text);
      },
    };
  }

  /** What the float needs of the controller (`pageFloat.ts`). */
  private floatTarget(): PageFloatTarget {
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const controller = this;
    return {
      get session() {
        return controller.store.state;
      },
      get mounted() {
        return controller.windows.mounted;
      },
      current: () => this.current(),
      get running() {
        return controller.depth > 0;
      },
      // A float is its window's: with the window's tab behind another, it
      // is not shown over that tab.
      drawn: (window) =>
        this.windows.drawn(window) && this.places.onScreen(window),
      redraw: () => {
        this.redraw();
      },
      type: (keys) => {
        for (const key of keys) {
          const { mode } = this.target;
          const text = keyChar(key);
          // Typed text, as the editor's own input gives it.
          if (isTyping(mode) && text !== undefined)
            this.target.handleCommit(text);
          else this.target.handleKey(key);
        }
      },
      rectIn: (element) => this.rectIn(element),
      changed: () => {
        this.changed();
      },
      focus: () => {
        this.focus();
      },
    };
  }

  /** What the command line needs of the controller (`lineOwner.ts`). */
  private lineTarget(): LineOwnerTarget {
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const controller = this;
    return {
      get session() {
        return controller.store.state;
      },
      registry: this.registry,
      shared: this.shared,
      commands: this.boundCommands,
      ports: this.ports,
      extensions: this.extensions,
      extensionCommands: this.extensionCommands,
      document: this.windowsEl.ownerDocument,
      current: () => this.current(),
      currentMounted: () => this.windows.current,
      run: (m, f) => this.run(m, f),
      act: (entry) => {
        this.act(entry);
      },
      lineWaits: (kind, line) => this.held.lineWaits(kind, line),
      commandFailed: (failure) => {
        this.commandFailed(failure);
      },
      holdLine: (into, line) => {
        this.held.holdLine(into, line);
      },
      lineLeft: () => {
        this.held.give();
      },
      asking: () => this.windows.asking(),
      shellWaiting: () => this.windows.waiting(),
      focus: () => {
        this.focus();
      },
      owns: (node) => this.owns(node),
      save: (buffer) => this.saveBuffer(buffer),
      nameOf: (buffer) => this.nameOf(buffer),
      highlightHost: (m) => this.highlightHost(m),
      cmdlineEnv: () => this.cmdlineEnv(),
      lineServices: () => this.lineServices(),
      serverNames: () => this.hosts.serverNames(),
      treeCommand: (id) => this.treeCommand(id),
      showOutput: (output, about) => {
        this.showOutputNow(output, about);
      },
      sayAtCursor: (m, text) => {
        this.float.sayAtCursor(m, text);
      },
      report: (notice) => {
        this.report(notice);
      },
      askUnsaved: (buffer, ask) => {
        this.files.askUnsaved(buffer, ask);
      },
      reportRaw: (what, failure) => {
        this.reportRaw(what, failure);
      },
      redraw: () => {
        this.redraw();
      },
      changed: () => {
        this.changed();
      },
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
        this.showOutputNow(
          { command: `extension_info:${repository}`, text },
          this.current().buffer,
        );
        return;
      }
      const lines = await this.extensions.log(repository);
      this.showOutputNow(
        {
          command: `extension_log:${repository}`,
          text: extensionLogText(repository, lines),
        },
        this.current().buffer,
      );
    } catch (failure: unknown) {
      this.report({
        summary: "拡張機能のログを表示できませんでした。",
        technical: failureText(failure),
      });
    }
  }

  /** A step asked for outside a command line that failed: nothing when it is no error (`feedback.ts`), else a notice. */
  stepFailed(error: string): void {
    if (feedbackOf(error, "keys").kind === "none") return;
    this.report(errorNotice(error));
  }

  /** What a key in the current window cannot do, said at its cursor (`PageFloat.sayAtCursor`). */
  sayCannot(text: string): void {
    const m = this.windows.current;
    if (m !== undefined) this.float.sayAtCursor(m, text);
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
   * `EditorNotices`), held while there are any.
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
  report(notice: Notice): void {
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
      technical: failureText(failure),
    });
  }

  /**
   * The attached container's name, for a container file's breadcrumb and
   * status (`api:`): asked of main at each container file's read, since a
   * container may be attached or detached while the page lives.
   */
  private askContainerName(): void {
    void this.ports.containerName().then(
      (name) => {
        if (this.windows.nameContainer(name ?? undefined)) this.changed();
      },
      (error: unknown) => {
        console.error(
          "[devhub] the container's name was not told",
          failureStack(error),
        );
      },
    );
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
        const loaded = this.texts.models.get(buffer);
        if (!loaded || loaded.file?.status === "loading") return undefined;
        const entry = this.store.state.buffers.get(buffer);
        const unchangeable =
          loaded.file?.status === "refused"
            ? unwritable(loaded.file)
            : entry?.readOnly === true || entry?.list !== undefined
              ? "読み取り専用です"
              : undefined;
        return {
          lines: new MonacoBuffer(buffer, loaded.model),
          ...(unchangeable === undefined ? {} : { unchangeable }),
        };
      },
      load: (path) => {
        const added = addBuffer(this.store.state, machineFile(path));
        const effects: SessionEffect[] = [];
        const session = ensureLoaded(added.session, added.buffer, effects);
        const read = new Promise<BufferNumber>((resolve, reject) => {
          const loaded = this.texts.models.get(added.buffer);
          if (loaded && loaded.file?.status !== "loading" && !effects.length) {
            hearRead(loaded.file, {
              resolve: () => {
                resolve(added.buffer);
              },
              reject,
            });
            return;
          }
          this.files.awaitRead(added.buffer, {
            // It may be the file of another buffer (`joinBuffer`).
            resolve: () => {
              resolve(
                bufferOfFile(this.store.state, machineFile(path)) ??
                  added.buffer,
              );
            },
            reject,
          });
        });
        if (session !== this.store.state) this.apply(ok(session, effects));
        return read;
      },
      edit: (buffer, batches) => {
        this.texts.edit(buffer, batches);
      },
      version: (buffer) => this.hosts.version(buffer),
      list: (path) => this.ports.listDirectory(path),
      create: (path) => this.ports.createPath(path, false),
      rename: (from, to) => this.ports.renamePath(from, to),
      remove: (path) => this.ports.removePath(path),
      moved: (from, to) => {
        this.moved(from, to);
      },
    };
  }

  /** What was at or under the path `from` is at `to` now: its buffers follow. */
  moved(from: string, to: string): void {
    const step = movedBuffers(this.store.state, from, to);
    if (step.session !== this.store.state) this.apply(step);
  }

  /** Why nothing may be moved to `path`, if so (`session/buffers.ts` `unsavedAt`). */
  unsavedAt(path: string): string | undefined {
    return unsavedAt(this.store.state, path);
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
        const loaded = this.texts.models.get(buffer);
        if (!loaded || loaded.file?.status !== "ready") return undefined;
        return {
          text: asFileText(new MonacoBuffer(buffer, loaded.model)).getValue(),
          languageId: loaded.model.getLanguageId(),
        };
      },
      version: (buffer) => this.hosts.version(buffer),
      applyEdit: (edit) => this.applyWorkspaceEdit(edit),
      diagnostics: this.extensionDiagnostics,
      appendToList: (buffer, text) => {
        const follows =
          this.store.state.buffers.get(buffer)?.list?.follow === true;
        this.apply(ok(appendList(this.store.state, buffer, text)));
        this.texts.appendToList(buffer, text, follows);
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

  // ---- layout, theme, the chrome -----------------------------------------------------

  /** Where `element` is in the page (the overlay over the tree's area), in its pixels. */
  private rectIn(element: Element): LayoutRect {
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
    if (s.current !== window && s.windows.has(window) && !this.windows.asking())
      this.apply(goToWindow(s, window, { place: false }));
    this.focus();
  }

  /**
   * Put the keys in the current window's editor, where the Editor may
   * (`mayTakeKeys`).
   */
  focus(): void {
    if (this.float.focused) return;
    // The keys given to the Editor while its line is open are the line's.
    if (this.line.toLine([])) return;
    const m = this.windows.current;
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
    this.chrome.forget();
    this.listeners.tell();
  }

  private changed(): void {
    this.line.keepLine();
    this.lspTrace.setSetting(
      this.shared.options.getGlobal("editor.lsp_trace") === true,
    );
    this.files.syncFileNotices();
    this.diskDiff.sync();
    // The hosts first: `ui.active`'s version is theirs.
    this.documents.sync();
    this.documents.tellActive();
    this.diagnostics.sync();
    this.git.sync();
    this.chrome.forget();
    this.listeners.tell();
    this.persistence.scheduleSave();
  }

  /** What a float asks of the page: the system clipboard (as `"+y` writes it), and a failure to report. */
  readonly floatPorts: FloatPorts = {
    writeClipboard: (text) => this.clipboard.put(text),
    // Thrown outside any handler, so it reaches the page's root failure handler.
    reportFailure: (error) => {
      queueMicrotask(() => {
        throw error;
      });
    },
  };

  /** The edit menu at `at` (this page's coordinates), after a right-click at `pos` in `window`. */
  private async openEditMenu(
    window: WindowId,
    pos: Pos | undefined,
    at: { readonly x: number; readonly y: number },
  ): Promise<void> {
    const m = this.windows.mounted.get(window);
    if (!m) return;
    const set = m.engine.cursors;
    if (
      pos !== undefined &&
      !set.cursors.some((c) => {
        const [from, to] = order(c.anchor, c.head);
        return comparePos(from, pos) <= 0 && comparePos(pos, to) <= 0;
      })
    ) {
      this.run(m, () => {
        m.engine.handleViewCursors(oneCaret(pos));
      });
    }
    const entry = this.store.state.buffers.get(m.buffer);
    const items = editMenu({
      mode: m.engine.mode,
      modifiable: entry?.readOnly !== true,
      provides: (feature) =>
        m.services.language?.features?.provides(feature) ?? false,
      keysOf: (kind, id) => this.keysOf(kind, id),
    });
    const chosen = await this.ports.showMenu({
      items: items.map(
        ({ id, label, accelerator, enabled, separatorBefore }) => ({
          id,
          label,
          ...(accelerator === undefined ? {} : { accelerator }),
          ...(enabled ? {} : { enabled: false as const }),
          ...(separatorBefore === true ? { separatorBefore } : {}),
        }),
      ),
      at,
    });
    const item = items.find((one) => one.id === chosen);
    if (!item || this.windows.mounted.get(window) !== m) return;
    if (this.current() !== m) this.goToWindowOf(window);
    // A paste reads the system clipboard first: the page's copy can lag it.
    if (item.id === guiPaste.id) await this.clipboard.refresh();
    // The buffer has the keys only when nothing else has them by now.
    if (this.windows.waiting() || this.windows.asking() || this.line.lineOpen())
      return;
    // Read again since the menu opened: its model is an empty stand-in.
    if (this.beingRead(m.buffer)) {
      this.say(
        `"${this.nameOf(m.buffer)}" は${STILL_READING}。読み込みが終わってから、もう一度選んでください`,
      );
      return;
    }
    this.run(m, () => {
      m.engine.feed(item.keys);
    });
  }

  /**
   * A window chosen by the pointer (its edit menu, a press on a preview):
   * it is current, as a click into its text makes it. The tree hears the
   * press on its place (`PageApp`).
   */
  goToWindowOf(window: WindowId): void {
    if (this.windows.asking() || this.line.giveBackFocus()) return;
    if (this.store.state.current !== window) {
      this.apply(goToWindow(this.store.state, window, { place: false }));
    }
    this.focus();
  }

  /** The buffers' and windows' own setting values, for the page made again (`editorFlushed`). */
  settingLocals(): LocalValues {
    return this.shared.options.locals();
  }

  /**
   * The settings' global layers from main (the file's, the run-time
   * ones): every window is drawn again with them; what the page's own
   * checks refuse is said.
   */
  setSettingLayers(layers: EditorSettingsWire): void {
    this.untrusted = layers.untrusted[this.workspace];
    // The extensions' settings from this Workspace's tree, over the
    // person's: one fact per key, so this Workspace's values replace them.
    const own = layers.workspaces[this.workspace];
    const file = own === undefined ? layers.file : layered(layers.file, own);
    const refused = this.shared.options.setLayers({
      declarations: layers.declarations,
      file,
      run: layers.run,
      runRevision: layers.runRevision,
    });
    // One Workspace's Editors read the same layers, so they say it alike.
    const key = `settings:${this.workspace}`;
    if (refused.length === 0) this.notices.resolve(key);
    else
      this.report({
        key,
        summary: "エディタの設定の一部を適用できませんでした",
        detail: refused.join("\n"),
      });
    this.changed();
  }
}
