/**
 * The Settings window.
 *
 * A window of its own (`pageWindow.ts`), showing a page of its own,
 * `settings.html`.
 *
 * And the small IPC surface behind it: read the config, change it, reload, re-resolve the runtimes, and reach the
 * two diagnostics affordances.
 *
 * It is a singleton because there is one config file, and one window to look
 * at it in.
 */

import type { SocketPreflight } from "../../model/socketPreflight.js";
import type { MachineId } from "../../model/machineId.js";
import {
	type GitFolderWire,
	TRUST_CALLS,
	type UntrustedFolderWire,
	type TrustFolderListingWire,
	type TrustGrantWire,
	type TrustMachineWire,
	type TrustUnitWire,
} from "../../ipc/trust.js";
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
import {
	resolveAgentPrograms,
	resolveRuntimes,
	runtimeHealth,
} from "./runtimes.js";
import {
	loginEnvironmentSaid,
	type LoginEnvironment,
} from "./loginEnvironment.js";
import type { KeyStateWire } from "../../ipc/appShell.js";
import type { RunningSettings } from "./runningSettings.js";
import type { ExtensionPresses } from "../extensions/presses.js";
import { EXTENSION_CALLS } from "../../ipc/extensions.js";

/** シークレット's own: only what the page is answered with (`secretDesk.ts`). */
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

/** Where the log folder button opens, given the app's user-data directory. */
export { logDirectoryFor } from "../diagnostics/mainLog.js";
import { changed } from "../pageStates.js";
import { isQuitting } from "./lifecycle.js";
import { PageWindow } from "./pageWindow.js";
import {
	type SettingsSection,
	settingsPlace,
} from "../../model/settingsSections.js";

interface SettingsHost {
	/**
	 * The settings DevHub runs on, and the file they are in: what this window
	 * shows, and what it writes through, so a save is adopted by the one
	 * object everything else asks (`runningSettings.ts`).
	 */
	readonly settings: RunningSettings;
	readonly logDirectory: string;
	readonly preloadPath: string;
	previousExit(): PreviousExit;
	/**
	 * The one environment DevHub resolves its runtimes and launches its children
	 * in, and what became of the login-shell import that built it. Settings looks
	 * runtimes up in exactly this, so what it shows as resolved is what the app
	 * actually uses — not what a shell would find for the person reading it.
	 */
	launchEnvironment(): Promise<Readonly<Record<string, string | undefined>>>;
	loginEnvironment(): Promise<LoginEnvironment>;
	/** What the socket a person wants to move to looks like right now. */
	preflightSocket(socketName: string): Promise<SocketPreflight>;
	/** Move DevHub's terminal sessions onto that socket, or fail loudly. */
	changeSocket(socketName: string): Promise<void>;
	/** The colour themes; see `themeSettings.ts`. */
	readonly themes?: SettingsThemesHost;
	/** Workspace trust's remembered decisions (`trust/folderTrust.ts`). */
	readonly trust?: SettingsTrustHost;
	/** What DevHub remembers, for the シークレット page (`secrets/secretDesk.ts`). */
	readonly secrets?: SettingsSecretsHost;
	/** The extensions, and what is pressed on them (`main/extensions/presses.ts`). */
	readonly extensions?: Pick<
		ExtensionPresses,
		"read" | "look" | "press" | "putAway"
	>;
	/** What is known of Claude's API key, never the key; undefined: none named, or nothing yet. */
	claudeApiKeyState?(): KeyStateWire | undefined;
	/** The person's 「再試行」 on it (`AgentBilling.readKeyAgain`). */
	readApiKeyAgain?(): Promise<void>;
}

export interface SettingsTrustHost {
	grants(): readonly TrustGrantWire[];
	/** Throws for an id that is not remembered. */
	revoke(id: string): void;
	onChanged(listener: () => void): () => void;
	/** Where a parent grant can be added. */
	machines(): readonly TrustMachineWire[];
	/** A folder of a machine and its subfolders, for the folder picker. */
	browse(
		machine: MachineId,
		path: string | undefined,
	): Promise<TrustFolderListingWire>;
	/** Trust everything under a folder of a machine. */
	trustParent(machine: MachineId, path: string): Promise<void>;
	/** The open Workspaces whose own settings files are not read, for want of trust. */
	untrusted(): readonly UntrustedFolderWire[];
	onUntrustedChanged(listener: () => void): () => void;
	/** Trust what `workspace`'s files wait for, when it is still `unit`. */
	trustWaiting(workspace: string, unit: TrustUnitWire): void;
	/** The folders whose repository's own programs DevHub's git does not use. */
	gitFolders(): readonly GitFolderWire[];
	onGitFoldersChanged(listener: () => void): () => void;
	/** The question whether one of them is trusted, in the shell window. */
	askGitFolder(machine: MachineId, folder: string): Promise<void>;
}

function requireTrust(): SettingsTrustHost {
	const trust = requireHost().trust;
	if (!trust) throw new Error("workspace trust is not available here");
	return trust;
}

function requireSecrets(): SettingsSecretsHost {
	const secrets = requireHost().secrets;
	if (!secrets) throw new Error("the secrets page is not available here");
	return secrets;
}

