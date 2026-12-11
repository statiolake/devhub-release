// A page's isolated world with `ipcRenderer` in scope, for the browser
// test's IPC case: what every tab's world was while tabs had a preload of
// DevHub's, and what Electron's own world still is. Named `electron_1` as
// a compiled preload names it. The test pauses on the line in `started`.
"use strict";
// eslint-disable-next-line @typescript-eslint/no-require-imports
const electron_1 = require("electron");
function started() {
  return electron_1.ipcRenderer !== undefined;
}
started();
