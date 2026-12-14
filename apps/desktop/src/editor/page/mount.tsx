/**
 * A Workspace's Editor (`docs/editor.md` "The page"), mounted in its region
 * of the window's document: one per Workspace whose エディタ tab has been
 * shown, laid under the right area's strip (or over the Orchestrator's
 * board on its Editor tab).
 *
 * It asks main where it starts (the Workspace's folder and its kept
 * session) and waits for the theme the document wears, defined before any
 * editor exists, so no frame is drawn in Monaco's default theme. Then the
 * controller (`controller.ts`) makes the windows, the region's listeners
 * (`monaco/input.ts`) give every key to the current window's engine, and
 * React draws the chrome (`Chrome.tsx`).
 *
 * Everything it hears, it hears on its own element: the document holds
 * every region, and a key, a paste or a composition in another region is
 * not the Editor's.
 */

import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import type { EditorBridge, EditorThemeWire } from "../../ipc/contract";
import type { InsertPrimitives } from "../core/view";
import { listenInput, type InputTarget } from "../monaco/input";
import { Chrome } from "./Chrome";
import { FLOAT_INPUT } from "./Float";
import { EditorController } from "./controller";
import { subscribeEditorTheme, wornEditorTheme } from "../monaco/theme";
import { followOpens } from "./opens";
import { openPage } from "../session/open";
import { windowsOf } from "../session/layout";
import {
  bufferOf,
  currentTabPage,
  currentWindow,
  failed,
  machinePath,
} from "../session/model";
import { isHtmlFile } from "../../model/fileOpeners";

import { FileTreePane, TREE_FILTER_INPUT } from "./fileTree/FileTree";
import { PAGE_INPUT } from "./extensionPage/List";
import { PageWindows } from "./extensionPage/PageWindows";
import { listenDrops } from "./drops";
import { MarkdownPreview } from "./markdownPreview/preview";
import { LspTraceWindows } from "./lspTrace/TraceView";
import {
  PreviewWindows,
  type PreviewPorts,
} from "./markdownPreview/PreviewWindows";
import { FileTree } from "./fileTree/tree";
import { PickerLayer } from "./picker/Picker";
import { Pickers, type PickerPorts } from "./picker/pickers";
import { installProbe } from "./probe";
import { registerLineOpener } from "./lineLayer";
import { channelOfMessagePort } from "./hosts";
import {
  EXTENSION_HOST_PORT_MESSAGE,
  type ExtensionHostEndWire,
} from "../../ipc/extensionHost";
// The codicon font the severity and status icons draw with (`macos.css`).
import "monaco-editor/features/codicon/register";
import "./editor.css";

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
   * Whether the Editor may take the keyboard as it starts: only when it is
   * where the window's keyboard is (`window/keyboard.ts`, `mayTakeFocus`).
   */
  readonly mayFocus: (element: HTMLElement) => boolean;
}

/**
 * Start a Workspace's Editor in `container`, on its half of the bridge.
 * Resolves once it is drawn.
 */
