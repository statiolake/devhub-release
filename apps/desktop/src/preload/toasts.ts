/**
 * The notices' bridge — `toasts.html`.
 *
 * The smallest bridge DevHub has, and deliberately: a notice is about DevHub,
 * and nothing about DevHub's model is needed to draw one. There is no
 * snapshot here, no appearance, no workspaces: the toasts main's notice board
 * holds, and the gestures on them. See `ToastsBridge`, and
 * `shell/toasts/ToastsApp.tsx`.
 */

import { contextBridge, ipcRenderer } from "electron";
import {
	CHANNELS,
	type NoticeSettingsWire,
	type ToastWire,
	type ToastsBridge,
} from "../ipc/contract.js";
import { on, pageBridge, writeClipboard } from "./bridge.js";

const api: ToastsBridge = {
	...pageBridge(),

	onNotices: (listener) => on<readonly ToastWire[]>(CHANNELS.notices, listener),
	onNoticeSettings: (listener) =>
		on<NoticeSettingsWire>(CHANNELS.noticeSettings, listener),

	act: (id, index) => {
		ipcRenderer.send(CHANNELS.noticeAct, id, index);
	},
	hide: (id, reason) => {
		ipcRenderer.send(CHANNELS.noticeHide, id, reason);
	},
	seen: (id) => {
		ipcRenderer.send(CHANNELS.noticeSeen, id);
	},
	reportToastsSize: (size) => {
		ipcRenderer.send(CHANNELS.toastsSize, size);
	},
	reportListening: () => {
		ipcRenderer.send(CHANNELS.noticesListening);
	},
	writeClipboard,
};

contextBridge.exposeInMainWorld("devhub", api);
