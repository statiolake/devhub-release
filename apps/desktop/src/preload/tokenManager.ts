import { contextBridge } from "electron";
import { TOKEN_MANAGER_CALLS } from "../ipc/tokenManager.js";
import { familyBridge, windowPageBridge } from "./bridge.js";

contextBridge.exposeInMainWorld("devhub", windowPageBridge());
contextBridge.exposeInMainWorld(
	"devhubTokenManager",
	familyBridge(TOKEN_MANAGER_CALLS),
);
