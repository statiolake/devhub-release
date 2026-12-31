/**
 * A Workspace's Editor (`docs/editor.md` "The page"), mounted in its region of
 * the window's document. Its windows are the layout tree's places: each is
 * drawn in its place's slot (`window/slots.ts`), and the region itself is laid
 * over the tree's area, drawing only what floats.
 *
 * It waits for the theme the document wears, defined before any editor exists,
 * so no frame is drawn in Monaco's default theme.
 *
 * Everything it hears, it hears on its own elements: the document holds every
 * region, and a key, a paste or a composition in another region is not the
 * Editor's.
 */

import { uncoded } from "../../model/vimErrors";
import type { PageId } from "../../model/ids";
import { ownBuffer } from "../session/ownBuffers";
import type { WorkspaceId } from "../../model/ids";
import { machineFile } from "../../model/workspaceFile";
import { markPage } from "../../shell/pageMarks";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import type { EditorBridge } from "../../ipc/contract";
import type { EditorPaneAskWire, EditorThemeWire } from "../../ipc/editor";
import type { InsertPrimitives } from "../core/view";
import { listenInput, type InputTarget } from "../monaco/input";
import { Chrome, type DrawStatusPage } from "./Chrome";
import { floatSlot } from "../../shell/window/floats";
import { declarePageNotices } from "../../shell/pageNotices/registry";
import { copiesWords } from "../../shell/selection";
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
import { isHtmlFile, ONLY_HTML } from "../../model/fileOpeners";

import { FileAsks } from "./FileAsks";
import { EmptyWindows } from "./EmptyWindows";
import { UnreadWindows } from "./UnreadWindows";
import { FileTreeWindows } from "./fileTree/FileTree";
import { DiskDiffWindows } from "./diskDiff/DiskDiffWindows";
import { keysAreItsOwn } from "./extensionPage/List";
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
import { onExtensionHostEnd } from "./hosts";
import "./editor.css";
import { failureWords } from "../../shell/failure";

const cspViolations: string[] = [];
/** An engine command that threw is rethrown to reach it. */
const errors: string[] = [];
let watching = false;

/**
 * What the probe reports, heard once per document. (Monaco's own cancellations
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
  /** The extension hosts' ports are marked with it. */
  readonly instance: number;
  /**
   * The Workspace's layout tree as the window reads it: told now, then at each
   * change. The result stops hearing.
   */
  readonly tree: (listener: (tree: TreeTabs) => void) => () => void;
  /**
   * The key a window's page has: its status items (`Chrome`) and its page
   * notices (`declarePageNotices`) are registered under it.
   */
  readonly statusKey: (windowId: PageId) => string;
  readonly workspaceId: WorkspaceId;
  readonly pageCard?: DrawStatusPage;
  /** The slots of this Workspace's Editor windows (`watchSlots`). */
  readonly slots: (
    listener: (windowId: PageId, element: HTMLElement | undefined) => void,
  ) => () => void;
}

