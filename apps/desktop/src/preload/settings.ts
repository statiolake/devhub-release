/**
 * The Settings window's bridge — `settings.html`.
 *
 * Two globals, because Settings does two unrelated things. Everything it is
 * *for* is `window.devhubSettings`, families no other page may ask
 * (`ipc/settings.ts`): read the config, save it against the revision it was
 * drafted from, reload, re-resolve the runtimes, reach the two diagnostics
 * affordances. `window.devhub` carries only what every DevHub page has — the
 * palette this window wears, a crash of the page told to main
 * (`PageBoundary`), a failure's 「詳細をコピー」 (`writeClipboard`), and a
 * press's command (`runCommandLine`: Theme:
 * Preview… is `preview_color_theme`, a browser's passwords brought in
 * `import_from_browser`). It reaches nothing else: this window
 * has no snapshot, no workspaces and no modal layer, and nothing about it
 * can spell them.
 */

import { contextBridge } from "electron";
import type { Bridge } from "../ipc/calls.js";
import { CLIPBOARD_CALLS } from "../ipc/clipboard.js";
import { COMMAND_RUN_CALLS } from "../ipc/commandLine.js";
import { EXTENSION_CALLS } from "../ipc/extensions.js";
import { PAGE_CALLS, WINDOW_KEY_CALLS } from "../ipc/page.js";
import { SECRET_CALLS } from "../ipc/secrets.js";
import { SETTINGS_CALLS, type SettingsApi } from "../ipc/settings.js";
import { TRUST_CALLS } from "../ipc/trust.js";
import { VOICE_SETUP_CALLS } from "../ipc/voice.js";
import { WEB_SIGN_IN_CALLS } from "../ipc/web.js";
import { familyBridge } from "./bridge.js";

const devhub: Bridge<typeof PAGE_CALLS> &
	Bridge<typeof WINDOW_KEY_CALLS> &
	Bridge<typeof COMMAND_RUN_CALLS> &
	Pick<Bridge<typeof CLIPBOARD_CALLS>, "writeClipboard"> = {
	...familyBridge(PAGE_CALLS),
	...familyBridge(WINDOW_KEY_CALLS),
	writeClipboard: familyBridge(CLIPBOARD_CALLS).writeClipboard,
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
