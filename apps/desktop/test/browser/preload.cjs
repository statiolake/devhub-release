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
  browserGuestAttached: (guest) =>
    ipcRenderer.invoke(channels.browserGuestAttached, guest),
  browserPageClosed: (page) =>
    ipcRenderer.invoke(channels.browserPageClosed, page),
  onBrowserOverlay: (listener) => on(channels.browserOverlay, listener),
  browserCursorArrived: (arrived) =>
    ipcRenderer.invoke(channels.browserCursorArrived, arrived),
  onBrowserGuests: (listener) => {
    let listening = true;
    const stop = on(channels.browserGuestsChanged, listener);
    void ipcRenderer.invoke(channels.getBrowserGuests).then((all) => {
      if (listening) for (const one of all) listener(one);
    });
    return () => {
      listening = false;
      stop();
    };
  },
});