/** Resolves once the Editor is drawn, to what stops it when its region goes. */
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
  // What the page draws over the places is drawn in the window's float layer,
  // over the page's box (`page.css`).
  const chromeSlot = floatSlot(page);
  const chromeLayer = document.createElement("div");
  chromeLayer.className = "devhub-editor-page devhub-editor-chrome";
  chromeSlot.element.append(chromeLayer);

  /** As its editor was made, before any frame. */
  let firstBackground: string | undefined;

  let theme: EditorThemeWire | undefined;
  /**
   * Undefined until the controller is made: a theme after the first is worn by
   * it.
   */
  const started: { controller?: EditorController } = {};
  // The theme is the document's, worn once for every Monaco it draws
  // (`ShellDocument`).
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

  /** While set, files are read once it settles (the probe's `holdReads`). */
  let readsHeld: Promise<void> | undefined;

  const [where, worn] = await Promise.all([
    bridge.getEditorStart(),
    firstTheme,
  ]);
  // A window's keys are heard on its frame from the controller's first window
  // on, once the listener below is made.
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
      declareNotices: (windowId, notices) => {
        declarePageNotices(
          options.statusKey(windowId),
          "editor:files",
          notices,
        );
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
      setRunSetting: (...setting) => bridge.setEditorSetting(...setting),
      persistSetting: (...setting) => bridge.persistEditorSetting(...setting),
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
      readGitBase: (path, decoding) => bridge.readEditorGitBase(path, decoding),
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
  bridge.onEditorNoticeAction(({ handle, index }) => {
    controller.notices.act(handle, index);
  });
  // The Editor's ends come as window messages from the preload, each with its
  // port. Asking for the Workspace's hosts ends any it had and starts new ones.
  onExtensionHostEnd(options.instance, (end, channel) => {
    controller.hosts.connect(end, channel);
  });
  bridge.onExtensionHostState((state) => {
    controller.hosts.state(state);
  });
  bridge.startExtensionHosts();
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
    // As the page this one replaces left it.
    where.fileTree,
  );
  bridge.onEditorDirectoryChanged((change) => {
    tree.listingChanged(change);
  });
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
  // Whoever has the keys draws the filled caret (`EditorWindows.syncActive`).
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
  let markedPages = new Set<string>();
  const markPages = () => {
    const { windows } = controller.session;
    const now = new Set<string>();
    for (const [windowId, { bufferId: buffer }] of windows) {
      const page = options.statusKey(windowId);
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
  // The files main opens here are held until now: the tree says the window each
  // opens in.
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
  const preview = new PreviewWindowsModel(controller);
  bridge.onEditorToggleMarkdownPreview(() => {
    preview.toggle();
  });
  const offFind = followOwnFind(controller);
  // The current window's file is opened when it is an HTML file on the
  // Workspace's machine; main refuses one on another machine.
  const NOT_HTML = uncoded(
    `HTML ファイルではありません: ブラウザで開ける${ONLY_HTML}`,
  );
  bridge.onEditorOpenInBrowser((where) => {
    const s = controller.session;
    const win = currentWindowIfAny(s);
    const path = win && machinePath(bufferOf(s, win.bufferId));
    if (path === undefined || !isHtmlFile(path)) {
      controller.runStep(failed(s, NOT_HTML));
      return;
    }
    bridge
      .openEditorFileInBrowser(path, where)
      .catch(controller.floatPorts.reportFailure);
  });
  const previewPorts: PreviewWindowPorts = {
    writeClipboard: controller.floatPorts.writeClipboard,
    openLink: (url) => bridge.openEditorLink(url),
    resolvePaths: (cwd, paths) => bridge.resolveEditorPaths(cwd, paths),
    readEmbedFile: (path) => bridge.readEditorEmbed(path),
    embedSignature: (path) => bridge.editorEmbedSignature(path),
    reportFailure: controller.floatPorts.reportFailure,
  };
  bridge.onEditorSettings((layers) => {
    controller.setSettingLayers(layers);
  });
  bridge.onEditorShowExtension((show) => {
    void controller.showExtension(show.repository, show.what);
  });
  // Quitting, or this page about to be discarded: the page gets no pagehide, so
  // what is not sent yet goes now.
  bridge.onEditorFlush(() => {
    controller.persistence.flushSave();
    bridge.editorFlushed(
      controller.views.all(controller.windows.mounted),
      controller.settingLocals(),
      tree.kept(),
    );
  });
  const offTree = options.tree((now) => {
    controller.places.set(now);
    readTree();
  });
  const dropped = new Set<PageId>();
  const offSlots = options.slots((windowId, element) => {
    controller.setSlot(windowId, element);
    const key = options.statusKey(windowId);
    if (element === undefined) {
      dropped.delete(windowId);
      declarePageDrop(key, undefined);
    } else {
      dropped.add(windowId);
      declarePageDrop(
        key,
        editorWindowDrop(
          controller,
          tree,
          windowId,
          () =>
            controller.windows.mounted.get(windowId)?.bufferId ===
            ownBuffer(controller.session, "files"),
          where.remote,
          options.workspaceId,
        ),
      );
    }
    // The keyboard was placed on the window's place before its frame was there
    // (`window/keyboard.ts`).
    const m = controller.windows.mounted.get(windowId);
    if (
      element !== undefined &&
      m !== undefined &&
      controller.session.current === windowId
    )
      controller.focus();
  });
  const answerAsk = async (ask: EditorPaneAskWire) => {
    try {
      if (ask.kind === "open") {
        controller.openWindowFor(ask.windowId, {
          ...(ask.on === undefined ? {} : { on: ask.on }),
          ...(ask.fromId === undefined ? {} : { fromId: ask.fromId }),
        });
        controller.places.report();
        bridge.answerEditorPane(ask.id, { kind: "done" });
      } else if (ask.kind === "save") {
        const left = await controller.saveFor(ask.windowIds);
        controller.places.report();
        bridge.answerEditorPane(
          ask.id,
          left === undefined
            ? { kind: "done" }
            : {
                kind: "refused",
                message: `「${left}」を保存できなかったため、閉じていません。理由はエディタに出ています。`,
              },
        );
      } else {
        controller.closeWindowsFor(ask.windowIds, ask.force);
        controller.places.report();
        bridge.answerEditorPane(ask.id, { kind: "done" });
      }
    } catch (error) {
      bridge.answerEditorPane(ask.id, {
        kind: "refused",
        message: failureWords(error),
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
  // The tree has the keys while its window has the focus.
  const editorIdle = () => controller.windows.current?.engine.idle === true;
  // Every key is the tree's but the window's own (the command line).
  const toTree = (key: string) => tree.focused && editorIdle() && key !== ":";
  const toEngine = (key: string) => {
    controller.target.handleKey(key);
    preview.search();
  };
  /**
   * Text given to the page is the engine's when nothing over the text has the
   * keys.
   */
  const takesCommits = () =>
    !tree.focused && !pickers.open && !controller.diskDiff.shown;
  const target: InputTarget = {
    get typesText() {
      return takesCommits() && controller.target.typesText;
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
      // Its scroll keys are the preview's, the rest the engine's.
      if (preview.current && editorIdle()) {
        for (const one of preview.key(key)) toEngine(one);
        return;
      }
      if (editorIdle() && controller.diskDiff.key(key)) return;
      if (pickers.resultKey(key)) return;
      toEngine(key);
    },
    handleCommit: (text) => {
      if (takesCommits()) controller.target.handleCommit(text);
    },
  };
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
      // A picker's, the find bar's and a float's fields take their own keys,
      // pastes and drops, and a drop on the file tree is the tree's. (The
      // command line is not in the page: `lineLayer.ts`.) Words selected on the
      // page (a preview's) are copied by the page itself.
      passThrough: (event) =>
        (event.type === "drop" && overTree(event.target)) ||
        copiesWords(event) ||
        keysAreItsOwn(event.target) ||
        (event.target instanceof HTMLElement &&
          (event.target.closest(".picker, .find-bar") !== null ||
            event.target.classList.contains(FLOAT_INPUT))),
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
    // Chromium on Linux pastes the X primary selection on the middle button's
    // release into the focused input, which is the editor's even when the press
    // was on the chrome, and would reach the engine as a GUI paste
    // (`docs/editor.md` "The mouse").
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
  // The window has the focus again while it is in the Editor.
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

  // Its region is gone: the Workspace's next Editor hears the tree and the
  // slots.
  return () => {
    offTree();
    offSlots();
    offMarks();
    offFind();
    for (const page of markedPages) markPage(page, undefined);
    for (const windowId of dropped)
      declarePageDrop(options.statusKey(windowId), undefined);
    for (const m of controller.windows.mounted.values()) m.host.remove();
    controller.files.endFileNotices();
    chromeSlot.dispose();
  };
}
