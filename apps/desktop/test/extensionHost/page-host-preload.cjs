/**
 * The window's bridge in the test, as much of it as one right area drawn
 * alone calls (`pageHost(instance)` as `src/preload/shell.ts` builds it, and the
 * window's members the area reaches), with only what the area calls while it
 * draws an extension's side tab, answered by the test's own main
 * (`extension-host-under-electron.mjs`): the area's state, its port to the
 * UI host (posted into the page as the real preload does), the Editor's
 * theme. Sandboxed, so plain CommonJS with nothing but `electron`. Every
 * other member of the real bridge is spelled too, as a stub, and nothing
 * more (`src/preload/standIns.test.ts` holds it to that).
 */

/* global window */
// A sandboxed preload is CommonJS: `require` is all it has.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { contextBridge, ipcRenderer } = require("electron");

const { channels, port, portMessage } =
  ipcRenderer.sendSync("side-test:channels");
const none = () => () => undefined;

/** The page host half of the window's bridge (`ShellBridge.pageHost`). */
const side = {
  onPageHost: none,
  onGroup: none,
  groupAct: () => Promise.resolve(),
  act: () => Promise.resolve(),
  onFocusAddress: none,
  getKnownAddresses: () => Promise.resolve([]),
  askPage: () => Promise.resolve(-1),
  tellPage: (said) => ipcRenderer.invoke("side-test:said", said),
  startPageHostPages: () => {
    ipcRenderer.send(channels.startPageHostPages, 1);
  },
  onExtensionHostState: none,
  writeClipboard: (text) => ipcRenderer.invoke("side-test:clipboard", text),
  // The web frames' (`src/ipc/webFrames.ts`).
  frames: {
    register: (token, theme) =>
      ipcRenderer.invoke(channels.register, token, theme),
    unregister: (token) => {
      ipcRenderer.send(channels.unregister, token);
    },
    onRead: (listener) => {
      const handler = (_event, request) => listener(request);
      ipcRenderer.on(channels.onRead, handler);
      return () => ipcRenderer.removeListener(channels.onRead, handler);
    },
    answer: (answer) => {
      ipcRenderer.send(channels.answer, answer);
    },
  },
};

contextBridge.exposeInMainWorld("devhub", {
  raiseFailure: (error) => {
    ipcRenderer.send("side-test:failure", error);
  },
  onTheme: none,
  // The Editor's theme the window's document wears (`ShellDocument`).
  onEditorTheme: (listener) => {
    const handler = (_event, theme) => listener(theme);
    ipcRenderer.on(channels.onEditorTheme, handler);
    ipcRenderer.send(channels.onEditorTheme);
    return () => ipcRenderer.removeListener(channels.onEditorTheme, handler);
  },
  showContextMenu: () => Promise.resolve(undefined),
  // The page draws one right area, instance 1.
  pageHost: () => side,
});

// As `src/preload/shell.ts`: main posts the instance and the end as one
// message, and the document is told both.
ipcRenderer.on(port, (event, [instance, end]) => {
  const [transferred] = event.ports;
  if (transferred === undefined) return;
  window.postMessage({ type: portMessage, instance, end }, "*", [transferred]);
});
