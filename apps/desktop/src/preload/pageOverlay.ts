/**
 * A browser page's overlay's bridge. Which page it is over is main's to know:
 * nothing here names one.
 */

import { contextBridge } from "electron";
import { PAGE_CALLS } from "../ipc/page.js";
import { PAGE_OVERLAY_CALLS } from "../ipc/pageOverlay.js";
import { familyBridge } from "./bridge.js";

contextBridge.exposeInMainWorld("devhub", familyBridge(PAGE_CALLS));
contextBridge.exposeInMainWorld(
	"devhubPageOverlay",
	familyBridge(PAGE_OVERLAY_CALLS),
);
