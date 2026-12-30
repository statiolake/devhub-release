/**
 * The Settings window's bridge. `window.devhubSettings` is everything it is
 * for, families no other page may ask (`ipc/settings.ts`). `window.devhub` has
 * besides what every page has a press's command (`runCommandLine`: Theme:
 * Preview… is `preview_color_theme`, a browser's passwords brought in
 * `import_from_browser`).
 */

import { contextBridge } from "electron";
import type { Bridge } from "../ipc/calls.js";
import { COMMAND_RUN_CALLS } from "../ipc/commandLine.js";
import { EXTENSION_CALLS } from "../ipc/extensions.js";
import { SECRET_CALLS } from "../ipc/secrets.js";
import { SETTINGS_CALLS, type SettingsApi } from "../ipc/settings.js";
import { TRUST_CALLS } from "../ipc/trust.js";
import { VOICE_SETUP_CALLS } from "../ipc/voice.js";
import { WEB_SIGN_IN_CALLS } from "../ipc/web.js";
import { familyBridge, windowPageBridge } from "./bridge.js";

const devhub: ReturnType<typeof windowPageBridge> &
	Bridge<typeof COMMAND_RUN_CALLS> = {
	...windowPageBridge(),
	...familyBridge(COMMAND_RUN_CALLS),
};

const devhubSettings: SettingsApi = {
	...familyBridge(SETTINGS_CALLS),
	voice: familyBridge(VOICE_SETUP_CALLS),
	trust: familyBridge(TRUST_CALLS),
	secrets: familyBridge(SECRET_CALLS),
	extensions: familyBridge(EXTENSION_CALLS),
	web: familyBridge(WEB_SIGN_IN_CALLS),
};

contextBridge.exposeInMainWorld("devhub", devhub);
contextBridge.exposeInMainWorld("devhubSettings", devhubSettings);
