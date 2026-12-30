// The stand-in document's half of the bridge: where main places the
// keyboard, and where the focus went, on the channels its main answers with
// (`shell-focus-under-electron.mjs`).
// A sandboxed preload is CommonJS: `require` is all it has.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { contextBridge, ipcRenderer } = require("electron");

const channels = ipcRenderer.sendSync("focus-test:channels");

// As the real preload hands it on (`preload/shell.ts`).
ipcRenderer.on(channels.documentBatch, (event, held) => {
  for (const [channel, args] of held) ipcRenderer.emit(channel, event, ...args);
});

contextBridge.exposeInMainWorld("devhub", {
  // A `state` of `src/ipc/calls.ts`.
  onPlaceKeyboard(listener) {
    const on = (_event, placement) => listener(placement);
    ipcRenderer.on(channels.onPlaceKeyboard, on);
    ipcRenderer.send(channels.onPlaceKeyboard);
    return () => ipcRenderer.off(channels.onPlaceKeyboard, on);
  },
  contentFocused(focus) {
    ipcRenderer.send(channels.contentFocused, focus);
  },
  keyboardLanded(sequence) {
    ipcRenderer.send(channels.keyboardLanded, sequence);
  },
  keyboardChecked(check) {
    ipcRenderer.send(channels.keyboardChecked, check);
  },
});
