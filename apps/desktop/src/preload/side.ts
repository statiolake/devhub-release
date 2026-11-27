/**
 * A right area's bridge — `side.html#<workspace id>`: the tab strip, the
 * browser's toolbar and what the browser says. See `SideBridge`.
 *
 * Which Workspace's area this page draws is its fragment; main answers by
 * the asking page (`sender`), so the page never names a Workspace it does
 * not draw.
 */

import { contextBridge, ipcRenderer } from "electron";
import {
	CHANNELS,
	type ReviewAction,
	type ReviewFileWire,
	type ReviewWire,
	type SideAction,
	type SideBridge,
	type SideWire,
} from "../ipc/contract.js";
import { on, pageBridge } from "./bridge.js";

const api: SideBridge = {
	...pageBridge(),
	getSide: () => ipcRenderer.invoke(CHANNELS.getSide) as Promise<SideWire>,
	onSide: (listener) => on<SideWire>(CHANNELS.sideChanged, listener),
	act: (action: SideAction) =>
		ipcRenderer.invoke(CHANNELS.sideAct, action) as Promise<void>,
	reportChromeHeight: (height) => {
		ipcRenderer.send(CHANNELS.sideChromeHeight, height);
	},
	onFocusAddress: (listener) =>
		on<undefined>(CHANNELS.sideFocusAddress, () => listener()),
	getReview: () =>
		ipcRenderer.invoke(CHANNELS.getReview) as Promise<ReviewWire>,
	onReview: (listener) => on<ReviewWire>(CHANNELS.reviewChanged, listener),
	getReviewFile: (path, view) =>
		ipcRenderer.invoke(
			CHANNELS.getReviewFile,
			path,
			view,
		) as Promise<ReviewFileWire>,
	reviewAct: (action: ReviewAction) =>
		ipcRenderer.invoke(CHANNELS.reviewAct, action) as Promise<void>,
};

contextBridge.exposeInMainWorld("devhub", api);
