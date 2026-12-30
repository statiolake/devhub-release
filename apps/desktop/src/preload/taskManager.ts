import { contextBridge } from "electron";
import { TASK_MANAGER_CALLS } from "../ipc/taskManager.js";
import { familyBridge, windowPageBridge } from "./bridge.js";

contextBridge.exposeInMainWorld("devhub", windowPageBridge());
contextBridge.exposeInMainWorld(
	"devhubTaskManager",
	familyBridge(TASK_MANAGER_CALLS),
);
