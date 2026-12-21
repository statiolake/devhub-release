/**
 * The Settings window.
 *
 * A second real `BrowserWindow`, showing a page of its own — `settings.html`,
 * its own entry with its own preload and its own root failure handler, the
 * way every other page in DevHub is. It used to be the shell's `index.html`
 * under `?window=settings`, which is why the page had to be told which of the
 * two windows it was in before it could draw either.
 *
 * And the small IPC surface behind it: read the config, save it against the
 * revision it was drafted from, reload, re-resolve the runtimes, and reach the
 * two diagnostics affordances.
 *
 * It is a singleton because there is one config file. Opening Settings twice
 * would be two drafts of one document, and the second save would silently lose
 * the first.
 */

import type { RuntimeId } from "../../model/domain.js";
import {
	TRUST_CHANNELS,
	type TrustFolderListingWire,
	type TrustGrantWire,
	type TrustMachineWire,
} from "../../ipc/trust.js";
import { randomUUID } from "node:crypto";
import { electron } from "../electron.js";
import { pageIpc, PageWordedFailure } from "../pageIpc.js";
import { describeFailure } from "../../model/describeFailure.js";
import { namedFailureAt } from "../../model/wire.js";
import { InstallRefused } from "../extensions/install.js";
import { supervisePage } from "./pageRecovery.js";
import { isQuitting } from "./lifecycle.js";
import { WINDOW_TITLES } from "../../ipc/windowTitles.js";
import {
	SETTINGS_CHANNELS,
	SETTINGS_SCHEMA_VERSION,
	type SettingsConfigWire,
	type SettingsDiagnosticWire,
	type SettingsWorkspaceSourceWire,
	type SettingsErrorWire,
	type SettingsResetRequestWire,
	type SettingsSaveRequestWire,
	type SettingsSectionWire,
	type SettingsSnapshotWire,
	type SettingsSocketPreflightWire,
	type SettingsThemesWire,
} from "../../ipc/settings.js";
import {
	ConfigError,
	maskConfig,
	type Config,
	type ConfigDiagnostic,
	type WorkspaceSource,
} from "../../model/config.js";
import { resolveRuntimes, runtimeHealth } from "./runtimes.js";
import {
	loginEnvironmentStatus,
	type LoginEnvironment,
} from "./loginEnvironment.js";
import { SHELL_ORIGIN } from "./shellPageProtocol.js";
import { CHANNELS } from "../../ipc/contract.js";
import type { RunningSettings } from "./runningSettings.js";
import { shellThemeIfInstalled } from "./shellTheme.js";
import {
	EXTENSION_CHANNELS,
	type ExtensionsSettingsApi,
} from "../../ipc/extensions.js";
import { DEFAULT_ORCHESTRATOR_ROOT } from "../../model/orchestratorSettings.js";
import type { ShellPalette } from "../../ipc/palette.js";
import { menuBarOptions } from "./menuBar.js";

/** Where the log folder button opens, given the app's user-data directory. */
export { logDirectoryFor } from "../diagnostics/mainLog.js";

interface SettingsHost {
	/**
	 * The settings DevHub runs on, and the file they are in: what this window
	 * shows, and what it writes through, so a save is adopted by the one
	 * object everything else asks (`runningSettings.ts`).
	 */
	readonly settings: RunningSettings;
	readonly logDirectory: string;
	readonly preloadPath: string;
	previousExit(): "clean" | "unclean" | "unknown";
	/**
	 * The one environment DevHub resolves its runtimes and launches its children
	 * in, and what became of the login-shell import that built it. Settings looks
	 * runtimes up in exactly this, so what it shows as resolved is what the app
	 * actually uses — not what a shell would find for the person reading it.
	 */
	launchEnvironment(): Readonly<Record<string, string | undefined>>;
	loginEnvironment(): LoginEnvironment;
	/** What the socket a person wants to move to looks like right now. */
	preflightSocket(socketName: string): Promise<SettingsSocketPreflightWire>;
	/** Move DevHub's terminal sessions onto that socket, or fail loudly. */
	changeSocket(socketName: string): Promise<void>;
	/** The colour themes; see `themeSettings.ts`. */
	readonly themes?: SettingsThemesHost;
	/** The Projects' lanes, for the quiet-lane picker. */
	/** Workspace trust's remembered decisions (`agent/folderTrust.ts`). */
	readonly trust?: SettingsTrustHost;
	/** The extensions: what is installed, and installing a tag (`main/extensions/service.ts`). */
	readonly extensions?: ExtensionsSettingsApi;
	/** Whether Claude's API key is registered: yes or no, never the key; undefined: none named. */
	claudeApiKeyRegistered?(): boolean | undefined;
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
		machine: RuntimeId,
		path: string | undefined,
	): Promise<TrustFolderListingWire>;
	/** Trust everything under a folder of a machine. */
	trustParent(machine: RuntimeId, path: string): Promise<void>;
}

