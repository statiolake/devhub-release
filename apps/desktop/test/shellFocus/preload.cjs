// The stand-in document's half of the bridge: where main places the
// keyboard, and where the focus went. The channels are the contract's; the
// suite checks they are the same (`shell-focus-under-electron.mjs`).
// A sandboxed preload is CommonJS: `require` is all it has.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { contextBridge, ipcRenderer } = require("electron");

// What main said in one turn, as the real preload hands it on
// (`preload/shell.ts`): each part to its channel's listeners, in order.
ipcRenderer.on("devhub:document-batch", (event, held) => {
  for (const [channel, args] of held) ipcRenderer.emit(channel, event, ...args);
});

contextBridge.exposeInMainWorld("devhub", {
  onPlaceKeyboard(listener) {
    const on = (_event, placement) => listener(placement);
    ipcRenderer.on("devhub:place-keyboard", on);
    void ipcRenderer
      .invoke("devhub:get-keyboard-placement")
      .then((placement) => listener(placement));
    return () => ipcRenderer.off("devhub:place-keyboard", on);
  },
  contentFocused(focus) {
    ipcRenderer.send("devhub:content-focused", focus);
  },
  keyboardLanded(sequence) {
    ipcRenderer.send("devhub:keyboard-landed", sequence);
  },
  keyboardChecked(check) {
    ipcRenderer.send("devhub:keyboard-checked", check);
  },
});