export async function mountEditor(
  container: HTMLElement,
  bridge: EditorBridge,
  options: EditorMountOptions,
): Promise<void> {
  watchDocument();
  const page = document.createElement("div");
  page.className = "devhub-editor-page devhub-editor-root";
  const windowsLayer = document.createElement("div");
  const chromeLayer = document.createElement("div");
  page.append(windowsLayer, chromeLayer);
  container.append(page);

  /** The editor's background when its node first appeared, before any frame. */
  let firstBackground: string | undefined;
  const watchFirst = new MutationObserver(() => {
    const node = page.querySelector(".monaco-editor");
    if (!node || firstBackground !== undefined) return;
    firstBackground = getComputedStyle(node).backgroundColor;
    watchFirst.disconnect();
  });
  watchFirst.observe(page, { childList: true, subtree: true });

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
        started.controller?.setTheme(next);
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
  const controller = new EditorController(windowsLayer, where, worn, {
    report: (notice) => {
      bridge.reportEditorNotice(notice);
    },
    resolve: (key) => {
      bridge.resolveEditorNotice(key);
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
    openContainerTerminal: () => bridge.openContainerTerminal(),
    openLink: (url) => bridge.openEditorLink(url),
    runBoundCommand: (command, args) => bridge.runBoundCommand(command, args),
    commandLineEntries: () =>
      bridge.commandLineNow().then((now) => now.entries),
    runCommandLine: (line) => bridge.runCommandLine(line),
    setRunSetting: (key, value, language) => {
      bridge.setEditorSetting(key, value, language);
    },
    persistSetting: (key, value, language) =>
      bridge.persistEditorSetting(key, value, language),
    listDirectory: (path) => bridge.listEditorDirectory(path),
    readFile: (file, large) =>
      readsHeld === undefined
        ? bridge.readEditorFile(file, large)
        : readsHeld.then(() => bridge.readEditorFile(file, large)),
    containerName: () => bridge.getEditorContainer(),
    ask: (request) => bridge.askEditor(request),
    writeFile: (request) => bridge.writeEditorFile(request),
    watchFiles: (files) => {
      bridge.watchEditorFiles(files);
    },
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
  });
  started.controller = controller;
  // A notice's button pressed: the page runs its closure (`notices.ts`).
  bridge.onEditorNoticeAction(({ handle, index }) => {
    controller.notices.act(handle, index);
  });
  // Web frames of the Editor's extension pages: main asks for their files.
  controller.pages.surface.useFrames(bridge.frames);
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
  // The file tree (FT1): a left pane; the windows are laid right of it.
  const tree = new FileTree(
    where.root,
    where.tree,
    {
      list: (path) => bridge.listEditorDirectory(path),
      create: (path, directory) => bridge.createEditorPath(path, directory),
      rename: (from, to) => bridge.renameEditorPath(from, to),
      remove: (path) => bridge.deleteEditorPath(path),
      watch: (paths) => {
        bridge.watchEditorDirectories(paths);
      },
      ask: (request) => bridge.askEditor(request),
      save: (place) => {
        bridge.saveEditorTree(place);
      },
    },
    controller,
  );
  controller.leftOfWindows = tree;
  bridge.onEditorDirectoryChanged((change) => {
    tree.listingChanged(change);
  });
  // The pickers (P1): their keys are taken before the engine's.
  const pickerPorts: PickerPorts = {
    search: (request) => {
      bridge.searchEditorFiles(request);
    },
    cancelSearch: (id) => {
      bridge.cancelEditorSearch(id);
    },
    readFile: (path, atMost) =>
      bridge.readEditorFile({ on: "machine", path }, false, atMost),
  };
  const pickers = new Pickers(controller, pickerPorts);
  bridge.onEditorSearch((event) => {
    pickers.searchEvent(event);
  });
  controller.keysElsewhere = () => tree.focused || pickers.open;
  controller.symbolPicker = {
    open: (symbols) => {
      pickers.showSymbols(symbols);
    },
  };
  // Whoever has the keys draws the filled caret (`controller.syncActive`).
  tree.subscribe(() => {
    controller.syncActive();
  });
  pickers.subscribe(() => {
    controller.syncActive();
  });
  bridge.onEditorFileChanged((change) => {
    controller.fileChanged(change);
  });
  // Files dropped from the OS onto a window or the tab strip (`drops.ts`).
  listenDrops(page, controller, {
    pathForFile: (file) => bridge.pathForFile(file),
    remote: where.remote,
  });
  // The files main opens here, held until now (`opens.ts`).
  void followOpens(controller, {
    onOpen: (listener) => bridge.onEditorOpen(listener),
    closed: (path) => {
      bridge.tellEditorClosed(path);
    },
  });
  // `show_page` of an Editor extension's page.
  bridge.onEditorShowPage((show) => {
    controller.apply(
      openPage(controller.session, {
        extension: show.extension,
        title: show.title,
      }),
    );
  });
  // The Markdown preview (`toggle_markdown_preview`, the command line or a chord).
  const preview = new MarkdownPreview(controller);
  bridge.onEditorToggleMarkdownPreview(() => {
    preview.toggle();
  });
  // `open_in_builtin_browser` / `open_in_system_browser`: the current
  // window's file, when it is an HTML file on the Workspace's machine
  // (`model/fileOpeners.ts`); main refuses one on another machine.
  const NOT_HTML =
    "E: HTML ファイルではありません: ブラウザで開けるのは .html / .htm のファイルです";
  bridge.onEditorOpenInBrowser((where) => {
    const s = controller.session;
    const path = machinePath(bufferOf(s, currentWindow(s).buffer));
    if (path === undefined || !isHtmlFile(path)) {
      controller.runStep(failed(s, NOT_HTML));
      return;
    }
    bridge
      .openEditorFileInBrowser(path, where)
      .catch(controller.floatPorts.reportFailure);
  });
  const previewPorts: PreviewPorts = {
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
    controller.flushSave();
    bridge.editorFlushed(controller.viewStates(), controller.settingLocals());
  });
  let laid = "";
  const measure = () => {
    const width = page.clientWidth;
    const height = page.clientHeight;
    const windows = windowsOf(currentTabPage(controller.session).layout).length;
    const left = tree.paneWidth(width, windows);
    const key = `${String(width)}x${String(height)}+${String(left)}/${String(windows)}`;
    if (key === laid) return;
    laid = key;
    tree.setPageWidth(width, windows);
    controller.resize({ x: left, y: 0, width: width - left, height });
  };
  new ResizeObserver(measure).observe(page);
  tree.subscribe(measure);
  controller.subscribe(measure);
  measure();

  // A drop types through the current window's view, as an IME commit does.
  const insert: InsertPrimitives = {
    type: (text) => {
      controller.outside(() => {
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
  // The keys: the tree's while it has the focus. From the editor, `<C-b>`
  // in normal mode (nothing pending, no command line) gives them
  // to the tree; `CTRL-W h` at the windows' left edge does through the
  // controller (`leftOfWindows`).
  const editorIdle = () => {
    const engine = controller.current().engine;
    return (
      engine.mode === "normal" &&
      !engine.pending &&
      engine.question === undefined &&
      engine.awaitedLine === undefined
    );
  };
  const target: InputTarget = {
    get mode() {
      return tree.focused ? "normal" : controller.target.mode;
    },
    get awaitsChar() {
      return tree.focused || pickers.open
        ? false
        : controller.target.awaitsChar;
    },
    handleKey: (key) => {
      // A question (`:s///c`) or a shell command waits: the key is its,
      // wherever the focus is (the tree's, `<C-b>`).
      if (controller.waitsForKey()) {
        controller.target.handleKey(key);
        return;
      }
      // A picker's query has the keys; one that strays here goes back to it.
      if (pickers.open) {
        pickers.strayKey();
        return;
      }
      if (tree.focused) {
        tree.handleKey(key);
        return;
      }
      if (key === "<C-b>" && editorIdle()) {
        tree.fromEditor();
        return;
      }
      // An extension's page in the current window: its keys, before
      // the engine's, as the tree's are; `CTRL-W` and `:` come back
      // for the engine, and the key after `CTRL-W` is the engine's (it is
      // pending then).
      const extensionPage = controller.currentPage();
      if (extensionPage !== undefined && editorIdle()) {
        for (const back of extensionPage.key(key).engine) {
          controller.target.handleKey(back);
        }
        return;
      }
      // The Markdown preview's window: its scroll keys, the rest the engine's.
      if (preview.current && editorIdle() && preview.key(key)) return;
      if (pickers.fromEditor(key) || pickers.resultKey(key)) return;
      controller.target.handleKey(key);
    },
    handleCommit: (text) => {
      if (!tree.focused && !pickers.open) controller.target.handleCommit(text);
    },
  };
  const listen = () =>
    listenInput({
      // The region's element: a key with the focus on the region itself
      // (the keyboard placed on it before anything in it had the focus)
      // is the Editor's too.
      root: container,
      target,
      insert,
      // `[terminal] mac_option_is_meta` is the terminal's; the Editor's
      // Option types its character (an option of its own is later's).
      optionIsMeta: () => false,
      // A picker's and a float's fields take their own keys, pastes and
      // drops. (The command line is not in the page: `lineLayer.ts`.)
      passThrough: (event) =>
        event.target instanceof HTMLElement &&
        (event.target.closest(".picker") !== null ||
          event.target.classList.contains(FLOAT_INPUT) ||
          event.target.classList.contains(TREE_FILTER_INPUT) ||
          event.target.classList.contains(PAGE_INPUT)),
      onPasteText: (text) => {
        controller.pasted(text);
      },
      clipboardText: () => controller.clipboard(),
    });
  let input = listen();
  page.addEventListener("compositionstart", () => {
    controller.composing = true;
  });
  // After the input's own listener: the commit is heard first.
  page.addEventListener("compositionend", () => {
    controller.composing = false;
  });
  // The clipboard copy the engine reads synchronously is read again
  // whenever the Editor gets the focus (another app may have copied), and
  // whenever the window does while the focus is in it.
  page.addEventListener("focusin", (event) => {
    if (
      !(
        event.relatedTarget instanceof Node &&
        page.contains(event.relatedTarget)
      )
    )
      controller.refreshClipboard();
  });
  window.addEventListener("focus", () => {
    if (page.contains(document.activeElement)) controller.refreshClipboard();
  });
  // The middle button pastes nothing anywhere in the Editor: Chromium on
  // Linux pastes the X primary selection on its release into the focused
  // input, which is the editor's even when the press was on the chrome
  // (a tab closed by the middle button), and would reach the engine as a
  // GUI paste (`<D-v>`). A Mac has no such paste.
  page.addEventListener(
    "mouseup",
    (event) => {
      if (event.button === 1) event.preventDefault();
    },
    true,
  );
  // A change made just before the document goes is kept all the same.
  window.addEventListener("pagehide", () => {
    controller.flushSave();
  });

  createRoot(chromeLayer).render(
    <StrictMode>
      <FileTreePane tree={tree} />
      <PageWindows controller={controller} tree={tree} />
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
      <Chrome controller={controller} />
      <PickerLayer
        pickers={pickers}
        controller={controller}
        ports={pickerPorts}
      />
    </StrictMode>,
  );
  // The page is its region's home (`window/keyboard.ts`): the keyboard
  // placed on it goes on to the editor window that has it.
  page.tabIndex = -1;
  page.dataset["focusHome"] = "";
  page.addEventListener("focus", () => {
    controller.focus();
  });
  if (options.mayFocus(page)) controller.focus();
  // `<D-q>:` with the keys in this Editor opens the line here, as `:` does.
  registerLineOpener(page, () => {
    controller.openCommandLine();
  });

  installProbe({
    controller,
    tree,
    pickers,
    page,
    errors,
    cspViolations,
    firstBackground: () => firstBackground,
    background: () => theme?.theme.monaco.colors["editor.background"],
    listen: (on) => {
      input.dispose();
      input = on ? listen() : { dispose: () => undefined };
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
}
