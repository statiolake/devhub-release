/**
 * The Token Manager window's bridge — `token-manager.html`.
 *
 * Two globals, as the Task Manager has: `window.devhubTokenManager` is
 * everything the window is for (`ipc/tokenManager.ts`) — a token report, its
 * copy, closing — and `window.devhub` only the failure contract every DevHub
 * page has, and the copy of a failure's words.
 */

import { contextBridge } from "electron";
import { CLIPBOARD_CALLS } from "../ipc/clipboard.js";
import { PAGE_CALLS, WINDOW_KEY_CALLS } from "../ipc/page.js";
import { TOKEN_MANAGER_CALLS } from "../ipc/tokenManager.js";
import { familyBridge } from "./bridge.js";

contextBridge.exposeInMainWorld("devhub", {
	...familyBridge(PAGE_CALLS),
	...familyBridge(WINDOW_KEY_CALLS),
	// A failure's 「詳細をコピー」.
	writeClipboard: familyBridge(CLIPBOARD_CALLS).writeClipboard,
});
contextBridge.exposeInMainWorld(
	"devhubTokenManager",
	familyBridge(TOKEN_MANAGER_CALLS),
);
