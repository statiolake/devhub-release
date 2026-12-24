/**
 * A Workspace's Editor (`docs/editor.md` "The page"), mounted in its region
 * of the window's document: one per Workspace with an Editor window in its
 * layout tree. Its windows are the tree's places (`docs/decisions/layout.md`,
 * step 4): each is drawn in its place's slot (`window/slots.ts`), and the
 * region itself is laid over the tree's area, drawing only what floats.
 *
 * It asks main where it starts (the Workspace's folder and its kept
 * session) and waits for the theme the document wears, defined before any
 * editor exists, so no frame is drawn in Monaco's default theme. Then the
 * controller (`controller.ts`) makes the windows, each window's listeners
 * (`monaco/input.ts`) give every key to the current window's engine, and
 * React draws the chrome (`Chrome.tsx`). It reads the tree (its tabs, the
 * place with the keyboard) and answers its asks: a window for a new place,
 * windows ended with theirs.
 *
 * Everything it hears, it hears on its own elements: the document holds
 * every region, and a key, a paste or a composition in another region is
 * not the Editor's.
 */

import { ownBuffer } from "../session/ownBuffers";
import { machineFile } from "../../model/workspaceFile";
import { markPage } from "../../shell/pageMarks";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import type { EditorBridge } from "../../ipc/contract";
import type { EditorPaneAskWire, EditorThemeWire } from "../../ipc/editor";
import type { InsertPrimitives } from "../core/view";
import { listenInput, type InputTarget } from "../monaco/input";
import { Chrome, type StatusPageCard } from "./Chrome";
import { floatSlot } from "../../shell/window/floats";
import { declarePageNotices } from "../../shell/pageNotices/registry";
import { FLOAT_INPUT } from "./Float";
import { EditorController } from "./controller";
import { subscribeEditorTheme, wornEditorTheme } from "../monaco/theme";
import { followOpens } from "./opens";
import {
  bufferOf,
  currentWindowIfAny,
  failed,
  machinePath,
  isModified,
} from "../session/model";
import type { TreeTabs } from "../session/treeTabs";
import { isHtmlFile } from "../../model/fileOpeners";

import { FileAsks } from "./FileAsks";
import { EmptyWindows } from "./EmptyWindows";
import { UnreadWindows } from "./UnreadWindows";
import { FileTreeWindows } from "./fileTree/FileTree";
import { DiskDiffWindows } from "./diskDiff/DiskDiffWindows";
import { PAGE_INPUT } from "./extensionPage/List";
import { LINE_EDITOR } from "./lineEditor";
import { editorWindowDrop } from "./drops";
import { followOwnFind } from "./ownFind";
import { declarePageDrop } from "../../shell/pageDrops/registry";
import { PreviewWindowsModel } from "./markdownPreview/preview";
import { LspTraceWindows } from "./lspTrace/TraceView";
import {
  PreviewWindows,
  type PreviewWindowPorts,
} from "./markdownPreview/PreviewWindows";
import { FileTree, overTree } from "./fileTree/tree";
import { PickerLayer } from "./picker/Picker";
import { Pickers, type PickerPorts } from "./picker/pickers";
import { installProbe } from "./probe";
import { registerLineOpener } from "./lineLayer";
import { channelOfMessagePort } from "./hosts";
import {
  EXTENSION_HOST_PORT_MESSAGE,
  type ExtensionHostEndWire,
} from "../../ipc/extensionHost";
import "./editor.css";
import { failureWords } from "../../shell/failure";

/** What the document's CSP refused, as it was refused. */
const cspViolations: string[] = [];
/** Every error that reached the document (an engine command that threw, rethrown). */
const errors: string[] = [];
let watching = false;

/**
 * Once per document: what the probe reports. (Monaco's own cancellations
 * are dropped by the document's entry, before its root failure handler:
 * `ignoreMonacoCancellations`.)
 */
function watchDocument(): void {
  if (watching) return;
  watching = true;
  document.addEventListener("securitypolicyviolation", (event) => {
    cspViolations.push(`${event.violatedDirective} ${event.blockedURI}`);
  });
  window.addEventListener("error", (event) => {
    errors.push(String(event.error?.stack ?? event.message));
  });
}

