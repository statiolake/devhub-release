/**
 * The Task Manager window's bridge — `task-manager.html`.
 *
 * Two globals, as Settings has: `window.devhubTaskManager` is everything the
 * window is for (`ipc/taskManager.ts`) — a snapshot, and the things a row
 * can do — and `window.devhub` only the failure contract every DevHub page
 * has, and the copy of a failure's words. It reaches no projection, no workspaces and no modal layer.
 */

import { contextBridge } from "electron";
import { TASK_MANAGER_CALLS } from "../ipc/taskManager.js";
import { familyBridge, windowPageBridge } from "./bridge.js";

contextBridge.exposeInMainWorld("devhub", windowPageBridge());
contextBridge.exposeInMainWorld(
	"devhubTaskManager",
	familyBridge(TASK_MANAGER_CALLS),
);