function requireExtensions(): NonNullable<SettingsHost["extensions"]> {
	const extensions = requireHost().extensions;
	if (!extensions) throw new Error("extensions are not available here");
	return extensions;
}

export interface SettingsThemesHost {
	themes(): Promise<SettingsThemesWire>;
	/** Reload: a theme worn for the session only goes, as with a save. */
	revertTemporary(): void;
}

function requireThemes(): SettingsThemesHost {
	const themes = requireHost().themes;
	if (!themes) throw new Error("the colour themes are not available here");
	return themes;
}

let host: SettingsHost | undefined;
/** How many times what the page shows may have changed (`SettingsRead`). */
let revision = 0;
/** The Settings page is recording keys (`SETTINGS_CALLS.recordKeys`). */
let recordingKeys = false;
const sessionId = randomUUID();

export const settingsWindow = new PageWindow({
	page: "settings",
	title: WINDOW_TITLES.settings,
	label: "設定",
	// Sized by what the widest screen needs, which is a collection: the
	// source list, plus an inspector wide enough that a label, its control
	// and what the control resolved to sit on one line. Below the minimum
	// the inspector starts wrapping resolved paths, which is the point at
	// which the two columns stop being worth having.
	width: 880,
	height: 640,
	minWidth: 740,
	minHeight: 540,
	// A page loaded again records nothing, and the one before could not say so.
	loading: () => {
		recordingKeys = false;
	},
	// What is not in the file may have changed meanwhile: a program the page
	// said is missing is installed somewhere else.
	focused: publishSettingsSnapshot,
	closed: () => {
		recordingKeys = false;
		// Closed unanswered: nothing is waited for on it any more.
		host?.secrets?.dismiss();
	},
});

export function installSettingsWindow(next: SettingsHost): void {
	host = next;
	registerIpc();
	// What is trusted changes under the window too (an Agent's question
	// answered, a migration settled).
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
 * Open Settings — or, when Settings is already the window in front, close it.
 *
 * One chord, one command. `Cmd+Q Shift+,` is the key that puts this window on
 * screen, so it is the key that puts it away. The menu bar's File ▸ Close
 * Settings is the same close under a pointer, and there is deliberately no
 * second command for it — there is no state in which both would be offered.
 *
 * Asked for a section it is shown at it, and never closed; at `language`'s
 * server to add, of the Editor's.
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

/** Whether `contents` is the Settings page and it is recording keys. */
export function settingsWindowRecordsKeys(
	contents: Electron.WebContents,
): boolean {
	return recordingKeys && contents === settingsWindow.contents();
}

/** What the Settings page shows may have changed. */
export function publishSettingsSnapshot(): void {
	revision += 1;
	changed(SETTINGS_CALLS.onSnapshot);
}

/** How the settings stand, or why they cannot be said. */
async function readSettings(): Promise<SettingsRead> {
	const read = revision;
	return {
		revision: read,
		...(await readout(SETTINGS_CALLS.onSnapshot, buildSnapshot)),
	};
}

/** `act` done for the page, or not: how the settings stand after it, and why not. */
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
			health: runtimeHealth(resolved),
			loginEnvironment: loginEnvironmentSaid(login).shown,
			...(() => {
				const claudeApiKey = settings.claudeApiKeyState?.();
				return claudeApiKey === undefined ? {} : { claudeApiKey };
			})(),
		},
		diagnostics: {
			sessionId,
			logDirectory: settings.logDirectory,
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
					// The same read the watcher makes: an edit made outside DevHub
					// waits for the person's answer (the snapshot's `pending`), and one
					// DevHub cannot use is the one notice, said once.
					await settings.settings.check();
					// Reloading is going back to what the file says, theme included,
					// even when the file has not changed.
					settings.themes?.revertTemporary();
				}),
			// The person's answer to the diff of `revision`: a file changed
			// since is asked about again, in the snapshot.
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
				const settings = requireHost();
				const snapshot = await buildSnapshot();
				// Deliberately not the config: agent profiles carry environment values,
				// and a diagnostics summary is something people paste into issues.
				await electron.clipboard.writeText(
					JSON.stringify(
						{
							sessionId: snapshot.diagnostics.sessionId,
							previousExit: snapshot.diagnostics.previousExit,
							runtimeHealth: snapshot.runtime.health,
							configDiagnostic: snapshot.diagnostic?.code,
							logDirectory: settings.logDirectory,
						},
						undefined,
						2,
					),
				);
			},
			socketPreflight: async (requested) => {
				const settings = requireHost();
				return await settings.preflightSocket(requested);
			},
			// The socket name is saved only once the sessions have actually moved: a
			// config file naming a socket the app is not on would be a lie the next
			// launch would believe.
			socketApply: (requested) =>
				answered(SETTINGS_CALLS.socketApply, async () => {
					const settings = requireHost();
					// Checked before the sessions move: a save refused after it would
					// leave them on a socket the file does not name.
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
			trustWaiting: (workspace, unit) =>
				requireTrust().trustWaiting(workspace, unit),
			onGitFolders: () => requireTrust().gitFolders(),
			askGitFolder: (machine, folder) =>
				requireTrust().askGitFolder(machine, folder),
		},
		() => settingsWindow.contents(),
	);
}
