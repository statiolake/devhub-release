/**
 * The window's bridge in the browser's test, as much of it as the browsers'
 * layer and their overlay call, on the contract's channels (asked of the test's
 * own main). `src/preload/standIns.test.ts` holds it to the real bridge.
 */

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { contextBridge, ipcRenderer } = require("electron");

const channels = ipcRenderer.sendSync("browser-test:channels");

const on = (channel, listener) => {
  const handler = (_event, value) => listener(value);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
};

contextBridge.exposeInMainWorld("devhub", {
  raiseFailure: (error) => {
    ipcRenderer.send(channels.raiseFailure, error);
  },
  browserPlaces: (places) => {
    ipcRenderer.send(channels.browserPlaces, places);
  },
  onBrowserStill: (listener) => on(channels.onBrowserStill, listener),
  focusBrowserPage: (page) => {
    ipcRenderer.send(channels.focusBrowserPage, page);
  },
  onBrowserTargetUrl: (listener) => on(channels.onBrowserTargetUrl, listener),
});

contextBridge.exposeInMainWorld("devhubPageOverlayTest", {
  onOverlay: (listener) => on("browser-test:page-overlay", listener),
  act: (workspaceId, act) =>
    ipcRenderer.invoke("browser-test:page-overlay-act", workspaceId, act),
});
