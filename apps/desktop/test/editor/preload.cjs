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

/** What main tells on `channel`, each time. */
const on = (channel, listener) => {
  const handler = (_event, value) => listener(value);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
};

/**
 * Something that stands, as the real bridge hears it (a `state` of
 * `src/ipc/calls.ts`): the page listens and says so, and main tells it on the
 * same channel, then and at each change.
 */
const standing = (channel, listener) => {
  const stop = on(channel, listener);
  ipcRenderer.send(channel);
  return stop;
};

/** The Editor's half of the window's bridge (`ShellBridge.editor`). */
const editor = {
  getEditorStart: () => ipcRenderer.invoke(channels.getEditorStart),
  // The Workspace's tree, as the test's main keeps it (the app's own
  // `TreeLayout`): a pane command, the page's windows, its asks about them.
  // Answered once the page has heard the tree it made, as the window's
  // bridge answers it (`Call.afterSaid`, `src/ipc/calls.ts`).
  runEditorPane: async (words, byKey) => {
    await ipcRenderer.invoke(channels.runEditorPane, words, byKey);
    await new Promise((said) => {
      ipcRenderer.once(channels.onSaid, said);
      ipcRenderer.send(channels.askSaid);
    });
  },
  tellEditorWindows: (windows) => {
    ipcRenderer.send(channels.tellEditorWindows, windows);
  },
  takeEditorPaneAsks: () => ipcRenderer.invoke(channels.takeEditorPaneAsks),
  onEditorPaneAsk: (listener) => on(channels.onEditorPaneAsk, listener),
  answerEditorPane: (id, answer) => {
    ipcRenderer.send(channels.answerEditorPane, id, answer);
  },
  saveEditorSession: (session) => {
    ipcRenderer.send(channels.saveEditorSession, session);
  },
  // The Editor settings' layers, as main publishes them; a run's or a
  // file's value is set globally or for a language.
  onEditorSettings: (listener) => standing(channels.onEditorSettings, listener),
  setEditorSetting: (key, value, language) =>
    ipcRenderer.invoke(channels.setEditorSetting, key, value, language),
  persistEditorSetting: (key, value, language) =>
    ipcRenderer.invoke(channels.persistEditorSetting, key, value, language),
  commandLineNow: () => ipcRenderer.invoke(channels.commandLineNow),
  runCommandLine: (line) => ipcRenderer.invoke(channels.runCommandLine, line),
  readClipboard: () => ipcRenderer.invoke(channels.readClipboard),
  writeClipboard: (text) => ipcRenderer.invoke(channels.writeClipboard, text),
  showContextMenu: (request) =>
    ipcRenderer.invoke(channels.showContextMenu, request),
  // An extension page's web frames: none in these tests.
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
    ipcRenderer.invoke(channels.readEditorFile, file, decoding, large, atMost),
  getEditorContainer: () => ipcRenderer.invoke(channels.getEditorContainer),
  writeEditorFile: (request) =>
    ipcRenderer.invoke(channels.writeEditorFile, request),
  watchEditorFiles: (files) => {
    ipcRenderer.send(channels.watchEditorFiles, files);
  },
  onEditorFileChanged: (listener) => on(channels.onEditorFileChanged, listener),
  // What git says of the files: this main has none to read, and says nothing.
  followEditorGit: (follow) => {
    ipcRenderer.send(channels.followEditorGit, follow);
  },
  onEditorGit: (listener) => on(channels.onEditorGit, listener),
  readEditorGitBase: (path) =>
    ipcRenderer.invoke(channels.readEditorGitBase, path),
  askFolderTrust: (folder) =>
    ipcRenderer.invoke(channels.askFolderTrust, folder),
  addLanguageServer: (language) =>
    ipcRenderer.invoke(channels.addLanguageServer, language),
  reportEditorNotice: (notice) => {
    ipcRenderer.send(channels.reportEditorNotice, notice);
  },
  resolveEditorNotice: (key) => {
    ipcRenderer.send(channels.resolveEditorNotice, key);
  },
  onEditorNoticeAction: (listener) => on(channels.onEditorNoticeAction, listener),
  tellEditorModified: (names) => {
    ipcRenderer.send(channels.tellEditorModified, names);
  },
  backupEditorBuffer: (backup) => {
    ipcRenderer.send(channels.backupEditorBuffer, backup);
  },
  discardEditorBackup: (number) => {
    ipcRenderer.send(channels.discardEditorBackup, number);
  },
  onEditorFlush: (listener) => on(channels.onEditorFlush, listener),
  onEditorShowExtension: () => () => undefined,
  // The Markdown preview: its toggle as the chord sends it, its links and
  // pictures answered by the test's main.
  onEditorToggleMarkdownPreview: (listener) => on(channels.onEditorToggleMarkdownPreview, listener),
  // `open_in_builtin_browser` / `open_in_system_browser`, as the real bridge.
  onEditorOpenInBrowser: (listener) => on(channels.onEditorOpenInBrowser, listener),
  openEditorFileInBrowser: (path, where) =>
    ipcRenderer.invoke(channels.openEditorFileInBrowser, path, where),
  openEditorLink: (url) => ipcRenderer.invoke(channels.openEditorLink, url),
  resolveEditorPaths: (cwd, paths) =>
    ipcRenderer.invoke(channels.resolveEditorPaths, cwd, paths),
  readEditorEmbed: (path) => ipcRenderer.invoke(channels.readEditorEmbed, path),
  editorEmbedSignature: (path) =>
    ipcRenderer.invoke(channels.editorEmbedSignature, path),
  editorFlushed: (views, settings, fileTree) => {
    ipcRenderer.send(channels.editorFlushed, views, settings, fileTree);
  },
  // Nothing is opened from outside here: no held opens, nothing waited on.
  takeEditorOpens: () => Promise.resolve({ opens: [], waited: [] }),
  onEditorOpen: () => () => undefined,
  tellEditorClosed: () => undefined,
  searchEditorFiles: (request) => {
    ipcRenderer.send(channels.searchEditorFiles, request);
  },
  cancelEditorSearch: (id) => {
    ipcRenderer.send(channels.cancelEditorSearch, id);
  },
  onEditorSearch: (listener) => on(channels.onEditorSearch, listener),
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
  runEditorFileTreeEntry: (repository, id, root, paths) =>
    ipcRenderer.invoke(
      channels.runEditorFileTreeEntry,
      repository,
      id,
      root,
      paths,
    ),
  watchEditorDirectories: (paths) => {
    ipcRenderer.send(channels.watchEditorDirectories, paths);
  },
  onEditorDirectoryChanged: (listener) => on(channels.onEditorDirectoryChanged, listener),
  askEditor: (request) => ipcRenderer.invoke(channels.askEditor, request),
  runBoundCommand: (command, args) =>
    ipcRenderer.invoke(channels.runBoundCommand, command, args),
  startExtensionHosts: () => {
    ipcRenderer.send(channels.startExtensionHosts);
  },
  reconnectExtensionHosts: () => {
    ipcRenderer.send(channels.reconnectExtensionHosts);
  },
  onExtensionHostState: (listener) => on(channels.onExtensionHostState, listener),
};

contextBridge.exposeInMainWorld("devhub", {
  raiseFailure: (error) => {
    ipcRenderer.send("editor-test:failure", error);
  },
  // The window's arrangement, as much of it: its Workspace's tree.
  onWindowArrangement: (listener) =>
    standing(channels.onWindowArrangement, listener),
  // A press on a place focuses it, as the window's region asks (`PageApp`).
  paneAct: (workspaceId, words) =>
    ipcRenderer.invoke(channels.paneAct, workspaceId, words),
  // The app's snapshot, as much of it as an Editor reads: what its
  // Workspace's panes are called (`shell/window/editorTree.ts`).
  onSnapshot: (listener) => standing(channels.onSnapshot, listener),
  // The window's palette, as `src/preload/shell.ts` hands it on: the test
  // sends it with each theme it wears (`wear`), so the page's tokens are the
  // theme's, the whole page dark in a dark theme.
  onTheme: (listener) => on("editor-test:palette", listener),
  // The Editor's theme, worn by the document (`ShellDocument`, here the page).
  onEditorTheme: (listener) => standing(channels.onEditorTheme, listener),
  // The person's bindings.
  onEditorKeybindings: (listener) =>
    standing(channels.onEditorKeybindings, listener),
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
