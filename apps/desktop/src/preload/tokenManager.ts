/**
 * The Token Manager window's bridge — `token-manager.html`.
 *
 * Two globals, as the Task Manager has: `window.devhubTokenManager` is
 * everything the window is for (`ipc/tokenManager.ts`) — a token report, its
 * copy, closing — and `window.devhub` only the failure contract every DevHub
 * page has, and the copy of a failure's words.
 */

import { contextBridge } from "electron";
import { TOKEN_MANAGER_CALLS } from "../ipc/tokenManager.js";
import { familyBridge, windowPageBridge } from "./bridge.js";

contextBridge.exposeInMainWorld("devhub", windowPageBridge());
contextBridge.exposeInMainWorld(
	"devhubTokenManager",
	familyBridge(TOKEN_MANAGER_CALLS),
);
