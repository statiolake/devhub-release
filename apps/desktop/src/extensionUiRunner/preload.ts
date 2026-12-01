/**
 * The UI part runner's preload: the port bridge and nothing else. The page
 * is sandboxed with no Node; a part's port arrives here from main and is
 * passed on to the page (`runner.ts`) with `window.postMessage`.
 */

import { ipcRenderer } from "electron";
import {
  UI_RUNNER_END_ALL,
  UI_RUNNER_PART,
  type UiPartStart,
  type UiRunnerWindowMessage,
} from "./protocol.js";

function post(message: UiRunnerWindowMessage, ports: MessagePort[]): void {
  window.postMessage(message, window.location.origin, ports);
}

ipcRenderer.on(UI_RUNNER_PART, (event, start: UiPartStart) => {
  post({ devhubUiRunner: "part", start }, event.ports);
});
ipcRenderer.on(UI_RUNNER_END_ALL, (_event, reason: string) => {
  post({ devhubUiRunner: "endAll", reason }, []);
});
