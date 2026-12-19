/**
 * The window's bridge in the test, as much of it as the Editor alone calls
 * (`ShellBridge.raiseFailure`, and `editor(instance)` as
 * `src/preload/shell.ts` builds it), answered by the test's own main
 * (`editor-under-electron.mjs`) on the same channels, without the instance
 * (the page has one Editor). Sandboxed, so plain
 * CommonJS with nothing but `electron`. It spells every member the real
 * bridge has, no more (`src/preload/standIns.test.ts` holds it to that).
 */

// A sandboxed preload is CommonJS: `require` is all it has.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { contextBridge, ipcRenderer, webUtils } = require("electron");

const channels = ipcRenderer.sendSync("editor-test:channels");

/** The Editor's half of the window's bridge (`ShellBridge.editor`). */
const editor = {
  getEditorStart: () => ipcRenderer.invoke(channels.getEditorStart),
  // The Workspace's tree, as the test's main keeps it (the app's own
  // `TreeLayout`): a pane command, the page's windows, its asks about them.
  runEditorPane: (words, byKey) =>
    ipcRenderer.invoke(channels.runEditorPane, words, byKey),
  tellEditorWindows: (windows) => {
    ipcRenderer.send(channels.editorWindows, windows);
  },
  onEditorPaneAsk: (listener) => {
    ipcRenderer.on(channels.editorPaneAsk, (_event, ask) => listener(ask));
    void ipcRenderer.invoke(channels.takeEditorPaneAsks).then((held) => {
      for (const ask of held) listener(ask);
    });
  },
  answerEditorPane: (id, answer) => {
    ipcRenderer.send(channels.answerEditorPane, id, answer);
  },
  saveEditorSession: (session) => {
    ipcRenderer.send(channels.saveEditorSession, session);
  },
  // The Editor settings' layers, as main publishes them; a run's or a
  // file's value is set globally or for a language.
  onEditorSettings: (listener) => {
    const handler = (_event, layers) => listener(layers);
    ipcRenderer.on(channels.editorSettingsChanged, handler);
    void ipcRenderer.invoke(channels.getEditorSettings).then(listener);
    return () =>
      ipcRenderer.removeListener(channels.editorSettingsChanged, handler);
  },
  setEditorSetting: (key, value, language) => {
    ipcRenderer.send(channels.setEditorSetting, key, value, language);
  },
  persistEditorSetting: (key, value, language) =>
    ipcRenderer.invoke(channels.persistEditorSetting, key, value, language),
  commandLineNow: () => ipcRenderer.invoke(channels.commandLineNow),
  runCommandLine: (line) => ipcRenderer.invoke(channels.runCommandLine, line),
  readClipboard: () => ipcRenderer.invoke(channels.readClipboard),
  writeClipboard: (text) => ipcRenderer.invoke(channels.writeClipboard, text),
  showContextMenu: (request) =>
    ipcRenderer.invoke(channels.showContextMenu, request),
  // An extension page's web frames (XT14): none in these tests.
  frames: {
    register: () => Promise.reject(new Error("no web frames in this test")),
    unregister: () => undefined,
    onRead: () => () => undefined,
    answer: () => undefined,
  },
  runShell: (id, requests) =>
    ipcRenderer.invoke(channels.runShell, id, requests),
  cancelShell: (id) => {
    ipcRenderer.send(channels.cancelShell, id);
  },
  readEditorFile: (file, decoding, large, atMost) =>
    ipcRenderer.invoke(
      channels.readEditorFile,
      file,
      decoding,
      large === true,
      atMost,
    ),
  getEditorContainer: () => ipcRenderer.invoke(channels.getEditorContainer),
  writeEditorFile: (request) =>
    ipcRenderer.invoke(channels.writeEditorFile, request),
  watchEditorFiles: (files) => {
    ipcRenderer.send(channels.watchEditorFiles, files);
  },
  onEditorFileChanged: (listener) => {
    const handler = (_event, change) => listener(change);
    ipcRenderer.on(channels.editorFileChanged, handler);
    return () =>
      ipcRenderer.removeListener(channels.editorFileChanged, handler);
  },
  reportEditorNotice: (notice) => {
    ipcRenderer.send(channels.editorNotice, notice);
  },
  resolveEditorNotice: (key) => {
    ipcRenderer.send(channels.resolveEditorNotice, key);
  },
  onEditorNoticeAction: (listener) => {
    const handler = (_event, action) => listener(action);
    ipcRenderer.on(channels.editorNoticeAction, handler);
    return () =>
      ipcRenderer.removeListener(channels.editorNoticeAction, handler);
  },
  tellEditorModified: (names) => {
    ipcRenderer.send(channels.editorModified, names);
  },
  backupEditorBuffer: (backup) => {
    ipcRenderer.send(channels.backupEditorBuffer, backup);
  },
  discardEditorBackup: (number) => {
    ipcRenderer.send(channels.discardEditorBackup, number);
  },
  onEditorFlush: (listener) => {
    const handler = () => listener();
    ipcRenderer.on(channels.flushEditor, handler);
    return () => ipcRenderer.removeListener(channels.flushEditor, handler);
  },
  onEditorShowExtension: () => undefined,
  // The Markdown preview: its toggle as the chord sends it, its links and
  // pictures answered by the test's main.
  onEditorToggleMarkdownPreview: (listener) => {
    ipcRenderer.on(channels.editorToggleMarkdownPreview, () => {
      listener();
    });
  },
  // `open_in_builtin_browser` / `open_in_system_browser`, as the real bridge.
  onEditorOpenInBrowser: (listener) => {
    ipcRenderer.on(channels.editorOpenInBrowser, (_event, where) => {
      listener(where);
    });
  },
  openEditorFileInBrowser: (path, where) =>
    ipcRenderer.invoke(channels.openEditorFileInBrowser, path, where),
  openEditorLink: (url) => ipcRenderer.invoke(channels.openEditorLink, url),
  resolveEditorPaths: (cwd, paths) =>
    ipcRenderer.invoke(channels.resolveEditorPaths, cwd, paths),
  readEditorEmbed: (path) => ipcRenderer.invoke(channels.readEditorEmbed, path),
  editorEmbedSignature: (path) =>
    ipcRenderer.invoke(channels.editorEmbedSignature, path),
  editorFlushed: (views, settings) => {
    ipcRenderer.send(channels.editorFlushed, views, settings);
  },
  // Nothing is opened from outside here: no held opens, nothing waited on.
  onEditorOpen: async () => [],
  tellEditorClosed: () => undefined,
  searchEditorFiles: (request) => {
    ipcRenderer.send(channels.searchEditorFiles, request);
  },
  cancelEditorSearch: (id) => {
    ipcRenderer.send(channels.cancelEditorSearch, id);
  },
  onEditorSearch: (listener) => {
    const handler = (_event, event) => listener(event);
    ipcRenderer.on(channels.editorSearchEvent, handler);
    return () =>
      ipcRenderer.removeListener(channels.editorSearchEvent, handler);
  },
  listEditorDirectory: (path) =>
    ipcRenderer.invoke(channels.listEditorDirectory, path),
  createEditorPath: (path, directory) =>
    ipcRenderer.invoke(channels.createEditorPath, path, directory),
  renameEditorPath: (from, to) =>
    ipcRenderer.invoke(channels.renameEditorPath, from, to),
  deleteEditorPath: (path) =>
    ipcRenderer.invoke(channels.deleteEditorPath, path),
  editorTreeOp: (op) => ipcRenderer.invoke(channels.editorTreeOp, op),
  revealEditorPath: (path) =>
    ipcRenderer.invoke(channels.revealEditorPath, path),
  editorFileTreeEntries: () =>
    ipcRenderer.invoke(channels.editorFileTreeEntries),
  runEditorFileTreeEntry: async (repository, id, root, paths) => {
    await ipcRenderer.invoke(
      channels.runEditorFileTreeEntry,
      repository,
      id,
      root,
      paths,
    );
  },
  watchEditorDirectories: (paths) => {
    ipcRenderer.send(channels.watchEditorDirectories, paths);
  },
  onEditorDirectoryChanged: (listener) => {
    const handler = (_event, change) => listener(change);
    ipcRenderer.on(channels.editorDirectoryChanged, handler);
    return () =>
      ipcRenderer.removeListener(channels.editorDirectoryChanged, handler);
  },
  askEditor: (request) => ipcRenderer.invoke(channels.askEditor, request),
  runBoundCommand: (command, args) =>
    ipcRenderer.invoke(channels.runBoundCommand, command, args),
  startExtensionHosts: () => {
    ipcRenderer.send(channels.startExtensionHosts);
  },
  reconnectExtensionHosts: () => {
    ipcRenderer.send(channels.reconnectExtensionHosts);
  },
  onExtensionHostState: (listener) => {
    const handler = (_event, state) => listener(state);
    ipcRenderer.on(channels.extensionHostState, handler);
    return () =>
      ipcRenderer.removeListener(channels.extensionHostState, handler);
  },
};

