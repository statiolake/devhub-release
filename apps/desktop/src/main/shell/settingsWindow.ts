/**
 * The Settings window: one, as there is one config file. Its page is
 * `settings.html`, answered here.
 */

import {
	type TrustSettingsApi,
	TRUST_CALLS,
	type TrustFolderListingWire,
	type TrustGrantWire,
	type TrustMachineWire,
} from "../../ipc/trust.js";
import type { WorkspaceId } from "../../model/ids.js";
import type { KeyState } from "../../model/apiKey.js";
import type { MachineId } from "../../model/machineId.js";
import type { TrustUnit } from "../../model/trust.js";
import { SECRET_CALLS } from "../../ipc/secrets.js";
import type { SecretDesk } from "../secrets/secretDesk.js";
import { randomUUID } from "node:crypto";
import { electron } from "../electron.js";
import { answerCalls, pageIpc, readout, requestFailure } from "../pageIpc.js";
import { openWithSystem } from "./systemHandoff.js";
import { WINDOW_TITLES } from "../../model/windowTitles.js";
import {
	type PreviousExit,
	SETTINGS_CALLS,
	type SettingsAnswer,
	type SettingsRead,
	type SettingsSnapshotWire,
	type SettingsThemesWire,
} from "../../ipc/settings.js";
import { loosenedByReset } from "../../model/configPermissions.js";
import { goneByReset } from "../../model/settingsGone.js";
import { maskConfig } from "../../model/configSecrets.js";
import { resolveAgentPrograms, resolveRuntimes } from "./runtimes.js";
import {
	loginEnvironmentSaid,
	type LoginEnvironment,
	type childEnvironmentMade,
} from "./loginEnvironment.js";
import type { RunningSettings } from "./runningSettings.js";
import type { ExtensionPresses } from "../extensions/presses.js";
import { EXTENSION_CALLS } from "../../ipc/extensions.js";

export type SettingsSecretsHost = Pick<
	SecretDesk,
	| "list"
	| "save"
	| "remove"
	| "register"
	| "dismiss"
	| "openMakeAt"
	| "onChanged"
>;

import { changed } from "../pageStates.js";
import { isQuitting } from "./lifecycle.js";
import { PageWindow } from "./pageWindow.js";
import {
	type SettingsSection,
	settingsPlace,
} from "../../model/settingsSections.js";
import type { TerminalSocket } from "./terminalSocket.js";
import type { GitTrusts } from "./gitTrust.js";
import type { WorkspaceSettings } from "../extensionHosts/workspaceSettings.js";
import type { FolderTrust } from "../trust/folderTrust.js";

export interface SettingsHost {
	readonly settings: RunningSettings;
	readonly logDirectory: string;
	readonly preloadPath: string;
	previousExit(): PreviousExit;
	/**
	 * The environment DevHub resolves its runtimes and launches its children in:
	 * what Settings shows as resolved is what the app uses, not what a shell finds
	 * for the person reading it.
	 */
	readonly launchEnvironment: typeof childEnvironmentMade;
	loginEnvironment(): Promise<LoginEnvironment>;
	readonly preflightSocket: TerminalSocket["preflight"];
	readonly changeSocket: TerminalSocket["change"];
	readonly themes?: SettingsThemesHost;
	readonly trust?: SettingsTrustHost;
	readonly secrets?: SettingsSecretsHost;
	readonly extensions?: Pick<
		ExtensionPresses,
		"read" | "look" | "press" | "putAway"
	>;
	/** Never the key; undefined: none named, or nothing known yet. */
	claudeApiKeyState?(): KeyState | undefined;
	readApiKeyAgain?(): Promise<void>;
}

export interface SettingsTrustHost
	extends Pick<TrustSettingsApi, "trustParent" | "askGitFolder"> {
	grants(): readonly TrustGrantWire[];
	readonly revoke: FolderTrust["revoke"];
	readonly onChanged: FolderTrust["onChanged"];
	machines(): readonly TrustMachineWire[];
	browse(
		machine: MachineId,
		path: string | undefined,
	): Promise<TrustFolderListingWire>;
	readonly untrusted: WorkspaceSettings["untrusted"];
	onUntrustedChanged(listener: () => void): () => void;
	/** Trust what `workspace`'s files wait for, when it is still `unit`. */
	trustWaiting(workspaceId: WorkspaceId, unit: TrustUnit): void;
	readonly gitFolders: GitTrusts["list"];
	onGitFoldersChanged(listener: () => void): () => void;
}

/** `part` of the host; without it, throws `without`. */
function required<Part extends keyof SettingsHost>(
	part: Part,
	without: string,
): NonNullable<SettingsHost[Part]> {
	const found = requireHost()[part];
	if (found === undefined || found === null) throw new Error(without);
	return found;
}

const requireTrust = () =>
	required("trust", "workspace trust is not available here");

const requireSecrets = () =>
	required("secrets", "the secrets page is not available here");