export interface EditorMountOptions {
  /** Its instance: the extension hosts' ports are marked with it. */
  readonly instance: number;
  /**
   * Hear the Workspace's layout tree as the window reads it: now, then each
   * change. The result stops hearing.
   */
  readonly tree: (listener: (tree: TreeTabs) => void) => () => void;
  /**
   * The key of a window's page: what its status items (`Chrome`) and its
   * page notices (`declarePageNotices`) are registered under.
   */
  readonly statusKey: (window: number) => string;
  /** A server's extension's page as the card over its word (`Chrome`). */
  readonly pageCard?: StatusPageCard;
  /** Hear the slots of this Workspace's Editor windows (`watchSlots`). */
  readonly slots: (
    listener: (window: number, element: HTMLElement | undefined) => void,
  ) => () => void;
}

/**
 * Start a Workspace's Editor in `container`, on its half of the bridge.
 * Resolves once it is drawn, to what stops it when its region goes.
 */
export async function mountEditor(
  container: HTMLElement,
  bridge: EditorBridge,
  options: EditorMountOptions,
): Promise<() => void> {
  watchDocument();
  const page = document.createElement("div");
  page.className = "devhub-editor-page devhub-editor-root";
  const windowsLayer = document.createElement("div");
  windowsLayer.className = "devhub-editor-held";
  page.append(windowsLayer);
  container.append(page);
  // What the page draws over the places — the question, the float, the
  // pickers — floats out of the windows' frames: drawn in the window's
  // float layer, over the page's box (`shell/window/floats.ts`).
  const chromeSlot = floatSlot(page);
  const chromeLayer = document.createElement("div");
  chromeLayer.className = "devhub-editor-page devhub-editor-chrome";
  chromeSlot.element.append(chromeLayer);

  /** The first window's background as its editor was made, before any frame. */
  let firstBackground: string | undefined;

  let theme: EditorThemeWire | undefined;
  /** The controller, once made: a theme after the first is worn by it. */
  const started: { controller?: EditorController } = {};
  // The theme is the document's, worn once for every Monaco it draws (the
  // window's document: `ShellDocument`); the Editor follows it.
  const firstTheme = new Promise<EditorThemeWire>((resolve) => {
    let first = true;
    const heard = (): void => {
      const next = wornEditorTheme();
      if (next === undefined || next === theme) return;
      theme = next;
      if (first) {
        first = false;
        resolve(next);
      } else {
        started.controller?.windows.setTheme(next);
      }
    };
    subscribeEditorTheme(heard);
    heard();
  });

  /** While set, files are read once it settles (the probe's `holdReads`: a window whose file is still being read). */
  let readsHeld: Promise<void> | undefined;

  const [where, worn] = await Promise.all([
    bridge.getEditorStart(),
    firstTheme,
  ]);
  // Each window's keys are heard on its frame (`listenFrame`), as the
  // page's on the page: from the controller's first window on, once the
  // listener below is made.
  const listened = new Map<HTMLElement, { dispose(): void } | undefined>();
  const listening: {
    on?: (element: HTMLElement) => { dispose(): void };
  } = {};
  const listenOn = (element: HTMLElement) => {
    listened.set(element, listening.on?.(element));
    return {
      dispose: () => {
        listened.get(element)?.dispose();
        listened.delete(element);
      },
    };
  };
  // Settled at the page's first reading of the tree (`options.tree`).
  let readTree = (): void => undefined;
  const treeRead = new Promise<void>((resolve) => {
    readTree = resolve;
  });
  const controller = new EditorController(
    windowsLayer,
    chromeLayer,
    where,
    worn,
    {
      report: (notice) => {
        bridge.reportEditorNotice(notice);
      },
      resolve: (key) => {
        bridge.resolveEditorNotice(key);
      },
      declareNotices: (window, notices) => {
        declarePageNotices(options.statusKey(window), "editor:files", notices);
      },
      saveSession: (session) => {
        bridge.saveEditorSession(session);
      },
      readClipboard: () => bridge.readClipboard(),
      writeClipboard: (text) => bridge.writeClipboard(text),
      showMenu: (request) => bridge.showContextMenu(request),
      runShell: (id, requests) => bridge.runShell(id, requests),
      cancelShell: (id) => {
        bridge.cancelShell(id);
      },
      openLink: (url) => bridge.openEditorLink(url),
      runBoundCommand: (command, args) => bridge.runBoundCommand(command, args),
      askFolderTrust: (folder) => bridge.askFolderTrust(folder),
      addLanguageServer: (language) => bridge.addLanguageServer(language),
      commandLineEntries: () =>
        bridge.commandLineNow().then((now) => now.entries),
      runCommandLine: (line) => bridge.runCommandLine(line),
      setRunSetting: (key, value, language) =>
        bridge.setEditorSetting(key, value, language),
      persistSetting: (key, value, language) =>
        bridge.persistEditorSetting(key, value, language),
      listDirectory: (path) => bridge.listEditorDirectory(path),
      readFile: (file, decoding, large) =>
        readsHeld === undefined
          ? bridge.readEditorFile(file, decoding, large)
          : readsHeld.then(() => bridge.readEditorFile(file, decoding, large)),
      containerName: () => bridge.getEditorContainer(),
      ask: (request) => bridge.askEditor(request),
      writeFile: (request) => bridge.writeEditorFile(request),
      watchFiles: (files) => {
        bridge.watchEditorFiles(files);
      },
      followGit: (follow) => {
        bridge.followEditorGit(follow);
      },
      readGitBase: (path) => bridge.readEditorGitBase(path),
      tellModified: (names) => {
        bridge.tellEditorModified(names);
      },
      backup: (backup) => {
        bridge.backupEditorBuffer(backup);
      },
      discardBackup: (number) => {
        bridge.discardEditorBackup(number);
      },
      reconnectHosts: () => {
        bridge.reconnectExtensionHosts();
      },
      createPath: (path, directory) => bridge.createEditorPath(path, directory),
      renamePath: (from, to) => bridge.renameEditorPath(from, to),
      removePath: (path) => bridge.deleteEditorPath(path),
      runPane: (words, byKey) => bridge.runEditorPane(words, byKey),
      tellWindows: (windows) => {
        bridge.tellEditorWindows(windows);
      },
      listenFrame: (frame) => {
        const node = frame.querySelector(".monaco-editor");
        if (node !== null)
          firstBackground ??= getComputedStyle(node).backgroundColor;
        return listenOn(frame);
      },
    },
  );
  started.controller = controller;
  // A notice's button pressed: the page runs its closure (`notices.ts`).
  bridge.onEditorNoticeAction(({ handle, index }) => {
    controller.notices.act(handle, index);
  });
  // The extension hosts: the Editor's ends come as window messages from
  // the preload, the port transferred with each and marked with this
  // Editor's instance; then it asks for its Workspace's hosts, which ends
  // any it had and starts new ones.
  window.addEventListener("message", (event) => {
    const data = event.data as {
      readonly type?: unknown;
      readonly instance?: unknown;
      readonly end?: ExtensionHostEndWire;
    } | null;
    if (event.source !== window || data?.type !== EXTENSION_HOST_PORT_MESSAGE)
      return;
    if (data.instance !== options.instance) return;
    const port = event.ports[0];
    if (port === undefined || data.end === undefined) {
      throw new Error(
        "editor page: an extension host's end came without its port",
      );
    }
    controller.hosts.connect(data.end, channelOfMessagePort(port));
  });
  bridge.onExtensionHostState((state) => {
    controller.hosts.state(state);
  });
  bridge.startExtensionHosts();
  // The file tree: drawn in its window (`session/ownBuffers.ts`).
  const tree = new FileTree(
    where.root,
    {
      list: (path) => bridge.listEditorDirectory(path),
      op: (op) => bridge.editorTreeOp(op),
      reveal: (path) => bridge.revealEditorPath(path),
      writeClipboard: (text) => bridge.writeClipboard(text),
      runPane: (words) => bridge.runEditorPane(words, false),
      showMenu: (request) => bridge.showContextMenu(request),
      entries: () => bridge.editorFileTreeEntries(),
      runEntry: (repository, id, root, paths) =>
        bridge.runEditorFileTreeEntry(repository, id, root, paths),
      watch: (paths) => {
        bridge.watchEditorDirectories(paths);
      },
      ask: (request) => bridge.askEditor(request),
      remote: where.remote,
    },
    controller,
    // As the page this one replaces left it (its page discarded).
    where.fileTree,
  );
  bridge.onEditorDirectoryChanged((change) => {
    tree.listingChanged(change);
  });
  // The pickers: their keys are taken before the engine's.
  const pickerPorts: PickerPorts = {
    search: (request) => {
      bridge.searchEditorFiles(request);
    },
    cancelSearch: (id) => {
      bridge.cancelEditorSearch(id);
    },
    readFile: (path, atMost) =>
      bridge.readEditorFile(
        machineFile(path),
        controller.files.decoding(),
        false,
        atMost,
      ),
  };
  const pickers = new Pickers(controller, pickerPorts);
  bridge.onEditorSearch((event) => {
    pickers.searchEvent(event);
  });
  controller.keysElsewhere = () => pickers.open;
  controller.pickers = {
    symbols: (symbols) => {
      pickers.showSymbols(symbols);
    },
    open: (kind) => {
      if (kind === "resume") pickers.resume();
      else pickers.show(kind);
      return true;
    },
  };
  // Whoever has the keys draws the filled caret (`EditorWindows.syncActive`);
  // the tree's place and its search are counted on its window's status bar.
  controller.treeStatus = () => {
    const { cursor, rows } = tree.view();
    const search = tree.searchCount();
    return {
      place: { line: cursor + 1, rows: rows.length },
      ...(search === undefined ? {} : { search }),
    };
  };
  controller.treeCommand = (id) => tree.lineCommand(id);
  tree.subscribe(() => {
    controller.windows.syncActive();
    controller.statusChanged();
  });
  pickers.subscribe(() => {
    controller.windows.syncActive();
  });
  bridge.onEditorFileChanged((change) => {
    controller.files.fileChanged(change);
  });
  // What each window's tab wears of it: its buffer unsaved, its file's state.
  let markedPages = new Set<string>();
  const markPages = () => {
    const { windows } = controller.session;
    const now = new Set<string>();
    for (const [window, { buffer }] of windows) {
      const page = options.statusKey(window);
      now.add(page);
      const git = controller.git.stateOf(buffer);
      markPage(page, {
        modified: isModified(bufferOf(controller.session, buffer)),
        ...(git === undefined ? {} : { git }),
      });
    }
    for (const page of markedPages)
      if (!now.has(page)) markPage(page, undefined);
    markedPages = now;
  };
  const offMarks = controller.subscribe(markPages);
  bridge.onEditorGit((reading) => {
    controller.git.heard(reading);
  });
  // The files main opens here, held until now (`opens.ts`): once the
  // page has read the tree, which says the window each opens in.
  void treeRead.then(() =>
    followOpens(controller, {
      // Heard before the held ones are taken: none falls between.
      onOpen: async (listener) => {
        bridge.onEditorOpen(listener);
        const { opens, waited } = await bridge.takeEditorOpens();
        for (const open of opens) listener(open);
        return waited;
      },
      closed: (path) => {
        bridge.tellEditorClosed(path);
      },
    }),
  );
  // The Markdown preview (`toggle_markdown_preview`, the command line or a chord).
  const preview = new PreviewWindowsModel(controller);
  bridge.onEditorToggleMarkdownPreview(() => {
    preview.toggle();
  });
  const offFind = followOwnFind(controller, preview);
  // `open_in_builtin_browser` / `open_in_system_browser`: the current
  // window's file, when it is an HTML file on the Workspace's machine
  // (`model/fileOpeners.ts`); main refuses one on another machine.
  const NOT_HTML =
    "E: HTML ファイルではありません: ブラウザで開けるのは .html / .htm のファイルです";
  bridge.onEditorOpenInBrowser((where) => {
    const s = controller.session;
    const win = currentWindowIfAny(s);
    const path = win && machinePath(bufferOf(s, win.buffer));
    if (path === undefined || !isHtmlFile(path)) {
      controller.runStep(failed(s, NOT_HTML));
      return;
    }
    bridge
      .openEditorFileInBrowser(path, where)
      .catch(controller.floatPorts.reportFailure);
  });
  const previewPorts: PreviewWindowPorts = {
    // As a float's: the engine's clipboard follows, a failure is the root's.
    writeClipboard: controller.floatPorts.writeClipboard,
    openLink: (url) => bridge.openEditorLink(url),
    resolvePaths: (cwd, paths) => bridge.resolveEditorPaths(cwd, paths),
    readEmbedFile: (path) => bridge.readEditorEmbed(path),
    embedSignature: (path) => bridge.editorEmbedSignature(path),
    reportFailure: controller.floatPorts.reportFailure,
  };
  // The settings' global layers: as main has them, then each change.
  bridge.onEditorSettings((layers) => {
    controller.setSettingLayers(layers);
  });
  // An extension's info or log, from the command line.
  bridge.onEditorShowExtension((show) => {
    void controller.showExtension(show.extension, show.what);
  });
  // Quitting, or this page about to be discarded: what is not sent yet
  // goes now (the page gets no pagehide), and where each window is.
  bridge.onEditorFlush(() => {
    controller.persistence.flushSave();
    bridge.editorFlushed(
      controller.views.all(controller.windows.mounted),
      controller.settingLocals(),
      tree.kept(),
    );
  });
  // The tree: its tabs and the place with the keyboard (`places.set`), and
  // where this Workspace's windows are drawn (`setSlot`) — while this page
  // is the Workspace's (`stop`).
  const offTree = options.tree((now) => {
    controller.places.set(now);
    readTree();
  });
  // What is dropped on a window drawn at its place (`drops.ts`): each is a
  // page, its handling declared under its page's key while it is drawn.
  const dropped = new Set<number>();
  const offSlots = options.slots((window, element) => {
    controller.setSlot(window, element);
    const key = options.statusKey(window);
    if (element === undefined) {
      dropped.delete(window);
      declarePageDrop(key, undefined);
    } else {
      dropped.add(window);
      declarePageDrop(
        key,
        editorWindowDrop(
          controller,
          tree,
          window,
          () =>
            controller.windows.mounted.get(window)?.buffer ===
            ownBuffer(controller.session, "files"),
          where.remote,
        ),
      );
    }
    // The keyboard placed on its place before its frame was there
    // (`window/keyboard.ts`): it lands now, where the Editor may put it
    // (`EditorController.focus`).
    const m = controller.windows.mounted.get(window);
    if (
      element !== undefined &&
      m !== undefined &&
      controller.session.current === window
    )
      controller.focus();
  });
  // The tree's asks: a window for a place it makes, windows it ended.
  const answerAsk = async (ask: EditorPaneAskWire) => {
    try {
      if (ask.kind === "open") {
        const window = controller.openWindowFor({
          ...(ask.buffer === undefined ? {} : { buffer: ask.buffer }),
          ...(ask.from === undefined ? {} : { from: Number(ask.from) }),
          ...(ask.file === undefined ? {} : { file: ask.file }),
        });
        controller.places.report();
        bridge.answerEditorPane(ask.id, { window: String(window) });
      } else if (ask.kind === "save") {
        const left = await controller.saveFor(ask.windows?.map(Number));
        controller.places.report();
        bridge.answerEditorPane(
          ask.id,
          left === undefined
            ? { done: true }
            : {
                error: `「${left}」を保存できなかったため、閉じていません。理由はエディタに出ています。`,
              },
        );
      } else {
        controller.closeWindowsFor(ask.windows.map(Number), ask.force);
        controller.places.report();
        bridge.answerEditorPane(ask.id, { done: true });
      }
    } catch (error) {
      bridge.answerEditorPane(ask.id, {
        error: failureWords(error),
      });
    }
  };
  // Heard before the held ones are taken, as the opens are.
  bridge.onEditorPaneAsk((ask) => {
    void answerAsk(ask);
  });
  void bridge.takeEditorPaneAsks().then((held) => {
    for (const ask of held) void answerAsk(ask);
  });
  controller.places.report();

  // A drop types through the current window's view, as an IME commit does.
  const insert: InsertPrimitives = {
    type: (text) => {
      controller.texts.changing(() => {
        controller.current().view.insert.type(text);
      });
    },
    newline: () => {
      controller.current().view.insert.newline();
    },
    deleteLeft: () => {
      controller.current().view.insert.deleteLeft();
    },
    deleteRight: () => {
      controller.current().view.insert.deleteRight();
    },
    tab: () => {
      controller.current().view.insert.tab();
    },
    outdent: () => {
      controller.current().view.insert.outdent();
    },
    cursors: () => controller.current().view.insert.cursors(),
  };
  // The keys: the tree's while its window has the focus (made from the
  // new-page picker, `<D-q>h` goes to it like any pane).
  const editorIdle = () => controller.windows.current?.engine.idle === true;
  // The file tree's window: every key the tree's but the window's own
  // (the command line).
  const toTree = (key: string) => tree.focused && editorIdle() && key !== ":";
  const toEngine = (key: string) => {
    controller.target.handleKey(key);
    preview.search();
  };
  const target: InputTarget = {
    get mode() {
      return controller.target.mode;
    },
    get awaitsChar() {
      return pickers.open || tree.focused
        ? false
        : controller.target.awaitsChar;
    },
    handleKey: (key) => {
      // A question (`:s///c`) or a shell command waits: the key is its,
      // wherever the focus is.
      if (controller.waitsForKey()) {
        controller.target.handleKey(key);
        return;
      }
      // A picker's query has the keys; one that strays here goes back to it.
      if (pickers.open) {
        pickers.strayKey();
        return;
      }
      if (toTree(key)) {
        tree.handleKey(key);
        return;
      }
      // The Markdown preview's window: its scroll keys, the rest the engine's.
      if (preview.current && editorIdle()) {
        for (const one of preview.key(key)) toEngine(one);
        return;
      }
      // Compared with the disk, the window's keys are the view's.
      if (editorIdle() && controller.diskDiff.key(key)) return;
      if (pickers.resultKey(key)) return;
      toEngine(key);
    },
    handleCommit: (text) => {
      if (!tree.focused && !pickers.open && !controller.diskDiff.shown)
        controller.target.handleCommit(text);
    },
  };
  // What is heard on the page and on each window's frame: the keys, the
  // pastes and drops, the compositions, the clipboard read again.
  listening.on = (root: HTMLElement) => {
    const input = listenInput({
      // A key with the focus on the element itself (the keyboard placed on
      // it before anything in it had the focus) is the Editor's too.
      root,
      target,
      insert,
      // `[terminal] mac_option_is_meta` is the terminal's; the Editor's
      // Option types its character (an option of its own is later's).
      optionIsMeta: () => false,
      // A picker's, the find bar's and a float's fields take their own keys, pastes and
      // drops. (The command line is not in the page: `lineLayer.ts`.)
      // A drop on the file tree is the tree's (`fileTree/tree.ts`).
      passThrough: (event) =>
        (event.type === "drop" && overTree(event.target)) ||
        (event.target instanceof HTMLElement &&
          (event.target.closest(".picker, .find-bar") !== null ||
            event.target.closest(`.${LINE_EDITOR}`) !== null ||
            event.target.classList.contains(FLOAT_INPUT) ||
            event.target.classList.contains(PAGE_INPUT))),
      onPasteText: (text) => {
        controller.clipboard.pasted(text);
      },
      clipboardText: () => controller.clipboard.read(),
    });
    const composing = () => {
      controller.texts.composing = true;
    };
    // After the input's own listener: the commit is heard first.
    const composed = () => {
      controller.texts.composing = false;
    };
    // The clipboard copy the engine reads synchronously is read again
    // whenever the Editor gets the focus (another app may have copied).
    const focusIn = (event: FocusEvent) => {
      if (
        !(
          event.relatedTarget instanceof Node &&
          controller.owns(event.relatedTarget)
        )
      )
        void controller.clipboard.refresh();
    };
    // The middle button pastes nothing anywhere in the Editor: Chromium on
    // Linux pastes the X primary selection on its release into the focused
    // input, which is the editor's even when the press was on the chrome,
    // and would reach the engine as a GUI paste (`<D-v>`). A Mac has no
    // such paste.
    const middle = (event: MouseEvent) => {
      if (event.button === 1) event.preventDefault();
    };
    root.addEventListener("compositionstart", composing);
    root.addEventListener("compositionend", composed);
    root.addEventListener("focusin", focusIn);
    root.addEventListener("mouseup", middle, true);
    return {
      dispose: () => {
        input.dispose();
        root.removeEventListener("compositionstart", composing);
        root.removeEventListener("compositionend", composed);
        root.removeEventListener("focusin", focusIn);
        root.removeEventListener("mouseup", middle, true);
      },
    };
  };
  const listenAll = (on: boolean) => {
    for (const [element, input] of [...listened]) {
      input?.dispose();
      listened.set(element, on ? listening.on?.(element) : undefined);
    }
  };
  listenAll(true);
  listenOn(page);
  // The window regaining the focus while it is in the Editor: the clipboard
  // read again.
  window.addEventListener("focus", () => {
    const active = document.activeElement;
    if (active !== null && controller.owns(active))
      void controller.clipboard.refresh();
  });
  // A change made just before the document goes is kept all the same.
  window.addEventListener("pagehide", () => {
    controller.persistence.flushSave();
  });

  createRoot(chromeLayer).render(
    <StrictMode>
      <UnreadWindows controller={controller} />
      <EmptyWindows controller={controller} />
      <FileAsks controller={controller} />
      <FileTreeWindows controller={controller} tree={tree} />
      <DiskDiffWindows controller={controller} />
      <PreviewWindows
        controller={controller}
        preview={preview}
        ports={previewPorts}
      />
      <LspTraceWindows
        controller={controller}
        store={controller.lspTrace}
        ports={{
          writeClipboard: controller.floatPorts.writeClipboard,
          reportFailure: controller.floatPorts.reportFailure,
        }}
      />
      <Chrome
        controller={controller}
        statusKey={options.statusKey}
        pageCard={options.pageCard}
      />
      <PickerLayer
        pickers={pickers}
        controller={controller}
        ports={pickerPorts}
      />
    </StrictMode>,
  );
  // `<D-q>:` with the keys in this Editor (its page, a window's frame at
  // its place, or the place's region) opens the line here, as `:` does.
  registerLineOpener(
    (at) => controller.owns(at) || controller.drawnIn(at),
    () => {
      controller.line.openCommandLine();
    },
  );

  installProbe({
    controller,
    tree,
    pickers,
    page,
    floats: chromeLayer,
    errors,
    cspViolations,
    firstBackground: () => firstBackground,
    background: () => theme?.theme.monaco.colors["editor.background"],
    listen: (on) => {
      listenAll(on);
    },
    holdReads: () => {
      let release = (): void => undefined;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      readsHeld = held;
      return () => {
        if (readsHeld === held) readsHeld = undefined;
        release();
      };
    },
  });

  // Its region gone (the Workspace's pages discarded, or the page made
  // again): it no longer hears the tree or the slots — the Workspace's
  // next Editor does — and its windows leave the places they were drawn.
  return () => {
    offTree();
    offSlots();
    offMarks();
    offFind();
    for (const page of markedPages) markPage(page, undefined);
    for (const window of dropped)
      declarePageDrop(options.statusKey(window), undefined);
    for (const m of controller.windows.mounted.values()) m.host.remove();
    controller.files.endFileNotices();
    chromeSlot.dispose();
  };
}
