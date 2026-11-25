/**
 * The Token Manager window's bridge — `token-manager.html`.
 *
 * Two globals, as the Task Manager has: `window.devhubTokenManager` is
 * everything the window is for (`ipc/tokenManager.ts`) — a token report, its
 * copy, closing — and `window.devhub` only the failure contract every DevHub
 * page has.
 */

import { contextBridge, ipcRenderer } from "electron";
import { CHANNELS, type TokenManagerPageBridge } from "../ipc/contract.js";
import type { AppError } from "../ipc/appShell.js";
import {
	TOKEN_MANAGER_CHANNELS,
	type TokenManagerApi,
} from "../ipc/tokenManager.js";
import {
	TOKEN_USAGE_CHANNELS,
	type TokenQueryWire,
	type TokenReportWire,
	type TokenView,
} from "../ipc/tokenUsage.js";
import { on, pageBridge } from "./bridge.js";

const devhub: TokenManagerPageBridge = {
	...pageBridge(),
	onNativeError: (listener) => on<AppError>(CHANNELS.nativeError, listener),
};

const devhubTokenManager: TokenManagerApi = {
	tokens: (query: TokenQueryWire) =>
		ipcRenderer.invoke(
			TOKEN_USAGE_CHANNELS.report,
			query,
		) as Promise<TokenReportWire>,
	copyTokens: (query: TokenQueryWire, view: TokenView) =>
		ipcRenderer.invoke(TOKEN_USAGE_CHANNELS.copy, query, view) as Promise<void>,
	close: () =>
		ipcRenderer.invoke(TOKEN_MANAGER_CHANNELS.close) as Promise<void>,
};

contextBridge.exposeInMainWorld("devhub", devhub);
contextBridge.exposeInMainWorld("devhubTokenManager", devhubTokenManager);