const requireExtensions = () =>
	required("extensions", "extensions are not available here");

export interface SettingsThemesHost {
	themes(): Promise<SettingsThemesWire>;
	/** A theme worn for the session only goes, as with a save. */
	revertTemporary(): void;
}

const requireThemes = () =>
	required("themes", "the colour themes are not available here");

let host: SettingsHost | undefined;
let revision = 0;
/** The page is reading the next key itself (`SETTINGS_CALLS.recordKeys`). */
let recordingKeys = false;
const runId = randomUUID();

export const settingsWindow = new PageWindow({
	page: "settings",
	title: WINDOW_TITLES.settings,
	label: "設定",
	// Sized by what the widest screen needs: the source list, plus an inspector
	// wide enough that a label, its control and what the control resolved to sit
	// on one line. Below the minimum the inspector wraps resolved paths, and the
	// two columns stop being worth having.
	width: 880,
	height: 640,
	minWidth: 740,
	minHeight: 540,
	loading: () => {
		recordingKeys = false;
	},
	// What is not in the file may have changed meanwhile: a missing program is
	// installed now.
	focused: publishSettingsSnapshot,
	closed: () => {
		recordingKeys = false;
		host?.secrets?.dismiss();
	},
});

export function installSettingsWindow(next: SettingsHost): void {
	host = next;
	registerIpc();
	// It changes under the window too: an Agent's question answered, a migration
	// settled.
	const { trust } = next;
	trust?.onChanged(() => changed(TRUST_CALLS.onGrants));
	trust?.onUntrustedChanged(() => changed(TRUST_CALLS.onUntrusted));
	trust?.onGitFoldersChanged(() => changed(TRUST_CALLS.onGitFolders));
	next.secrets?.onChanged(() => changed(SECRET_CALLS.onSecrets));
}

function requireHost(): SettingsHost {
	if (!host) {
		throw new Error("the Settings window was used before it was installed");
	}
	return host;
}

/**
 * Open Settings, or close it when it is in front. Asked for a section it is
 * shown at it, and never closed; `language`: the server of the Editor's section
 * to add.
 */
export function openSettingsWindow(
	section?: SettingsSection,
	language?: string,
): void {
	const { preloadPath } = requireHost();
	if (section === undefined) {
		settingsWindow.toggle(preloadPath);
		return;
	}
	const place = settingsPlace(section, language);
	settingsWindow.tell(SETTINGS_CALLS.onShowSection, place);
	settingsWindow.show(preloadPath, place);
}

export function settingsWindowRecordsKeys(
	contents: Electron.WebContents,
): boolean {
	return recordingKeys && contents === settingsWindow.contents();
}

export function publishSettingsSnapshot(): void {
	revision += 1;
	changed(SETTINGS_CALLS.onSnapshot);
}

async function readSettings(): Promise<SettingsRead> {
	const read = revision;
	return {
		revision: read,
		...(await readout(SETTINGS_CALLS.onSnapshot, buildSnapshot)),
	};
}

/** What came of `act`: how the settings stand after it, and why it was not done. */
async function answered(
	call: { readonly channel: string },
	act: () => Promise<unknown>,
): Promise<SettingsAnswer> {
	const refused = await act().then(
		() => undefined,
		(error: unknown) => requestFailure(error, call.channel).wire,
	);
	publishSettingsSnapshot();
	return {
		...(await readSettings()),
		...(refused === undefined ? {} : { refused }),
	};
}

/**
 * What "Copy Diagnostics" copies. People paste it into issues, so it holds
 * nothing that can name the person: not the config, whose agent profiles carry
 * environment values, nor where a program or the log is.
 */
export function diagnosticsText({
	diagnostics: { runId, previousExit },
	runtime,
	diagnostic,
}: Pick<
	SettingsSnapshotWire,
	"diagnostics" | "runtime" | "diagnostic"
>): string {
	return JSON.stringify(
		{
			runId,
			previousExit,
			programs: Object.fromEntries(
				Object.entries(runtime.resolved).map(([name, { kind }]) => [
					name,
					kind,
				]),
			),
			configDiagnostic: diagnostic?.code,
		},
		undefined,
		2,
	);
}