contextBridge.exposeInMainWorld("devhub", {
  raiseFailure: (error) => {
    ipcRenderer.send("editor-test:failure", error);
  },
  // The app's snapshot, as much of it as an Editor reads: what its
  // Workspace's panes are called (`shell/window/editorTree.ts`).
  getSnapshot: () => ipcRenderer.invoke(channels.getSnapshot),
  // The window's arrangement, as much of it: its Workspace's tree. As it
  // is when asked, then each change (`src/preload/bridge.ts`, `onCurrent`).
  getWindowArrangement: () => ipcRenderer.invoke(channels.getWindowArrangement),
  onWindowArrangement: (listener) => {
    const handler = (_event, arrangement) => listener(arrangement);
    ipcRenderer.on(channels.windowArrangementChanged, handler);
    void ipcRenderer.invoke(channels.getWindowArrangement).then(listener);
    return () =>
      ipcRenderer.removeListener(channels.windowArrangementChanged, handler);
  },
  // A press on a place focuses it, as the window's region asks (`PageApp`).
  paneAct: (workspaceId, words) =>
    ipcRenderer.invoke(channels.paneAct, workspaceId, words),
  onSnapshot: (listener) => {
    const handler = (_event, snapshot) => listener(snapshot);
    ipcRenderer.on(channels.snapshotChanged, handler);
    return () => ipcRenderer.removeListener(channels.snapshotChanged, handler);
  },
  // The window's palette, as `src/preload/shell.ts` hands it on: the test
  // sends it with each theme it wears (`wear`), so the page's tokens are the
  // theme's, the whole page dark in a dark theme.
  onTheme: (listener) => {
    const handler = (_event, palette) => listener(palette);
    ipcRenderer.on("editor-test:palette", handler);
    return () => ipcRenderer.removeListener("editor-test:palette", handler);
  },
  // The Editor's theme, worn by the document (`ShellDocument`, here the page).
  onEditorTheme: (listener) => {
    const handler = (_event, theme) => listener(theme);
    ipcRenderer.on(channels.editorThemeChanged, handler);
    void ipcRenderer.invoke(channels.getEditorTheme).then((theme) => {
      if (theme !== null) listener(theme);
    });
    return () =>
      ipcRenderer.removeListener(channels.editorThemeChanged, handler);
  },
  // The person's bindings, as the real bridge hears them: now, and each change.
  onEditorKeybindings: (listener) => {
    const handler = (_event, wire) => listener(wire);
    ipcRenderer.on(channels.editorKeybindingsChanged, handler);
    void ipcRenderer.invoke(channels.getEditorKeybindings).then(listener);
    return () =>
      ipcRenderer.removeListener(channels.editorKeybindingsChanged, handler);
  },
  // A dropped file's path, as the real bridge reads it (the page's drop
  // router: `src/shell/pageDrops/router.ts`).
  pathForFile: (file) => webUtils.getPathForFile(file),
  // The page mounts one Editor, instance 1.
  editor: () => editor,
});

// The Editor's ends of the extension hosts, posted into its world as
// `src/preload/shell.ts` posts them (`EXTENSION_HOST_PORT_MESSAGE`), marked
// with the Editor's instance (the test page mounts instance 1).
ipcRenderer.on(channels.extensionHostPort, (event, end) => {
  const port = event.ports[0];
  if (port === undefined) return;
  globalThis.postMessage(
    { type: "devhub:extension-host-port", instance: 1, end },
    "*",
    [port],
  );
});
