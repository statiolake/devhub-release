/**
 * The Task Manager window's bridge — `task-manager.html`.
 *
 * Two globals, as Settings has: `window.devhubTaskManager` is everything the
 * window is for (`ipc/taskManager.ts`) — a snapshot, and the things a row
 * can do — and `window.devhub` only the failure contract every DevHub page
 * has, and the copy of a failure's words. It reaches no projection, no workspaces and no modal layer.
 */

import { contextBridge } from "electron";
import { CLIPBOARD_CALLS } from "../ipc/clipboard.js";
import { PAGE_CALLS, WINDOW_KEY_CALLS } from "../ipc/page.js";
import { TASK_MANAGER_CALLS } from "../ipc/taskManager.js";
import { familyBridge } from "./bridge.js";

contextBridge.exposeInMainWorld("devhub", {
	...familyBridge(PAGE_CALLS),
	...familyBridge(WINDOW_KEY_CALLS),
	// A failure's 「詳細をコピー」.
	writeClipboard: familyBridge(CLIPBOARD_CALLS).writeClipboard,
});
contextBridge.exposeInMainWorld(
	"devhubTaskManager",
	familyBridge(TASK_MANAGER_CALLS),
);
