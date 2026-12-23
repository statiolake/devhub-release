/**
 * A sandboxed page's preload (`main/sandboxedPage.ts`): the bridge for
 * main's messages and their ports, and nothing else. The page has no Node
 * and no way to main but the ports it is given.
 */

import { ipcRenderer } from "electron";
import { SANDBOXED_PAGE_POST } from "./protocol.js";

ipcRenderer.on(SANDBOXED_PAGE_POST, (event, message: unknown) => {
  window.postMessage(message, window.location.origin, event.ports);
});