function requireTrust(): SettingsTrustHost {
	const trust = requireHost().trust;
	if (!trust) throw new Error("workspace trust is not available here");
	return trust;
}

function requireExtensions(): ExtensionsSettingsApi {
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
let window: Electron.BrowserWindow | undefined;
let sequence = 0;
const sessionId = randomUUID();

export function installSettingsWindow(next: SettingsHost): void {
	host = next;
	registerIpc();
	// What is trusted changes under the window (an Agent's question
	// answered, a migration settled): an open Trust screen is told.
	next.trust?.onChanged(() => {
		if (!window || window.isDestroyed()) return;
		window.webContents.send(TRUST_CHANNELS.changed, next.trust?.grants());
	});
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
 * screen, so it is the key that puts it away: a palette toggles, and a window
 * that could only be opened from the keyboard and never closed from it was the
 * one window in DevHub with no way out. The menu bar's File ▸ Close Settings is
 * the same close under a pointer, and there is deliberately no second command
 * for it — there is no state in which both would be offered.
 *
 * "In front" and not merely "open": with the App Shell in front this is
 * somebody asking for Settings, and hiding the window they cannot see would be
 * a keystroke that appears to do nothing.
 */
export function openSettingsWindow(section?: SettingsSectionWire): void {
	const settings = requireHost();
	if (window && !window.isDestroyed()) {
		if (section !== undefined) {
			// Asked for a section: shown at it, never closed.
			window.webContents.send(SETTINGS_CHANNELS.showSection, section);
			window.show();
			window.focus();
			return;
		}
		if (window.isFocused()) {
			window.close();
			return;
		}
		window.show();
		window.focus();
		return;
	}
	window = new electron.BrowserWindow({
		// Sized by what the widest screen needs, which is a collection: the
		// source list, plus an inspector wide enough that a label, its control
		// and what the control resolved to sit on one line. Below the minimum
		// the inspector starts wrapping resolved paths, which is the point at
		// which the two columns stop being worth having.
		width: 880,
		height: 640,
		minWidth: 740,
		minHeight: 540,
		title: WINDOW_TITLES.settings,
		titleBarStyle: "hiddenInset",
		...menuBarOptions(),
		// The ground the page paints (`windowBackground.css`), so a reload or
		// a resize the page has not caught up with shows the theme's colour
		// rather than Electron's white. Kept in step by
		// `applySettingsWindowPalette`.
		backgroundColor: shellThemeIfInstalled()?.palette().chrome,
		show: false,
		webPreferences: {
			preload: settings.preloadPath,
			sandbox: true,
			contextIsolation: true,
			nodeIntegration: false,
		},
	});
	void window.loadURL(
		`${SHELL_ORIGIN}/settings.html${section === undefined ? "" : `#${section}`}`,
	);
	supervisePage(window.webContents, "settings", isQuitting);
	window.once("ready-to-show", () => {
		window?.show();
	});
	window.on("closed", () => {
		window = undefined;
	});
}

/** True while the Settings window is the key window. */
/**
 * The theme changed: the window's ground and its page follow.
 *
 * The page installs the palette like every DevHub page (`installPalette`),
 * but it is not one of the shell window's pages, so `publishTheme` does not
 * reach it: told nothing, an open Settings window kept the theme it was
 * opened in through a change of `appearance.mode` or `appearance.theme`.
 */
export function applySettingsWindowPalette(palette: ShellPalette): void {
	if (!window || window.isDestroyed()) return;
	window.setBackgroundColor(palette.chrome);
	window.webContents.send(CHANNELS.themeChanged, palette);
}

export function settingsWindowIsFocused(): boolean {
	return window !== undefined && !window.isDestroyed() && window.isFocused();
}

/** The Settings page's contents, for whoever has to address it directly. */
export function settingsWindowContents(): Electron.WebContents | undefined {
	return window === undefined || window.isDestroyed()
		? undefined
		: window.webContents;
}

/** Tell an open Settings window that the file changed underneath it. */
export function publishSettingsSnapshot(): void {
	if (!window || window.isDestroyed() || !host) return;
	void buildSnapshot().then(
		(snapshot) => {
			window?.webContents.send(SETTINGS_CHANNELS.changed, snapshot);
		},
		() => {
			// The page keeps what it has and shows its own diagnostic; a push that
			// could not be built is not a reason to tear the window down.
		},
	);
}

/**
 * The settings as the Settings window is sent them: a key the file gives as
 * plain text is not among them (`maskConfig`), only the mark that keeps it as
 * written when the page sends it back (`ConfigStore.save`).
 */
export function toWireConfig(file: Config): SettingsConfigWire {
	const config = maskConfig(file);
	return {
		version: config.version,
		general: {
			importLoginEnvironment: config.general.import_login_environment,
			notifyOnIdle: config.general.notify_on_idle,
			notifySound: config.general.notify_sound,
			noticeSeconds: config.general.notice_seconds,
			terminalIdleSeconds: config.general.terminal_idle_seconds,
		},
		runtimes: {
			shell: config.runtimes.shell,
			git: config.runtimes.git,
			op: config.runtimes.op,
			tmuxSocketName: config.runtimes.tmux_socket_name,
			tmuxArgs: [...config.runtimes.tmux_args],
		},
		appearance: {
			mode: config.appearance.mode,
			theme: config.appearance.theme,
			sidebarDensity: config.appearance.sidebarDensity,
			titleBar: config.appearance.titleBar,
			terminalFontFamily: config.appearance.terminalFontFamily,
			terminalFontSize: config.appearance.terminalFontSize,
			terminalLineHeight: config.appearance.terminalLineHeight,
			terminalFontThicken: config.appearance.terminalFontThicken,
			terminalScrollSensitivity: config.appearance.terminalScrollSensitivity,
			terminalMargin: config.appearance.terminalMargin,
		},
		themes: config.themes.map((theme) => ({
			...theme,
			palette: [...theme.palette],
		})),
		terminal: {
			macOptionIsMeta: config.terminal.macOptionIsMeta,
			remoteClipboardRead: config.terminal.remoteClipboardRead,
			agentAccess: config.terminal.agentAccess,
		},
		editor: {
			settings: { ...config.editor.settings },
			languages: structuredClone(config.editor.languages),
			languageServers: structuredClone(config.editor.languageServers),
		},
		extensions: structuredClone(config.extensions),
		voice: { enabled: config.voice.enabled, model: config.voice.model },
		browser: { agentAccess: config.browser.agentAccess },
		web: { ...config.web },
		claude: { ...config.claude },
		secrets: {
			forAgents: [...config.secrets.for_agents],
			rememberUntilQuit: [...config.secrets.remember_until_quit],
			agentAccess: [...config.secrets.agent_access],
		},
		credentials: { sources: [...config.credentials.sources] },
		ssh: { keys: structuredClone(config.ssh.keys), agent: config.ssh.agent },
		keybindings: structuredClone(config.keybindings),
		workspaceSources: config.workspaceSources.map(toWireSource),
		scratch: { daily: config.scratch.daily },
		projects: { directory: config.projects.directory },
		orchestrator: {
			root: config.orchestrator.root,
			model: config.orchestrator.model,
			effort: config.orchestrator.effort,
			env: { ...config.orchestrator.env },
			secretEnv: { ...config.orchestrator.secret_env },
			purposes: { ...config.orchestrator.purposes },
			usageLimitPercent: config.orchestrator.usage_limit_percent,
			eventPrompt: config.orchestrator.event_prompt,
			initPrompt: config.orchestrator.init_prompt,
			workerGuide: config.orchestrator.worker_guide,
			texts: { ...config.orchestrator.texts },
			events: config.orchestrator.events,
			permissions: config.orchestrator.permissions,
			savingThreshold: config.orchestrator.saving_threshold,
			maxRunning: config.orchestrator.max_running,
			forkDeliveries: config.orchestrator.fork_deliveries,
			autoOff: { ...config.orchestrator.auto_off },
			githubProjects: config.orchestrator.github.projects,
			githubInterval: config.orchestrator.github.interval,
			timers: config.orchestrator.timers,
		},
		agents: {
			resumeAfterLimit: config.agents.resume_after_limit,
			resumeAfterLimitMessage: config.agents.resume_after_limit_message,
			autoCompactBeforeCacheExpiry:
				config.agents.auto_compact_before_cache_expiry,
			autoCompactLeadSeconds: config.agents.auto_compact_lead_seconds,
			autoCompactMinTokens: config.agents.auto_compact_min_tokens,
			sleepIdleAfterSeconds: config.agents.sleep_idle_after_seconds,
			groupBudget: config.agents.group_budget,
			claude: { ...config.agents.claude },
			codex: { ...config.agents.codex },
		},
		agentActions: config.agentActions.map((action) => ({
			trigger: action.trigger,
			id: action.id,
			displayName: action.display_name,
			template: action.template,
			confirmBeforeSend: action.confirm_before_send,
			button: action.button,
			enabled: action.enabled,
		})),
		agentProfiles: config.agentProfiles.map((profile) => ({
			id: profile.id,
			displayName: profile.display_name,
			kind: profile.kind,
			command: profile.command,
			args: [...profile.args],
			env: { ...profile.env },
			secretEnv: { ...profile.secret_env },
			hidden: profile.hidden === true,
			description: profile.description ?? "",
			advisor: profile.advisor ?? "",
			bare: profile.bare === true,
		})),
	};
}

/**
 * One workspace source, each way across the seam.
 *
 * A switch per direction rather than a conditional inside the config mapping:
 * the two are exact mirrors, they are next to each other, and a fourth kind of
 * source is a case in each rather than a branch nested in a chain.
 */
function toWireSource(source: WorkspaceSource): SettingsWorkspaceSourceWire {
	switch (source.type) {
		case "date":
			return {
				type: "date",
				id: source.id,
				path: source.path,
				createIfMissing: source.create_if_missing,
			};
		case "command":
			return {
				type: "command",
				id: source.id,
				command: [...source.command],
				timeoutMs: source.timeout_ms,
			};
		case "filesystem":
			return {
				type: "filesystem",
				id: source.id,
				path: source.path,
				minDepth: source.min_depth,
				maxDepth: source.max_depth ?? null,
				kinds: [...source.kinds],
				includeHidden: source.include_hidden,
				excludeNames: [...source.exclude_names],
			};
	}
}

function fromWireSource(source: SettingsWorkspaceSourceWire): WorkspaceSource {
	switch (source.type) {
		case "date":
			return {
				type: "date",
				id: source.id,
				path: source.path,
				create_if_missing: source.createIfMissing,
			};
		case "command":
			return {
				type: "command",
				id: source.id,
				command: [...source.command],
				timeout_ms: source.timeoutMs,
			};
		case "filesystem":
			return {
				type: "filesystem",
				id: source.id,
				path: source.path,
				min_depth: source.minDepth,
				max_depth: source.maxDepth ?? undefined,
				kinds: [...source.kinds],
				include_hidden: source.includeHidden,
				exclude_names: [...source.excludeNames],
			};
	}
}

/**
 * Back to the config.
 *
 * The wire now carries every field the config has, so nothing here is taken
 * from anywhere else: `appearance.color_scheme` was the one exception, and it
 * is retired (see `SettingsAppearanceWire`).
 */
function fromWireConfig(wire: SettingsConfigWire): Config {
	return {
		version: wire.version,
		general: {
			import_login_environment: wire.general.importLoginEnvironment,
			notify_on_idle: wire.general.notifyOnIdle,
			notify_sound: wire.general.notifySound,
			notice_seconds: wire.general.noticeSeconds,
			terminal_idle_seconds: wire.general.terminalIdleSeconds,
		},
		runtimes: {
			shell: wire.runtimes.shell,
			git: wire.runtimes.git,
			op: wire.runtimes.op,
			tmux_socket_name: wire.runtimes.tmuxSocketName,
			tmux_args: [...wire.runtimes.tmuxArgs],
		},
		appearance: {
			mode: wire.appearance.mode,
			theme: wire.appearance.theme,
			sidebarDensity: wire.appearance.sidebarDensity,
			titleBar: wire.appearance.titleBar,
			terminalFontFamily: wire.appearance.terminalFontFamily,
			terminalFontSize: wire.appearance.terminalFontSize,
			terminalLineHeight: wire.appearance.terminalLineHeight,
			terminalFontThicken: wire.appearance.terminalFontThicken,
			terminalScrollSensitivity: wire.appearance.terminalScrollSensitivity,
			terminalMargin: wire.appearance.terminalMargin,
		},
		themes: wire.themes.map((theme) => ({
			...theme,
			palette: [...theme.palette],
		})),
		terminal: {
			macOptionIsMeta: wire.terminal.macOptionIsMeta,
			remoteClipboardRead: wire.terminal.remoteClipboardRead,
			agentAccess: wire.terminal.agentAccess,
		},
		editor: {
			settings: { ...wire.editor.settings },
			languages: structuredClone(wire.editor.languages),
			languageServers: structuredClone(wire.editor.languageServers),
		},
		extensions: structuredClone(wire.extensions),
		voice: { enabled: wire.voice.enabled, model: wire.voice.model },
		browser: { agentAccess: wire.browser.agentAccess },
		web: { ...wire.web },
		claude: { ...wire.claude },
		secrets: {
			for_agents: [...wire.secrets.forAgents],
			remember_until_quit: [...wire.secrets.rememberUntilQuit],
			agent_access: [...wire.secrets.agentAccess],
		},
		credentials: { sources: [...wire.credentials.sources] },
		ssh: { keys: structuredClone(wire.ssh.keys), agent: wire.ssh.agent },
		keybindings: structuredClone(wire.keybindings),
		workspaceSources: wire.workspaceSources.map(fromWireSource),
		scratch: { daily: wire.scratch.daily },
		projects: { directory: wire.projects.directory },
		orchestrator: {
			root: wire.orchestrator.root ?? DEFAULT_ORCHESTRATOR_ROOT,
			model: wire.orchestrator.model,
			effort: wire.orchestrator.effort,
			env: { ...wire.orchestrator.env },
			secret_env: { ...wire.orchestrator.secretEnv },
			purposes: { ...wire.orchestrator.purposes },
			usage_limit_percent: wire.orchestrator.usageLimitPercent,
			event_prompt: wire.orchestrator.eventPrompt,
			init_prompt: wire.orchestrator.initPrompt,
			worker_guide: wire.orchestrator.workerGuide,
			texts: { ...wire.orchestrator.texts },
			events: wire.orchestrator.events,
			permissions: wire.orchestrator.permissions,
			saving_threshold: wire.orchestrator.savingThreshold,
			max_running: wire.orchestrator.maxRunning,
			fork_deliveries: wire.orchestrator.forkDeliveries,
			auto_off: { ...wire.orchestrator.autoOff },
			github: {
				projects: wire.orchestrator.githubProjects,
				interval: wire.orchestrator.githubInterval,
			},
			timers: wire.orchestrator.timers,
		},
		agents: {
			resume_after_limit: wire.agents.resumeAfterLimit,
			resume_after_limit_message: wire.agents.resumeAfterLimitMessage,
			auto_compact_before_cache_expiry:
				wire.agents.autoCompactBeforeCacheExpiry,
			auto_compact_lead_seconds: wire.agents.autoCompactLeadSeconds,
			auto_compact_min_tokens: wire.agents.autoCompactMinTokens,
			sleep_idle_after_seconds: wire.agents.sleepIdleAfterSeconds,
			group_budget: wire.agents.groupBudget,
			claude: { ...wire.agents.claude },
			codex: { ...wire.agents.codex },
		},
		// The order is the order the window shows them in — the tree is where a
		// person arranges these — so the position in this list is the `order`
		// that is written down, rather than a number the page has to carry.
		agentActions: wire.agentActions.map((action, index) => ({
			trigger: action.trigger,
			id: action.id,
			display_name: action.displayName,
			template: action.template,
			confirm_before_send: action.confirmBeforeSend,
			button: action.button,
			enabled: action.enabled,
			order: index,
		})),
		agentProfiles: wire.agentProfiles.map((profile) => ({
			id: profile.id,
			display_name: profile.displayName,
			kind: profile.kind,
			command: profile.command,
			args: [...profile.args],
			env: { ...profile.env },
			...(Object.keys(profile.secretEnv).length === 0
				? {}
				: { secret_env: { ...profile.secretEnv } }),
			...(profile.hidden ? { hidden: true } : {}),
			...(profile.description.trim() === ""
				? {}
				: { description: profile.description.trim() }),
			...(profile.advisor.trim() === ""
				? {}
				: { advisor: profile.advisor.trim() }),
			...(profile.bare ? { bare: true } : {}),
		})),
	};
}

async function buildSnapshot(): Promise<SettingsSnapshotWire> {
	const settings = requireHost();
	const loaded = settings.settings.editing();
	const resolved = await resolveRuntimes(
		loaded.config.runtimes,
		settings.launchEnvironment()["PATH"] ?? "",
	);
	sequence += 1;
	const diagnostic = settings.settings.diagnostic();
	return {
		schemaVersion: SETTINGS_SCHEMA_VERSION,
		sequence,
		revision: loaded.revision,
		config: toWireConfig(loaded.config),
		runtime: {
			configured: toWireConfig(loaded.config).runtimes,
			resolved,
			// Nothing in DevHub rewrites a configured runtime, so what is configured
			// is what is used. The column stays because the three are different
			// facts and collapsing them is how a future override becomes invisible.
			effective: toWireConfig(loaded.config).runtimes,
			health: runtimeHealth(resolved),
			restartRequired: false,
			loginEnvironment: loginEnvironmentStatus(settings.loginEnvironment()),
			...(() => {
				const registered = settings.claudeApiKeyRegistered?.();
				return registered === undefined
					? {}
					: {
							claudeApiKey: registered
								? ("registered" as const)
								: ("missing" as const),
						};
			})(),
		},
		diagnostics: {
			sessionId,
			logDirectory: settings.logDirectory,
			logLevel: "info",
			previousExit: settings.previousExit(),
			health: runtimeHealth(resolved).inspectionAvailable
				? "healthy"
				: "unavailable",
			recentCodes: [
				...(diagnostic ? [diagnostic.code] : []),
				...settings.settings.leftOut().map((one) => one.code),
			],
		},
		diagnostic: diagnostic ? diagnosticWire(diagnostic) : undefined,
		leftOut: settings.settings.leftOut().map(diagnosticWire),
	};
}

function diagnosticWire(diagnostic: ConfigDiagnostic): SettingsDiagnosticWire {
	return {
		code: diagnostic.code,
		path: diagnostic.path,
		...(diagnostic.hint === undefined ? {} : { hint: diagnostic.hint }),
		...(diagnostic.entry === undefined ? {} : { entry: diagnostic.entry }),
		line: diagnostic.location?.line,
		column: diagnostic.location?.column,
	};
}

function asIpcError(error: SettingsErrorWire): Error {
	// Electron carries only a message across the IPC boundary, so the structured
	// error travels inside it and the page unwraps it back into the same value.
	// The window's own words: `pageIpc` passes it on as it is.
	return new PageWordedFailure(error);
}

function settingsError(error: unknown): Error {
	if (error instanceof ConfigError) {
		if (error.code === "conflict") {
			return asIpcError({
				code: "external_edit_conflict",
				currentRevision: error.actualRevision,
			});
		}
		if (error.code === "io") {
			return asIpcError({ code: "invalid_file" });
		}
		return asIpcError({
			code: "invalid_config",
			diagnostic: {
				code: error.diagnostic.code,
				path: error.diagnostic.path,
				...(error.diagnostic.hint === undefined
					? {}
					: { hint: error.diagnostic.hint }),
				line: error.diagnostic.location?.line,
				column: error.diagnostic.location?.column,
			},
		});
	}
	return asIpcError({
		code: "unexpected_failure",
		detail: describeFailure(error),
	});
}

function registerIpc(): void {
	const handle = pageIpc().handle;

	handle(SETTINGS_CHANNELS.getSnapshot, async () => {
		try {
			return await buildSnapshot();
		} catch (error) {
			throw settingsError(error);
		}
	});

	handle(
		SETTINGS_CHANNELS.resetScope,
		async (_event, request: SettingsResetRequestWire) => {
			const settings = requireHost();
			try {
				await settings.settings.resetScope(request.revision, request.keys);
				return await buildSnapshot();
			} catch (error) {
				throw settingsError(error);
			}
		},
	);

	handle(
		SETTINGS_CHANNELS.save,
		async (_event, request: SettingsSaveRequestWire) => {
			const settings = requireHost();
			try {
				await settings.settings.save(
					request.revision,
					fromWireConfig(request.config),
				);
				return await buildSnapshot();
			} catch (error) {
				throw settingsError(error);
			}
		},
	);

	handle(SETTINGS_CHANNELS.reload, async () => {
		const settings = requireHost();
		try {
			// The same read the watcher makes: an edit DevHub can use is adopted
			// everywhere, and one it cannot is the one notice, said once.
			await settings.settings.check();
			// Reloading is going back to what the file says, theme included,
			// even when the file has not changed.
			settings.themes?.revertTemporary();
			return await buildSnapshot();
		} catch (error) {
			throw settingsError(error);
		}
	});

	handle(SETTINGS_CHANNELS.recheck, async () => {
		try {
			return await buildSnapshot();
		} catch (error) {
			throw settingsError(error);
		}
	});

	handle(SETTINGS_CHANNELS.openLogFolder, async () => {
		const settings = requireHost();
		const failure = await electron.shell.openPath(settings.logDirectory);
		if (failure.length > 0) {
			throw asIpcError({ code: "permission_denied" });
		}
	});

	handle(SETTINGS_CHANNELS.copyDiagnostics, async () => {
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
	});

	handle(
		SETTINGS_CHANNELS.socketPreflight,
		async (_event, requested: string) => {
			const settings = requireHost();
			try {
				return await settings.preflightSocket(requested);
			} catch (error) {
				throw settingsError(error);
			}
		},
	);

	// The socket name is saved only once the sessions have actually moved: a
	// config file naming a socket the app is not on would be a lie the next
	// launch would believe.
	handle(SETTINGS_CHANNELS.socketApply, async (_event, requested: string) => {
		const settings = requireHost();
		try {
			// Checked before the sessions move: a save refused after it would
			// leave them on a socket the file does not name.
			settings.settings.checkWritable();
			await settings.changeSocket(requested);
			const loaded = settings.settings.editing();
			await settings.settings.save(loaded.revision, {
				...loaded.config,
				runtimes: { ...loaded.config.runtimes, tmux_socket_name: requested },
			});
			return await buildSnapshot();
		} catch (error) {
			throw settingsError(error);
		}
	});

	handle(SETTINGS_CHANNELS.close, () => {
		window?.close();
	});

	handle(SETTINGS_CHANNELS.themes, () => requireThemes().themes());
	handle(EXTENSION_CHANNELS.status, (_event, updates: unknown) =>
		requireExtensions().status(
			updates === "known" || updates === "now" ? updates : "daily",
		),
	);
	handle(
		EXTENSION_CHANNELS.install,
		(_event, repository: unknown, tag: unknown) => {
			if (typeof repository !== "string" || typeof tag !== "string")
				throw new Error(
					"installing an extension takes its repository and a tag",
				);
			return refusalNamed(() => requireExtensions().install(repository, tag));
		},
	);
	handle(
		EXTENSION_CHANNELS.allow,
		(_event, repository: unknown, tag: unknown) => {
			if (typeof repository !== "string" || typeof tag !== "string")
				throw new Error("allowing an extension takes its repository and a tag");
			return refusalNamed(() => requireExtensions().allow(repository, tag));
		},
	);
	handle(EXTENSION_CHANNELS.retry, (_event, repository: unknown) => {
		if (typeof repository !== "string")
			throw new Error("starting an extension again takes its repository");
		return requireExtensions().retry(repository);
	});
	handle(TRUST_CHANNELS.list, () => requireTrust().grants());
	handle(TRUST_CHANNELS.revoke, (_event, id: unknown) => {
		if (typeof id !== "string") {
			throw new Error("revoking trust takes the decision's id");
		}
		const trust = requireTrust();
		trust.revoke(id);
		return trust.grants();
	});
	handle(TRUST_CHANNELS.machines, () => requireTrust().machines());
	handle(TRUST_CHANNELS.browse, (_event, machine: unknown, path: unknown) => {
		if (
			typeof machine !== "string" ||
			!(path === undefined || typeof path === "string")
		) {
			throw new Error("browsing a machine takes the machine and a path");
		}
		return requireTrust().browse(machine as RuntimeId, path);
	});
	handle(
		TRUST_CHANNELS.trustParent,
		async (_event, machine: unknown, path: unknown) => {
			if (typeof machine !== "string" || typeof path !== "string") {
				throw new Error("trusting a folder takes the machine and its path");
			}
			const trust = requireTrust();
			await trust.trustParent(machine as RuntimeId, path);
			return trust.grants();
		},
	);
}

/**
 * An extension's install or allow, its refusal said as itself (the
 * version's own sentence), not as a request that failed.
 */
async function refusalNamed<T>(run: () => Promise<T>): Promise<T> {
	try {
		return await run();
	} catch (error: unknown) {
		if (error instanceof InstallRefused)
			throw namedFailureAt("extension_refused", error.message);
		throw error;
	}
}
