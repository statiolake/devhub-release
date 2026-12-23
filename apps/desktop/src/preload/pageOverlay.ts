/**
 * A browser page's overlay's bridge — `page-overlay.html`
 * (`main/browser/tabViews.ts`, rule e).
 *
 * Two globals, as the Task Manager has: `window.devhubPageOverlay` is all
 * the overlay is for — what to draw, and what the person did on it — and
 * `window.devhub` only the failure contract and the theme every DevHub page
 * has. Which page it is over is main's to know: nothing here names one.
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
