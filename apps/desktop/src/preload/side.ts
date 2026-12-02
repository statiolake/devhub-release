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
	EXTENSION_HOST_PORT_MESSAGE,
	type ExtensionHostEndWire,
} from "../ipc/extensionHost.js";
import {
	CHANNELS,
	type ContextMenuRequestWire,
	type EditorThemeWire,
	type ReviewAction,
	type ReviewFileWire,
	type ReviewWire,
	type SideAction,
	type SideBridge,
	type SideWire,
} from "../ipc/contract.js";
import {
	on,
	onCurrent,
	pageBridge,
	webFramesBridge,
	writeClipboard,
} from "./bridge.js";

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
	showContextMenu: (request: ContextMenuRequestWire) =>
		ipcRenderer.invoke(CHANNELS.showContextMenu, request) as Promise<
			string | undefined
		>,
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
	askPage: (request) =>
		ipcRenderer.invoke(CHANNELS.askSidePage, request) as Promise<
			number | string
		>,
	startSidePages: () => {
		ipcRenderer.send(CHANNELS.startSidePages);
	},
	// As the Editor page's: no theme before main's first publication.
	onEditorTheme: (listener) =>
		onCurrent<EditorThemeWire | null>(
			CHANNELS.getEditorTheme,
			CHANNELS.editorThemeChanged,
			(theme) => {
				if (theme !== null) listener(theme);
			},
		),
	writeClipboard,
	frames: webFramesBridge(),
};

// A port cannot cross the context bridge: the area's end to the UI host is
// posted into the page's own world as it comes (XT6).
ipcRenderer.on(
	CHANNELS.extensionHostPort,
	(event, end: ExtensionHostEndWire) => {
		const port = event.ports[0];
		if (port === undefined) return;
		window.postMessage({ type: EXTENSION_HOST_PORT_MESSAGE, end }, "*", [port]);
	},
);

contextBridge.exposeInMainWorld("devhub", api);
