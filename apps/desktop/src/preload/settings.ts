/**
 * The Settings window's bridge — `settings.html`.
 *
 * Two globals, because Settings does two unrelated things. Everything it is
 * *for* is `window.devhubSettings` and its own channel namespace
 * (`ipc/settings.ts`): read the config, save it against the revision it was
 * drafted from, reload, re-resolve the runtimes, reach the two diagnostics
 * affordances. `window.devhub` carries only what every DevHub page has — the
 * palette this window wears, a crash of the page told to main
 * (`PageBoundary`), and a press's command (`runCommandLine`: Theme:
 * Preview… is `preview_color_theme`). It reaches nothing else: this window
 * has no snapshot, no workspaces and no modal layer, and nothing about it
 * can spell them.
 */

import { contextBridge, ipcRenderer } from "electron";
import type { CommandRunBridge, PageBridge } from "../ipc/contract.js";
import {
	SETTINGS_CHANNELS,
	type SettingsApi,
	type SettingsResetRequestWire,
	type SettingsSaveRequestWire,
	type SettingsSectionWire,
	type SettingsSnapshot,
	type SettingsSocketPreflightWire,
	type SettingsThemesWire,
} from "../ipc/settings.js";
import { commandRunBridge, on, pageBridge } from "./bridge.js";
import { voiceSetupApi } from "./voice.js";
import type { RuntimeId } from "../model/domain.js";
import {
	EXTENSION_CHANNELS,
	type ExtensionInstalledWire,
	type ExtensionStatusWire,
	type UpdateAsk,
} from "../ipc/extensions.js";
import {
	TRUST_CHANNELS,
	type TrustFolderListingWire,
	type TrustGrantWire,
	type TrustMachineWire,
} from "../ipc/trust.js";
import {
	WEB_CHANNELS,
	type WebCodeWire,
	type WebResult,
	type WebStatusWire,
} from "../ipc/web.js";

const devhub: PageBridge & CommandRunBridge = {
	...pageBridge(),
	...commandRunBridge(),
};

const devhubSettings: SettingsApi = {
	getSnapshot: () =>
		ipcRenderer.invoke(
			SETTINGS_CHANNELS.getSnapshot,
		) as Promise<SettingsSnapshot>,
	save: (request: SettingsSaveRequestWire) =>
		ipcRenderer.invoke(
			SETTINGS_CHANNELS.save,
			request,
		) as Promise<SettingsSnapshot>,
	resetScope: (request: SettingsResetRequestWire) =>
		ipcRenderer.invoke(
			SETTINGS_CHANNELS.resetScope,
			request,
		) as Promise<SettingsSnapshot>,
	reload: () =>
		ipcRenderer.invoke(SETTINGS_CHANNELS.reload) as Promise<SettingsSnapshot>,
	recheck: () =>
		ipcRenderer.invoke(SETTINGS_CHANNELS.recheck) as Promise<SettingsSnapshot>,
	openLogFolder: () =>
		ipcRenderer.invoke(SETTINGS_CHANNELS.openLogFolder) as Promise<void>,
	copyDiagnostics: () =>
		ipcRenderer.invoke(SETTINGS_CHANNELS.copyDiagnostics) as Promise<void>,
	socketPreflight: (socketName: string) =>
		ipcRenderer.invoke(
			SETTINGS_CHANNELS.socketPreflight,
			socketName,
		) as Promise<SettingsSocketPreflightWire>,
	socketApply: (socketName: string) =>
		ipcRenderer.invoke(
			SETTINGS_CHANNELS.socketApply,
			socketName,
		) as Promise<SettingsSnapshot>,
	close: () => ipcRenderer.invoke(SETTINGS_CHANNELS.close) as Promise<void>,
	onChanged: (listener) =>
		on<SettingsSnapshot>(SETTINGS_CHANNELS.changed, listener),
	onShowSection: (listener) =>
		on<SettingsSectionWire>(SETTINGS_CHANNELS.showSection, listener),
	themes: () =>
		ipcRenderer.invoke(SETTINGS_CHANNELS.themes) as Promise<SettingsThemesWire>,
	voice: voiceSetupApi,
	trust: {
		list: () =>
			ipcRenderer.invoke(TRUST_CHANNELS.list) as Promise<
				readonly TrustGrantWire[]
			>,
		revoke: (id: string) =>
			ipcRenderer.invoke(TRUST_CHANNELS.revoke, id) as Promise<
				readonly TrustGrantWire[]
			>,
		onChanged: (listener) =>
			on<readonly TrustGrantWire[]>(TRUST_CHANNELS.changed, listener),
		machines: () =>
			ipcRenderer.invoke(TRUST_CHANNELS.machines) as Promise<
				readonly TrustMachineWire[]
			>,
		browse: (machine: RuntimeId, path?: string) =>
			ipcRenderer.invoke(
				TRUST_CHANNELS.browse,
				machine,
				path,
			) as Promise<TrustFolderListingWire>,
		trustParent: (machine: RuntimeId, path: string) =>
			ipcRenderer.invoke(TRUST_CHANNELS.trustParent, machine, path) as Promise<
				readonly TrustGrantWire[]
			>,
	},
	extensions: {
		status: (updates: UpdateAsk) =>
			ipcRenderer.invoke(EXTENSION_CHANNELS.status, updates) as Promise<
				readonly ExtensionStatusWire[]
			>,
		install: (repository: string, tag: string) =>
			ipcRenderer.invoke(
				EXTENSION_CHANNELS.install,
				repository,
				tag,
			) as Promise<ExtensionInstalledWire>,
		allow: (repository: string, tag: string) =>
			ipcRenderer.invoke(EXTENSION_CHANNELS.allow, repository, tag) as Promise<
				readonly ExtensionStatusWire[]
			>,
		retry: (repository: string) =>
			ipcRenderer.invoke(EXTENSION_CHANNELS.retry, repository) as Promise<
				readonly ExtensionStatusWire[]
			>,
	},
	web: {
		status: () =>
			ipcRenderer.invoke(WEB_CHANNELS.status) as Promise<WebStatusWire>,
		showCode: () =>
			ipcRenderer.invoke(WEB_CHANNELS.showCode) as Promise<
				WebResult<WebCodeWire>
			>,
		signOutAll: () =>
			ipcRenderer.invoke(WEB_CHANNELS.signOutAll) as Promise<
				WebResult<WebStatusWire>
			>,
	},
};

contextBridge.exposeInMainWorld("devhub", devhub);
contextBridge.exposeInMainWorld("devhubSettings", devhubSettings);
