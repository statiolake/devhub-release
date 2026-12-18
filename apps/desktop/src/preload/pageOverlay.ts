/**
 * A browser page's overlay's bridge — `page-overlay.html`
 * (`main/browser/tabViews.ts`, rule e).
 *
 * Two globals, as the Task Manager has: `window.devhubPageOverlay` is all
 * the overlay is for — what to draw, and what the person did on it — and
 * `window.devhub` only the failure contract and the theme every DevHub page
 * has. Which page it is over is main's to know: nothing here names one.
 */

import { contextBridge, ipcRenderer } from "electron";
import {
	CHANNELS,
	type PageBridge,
	type PageOverlayAct,
	type PageOverlayApi,
	type PageOverlayWire,
} from "../ipc/contract.js";
import { on, pageBridge } from "./bridge.js";

const devhub: PageBridge = pageBridge();

const devhubPageOverlay: PageOverlayApi = {
	onOverlay: (listener) => on<PageOverlayWire>(CHANNELS.pageOverlay, listener),
	act: (act: PageOverlayAct) =>
		ipcRenderer.invoke(CHANNELS.pageOverlayAct, act) as Promise<void>,
};

contextBridge.exposeInMainWorld("devhub", devhub);
contextBridge.exposeInMainWorld("devhubPageOverlay", devhubPageOverlay);
