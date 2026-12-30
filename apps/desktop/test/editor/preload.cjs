/**
 * The window's bridge in the test, as much of it as the Editor alone calls,
 * answered by the test's own main on the same channels, without the instance
 * (the page has one Editor). `src/preload/standIns.test.ts` holds it to the
 * real bridge.
 */

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { contextBridge, ipcRenderer, webUtils } = require("electron");

const channels = ipcRenderer.sendSync("editor-test:channels");

const on = (channel, listener) => {
  const handler = (_event, value) => listener(value);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
};

/** As the real bridge hears what stands (a `state` of `src/ipc/calls.ts`). */
const standing = (channel, listener) => {
  const stop = on(channel, listener);
  ipcRenderer.send(channel);
  return stop;
};

const editor = {
  getEditorStart: () => ipcRenderer.invoke(channels.getEditorStart),
  // Answered once the page has heard the tree it made (`Call.afterSaid`,
  // `src/ipc/calls.ts`).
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
  onEditorToggleMarkdownPreview: (listener) => on(channels.onEditorToggleMarkdownPreview, listener),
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
  onWindowArrangement: (listener) =>
    standing(channels.onWindowArrangement, listener),
  paneAct: (workspaceId, words) =>
    ipcRenderer.invoke(channels.paneAct, workspaceId, words),
  // Of the app's snapshot, an Editor reads what its Workspace's panes are
  // called (`shell/window/editorTree.ts`).
  onSnapshot: (listener) => standing(channels.onSnapshot, listener),
  // Sent with each theme the test wears (`wear`).
  onTheme: (listener) => on("editor-test:palette", listener),
  onEditorTheme: (listener) => standing(channels.onEditorTheme, listener),
  onEditorKeybindings: (listener) =>
    standing(channels.onEditorKeybindings, listener),
  pathForFile: (file) => webUtils.getPathForFile(file),
  editor: () => editor,
});

// As `src/preload/shell.ts` posts them (`EXTENSION_HOST_PORT_MESSAGE`).
ipcRenderer.on(channels.extensionHostPort, (event, end) => {
  const port = event.ports[0];
  if (port === undefined) return;
  globalThis.postMessage(
    { type: channels.extensionHostPortMessage, instance: 1, end },
    "*",
    [port],
  );
});
