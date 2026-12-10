/**
 * A right area's bridge in the test (`SideBridge`, as `src/preload/side.ts`
 * builds it), with only what the area calls while it draws an extension's
 * side tab, answered by the test's own main
 * (`extension-host-under-electron.mjs`): the area's state, its port to the
 * UI host (posted into the page as the real preload does), the Editor's
 * theme. Sandboxed, so plain CommonJS with nothing but `electron`.
 */

/* global window */
// A sandboxed preload is CommonJS: `require` is all it has.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { contextBridge, ipcRenderer } = require("electron");

const { channels, portMessage } = ipcRenderer.sendSync("side-test:channels");
const none = () => () => undefined;

contextBridge.exposeInMainWorld("devhub", {
  raiseFailure: (error) => {
    ipcRenderer.send("side-test:failure", error);
  },
  onTheme: none,
  getSide: () => ipcRenderer.invoke("side-test:side"),
  onSide: none,
  getGroup: () => ipcRenderer.invoke("side-test:group"),
  onGroup: none,
  act: () => Promise.resolve(),
  reportChromeHeight: () => undefined,
  onFocusAddress: none,
  onReview: none,
  askPage: () => Promise.resolve(-1),
  startSidePages: () => {
    ipcRenderer.send(channels.startSidePages);
  },
  onEditorTheme: (listener) => {
    const handler = (_event, theme) => listener(theme);
    ipcRenderer.on(channels.editorThemeChanged, handler);
    void ipcRenderer.invoke(channels.getEditorTheme).then((theme) => {
      if (theme !== null) listener(theme);
    });
    return () =>
      ipcRenderer.removeListener(channels.editorThemeChanged, handler);
  },
  writeClipboard: (text) => ipcRenderer.invoke("side-test:clipboard", text),
  // As `preload/bridge.ts`'s `webFramesBridge` (XT14).
  frames: {
    register: (token) => ipcRenderer.invoke(channels.frameRegister, token),
    unregister: (token) => {
      ipcRenderer.send(channels.frameUnregister, token);
    },
    onRead: (listener) => {
      const handler = (_event, request) => listener(request);
      ipcRenderer.on(channels.frameRead, handler);
      return () => ipcRenderer.removeListener(channels.frameRead, handler);
    },
    answer: (answer) => {
      ipcRenderer.send(channels.frameAnswer, answer);
    },
  },
});

ipcRenderer.on(channels.extensionHostPort, (event, end) => {
  const port = event.ports[0];
  if (port === undefined) return;
  window.postMessage({ type: portMessage, end }, "*", [port]);
});
