/**
 * `main.ts` imports this ahead of everything else, so what is installed here is
 * in place before any other module runs: ES module dependencies are evaluated
 * in declaration order.
 */

import { electron } from "./electron.js";
import { letAgentsPageDictate } from "./voice/microphonePermission.js";
import { holdEverySession } from "./shell/systemHandoff.js";
import { holdDefaultPermissions } from "./shell/defaultPermissions.js";
import { installQuitTrace } from "./shell/quitTrace.js";
import { installMainErrorExit } from "./diagnostics/mainErrors.js";

// Before anything can quit.
installQuitTrace(electron.app, process);

// Before anything can throw.
installMainErrorExit();

// The default session first of all.
holdEverySession(electron.app);

// Registered here so it runs before `main.ts`'s own `ready` listener: see
// `voice/microphonePermission.ts`.
electron.app.once("ready", () => {
	letAgentsPageDictate(electron.session.defaultSession);
	holdDefaultPermissions(electron.session.defaultSession);
});
