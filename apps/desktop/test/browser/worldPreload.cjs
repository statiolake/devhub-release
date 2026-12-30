// A page's isolated world with `ipcRenderer` in scope, as Electron's own world
// still is. The name `electron_1` is what a compiled preload gives it. The test
// pauses on the line in `started`.
"use strict";
// eslint-disable-next-line @typescript-eslint/no-require-imports
const electron_1 = require("electron");
function started() {
  return electron_1.ipcRenderer !== undefined;
}
started();
