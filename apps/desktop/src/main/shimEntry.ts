/**
 * The first thing the main process does.
 *
 * `main.ts` imports this ahead of everything else. ES module dependencies are
 * evaluated in declaration order, so what is installed here is in place
 * before any other module runs.
 *
 * (It used to install a `BrowserWindow` shim that turned VS Code's workbench
 * windows into views inside the shell, hence the name; DevHub has no VS Code
 * any more and the shim is in `retired-vscode/`.)
 */

import { electron } from "./electron.js";
import { letAgentsPageDictate } from "./voice/microphonePermission.js";
import { holdEverySession } from "./shell/systemHandoff.js";
import { holdDefaultPermissions } from "./shell/defaultPermissions.js";
import { installQuitTrace } from "./shell/quitTrace.js";
import { installMainErrorExit } from "./diagnostics/mainErrors.js";

// Before anything can quit: every way out says who asked (`quitTrace.ts`).
installQuitTrace(electron.app, process);

// Before anything can throw: an exception nothing caught is written down,
// shown in a native box, and the end of the process
// (`diagnostics/mainErrors.ts`).
installMainErrorExit();

// Every session held at its creation, the default one first of all: no
// page of any session can have Chromium launch another app, and every ask
// to is said (`shell/systemHandoff.ts`).
holdEverySession(electron.app);

// Registered here so it runs before `main.ts`'s own `ready` listener: see
// `voice/microphonePermission.ts`.
// Then DevHub's pages are granted nothing else (`shell/defaultPermissions.ts`).
electron.app.once("ready", () => {
	letAgentsPageDictate(electron.session.defaultSession);
	holdDefaultPermissions(electron.session.defaultSession);
});