async function buildSnapshot(): Promise<SettingsSnapshotWire> {
	const settings = requireHost();
	const searchPath = (await settings.launchEnvironment())["PATH"] ?? "";
	const login = await settings.loginEnvironment();
	const loaded = settings.settings.editing();
	const [resolved, agentPrograms] = await Promise.all([
		resolveRuntimes(
			loaded.config.runtimes,
			loaded.config.terminal.shell,
			searchPath,
		),
		resolveAgentPrograms(loaded.config.agent_profiles, searchPath),
	]);
	const diagnostic = settings.settings.diagnostic();
	const pending = settings.settings.pending;
	return {
		// Never a key the file gives as plain text: the mark in its place keeps
		// it as written when the page sends it back (`RunningSettings.take`).
		config: maskConfig(loaded.config),
		runtime: {
			resolved,
			agentPrograms,
			loginEnvironment: loginEnvironmentSaid(login).shown,
			...(() => {
				const claudeApiKey = settings.claudeApiKeyState?.();
				return claudeApiKey === undefined ? {} : { claudeApiKey };
			})(),
		},
		diagnostics: {
			runId,
			previousExit: settings.previousExit(),
		},
		diagnostic,
		leftOut: settings.settings.leftOut(),
		unreadFiles: settings.settings.unreadFiles(),
		loosens: loosenedByReset(loaded.config),
		made: goneByReset(loaded.config),
		...(pending === undefined
			? {}
			: { pending: { revision: pending.revision, lines: pending.lines } }),
	};
}

function registerIpc(): void {
	const ipc = pageIpc();
	answerCalls(
		ipc,
		SETTINGS_CALLS,
		{
			onSnapshot: readSettings,
			change: (change) =>
				answered(SETTINGS_CALLS.change, () =>
					requireHost().settings.take(change),
				),
			reload: () =>
				answered(SETTINGS_CALLS.reload, async () => {
					const settings = requireHost();
					await settings.settings.check();
					// Reloading is going back to what the file says, theme included, even when
					// the file has not changed.
					settings.themes?.revertTemporary();
				}),
			acceptPending: (revision) =>
				answered(SETTINGS_CALLS.acceptPending, () =>
					requireHost().settings.acceptPending(revision),
				),
			recheck: () => answered(SETTINGS_CALLS.recheck, () => Promise.resolve()),
			recordKeys: (recording) => {
				recordingKeys = recording;
			},
			openLogFolder: async () => {
				await openWithSystem(requireHost().logDirectory);
			},
			copyDiagnostics: async () => {
				await electron.clipboard.writeText(
					diagnosticsText(await buildSnapshot()),
				);
			},
			socketPreflight: async (requested) => {
				const settings = requireHost();
				return await settings.preflightSocket(requested);
			},
			// The name is saved only once the sessions have moved: a file naming a
			// socket the app is not on is a lie the next launch believes.
			socketApply: (requested) =>
				answered(SETTINGS_CALLS.socketApply, async () => {
					const settings = requireHost();
					// A save refused after the sessions moved leaves them on a socket the file
					// does not name.
					settings.settings.checkWritable();
					await settings.changeSocket(requested);
					await settings.settings.change((config) => ({
						...config,
						runtimes: { ...config.runtimes, tmux_socket_name: requested },
					}));
				}),
			close: () => {
				settingsWindow.close();
			},
			stays: () => {
				if (!isQuitting()) return;
				console.warn(
					"[devhub] quit: a change made in Settings was not saved: the file could not take it",
				);
				settingsWindow.end();
			},
			themes: () => requireThemes().themes(),
		},
		() => settingsWindow.contents(),
	);
	answerCalls(
		ipc,
		EXTENSION_CALLS,
		{
			onExtensions: () =>
				readout(EXTENSION_CALLS.onExtensions, () => requireExtensions().read()),
			look: () => requireExtensions().look(),
			press: (presses) => requireExtensions().press(presses),
			putAway: (repository) => requireExtensions().putAway(repository),
		},
		() => settingsWindow.contents(),
	);
	answerCalls(
		ipc,
		SECRET_CALLS,
		{
			onSecrets: () =>
				readout(SECRET_CALLS.onSecrets, () => requireSecrets().list()),
			readAgain: () => changed(SECRET_CALLS.onSecrets),
			save: (request) => requireSecrets().save(request),
			remove: (ref) => requireSecrets().remove(ref),
			register: (ref) => requireSecrets().register(ref),
			dismiss: () => requireSecrets().dismiss(),
			readApiKeyAgain: () => {
				const { readApiKeyAgain } = requireHost();
				if (readApiKeyAgain === undefined)
					throw new Error("reading the API key again is not available here");
				return readApiKeyAgain();
			},
			openMakeAt: (ref) => requireSecrets().openMakeAt(ref),
		},
		() => settingsWindow.contents(),
	);
	answerCalls(
		ipc,
		TRUST_CALLS,
		{
			onGrants: () => requireTrust().grants(),
			revoke: (id) => requireTrust().revoke(id),
			machines: () => requireTrust().machines(),
			browse: (machine, path) => requireTrust().browse(machine, path),
			trustParent: (machine, path) => requireTrust().trustParent(machine, path),
			onUntrusted: () => requireTrust().untrusted(),
			trustWaiting: (workspaceId, unit) =>
				requireTrust().trustWaiting(workspaceId, unit),
			onGitFolders: () => requireTrust().gitFolders(),
			askGitFolder: (machine, folder) =>
				requireTrust().askGitFolder(machine, folder),
		},
		() => settingsWindow.contents(),
	);
}
