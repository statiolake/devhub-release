/**
 * The window's bridge in the browser's test, as much of it as the
 * browsers' layer and their overlay call (`src/preload/shell.ts`), on the
 * contract's channels (asked of the test's own main). Sandboxed, so plain
 * CommonJS with nothing but `electron`. Every member it spells is the real
 * bridge's (`src/preload/standIns.test.ts`).
 */

// A sandboxed preload is CommonJS: `require` is all it has.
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

// What a page's overlay draws and says, for the standalone browsers'
// slots, by Workspace (`page.tsx`): the test's own, not the window's.
contextBridge.exposeInMainWorld("devhubPageOverlayTest", {
  onOverlay: (listener) => on("browser-test:page-overlay", listener),
  act: (workspaceId, act) =>
    ipcRenderer.invoke("browser-test:page-overlay-act", workspaceId, act),
});
