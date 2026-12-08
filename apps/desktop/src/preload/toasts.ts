/**
 * The notices' bridge — `toasts.html`.
 *
 * The smallest bridge DevHub has, and deliberately: a notice is about DevHub,
 * and nothing about DevHub's model is needed to draw one. There is no
 * snapshot here, no appearance, no workspaces. See `ToastsBridge`, and
 * `shell/toasts/ToastsApp.tsx`.
 */

import { contextBridge, ipcRenderer } from "electron";
import {
	CHANNELS,
	type AppConditionWire,
	type MenuCommand,
	type NoticeHistoryCommandWire,
	type NoticeSettingsWire,
	type ToastsBridge,
} from "../ipc/contract.js";
import type { AppError, NoticeRetiredWire } from "../ipc/appShell.js";
import { on, openSettings, pageBridge, writeClipboard } from "./bridge.js";

const api: ToastsBridge = {
	...pageBridge(),

	onNativeError: (listener) => on<AppError>(CHANNELS.nativeError, listener),
	onAppCondition: (listener) =>
		on<AppConditionWire>(CHANNELS.appCondition, listener),
	onActionStarted: (listener) => on<void>(CHANNELS.actionStarted, listener),
	onMenuCommand: (listener) => on<MenuCommand>(CHANNELS.menuCommand, listener),
	onNoticeSettings: (listener) =>
		on<NoticeSettingsWire>(CHANNELS.noticeSettings, listener),
	onNoticeHistory: (listener) =>
		on<NoticeHistoryCommandWire>(CHANNELS.noticeHistory, listener),

	reportNoticeHistory: (entries) => {
		ipcRenderer.send(CHANNELS.reportNoticeHistory, entries);
	},
	reportNoticeRetired: (retired: NoticeRetiredWire) =>
		ipcRenderer.invoke(CHANNELS.noticeRetired, retired) as Promise<void>,
	reportToastsSize: (size) => {
		ipcRenderer.send(CHANNELS.toastsSize, size);
	},
	retryApp: (identity, token) => {
		ipcRenderer.send(CHANNELS.retryApp, identity, token);
	},
	conditionAction: (source, action) => {
		ipcRenderer.send(CHANNELS.conditionAction, { source, action });
	},
	reportListening: () => {
		ipcRenderer.send(CHANNELS.noticesListening);
	},
	openSettings,
	openMicrophoneSettings: () =>
		ipcRenderer.invoke(CHANNELS.openMicrophoneSettings) as Promise<void>,
	writeClipboard,
};

contextBridge.exposeInMainWorld("devhub", api);
