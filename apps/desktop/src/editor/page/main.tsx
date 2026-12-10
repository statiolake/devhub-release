/**
 * The Editor page's entry point (`editor.html#<workspace id>`,
 * `docs/editor.md` "The page"): one per Workspace whose エディタ tab has been
 * shown, laid by main under the right area's strip.
 *
 * It asks main where it starts (the Workspace's folder and its kept
 * session) and waits for the theme, which it defines before any editor
 * exists, so no frame is drawn in Monaco's default theme. Then the
 * controller (`controller.ts`) makes the windows, the page's listeners
 * (`monaco/input.ts`) give every key to the current window's engine, and
 * React draws the chrome (`Chrome.tsx`).
 *
 * A failure that began here (an engine command that threw, which the
 * keydown listener lets go on up as a window error) goes to main like every
 * page's (`raiseFailure`), and is kept for the Electron test's probe.
 */

import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import type { EditorThemeWire } from "../../ipc/contract";
import {
  installRootFailureHandler,
  subscribeToUnhandled,
} from "../../shell/failure";
import type { InsertPrimitives } from "../core/view";
import { listenInput, type InputTarget } from "../monaco/input";
import { Chrome, COMMAND_LINE_INPUT } from "./Chrome";
import { FLOAT_INPUT } from "./Float";
import { devhub } from "./client";
import { EditorController } from "./controller";
import { wearEditorTheme } from "../monaco/theme";
import { ignoreMonacoCancellations } from "../monaco/load";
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
import { MarkdownPreview } from "./markdownPreview/preview";
import {
  PreviewWindows,
  type PreviewPorts,
} from "./markdownPreview/PreviewWindows";
import { FileTree } from "./fileTree/tree";
import { PickerLayer } from "./picker/Picker";
import { Pickers, type PickerPorts } from "./picker/pickers";
import { installProbe } from "./probe";
import { channelOfMessagePort } from "./hosts";
import {
  EXTENSION_HOST_PORT_MESSAGE,
  type ExtensionHostEndWire,
} from "../../ipc/extensionHost";
import "../../shell/styles/tokens.css";
import "./editor.css";

/** What the page's CSP refused, as it was refused. */
const cspViolations: string[] = [];
document.addEventListener("securitypolicyviolation", (event) => {
  cspViolations.push(`${event.violatedDirective} ${event.blockedURI}`);
});

/** Every error that reached the page (an engine command that threw, rethrown). */
const errors: string[] = [];
window.addEventListener("error", (event) => {
  errors.push(String(event.error?.stack ?? event.message));
});

// Monaco's own cancellations it leaves unhandled are not failures
// (`isMonacoCancellation`); dropped before the root handler hears them.
ignoreMonacoCancellations(window);
installRootFailureHandler();
const bridge = devhub();
subscribeToUnhandled((error) => {
  if (error.reported !== true) bridge.raiseFailure(error);
});

const container = document.getElementById("root");
if (!container) throw new Error("the editor page has no #root element");
const page = document.createElement("div");
page.className = "devhub-editor-page";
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
let started: EditorController | undefined;
function wear(next: EditorThemeWire): void {
  theme = next;
  wearEditorTheme(next, document);
}

const firstTheme = new Promise<EditorThemeWire>((resolve) => {
  let first = true;
  bridge.onEditorTheme((next) => {
    wear(next);
    if (first) {
      first = false;
      resolve(next);
    } else {
      started?.setTheme(next);
    }
  });
});

async function start(): Promise<void> {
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
    listDirectory: (path) => bridge.listEditorDirectory(path),
    readFile: (file, large) => bridge.readEditorFile(file, large),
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
  started = controller;
  // A notice's button pressed: the page runs its closure (`notices.ts`).
  bridge.onEditorNoticeAction(({ handle, index }) => {
    controller.notices.act(handle, index);
  });
  // Web frames of the Editor's extension pages: main asks for their files.
  controller.pages.surface.useFrames(bridge.frames);
  // The extension hosts: the page's ends come as window messages from
  // its preload, the port transferred with each; then the page asks for
  // its Workspace's hosts, which ends any it had and starts new ones.
  window.addEventListener("message", (event) => {
    const data = event.data as {
      readonly type?: unknown;
      readonly end?: ExtensionHostEndWire;
    } | null;
    if (event.source !== window || data?.type !== EXTENSION_HOST_PORT_MESSAGE)
      return;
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
  // The Markdown preview (`toggle_markdown_preview`, the palette or a chord).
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
  // An extension's info or log, from the palette.
  bridge.onEditorShowExtension((show) => {
    void controller.showExtension(show.extension, show.what);
  });
  // Quitting, or this page about to be discarded: what is not sent yet
  // goes now (the page gets no pagehide), and where each window is.
  bridge.onEditorFlush(() => {
    controller.flushSave();
    bridge.editorFlushed(controller.viewStates());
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
  // in normal mode (nothing pending, no command line or pager) gives them
  // to the tree; `CTRL-W h` at the windows' left edge does through the
  // controller (`leftOfWindows`).
  const editorIdle = () => {
    const engine = controller.current().engine;
    return (
      engine.mode === "normal" &&
      !engine.pending &&
      engine.question === undefined &&
      engine.awaitedLine === undefined &&
      controller.chrome().pager === undefined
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
        pickers.strayKey(key);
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
      window,
      target,
      insert,
      // `[terminal] mac_option_is_meta` is the terminal's; the Editor's
      // Option types its character (an option of its own is later's).
      optionIsMeta: () => false,
      // The command line's input takes its own keys, pastes and drops.
      passThrough: (event) =>
        event.target instanceof HTMLElement &&
        (event.target.classList.contains(COMMAND_LINE_INPUT) ||
          event.target.classList.contains(FLOAT_INPUT) ||
          event.target.classList.contains(TREE_FILTER_INPUT) ||
          event.target.classList.contains(PAGE_INPUT)),
      onPasteText: (text) => {
        controller.pasted(text);
      },
      clipboardText: () => controller.clipboard(),
    });
  let input = listen();
  window.addEventListener("compositionstart", () => {
    controller.composing = true;
  });
  // After the input's own listener: the commit is heard first.
  window.addEventListener("compositionend", () => {
    controller.composing = false;
  });
  // The clipboard copy the engine reads synchronously is read again
  // whenever the page gets the focus: another app may have copied.
  window.addEventListener("focus", () => {
    controller.refreshClipboard();
  });
  // The middle button pastes nothing anywhere on the page: Chromium on
  // Linux pastes the X primary selection on its release into the focused
  // input, which is the editor's even when the press was on the chrome
  // (a tab closed by the middle button), and would reach the engine as a
  // GUI paste (`<D-v>`). A Mac has no such paste.
  window.addEventListener(
    "mouseup",
    (event) => {
      if (event.button === 1) event.preventDefault();
    },
    true,
  );
  // A change made just before the page goes is kept all the same.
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
      <Chrome controller={controller} />
      <PickerLayer
        pickers={pickers}
        controller={controller}
        ports={pickerPorts}
      />
    </StrictMode>,
  );
  controller.focus();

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
  });
}

void start();
