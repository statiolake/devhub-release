/**
 * The Editor page's controller (`docs/editor.md` "Buffers, windows, tab pages",
 * "The view: Monaco"): the session, and what follows each command.
 *
 * A step's effects are queued while the command that applied it is still
 * running and carried out once its engine call returns (`settle`): a window
 * closed or rebuilt mid-command would otherwise lose its editor under the
 * engine still using it.
 */

import type { BufferStart } from "../../model/editorIds";
import type { ExtensionKey } from "../../model/extensionKey.js";
import { ok as found, refused } from "../../model/result.js";
import type { EditorBridge } from "../../ipc/contract";
import type { StepAgain } from "../session/afterWrites";
import { emitJump } from "../core/run";
import { NOT_ALL_APPLIED } from "../../model/editorSettings";
import type { WorkspaceId } from "../../model/ids";
import {
  type EditorWindow,
  FILES_NAME,
  LSP_TRACE_NAME,
} from "../../model/editorSession";
import { targetHolds } from "../core/targets";
import { isLargeModel } from "../monaco/options";
import { withOwnBuffer } from "../session/ownBuffers";
import type { Decoding } from "../../model/textEncoding";
import { failureStack, failureText, throwUnhandled } from "../../model/failure";
import type { ShellOutcome } from "../../model/shellRequest";
import { machineFile, type FileRef } from "../../model/workspaceFile";
import { ESCAPE_KEYS, typedText } from "../core/keys";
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
  type SettingGiven,
} from "../../model/settingLayers";
import { builtinRegistry } from "../core/builtins";
import { extensionRowId, showPageCommand } from "../../model/commands";
import type {
  CommandOutput,
  LineAnswer,
  CommandDeclaration,
} from "../../model/commandLine";
import { commandHistory } from "./commandHistory";
import {
  EditorWindows,
  type EditorWindowsTarget,
  type EngineParts,
  type Mounted,
  showsStill,
  type WindowEditor,
  selectedIn,
} from "./editorWindows";
import { WindowPlaces, type WindowPlacesTarget } from "./windowPlaces";
import { WindowViews } from "./windowViews";
import { LineOwner, type LineOwnerTarget } from "./lineOwner";
import { HeldTyping, type HeldTypingTarget } from "./heldTyping";
import { BufferFiles, type BufferFilesTarget } from "./bufferFiles";
import {
  hearRead,
  STILL_READING,
  type Shown,
  type UnopenedFile,
} from "./files";
import { BufferTexts, type BufferTextsTarget } from "./bufferTexts";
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
import { type EngineClock, askLater } from "../core/pending";
import { SYSTEM_CLOCK } from "../../model/clock";
import { RegisterStore } from "../core/registers";
import { lastSearch } from "../core/search";
import {
  type BufferId,
  posKey,
  primaryOf,
  comparePos,
  posEquals,
  type CursorPlaces,
  type Key,
  type Pos,
  isVisual,
  alone,
  oneCaret,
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
import { isSelectable, wordsSelected } from "../../shell/selection";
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
import type { LayoutRect, Point } from "../../model/geometry";
import {
  isChangeable,
  isLoaded,
  bufferName,
  bufferOf,
  machinePath,
  isFailed,
  currentWindowIfAny,
  windowOf,
  andThen,
  cursorsFor,
  ok,
  type SessionEffect,
  type Session,
  type SessionStep,
  ensureLoaded,
  isModified,
} from "../session/model";
import type { PageId } from "../../model/ids";
import { closeWindows, goToWindow, openWindow } from "../session/windows";
import {
  type PickAnswer,
  type QuickPickRequestWire,
  rowOf,
} from "../../ipc/quickPick";
import type { EditorBackupWire } from "../../ipc/editorHotExit";
import type {
  EditorFileReadWire,
  EditorListingWire,
  EditorPathDoneWire,
  EditorFileWriteWire,
  EditorFileWrittenWire,
} from "../../ipc/editorFiles";
import type {
  EditorStartWire,
  EditorSettingsWire,
  EditorThemeWire,
  NewEditorWindow,
  EditorShowExtensionWire,
} from "../../ipc/editor";
import type { ContextMenu } from "../../ipc/contextMenu";
import { inCommandLine } from "./lineLayer";
import { MessageCenter } from "./messages";
import { outputBuffer, refreshOutput, showOutput } from "../session/output";
import { LSP_INFO, lspInfoText } from "../core/lspInfo";
import { EditorNotices, errorNotice, type EditorNoticePort } from "./notices";
import type { Notice } from "../../model/notice";
import { isUnsaid } from "./feedback";
import { ServerFailures } from "./serverFailures";
import { PageHosts } from "./hosts";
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
  rectInPage,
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
import { vimError, uncoded, type EditorError } from "../../model/vimErrors";

const KEYBINDINGS_NOTICE = "keybindings";

export interface EditorPagePorts
  extends EditorNoticePort,
    Pick<
      EditorBridge,
      | "readClipboard"
      | "writeClipboard"
      | "runShell"
      | "cancelShell"
      | "runBoundCommand"
      | "askFolderTrust"
      | "addLanguageServer"
    > {
  saveSession(session: string): void;
  /**
   * The whole set of `window`'s page notices, replacing the last (`[]` resolves
   * them).
   */
  declareNotices(windowId: PageId, notices: readonly PageNotice[]): void;
  /** Native: the id chosen, if any. */
  showMenu(request: ContextMenu): Promise<string | undefined>;
  /** In this Workspace's browser, as a clicked link. */
  openLink(url: string): Promise<void>;
  /**
   * `:setglobal`, `:setlanguage` (`ipc/editor.ts`): the `runRevision` that has
   * it; rejects with why not.
   */
  setRunSetting(...setting: SettingGiven): Promise<number>;
  /** `--persist` (`ipc/editor.ts`); rejects with why not. */
  persistSetting(...setting: SettingGiven): Promise<void>;
  commandLineEntries(): Promise<readonly CommandDeclaration[]>;
  /**
   * A command line naming DevHub's command, read and run by main through
   * the path its key takes: why it was refused (or its `--help`), or nothing.
   */
  runCommandLine(line: string): Promise<LineAnswer | null>;
  /**
   * `decoding`: how its bytes are read as text. `large`: as `readEditorFile`
   * takes it.
   */
  readFile(
    file: FileRef,
    decoding: Decoding,
    large?: boolean,
  ): Promise<EditorFileReadWire>;
  containerName(): Promise<string | null>;
  /** A question in DevHub's quick pick. */
  ask(request: QuickPickRequestWire): Promise<PickAnswer>;
  writeFile(request: EditorFileWriteWire): Promise<EditorFileWrittenWire>;
  watchFiles(files: readonly FileRef[]): void;
  /** Whether anything shown here is git's to say something of (`gitMarks.ts`). */
  followGit(follow: boolean): void;
  /** As git's index has it. */
  readGitBase(path: string, decoding: Decoding): Promise<GitBaseWire>;
  tellModified(names: readonly string[]): void;
  backup(backup: EditorBackupWire): void;
  discardBackup(number: BufferId): void;
  listDirectory(path: string): Promise<EditorListingWire>;
  /** The extension hosts' next request after a drop (`reconnectExtensionHosts`). */
  reconnectHosts(): void;
  /** Makes an empty file or a folder (`EditorFiles.create`). */
  createPath(path: string, directory: boolean): Promise<EditorPathDoneWire>;
  renamePath(from: string, to: string): Promise<EditorPathDoneWire>;
  /** Delete a file or a folder and everything in it. */
  removePath(path: string): Promise<EditorPathDoneWire>;
  /**
   * Settled once the tree has answered and its reading has reached the page;
   * `byKey`: a key asked for it, so a locked tab's refusal is its mark.
   */
  runPane(words: readonly string[], byKey: boolean): Promise<void>;
  /** Called whenever they change. */
  tellWindows(windows: readonly EditorWindow[]): void;
  /**
   * Hears the keys, pastes and compositions on a window's frame, as on the page
   * (`listenInput`): a window is drawn at its place, outside the page.
   */
  listenFrame(frame: HTMLElement): Disposable;
}

const PAGE_CLOCK: EngineClock = {
  after: SYSTEM_CLOCK.after,
  get waitAfterMs() {
    return waitAfterMs();
  },
};

type PlaceOpened = Extract<SessionEffect, { type: "placeCursor" }>;

export class EditorController {
  readonly store: SessionStore;
  private readonly queue: SessionEffect[] = [];
  /** By buffer, the place opened in it that no window has shown yet. */
  private readonly opened = new Map<BufferId, PlaceOpened>();
  /**
   * Places a window's new engine started at whose text is still to be selected
   * (`selectArrived`).
   */
  private readonly selecting: [PageId, PlaceOpened][] = [];
  readonly texts: BufferTexts;
  readonly places: WindowPlaces;
  readonly windows: EditorWindows;
  readonly views: WindowViews;
  /**
   * This Editor's port to the UI host's broker for its extensions' commands
   * (`:{Ex}`, their completion, info and log).
   */
  readonly extensions = (() => {
    const surface = new PageSurface();
    surface.say = (said) => {
      this.report(said);
    };
    return surface;
  })();
  private readonly registry: Registry;
  private readonly keymap: Keymap;
  private readonly boundCommands: BoundCommands;

  get lineCommands(): BoundCommands {
    return this.boundCommands;
  }
  /** By the ex command's name, the extension it runs. */
  private readonly extensionCommands: ReadonlyMap<string, ExtensionKey>;
  private readonly shared: SharedServices;
  private readonly listeners = new Listeners<() => void>();
  readonly chrome: PageChrome;
  /** The engines the running command's fed keys went on in (`elsewhere`). */
  private readonly handedTo = new Set<Mounted>();
  /** `:restart` was asked for mid-command: the page is made again once the command is done. */
  private restartLater = false;
  private depth = 0;
  private get running(): boolean {
    return this.depth > 0;
  }
  /** IME (and drop) commits given to an engine. */
  commits = 0;
  readonly notices = new EditorNotices({
    report: (notice) => {
      this.ports.report(notice);
    },
    resolve: (key) => {
      this.ports.resolve(key);
    },
  });
  readonly clipboard: PageClipboard;
  readonly float: PageFloat;
  readonly files: BufferFiles;
  readonly persistence: EditorPersistence;
  readonly line: LineOwner;
  readonly messages = new MessageCenter();
  readonly hosts: PageHosts;
  readonly lspTrace: LspTraceStore;
  private readonly semantic: SemanticTokensProvider;
  readonly edits: EditApplier;
  /** The language servers' are the hosts'. */
  readonly extensionDiagnostics = new ExtensionDiagnostics(() => {
    this.changed();
  });
  private readonly diagnostics: DiagnosticsDrawn;
  readonly git: GitMarks;
  readonly diskDiff: DiskDiff;
  readonly extensionEditor: ExtensionEditor;
  private readonly serverFailures = new ServerFailures((text) => {
    this.reportRaw("言語サーバーが要求に応えられませんでした。", text);
  });
  private readonly documents: HostDocuments;
  private readonly held: HeldTyping;

  /** This Workspace's (`EditorSettingsWire.untrusted`). */
  private untrusted: string | undefined;
  private readonly workspaceId: WorkspaceId;

  constructor(
    private readonly windowsEl: HTMLElement,
    /** Where the page draws in the float layer: its question, float and pickers. */
    private readonly floatsEl: HTMLElement,
    start: EditorStartWire,
    theme: EditorThemeWire,
    private readonly ports: EditorPagePorts,
  ) {
    this.workspaceId = start.workspaceId;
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
        return this.shared.options.get(name, m.lines, m.windowId);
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
    // Of a model: its buffer's servers', where a window shows it.
    const featuresOf = (model: monaco.editor.ITextModel) =>
      this.windows.showing(model)?.services.language?.features;
    this.semantic = registerSemanticTokens({
      features: (model) => {
        if (isLargeModel(model)) return undefined;
        return featuresOf(model);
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
        summary: `${LSP_TRACE_NAME}を読み込めませんでした。`,
        technical: failureText(failure),
      });
    });
    this.edits = new EditApplier(this.editTarget());
    this.extensionEditor = new ExtensionEditor(this.extensionEditorTarget());
    registerCompletion({
      features: featuresOf,
      failures: this.serverFailures,
    });
    registerInline({
      features: featuresOf,
      indent: (model) => {
        const options = model.getOptions();
        return {
          indentSize: options.indentSize,
          insertSpaces: options.insertSpaces,
        };
      },
      event: (model, item, event) => {
        const m = this.windows.showing(model);
        if (m === undefined || item.server === undefined) return;
        this.hosts.inlineEvent(m.bufferId, item.server, {
          ...event,
          item: item.source as JsonValue,
        });
      },
      failures: this.serverFailures,
    });
    watchFocus(windowsEl.ownerDocument, () => {
      this.windows.syncActive();
    });
    this.clipboard = new PageClipboard(this.ports, (notice) => {
      this.report(notice);
    });
    const state = new StateStore();
    state.set(machineHome, 0, start.home);
    const hub = new EditorHub();
    // A change no command made is the current window's, when it shows the
    // buffer (`docs/editor.md`).
    hub.fallback = (buffer) => {
      const m = this.windows.current;
      return m?.bufferId === buffer ? m.engine : undefined;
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
        lastSearch: () =>
          state.get(
            lastSearch,
            currentWindowIfAny(this.store.state)?.bufferId ?? 0,
          )?.pattern,
        lastInserted: () => hub.engines.lastInserted,
        fileName: () => {
          const s = this.store.state;
          const entry = bufferOf(
            s,
            (currentWindowIfAny(s) ?? { bufferId: 0 }).bufferId,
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
    // As the page before this one left them.
    if (start.settings !== undefined) {
      // `true`: an extension's setting is declared when main's layers come.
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
      get typesText() {
        return current().engine.typesText;
      },
      handleKey: (key: Key) => {
        if (ESCAPE_KEYS.includes(key)) this.float.close();
        // The command line lost the focus (a click into a window): the
        // key is its, which takes the focus back.
        const waiting = this.windows.waiting();
        if (waiting) {
          // Windows share buffers, so a waiting command's engine has the keys
          // page-wide.
          this.run(waiting, () => {
            waiting.engine.handleKey(key);
          });
          return;
        }
        const asking = this.windows.asking();
        if (asking) {
          this.run(asking, () => {
            asking.engine.handleKey(key);
          });
          return;
        }
        if (this.line.toLine([key])) return;
        if (this.held.typed({ kind: "key", key })) return;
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
        if (this.line.toLine(typedText(text))) return;
        if (this.held.typed({ kind: "commit", text })) return;
        this.commits += 1;
        const m = current();
        this.run(m, () => {
          m.engine.handleCommit(text);
        });
      },
    };
    // The restored windows' cursors are noted, and the chrome told.
    this.afterCommand(undefined);
    void this.clipboard.refresh();
  }

  // ---- what the page reads -----------------------------------------------------

  get session(): Session {
    return this.store.state;
  }

  current(): Mounted {
    const m = this.windows.current;
    if (!m) throw new Error("the editor page has no current window on screen");
    return m;
  }

  /**
   * Its model is an empty stand-in until then: nothing draws it
   * (`UnreadWindows.tsx`), and nothing is typed in it or run on it
   * (`heldTyping.ts`, `elsewhere`).
   */
  beingRead(bufferId: BufferId): boolean {
    return this.texts.models.get(bufferId)?.beingRead === true;
  }

  unopened(bufferId: BufferId): UnopenedFile | undefined {
    return this.files.unopened(bufferId);
  }

  askedToRead(bufferId: BufferId): boolean {
    const status = this.texts.models.get(bufferId)?.file?.status;
    return status?.kind === "loading" && status.asking === true;
  }

  /** Once its file is read. */
  modelOf(bufferId: BufferId): monaco.editor.ITextModel | undefined {
    const loaded = this.texts.models.get(bufferId);
    return loaded?.textAbsent === undefined ? loaded?.model : undefined;
  }

  /**
   * Once its file is read: its model, or why it was not opened; nothing when it
   * is not loaded.
   */
  async whenShown(bufferId: BufferId): Promise<Shown | undefined> {
    await this.files.whenRead(bufferId);
    const model = this.modelOf(bufferId);
    if (model !== undefined) return { kind: "model", model };
    const file = this.unopened(bufferId);
    return file && { kind: "unopened", file };
  }

  subscribe(listener: () => void): () => void {
    return this.listeners.add(listener);
  }

  // ---- input ----------------------------------------------------------------------

  readonly target: InputTarget & Pick<Mounted["engine"], "mode">;

  askFolderTrust(folder: string | null): void {
    this.ports.askFolderTrust(folder).catch((failure: unknown) => {
      this.reportRaw("フォルダを信頼するかを確認できませんでした。", failure);
    });
  }

  /** Run as a key bound to it is, its failure said as a command's. */
  runStatusCommand(command: string): void {
    this.ports.runBoundCommand(command, []).catch((failure: unknown) => {
      this.commandFailed(failure);
    });
  }

  commandFailed(failure: unknown): void {
    this.reportRaw("コマンドを実行できませんでした。", failure);
  }

  /**
   * Its page, what it draws in the float layer, or a window's frame at its
   * place.
   */
  owns(node: Node): boolean {
    return (
      this.windowsEl.parentElement?.contains(node) === true ||
      this.floatsEl.contains(node) ||
      [...this.windows.mounted.values()].some((m) => m.frame.contains(node))
    );
  }

  drawnIn(element: Element): boolean {
    const page = this.windowsEl.parentElement;
    return (
      (page !== null && element.contains(page)) ||
      [...this.windows.mounted.values()].some((m) => element.contains(m.frame))
    );
  }

  lineServices(): SharedServices {
    return lineServicesOf(this.shared);
  }

  cmdlineEnv(): CmdlineEnv {
    return cmdlineEnv({ ...this.shared, commandHistory }, this.current().lines);
  }

  private highlightHost(m: Mounted): HighlightHost {
    return highlightHost(m.services, m.lines, m.view);
  }

  private shellSeq = 0;

  private pathOf(bufferId: BufferId) {
    return machinePath(this.store.state.buffers.get(bufferId));
  }

  private shellHost(mountedNow: () => Mounted | undefined): ShellHost {
    return {
      cwd: this.store.state.root,
      fileOf: (id) => this.pathOf(id),
      start: (requests, done) => {
        const id = (this.shellSeq += 1);
        void this.ports.runShell(id, requests).then(
          (outcome) => this.answered(mountedNow(), done, outcome),
          (error: unknown) =>
            this.answered(mountedNow(), done, refused(failureWords(error))),
        );
        return {
          cancel: () => {
            this.ports.cancelShell(id);
          },
        };
      },
    };
  }

  /** Nothing once `m`'s window is gone. */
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
   * The next key is the editor's then, whatever else has the focus (the file
   * tree).
   */
  waitsForKey(): boolean {
    return (
      this.windows.asking() !== undefined ||
      this.windows.waiting() !== undefined
    );
  }

  private readonly questionLit = new WeakSet<Mounted>();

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

  /** Runs `f` as one engine call of `m`'s, and what follows a command after it. */
  run<T>(m: Mounted, f: () => T): T {
    if (this.running) return f();
    this.depth += 1;
    try {
      return this.texts.changing(f);
    } finally {
      this.depth -= 1;
      this.afterCommand(m);
    }
  }

  whenRead(bufferId: BufferId): Promise<void> {
    return this.files.whenRead(bufferId);
  }

  /**
   * Applies a step from outside a command (a click into another window, the
   * probe). Settled once the tree has answered its pane command, if it sent
   * one.
   */
  apply(step: SessionStep): Promise<void> {
    const answered = this.outsideAnswer(this.store.apply(step));
    this.afterCommand(undefined);
    return answered;
  }

  /**
   * No key waits for the answer to a pane command sent from outside a command
   * (a click, a notice's button, a write that landed): a refusal is said as a
   * command's error is. Settled either way.
   */
  private outsideAnswer(
    answer: PendingAnswer<void> | undefined,
  ): Promise<void> {
    if (answer === undefined) return Promise.resolve();
    return answer.settled.catch(this.failed);
  }

  private readonly failed = (error: unknown): void => {
    this.stepFailed(uncoded(failureWords(error)));
  };

  /**
   * A step asked for from outside the keys, or its error said. `asked`: a close
   * that waited and would lose changes now asks as it would have at the keys.
   */
  runStep(step: SessionStep, asked?: StepAgain): Promise<void> {
    if (isFailed(step)) {
      const at =
        asked?.windowId === undefined
          ? undefined
          : this.windows.mounted.get(asked.windowId);
      if (step.unsaved !== undefined && asked !== undefined && at !== undefined)
        this.line.askUnsaved(step.unsaved, asked.again, at);
      else this.stepFailed(step.error ?? uncoded("実行できませんでした"));
      return Promise.resolve();
    }
    return this.apply(step);
  }

  private afterCommand(m: Mounted | undefined): void {
    this.documents.tellActive();
    const ran = m ? [m, ...this.handedTo] : [...this.handedTo];
    this.handedTo.clear();
    // The buffer's own last cursor is where the command was: noted last.
    for (const other of this.windows.mounted.values())
      if (
        !ran.includes(other) &&
        ran.some((r) => r.bufferId === other.bufferId)
      )
        this.noteCursorsOf(other);
    for (const one of ran) {
      this.messages.note(one.engine);
      const error = this.messages.takeError();
      if (error !== undefined) this.line.sayError(error, one);
      const output = this.messages.takeOutput();
      if (output !== undefined) this.showOutput(output, one.bufferId);
      const info = this.messages.takeInfo();
      if (info !== undefined) this.say(info);
      this.showQuestion(one);
      this.noteCursorsOf(one);
    }
    this.float.check();
    this.settle();
  }

  /** `about`: the buffer the command ran in. */
  private showOutput(output: CommandOutput, about: BufferId): void {
    const step = showOutput(this.store.state, {
      command: output.command,
      text: output.text,
      about,
    });
    if (isFailed(step)) {
      this.stepFailed(step.error ?? uncoded("出力を表示できませんでした"));
      return;
    }
    this.outsideAnswer(this.store.apply(step));
  }

  private showOutputNow(output: CommandOutput, about: BufferId): void {
    this.showOutput(output, about);
    this.afterCommand(undefined);
  }

  private lspInfoQueued = false;

  /**
   * `:lsp info`'s output buffer, while there is one, kept up to date: once,
   * when the turn ends (a change can come in the middle of carrying out a
   * step).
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

  private isMounted(m: Mounted): boolean {
    return this.windows.mounted.get(m.windowId) === m;
  }

  /**
   * Those on a file being read, or not opened, are of its stand-in: the
   * session's stay the ones it starts at.
   */
  private noteCursorsOf(m: Mounted): void {
    if (!this.isMounted(m)) return;
    if (this.modelOf(m.bufferId) === undefined) return;
    if (!showsStill(m, this.store.state, this.texts.models)) return;
    this.store.update((now) =>
      noteCursors(now, m.windowId, placesOf(m.engine.cursors)),
    );
  }

  /**
   * The engine that takes the rest of `from`'s fed keys or ex line (`Handoff`):
   * undefined while its window is current with it; else the session is carried
   * out now, so that the current window has its engine.
   */
  private elsewhere(from: Mounted): ServicesHandoff {
    const s = this.store.state;
    const id = s.current;
    const fresh = (m: Mounted | undefined): m is Mounted =>
      m !== undefined && showsStill(m, s, this.texts.models);
    let m = id === undefined ? undefined : this.windows.mounted.get(id);
    if (m === from && fresh(m)) return undefined;
    if (!fresh(m) || this.queue.length > 0) {
      // A split starts where `from`'s cursors are now.
      this.noteCursorsOf(from);
      this.settle();
      m = this.windows.current;
    }
    if (m === undefined || m === from) return undefined;
    if (this.beingRead(m.bufferId)) {
      return refused(
        uncoded(
          `"${this.nameOf(m.bufferId)}" は${STILL_READING}: 残りのキーは実行しません`,
        ),
      );
    }
    this.handedTo.add(m);
    return found({ core: m.engine, services: m.services });
  }

  /** `session` with which loaded buffers' writes are queued or under way. */
  private liveWrites(session: Session): Session {
    let s = session;
    for (const loaded of this.texts.models.values()) {
      // A buffer a step unloaded keeps its model until `settle` disposes it.
      if (!isLoaded(s, loaded.number)) continue;
      const writing = this.files.writing(this.queue).has(loaded.number);
      if ((s.buffers.get(loaded.number)?.writing ?? false) !== writing) {
        s = updateBuffer(s, loaded.number, { writing: writing || undefined });
      }
    }
    return s;
  }

  // ---- the layout tree: its tabs, and where each window is drawn
  // ------------------------------

  textWindow(): PageId | undefined {
    return this.places.textWindow();
  }

  hasKeys(): boolean {
    const m = this.windows.current;
    return m !== undefined && hasKeys(m.frame);
  }

  setSlot(windowId: PageId, element: HTMLElement | undefined): void {
    if (!this.windows.setSlot(windowId, element) || this.running) return;
    this.windows.reconcile(new Set());
    this.windows.layout();
    this.windows.syncActive();
    this.changed();
    this.selectArrived();
  }

  // ---- the tree's asks: a window made for a place, windows ended with theirs ----------

  keysOf(kind: "action" | "motion" | "alias", id: string): readonly string[] {
    return keysOf(this.registry, kind, id);
  }

  /**
   * What `entry` does in the current window, whatever keys the person has
   * for it: for what the page asks of the Editor and nobody typed. Nothing
   * while a command, a question or a line has the keys.
   */
  act(entry: KeyedEntry): void {
    if (this.waitsForKey()) return;
    const m = this.current();
    this.run(m, () => {
      m.engine.act(entry);
    });
  }

  /** A window for a place the tree is making. */
  openWindowFor(windowId: PageId, args: NewEditorWindow): void {
    const files: ReturnType<typeof fileBufferAt> | undefined =
      args.on?.kind === "files"
        ? withOwnBuffer(this.store.state, "files")
        : args.on?.kind === "file"
          ? fileBufferAt(this.store.state, args.on)
          : undefined;
    const s = files?.session ?? this.store.state;
    const on: BufferStart | undefined =
      files !== undefined
        ? { kind: "buffer", bufferId: files.bufferId }
        : args.on?.kind === "buffer" || args.on?.kind === "new"
          ? args.on
          : undefined;
    if (on?.kind === "buffer" && !s.buffers.has(on.bufferId))
      throw new Refusal(vimError.noBufferNumbered(on.bufferId).words);
    if (args.fromId !== undefined && !s.windows.has(args.fromId))
      throw new Refusal("分割する元のエディタのペーンはもうありません");
    const made = openWindow(s, windowId, {
      ...(on === undefined ? {} : { on }),
      ...(args.fromId === undefined ? {} : { from: args.fromId }),
    });
    const place: SessionEffect[] =
      files?.at === undefined
        ? []
        : [
            {
              type: "placeCursor",
              bufferId: files.bufferId,
              windowId,
              at: files.at,
              ...(files.to === undefined ? {} : { to: files.to }),
            },
          ];
    this.apply(andThen(made, (now) => ok(now, place)));
  }

  /**
   * `:w` of what these windows show, or of every buffer where none are named:
   * the name of the first that was not written, whose reason is said here.
   */
  async saveFor(
    windowIds: readonly PageId[] | undefined,
  ): Promise<string | undefined> {
    const s = this.store.state;
    const buffers =
      windowIds === undefined
        ? [...s.buffers.keys()]
        : new Set(windowIds.map((one) => windowOf(s, one).bufferId));
    for (const buffer of buffers)
      if (
        isModified(bufferOf(this.store.state, buffer)) &&
        !(await this.saveBuffer(buffer))
      )
        return this.nameOf(buffer);
    return undefined;
  }

  /**
   * The tree closed these windows' places. With `force`, a modified buffer no
   * window shows any more drops its changes.
   */
  closeWindowsFor(windowIds: readonly PageId[], force: boolean): void {
    this.apply(closeWindows(this.store.state, windowIds, force));
  }

  private sendPane(words: readonly string[]): PendingAnswer<void> {
    return {
      server: "DevHub",
      what: `pane ${words[0] ?? ""}`,
      pane: true,
      settled: worded(this.ports.runPane(words, this.line.fromKeys)),
      cancel: () => undefined,
    };
  }

  // ---- carrying out the session ------------------------------------------------------

  /**
   * Carries out the queued effects, makes the editors match the session, and
   * tells the chrome.
   */
  private settle(): void {
    this.held.follow();
    const closed = new Set<PageId>();
    let restart = false;
    const placements: PlaceOpened[] = [];
    for (const effect of this.queue.splice(0)) {
      switch (effect.type) {
        case "loadBuffer": {
          // Shown on the way and deleted by the same step (`:1,9bd`): the
          // session has it as it is now, without a text or not at all.
          if (!isLoaded(this.store.state, effect.bufferId)) break;
          const loaded = this.texts.load(effect.bufferId);
          this.store.update((now) =>
            updateBuffer(now, effect.bufferId, { text: loaded }),
          );
          this.persistence.restoreUntitled(
            loaded,
            bufferOf(this.store.state, effect.bufferId),
          );
          if (loaded.file) this.files.readFile(loaded);
          break;
        }
        case "unloadBuffer":
          this.texts.unload(effect.bufferId);
          this.opened.delete(effect.bufferId);
          this.files.unloaded(effect.bufferId);
          this.persistence.unloaded(effect.bufferId);
          break;
        case "wipeBuffer":
          this.views.wiped(effect.bufferId);
          break;
        case "openWindow": {
          if (effect.from === undefined) break;
          this.shared.options.copyWindow(effect.from, effect.windowId);
          this.views.copy(
            effect.from,
            effect.windowId,
            this.windows.mounted.get(effect.from),
          );
          break;
        }
        case "closeWindow":
          this.views.closed(effect.windowId);
          closed.add(effect.windowId);
          break;
        case "writeBuffer":
          void this.files.writeOwn(effect.bufferId, effect.force);
          break;
        case "reloadBuffer":
          this.files.readFileAgain(effect.bufferId, effect.encoding);
          break;
        case "listText":
          this.texts.replaceListText(effect.bufferId);
          break;
        case "writeFile":
          this.files.writeElsewhere(effect);
          break;
        case "afterWrites":
          this.files.givenAfter(effect.then);
          break;
        case "readFileInto":
          this.files.readInto(effect);
          break;
        case "restartEditor":
          restart = true;
          break;
        case "placeCursor":
          this.opened.set(effect.bufferId, effect);
          placements.push(effect);
          break;
      }
    }
    this.windows.reconcile(closed);
    this.windows.syncActive();
    this.windows.applyEveryOptions();
    if (this.running) {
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
    if (restart) this.windowsEl.ownerDocument.defaultView?.location.reload();
  }

  /**
   * After a step that changed the current window its editor takes the focus, so
   * an IME composition types where the engine that hears it is.
   */
  private followFocus(): void {
    if (this.keysElsewhere()) return;
    // This Editor's, or the document's (opened before this Editor was drawn,
    // say).
    if (inCommandLine(this.windowsEl.ownerDocument.activeElement)) return;
    const m = this.windows.current;
    if (!m || this.line.openOver(m)) return;
    if (!m.editor.hasTextFocus() && this.mayTakeKeys(m)) m.editor.focus();
  }

  private engineOn(
    on: WindowEditor,
    now: () => Mounted | undefined,
  ): EngineParts {
    const {
      windowId: window,
      bufferId: buffer,
      editor,
      view,
      lines,
      model,
    } = on;
    const cursors = this.startCursors(window, lines);
    const menu = windowMenu(
      editor,
      on.floats,
      () => {
        this.act(acceptCompletion);
      },
      (edited, late) => {
        applyLateEdits(edited, late, {
          apply: (edits) =>
            this.applyWorkspaceEdit([
              {
                kind: "edit",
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
    const inline = windowInline(editor, {
      command: (_model, item) => {
        const { server } = item;
        if (server === undefined || item.command === undefined) return;
        const notRun = (error: unknown) =>
          this.report({
            summary: `言語サーバー ${server} のコマンドを実行できませんでした。`,
            technical: failureText(error),
          });
        try {
          const pending = this.hosts.request(buffer, "executeCommand", {
            server,
            command: item.command,
          });
          pending.settled.catch(notRun);
        } catch (error) {
          notRun(error);
        }
      },
    });
    const pathOf = () => this.pathOf(buffer);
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
    const signature = windowSignature({
      features,
      floats,
      language: () => model.getLanguageId(),
      cursor: () => {
        const set = now()?.engine.cursors;
        if (!set) throw new Error("signature help asked before the window");
        return primaryOf(set).head;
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
      windowId: window,
      elsewhere: () => {
        const m = now();
        return m && this.elsewhere(m);
      },
      // As an engine call of this window's, unless its engine is gone.
      clock: PAGE_CLOCK,
      wake: (f) => {
        const m = now();
        if (!m || !this.isMounted(m)) return;
        this.run(m, f);
        // Keys typed meanwhile that the window it left current could not
        // take (`gd` into a file being read): as typed there (`HeldTyping.typed`).
        for (const input of m.engine.leftHeld()) {
          if (input.kind === "key") this.target.handleKey(input.key);
          else this.target.handleCommit(input.text);
        }
      },
      language: {
        languages: monacoLanguages,
        features,
        edits: {
          apply: (edit, here) =>
            this.edits.applyHere(edit, here, (rest) => {
              // After the command (`docs/language-servers.md` "The edit
              // applier").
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

  private windowOpened(m: Mounted): void {
    const { windowId: window, frame, editor, view, engine, lines } = m;
    // A press on words that can be selected leaves the focus it moves here,
    // where the keys are heard too: in the editor's own field, the selection
    // the press starts would be the field's. Released with nothing selected,
    // the field has them again.
    let selecting = false;
    frame.addEventListener("mousedown", (event) => {
      if (event.button !== 0 || !isSelectable(event.target)) return;
      selecting = true;
      // The focus moves as the press's default, before any timer.
      setTimeout(() => {
        selecting = false;
      });
      const released = () => {
        // A press on a selection takes it away as the release's default.
        setTimeout(() => {
          if (frame.ownerDocument.activeElement === frame && !wordsSelected())
            this.focusFrame(window);
        });
      };
      frame.ownerDocument.addEventListener("mouseup", released, {
        capture: true,
        once: true,
      });
    });
    frame.addEventListener("focus", () => {
      if (!selecting) this.focusFrame(window);
    });
    // While a question or a shell waits for a key, a press in a window
    // moves the keyboard nowhere: the tree does not hear it on the place
    // (`PageApp`), as no other window becomes current here.
    frame.addEventListener("mousedown", (event) => {
      if (this.waitsForKey()) event.stopPropagation();
    });
    m.disposables.push(
      this.ports.listenFrame(frame),
      editor.onDidScrollChange((e) => {
        if (e.scrollTopChanged && this.isMounted(m))
          followScroll(this.highlightHost(m));
      }),
      // A click into another window makes it current first, so the
      // selection it makes is reported to that window's engine.
      editor.onMouseDown(() => {
        if (this.windows.asking()) return;
        if (this.store.state.current !== window && !this.line.giveBackFocus())
          this.toWindow(window);
      }),
      listenMouse(editor, lines, (reported, unit) => {
        if (this.line.giveBackFocus()) {
          view.showCursors(engine.cursors, engine.mode);
          return;
        }
        this.run(m, () => {
          engine.handleViewCursors(reported, unit);
        });
      }),
      // Vim's 'mousemodel' `popup_setpos`.
      editor.onContextMenu((e) => {
        if (this.pressTaken()) return;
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
   * The cursor to a place opened in a window that kept its engine. A window
   * made for it, or whose file is still being read, starts there once it is
   * made (`arrivesAt`).
   */
  private placeCursor(e: PlaceOpened): void {
    const m = e.windowId && this.windows.mounted.get(e.windowId);
    if (!m || !showsStill(m, this.store.state, this.texts.models)) return;
    if (this.beingRead(m.bufferId)) return;
    this.opened.delete(e.bufferId);
    this.placeIn(m, e);
  }

  /**
   * With a `to`, the text to it is selected as a drag back to the place would
   * (visual mode), whole lines as `V` does.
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
        alone({ head, anchor }),
        lines ? "line" : "char",
      );
    });
  }

  private selectArrived(): void {
    if (this.running) return;
    for (const [windowId, place] of this.selecting.splice(0)) {
      const m = this.windows.mounted.get(windowId);
      if (m?.bufferId === place.bufferId) this.placeIn(m, place);
    }
  }

  /**
   * Whether an engine made for `window`, at `cursors`, starts at a place
   * opened.
   */
  private arrivesAt(
    windowId: PageId,
    lines: EngineBuffer,
    cursors: CursorPlaces | undefined,
  ): boolean {
    const place = this.opened.get(lines.id);
    if (
      place === undefined ||
      cursors === undefined ||
      (place.windowId !== undefined && place.windowId !== windowId) ||
      this.beingRead(lines.id) ||
      comparePos(
        primaryOf(cursors).head,
        clampPos(lines, place.at, "normal"),
      ) !== 0
    )
      return false;
    this.opened.delete(lines.id);
    if (place.to !== undefined) this.selecting.push([windowId, place]);
    return true;
  }

  /** `window`'s engine hears the jump from its primary cursor (Vim's setpcmark). */
  markJump(windowId: PageId): void {
    const m = this.windows.mounted.get(windowId);
    if (!m) return;
    const from = primaryOf(m.engine.cursors).head;
    this.run(m, () => {
      emitJump(m.engine, from);
    });
  }

  /** Clamped to its text: a file may have changed. */
  private startCursors(
    windowId: PageId,
    lines: EngineBuffer,
  ): CursorPlaces | undefined {
    const kept = cursorsFor(this.store.state, windowId);
    if (!kept) return undefined;
    const cursors = kept.cursors.map((c) => ({
      head: clampPos(lines, c.head, "normal"),
      anchor: clampPos(lines, c.anchor, "normal"),
    }));
    const heads = new Set(cursors.map((c) => posKey(c.head)));
    // Clamped onto each other: the primary alone.
    return heads.size === cursors.length
      ? { cursors, primary: kept.primary }
      : alone(cursors[kept.primary]);
  }

  // ---- files ---------------------------------------------------------------------------

  private afterFiles(): void {
    this.afterCommand(undefined);
    this.held.fileAnswered();
  }

  /** Written whichever window is current. */
  private saveBuffer(bufferId: BufferId): Promise<boolean> {
    const step = writeOwnFile(this.store.state, bufferId, false);
    if (step.error !== undefined) {
      this.stepFailed(step.error);
      return Promise.resolve(false);
    }
    return this.files.writeOwn(bufferId, false);
  }

  private nameOf(bufferId: BufferId): string {
    const s = this.store.state;
    return bufferName(s, bufferOf(s, bufferId));
  }

  /** The file tree or a picker has the keys (`mount.tsx` sets it). */
  keysElsewhere: () => boolean = () => false;
  /** `mount.tsx` sets it to the tree's `searchCount`. */
  treeStatus: () => TreeStatus = () => ({ place: { line: 0, rows: 0 } });
  /** `mount.tsx` sets it to the tree's `lineCommand`. */
  treeCommand: (id: FileTreeCommandId) => string | undefined = () =>
    `${FILES_NAME}がありません`;

  /**
   * Something the status bar says changed outside the windows (the file tree's
   * search).
   */
  statusChanged(): void {
    this.redraw();
  }

  /** `mount.tsx` sets them. */
  pickers: PickerPort = noPickers;

  private readonly prompts: Prompts = {
    choose: (request) =>
      askLater("quick pick", async () => {
        const answer = await this.ports.ask({
          title: request.title,
          question: request.question,
          rows: request.rows,
          own: true,
        });
        return rowOf(answer);
      }),
    input: (request) =>
      askLater("quick pick", async () => {
        const answer = await this.ports.ask({
          title: request.title,
          question: request.question,
          rows: [],
          input: { default: request.default },
          own: true,
        });
        return answer.kind === "typed" ? answer.text : undefined;
      }),
  };

  private serversTarget(): ServersTarget {
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const controller = this;
    return {
      get session() {
        return controller.store.state;
      },
      apply: (step) => this.apply(step),
      runStep: (step) => this.runStep(step),
      textWindow: () => this.textWindow(),
      markJump: (windowId) => {
        this.markJump(windowId);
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
      lspInfo: () => this.documents.info(this.current().bufferId),
    };
  }

  private readonly update: BufferFilesTarget["update"] = (change) => {
    this.store.update(change);
  };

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
      drawn: (windowId) => this.windows.drawn(windowId),
      inView: (windowId) =>
        this.places.onScreen(windowId) && this.windows.visible(windowId),
      currentBuffer: () => this.windows.current?.bufferId,
      sayCannot: (text) => {
        this.sayCannot(text);
      },
      update: this.update,
      runStep: (step, asked) => this.runStep(step, asked),
      run: (m, f) => this.run(m, f),
      restoreKept: (loaded, file, read) =>
        this.persistence.restoreKept(loaded, file, read),
      keeps: (buffer) => this.persistence.keeps(buffer),
      join: (buffer, into, step) => {
        const place = this.opened.get(buffer);
        this.runStep(
          place === undefined
            ? step
            : andThen(step, (s) => ok(s, [{ ...place, bufferId: into }])),
        );
      },
      askContainerName: () => {
        this.askContainerName();
      },
      compare: (buffer) => {
        void this.diskDiff.show(buffer).catch(this.failed);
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

  private persistenceTarget(): EditorPersistenceTarget {
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const controller = this;
    return {
      get session() {
        return controller.store.state;
      },
      texts: this.texts,
      ports: this.ports,
      update: this.update,
    };
  }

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
        return controller.running;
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
      get line() {
        return controller.line;
      },
      activation: new LanguageActivation((text) => {
        this.reportRaw("拡張機能を開始できませんでした。", text);
      }),
    };
  }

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
      decoding: () => this.files.decoding(),
      changed: () => {
        this.redraw();
      },
    };
  }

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

  private placesTarget(): WindowPlacesTarget {
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const controller = this;
    return {
      get session() {
        return controller.store.state;
      },
      ports: this.ports,
      apply: (step) => this.apply(step),
      changed: () => {
        this.changed();
      },
    };
  }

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
        return controller.running;
      },
      // A float is its window's: with the window's tab behind another, it
      // is not shown over that tab.
      drawn: (windowId) =>
        this.windows.drawn(windowId) && this.places.onScreen(windowId),
      redraw: () => {
        this.redraw();
      },
      type: (keys) => {
        for (const key of keys) this.target.handleKey(key);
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
      goTo: (windowId) => {
        const s = this.store.state;
        if (s.current !== windowId && s.windows.has(windowId))
          this.apply(goToWindow(s, windowId));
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
   * An extension's info or call log, asked for from the command line, the focus
   * where it was.
   */
  async showExtension(
    repository: ExtensionKey,
    what: EditorShowExtensionWire["what"],
  ): Promise<void> {
    try {
      if (what === "info") {
        const text = extensionInfoText(await this.extensions.info(repository));
        this.showOutputNow(
          { command: extensionRowId(repository, { kind: what }), text },
          this.current().bufferId,
        );
        return;
      }
      const lines = await this.extensions.log(repository);
      this.showOutputNow(
        {
          command: extensionRowId(repository, { kind: what }),
          text: extensionLogText(repository, lines),
        },
        this.current().bufferId,
      );
    } catch (failure: unknown) {
      this.report({
        summary: "拡張機能のログを表示できませんでした。",
        technical: failureText(failure),
      });
    }
  }

  /** Nothing when it is no error (`feedback.ts`), else a notice. */
  stepFailed(error: EditorError): void {
    if (isUnsaid(error)) return;
    this.report(errorNotice(error.words));
  }

  sayCannot(text: string): void {
    const m = this.windows.current;
    if (m !== undefined) this.float.sayAtCursor(m, text);
  }

  /**
   * An answer the person asked for, or a result the screen does not show
   * (`docs/editor.md` "What a command says").
   */
  say(text: string): void {
    this.report({ summary: text, level: "info" });
  }

  /**
   * What the registry leaves out of the person's bindings is a fact of the
   * document's, which every Editor says alike: one notice for all of them, held
   * while there are any.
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
   * Asked of main at each container file's read, since a container may be
   * attached or detached while the page lives.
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

  private editTarget(): EditTarget {
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const controller = this;
    return {
      get session() {
        return controller.store.state;
      },
      text: (buffer) => {
        const loaded = this.texts.models.get(buffer);
        if (!loaded || loaded.beingRead) return undefined;
        const unchangeable =
          loaded.textAbsent ??
          (isChangeable(this.store.state, buffer)
            ? undefined
            : "読み取り専用です");
        return {
          lines: new MonacoBuffer(buffer, loaded.model),
          ...(unchangeable === undefined ? {} : { unchangeable }),
        };
      },
      load: (path) => {
        const added = addBuffer(this.store.state, machineFile(path));
        const effects: SessionEffect[] = [];
        const session = ensureLoaded(added.session, added.bufferId, effects);
        const read = new Promise<BufferId>((resolve, reject) => {
          const loaded = this.texts.models.get(added.bufferId);
          if (loaded && !loaded.beingRead && !effects.length) {
            hearRead(loaded.file, {
              resolve: () => {
                resolve(added.bufferId);
              },
              reject,
            });
            return;
          }
          this.files.awaitRead(added.bufferId, {
            // It may be the file of another buffer (`joinBuffer`).
            resolve: () => {
              resolve(
                bufferOfFile(this.store.state, machineFile(path)) ??
                  added.bufferId,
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

  moved(from: string, to: string): void {
    const step = movedBuffers(this.store.state, from, to);
    if (step.session !== this.store.state) this.apply(step);
  }

  unsavedAt(path: string): string | undefined {
    return unsavedAt(this.store.state, path);
  }

  private extensionEditorTarget(): ExtensionEditorTarget {
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const controller = this;
    return {
      get session() {
        return controller.store.state;
      },
      apply: (step) => this.apply(step),
      sent: (buffer) => this.hosts.sent(buffer),
      finalLineEnd: (buffer) => this.files.finalLineEnd(buffer),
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

  /** The refusal in words, else `undefined`. */
  async applyWorkspaceEdit(edit: WorkspaceEdit): Promise<string | undefined> {
    try {
      return await this.edits.apply(edit);
    } finally {
      this.afterFiles();
    }
  }

  // ---- layout, theme, the chrome -----------------------------------------------------

  private rectIn(element: Element): LayoutRect {
    return rectInPage(this.windowsEl.parentElement, element);
  }

  /** The keyboard was placed on a window's place. */
  private focusFrame(windowId: PageId): void {
    const s = this.store.state;
    if (
      s.current !== windowId &&
      s.windows.has(windowId) &&
      !this.windows.asking()
    )
      this.apply(goToWindow(s, windowId, { place: false }));
    this.focus();
  }

  focus(): void {
    if (this.float.focused) return;
    if (this.line.toLine([])) return;
    const m = this.windows.current;
    if (m !== undefined && this.mayTakeKeys(m)) m.editor.focus();
  }

  /**
   * Whether the Editor may put the keys in `m`'s editor now: they are its own
   * already, or the window's rule lets `m`'s place take them (`mayTakeFocus`).
   * Never from another pane: where the keys go between panes is the tree's
   * focused pane, said by main's placement or by the person's press, and the
   * Editor's `session.current` is not that — it stays on its window while a
   * terminal beside it has the keys. A step the Editor carries out by itself (a
   * write or a read landing, a file changed on disk) would take them back from
   * the terminal just clicked, and the tree would follow (`PageApp`'s focus).
   */
  private mayTakeKeys(m: Mounted): boolean {
    const active = this.windowsEl.ownerDocument.activeElement;
    if (active !== null && (this.owns(active) || inCommandLine(active)))
      return true;
    return mayTakeFocus(m.frame);
  }

  /** Only the chrome changed. */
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

  readonly floatPorts: FloatPorts = {
    writeClipboard: (text) => this.clipboard.put(text),
    reportFailure: throwUnhandled,
  };

  /**
   * At `at` (this page's coordinates), after a right-click at `pos` in
   * `window`.
   */
  private async openEditMenu(
    windowId: PageId,
    pos: Pos | undefined,
    at: Point,
  ): Promise<void> {
    const m = this.windows.mounted.get(windowId);
    if (!m) return;
    const { mode } = m.engine;
    if (
      pos !== undefined &&
      !m.engine.cursors.cursors.some((c) =>
        isVisual(mode)
          ? targetHolds(selectedIn(m, c, mode), pos)
          : posEquals(c.head, pos),
      )
    ) {
      this.run(m, () => {
        m.engine.handleViewCursors(oneCaret(pos));
      });
    }
    const items = editMenu({
      mode: m.engine.mode,
      modifiable: isChangeable(this.store.state, m.bufferId),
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
    if (!item || !this.isMounted(m)) return;
    if (this.current() !== m) this.goToWindowOf(windowId);
    // A paste reads the system clipboard first: the page's copy can lag it.
    if (item.id === guiPaste.id) await this.clipboard.refresh();
    // The buffer has the keys only when nothing else has them by now.
    if (this.waitsForKey() || this.line.lineOpen()) return;
    // Read again since the menu opened: its model is an empty stand-in.
    if (this.beingRead(m.bufferId)) {
      this.say(
        `"${this.nameOf(m.bufferId)}" は${STILL_READING}。読み込みが終わってから、もう一度選んでください`,
      );
      return;
    }
    this.run(m, () => {
      m.engine.feed(item.keys);
    });
  }

  /** A press here only answers what is asked, or gives the line the keys back. */
  private pressTaken(): boolean {
    return this.windows.asking() !== undefined || this.line.giveBackFocus();
  }

  private toWindow(windowId: PageId): void {
    this.apply(goToWindow(this.store.state, windowId, { place: false }));
  }

  /**
   * A window chosen by the pointer (its edit menu, a press on a preview) is
   * current, as a click into its text makes it. The tree hears the press on its
   * place (`PageApp`).
   */
  goToWindowOf(windowId: PageId): void {
    if (this.pressTaken()) return;
    if (this.store.state.current !== windowId) this.toWindow(windowId);
    this.focus();
  }

  settingLocals(): LocalValues {
    return this.shared.options.locals();
  }

  /**
   * The settings' global layers from main; what the page's own checks refuse is
   * said.
   */
  setSettingLayers(layers: EditorSettingsWire): void {
    this.untrusted = layers.untrusted[this.workspaceId];
    // The extensions' settings from this Workspace's tree, over the
    // person's: one fact per key, so this Workspace's values replace them.
    const own = layers.workspaces[this.workspaceId];
    const file = own === undefined ? layers.file : layered(layers.file, own);
    const refused = this.shared.options.setLayers({
      declarations: layers.declarations,
      file,
      run: layers.run,
      runRevision: layers.runRevision,
    });
    // One Workspace's Editors read the same layers, so they say it alike.
    const key = `settings:${this.workspaceId}`;
    if (refused.length === 0) this.notices.resolve(key);
    else
      this.report({
        key,
        summary: NOT_ALL_APPLIED,
        detail: refused.join("\n"),
      });
    this.windows.applyEveryOptions();
    this.changed();
  }
}
