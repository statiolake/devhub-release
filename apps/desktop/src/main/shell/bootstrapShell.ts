/**
 * Bring up the App Shell: the settings, the theme, the window, the controller
 * and its runtimes, the control socket, and the quit path — in that order,
 * which is load-bearing at every step (see below). `main.ts` calls it once,
 * on `ready`.
 */

import { startupTrace } from "../diagnostics/startupTrace.js";
import { homedir } from "node:os";
import { resolveLoginEnvironment } from "./loginEnvironment.js";
import { join } from "node:path";
import { APP_ROOT } from "./appRoot.js";
import { createAppController } from "./appController.js";
import { installMainFailureRoot } from "./mainFailureRoot.js";
import { appearanceMode } from "./appearanceMode.js";
import { installShellTheme, ShellTheme, shellTheme } from "./shellTheme.js";
import {
	installThemePublication,
	ThemePublication,
} from "./themePublication.js";
import { themeFilePath } from "../../model/publishedTheme.js";
import { themeSettings } from "./themeSettings.js";
import {
	registerShellPageProtocol,
	SHELL_ORIGIN,
} from "./shellPageProtocol.js";
import { electron } from "../electron.js";
import { installWebFrames } from "./framesProtocol.js";
import { pageIpc } from "../pageIpc.js";
import {
	createShellWindow,
	openShellPage,
	shellWindowIfCreated,
} from "./shellWindow.js";
import { isQuitting, shutdown, type ShutdownStep } from "./lifecycle.js";
import { installRendererRecovery } from "./pageRecovery.js";
import {
	applySettingsWindowPalette,
	installSettingsWindow,
	logDirectoryFor,
	openSettingsWindow,
	settingsWindowContents,
} from "./settingsWindow.js";
import {
	applyTaskManagerPalette,
	installTaskManagerWindow,
} from "./taskManagerWindow.js";
import {
	applyTokenManagerPalette,
	installTokenManagerWindow,
} from "./tokenManagerWindow.js";
import { commandOf } from "./taskManagerReading.js";
import { refreshMenu } from "./menu.js";
import { startControlServer } from "../cli/controlServer.js";
import { startWebServer, type WebServer } from "../web/webServer.js";
import { WebSessions, webSessionsPath } from "../web/webSessions.js";
import { registerWebSignInIpc } from "../web/webSignIn.js";
import { controlSocketPath } from "../cli/protocol.js";
import { activeProfile } from "../../model/profile.js";
import { USER_COMMANDS_REPOSITORY } from "../../model/keybindings.js";
import { UserCommands } from "../extensions/userCommands.js";
import {
	customThemesOf,
	themeSelectionOf,
	titleBarModeOf,
} from "../../model/config.js";
import { RunningSettings, watchSettingsFile } from "./runningSettings.js";
import { runGhProgram } from "../extensions/install.js";
import { localRuntime } from "../runtime/registry.js";
import { RunningExtensions } from "../extensions/running.js";
import { ExtensionLock } from "../extensions/lock.js";
import {
	checkExtensionsAtStart,
	ExtensionService,
} from "../extensions/service.js";
import { errorWireAt, withDetail } from "../../model/wire.js";
import { answerFinderOpens, finderOpen } from "./openFromFinder.js";

/** How long a quit waits for the runtimes to let go before leaving anyway. */
const SHUTDOWN_DEADLINE_MS = 3_000;

/**
 * `lastSteps`: what the shutdown lets go of after the shell's own, in order
 * (`main.ts`: the process host, which what shutting down still runs needs).
 */
export async function bootstrapShell(
	userDataPath: string,
	lastSteps: readonly ShutdownStep[] = [],
): Promise<void> {
	// The settings DevHub runs on, loaded before anything is made from them:
	// the window is made with `appearance.title_bar` and in the colour theme
	// they name, and everything after asks the same object
	// (`runningSettings.ts`). A file DevHub cannot use is the defaults here
	// and one notice once there is a page to show it on.
	startupTrace("main:bootstrap");
	const settings = await RunningSettings.open(activeProfile(), homedir());
	startupTrace("main:settings");
	// The login shell's environment (`loginEnvironment.ts`) is asked now: a
	// person's shell start-up can take a good part of a second, and it runs
	// while the window and the controller are made. Nothing before
	// `startRuntimes` reads it; that is where it is adopted.
	const loginEnvironment = resolveLoginEnvironment({
		enabled: settings.config.general.import_login_environment,
	});
	const titleBar = titleBarModeOf(settings.config);

	// The colour theme comes first, before the page is servable and before the
	// window exists, because both are created wearing it: the theme DevHub's
	// own settings select (`model/themes/theme.ts`).
	//
	// Which of the two is the appearance's answer, so the appearance the
	// settings ask for is applied first; the controller applies it again on
	// every change. `nativeTheme.themeSource` is what carries it: what
	// Electron reports the appearance to be, to `shouldUseDarkColors` (and so
	// to the half of the theme worn) and to every page's
	// `prefers-color-scheme`.
	appearanceMode().ownNativeTheme(electron.nativeTheme);
	appearanceMode().apply(settings.config.appearance.mode);
	// What the programs in DevHub's terminals are told about the theme
	// (`themePublication.ts`); the controller publishes into it.
	installThemePublication(
		new ThemePublication({
			file: themeFilePath(activeProfile(), homedir()),
			onFailure: (what, error) => {
				console.error(
					`[devhub] the colour theme was not published to ${what}: ${error instanceof Error ? error.message : String(error)}`,
				);
			},
		}),
	);
	installShellTheme(
		new ShellTheme(
			() => electron.nativeTheme.shouldUseDarkColors,
			themeSelectionOf(settings.config),
			customThemesOf(settings.config),
		),
	);
	const palette = shellTheme().palette();
	// Light or dark changing — the OS, or `appearance.mode` — is the other
	// half of which theme is worn.
	electron.nativeTheme.on("updated", () => {
		shellTheme().appearanceChanged();
	});
	// One preload per page, in one directory, named after the page. Which
	// preload a page is loaded with is what decides what that page can spell:
	// see `ipc/contract.ts` for the bridges and `scripts/build-preloads.mjs`
	// for why they are six bundles rather than one.
	const preloadDirectory = join(APP_ROOT, "out", "preload");
	/** The main window's one preload, its bridge (`preload/shell.ts`). */
	const shellPreload = join(preloadDirectory, "shell.js");
	registerShellPageProtocol(join(APP_ROOT, "dist", "shell"), () =>
		shellTheme().palette(),
	);
	// Extension pages' web frames, served by asking their page.
	installWebFrames(() => shellTheme().palette());
	// The window is created first — the controller is built around it, and it
	// paints in the restored palette while the rest of startup happens — but
	// its *pages* are not run until the runtimes they will ask for exist: the
	// window's own and every child's, the Agents page among them. A page asks
	// for its terminals the moment it mounts, and a request that arrives before
	// the handler that answers it produced "No handler registered for
	// 'devhub:terminal:attach'" in the log and a pane saying the connection was
	// unavailable, on a machine where everything was installed and reachable.
	// The race was always there; asking the login shell for its environment
	// (which is part of starting the runtimes) turned it from unlucky into
	// normal. Ordering is the fix, not speed.
	createShellWindow(
		shellPreload,
		`${SHELL_ORIGIN}/index.html`,
		palette,
		titleBar,
	);
	startupTrace("main:window-created");
	const controller = await createAppController(userDataPath, settings);
	startupTrace("main:controller");
	// The GPU process going, and waking up: every page repaints. The pages'
	// own renderers are watched where each page is made (`supervisePage`),
	// and one reloaded is said on the toast. No page is loaded before this
	// (`openShellPage`, below).
	installRendererRecovery(isQuitting, (page, what) => {
		controller.pageReloaded(page, what);
	});
	// From here main has somewhere to put a failure nobody caught. Installed as
	// early as there is a controller to publish through, because everything
	// after this line is a thing that can fail.
	installMainFailureRoot(controller);
	shellTheme().onDidChange(() => {
		const next = shellTheme().palette();
		shellWindowIfCreated()?.applyPalette(next);
		applySettingsWindowPalette(next);
		applyTaskManagerPalette(next);
		applyTokenManagerPalette(next);
		controller.publishTheme(next);
		// The Agent panes' colours are part of the appearance, so every pane
		// learns them the way it learns an edited setting.
		controller.publishAppearance();
	});
	for (const problem of shellTheme().takeProblems()) {
		controller.report(
			controller.noticeOf(
				withDetail(errorWireAt("color_theme_unavailable"), problem),
			),
		);
	}
	await controller.startRuntimes(userDataPath, loginEnvironment);
	startupTrace("main:runtimes");
	// After the runtimes. Registering this listener *publishes the current
	// answer* — that is what makes a reader start in step with the window
	// rather than with whatever it assumed — so it dispatches an intent, which
	// drains and follows the machines' loops. No reconcile round can come of
	// that, here or anywhere before: the loops are made by `startRuntimes` in
	// the step that has the Agent wiring in hand (`AppController.startLoops`),
	// so before it there is no loop to start, and `AppController.reconcile`
	// stops the process if a round is ever asked without its adapter.
	shellWindowIfCreated()?.onWindowFocusChanged((focused) => {
		controller.windowFocusChanged(focused);
	});
	// The extensions, before any page is loaded: an Editor page's extension
	// hosts ask main for their servers (`host/configuration`) the moment they
	// start, and ask only once, so what answers them must be there first —
	// a host answered "not yet" would have no language servers until DevHub
	// is restarted. After the runtimes, whose login environment `gh` runs
	// in. Ordering is the fix, as for the window above.
	const extensionsRoot = join(userDataPath, "extensions");
	let extensionLock: ExtensionLock | undefined;
	const lock = (): ExtensionLock =>
		(extensionLock ??= new ExtensionLock(join(extensionsRoot, "lock.json")));
	// Nothing is installed, updated or asked about at start: Settings ▸
	// Extensions lists each configured extension with its Install, Allow
	// and Retry (and opens itself when they differ from the settings, below),
	// and a press there is the only way one starts to run.
	const extensionService = new ExtensionService({
		root: extensionsRoot,
		lock,
		gh: runGhProgram(controller.launchEnvironmentValue()),
		config: () => settings.config.extensions,
		info: (repository) => controller.extensionInfo(repository),
		retry: (repository) => controller.retryExtension(repository),
		changed: () => {
			controller.extensionsInstalled();
		},
	});
	controller.setExtensionService(extensionService);
	const extensionLog = (line: string): void =>
		console.warn(`[extensions] ${line}`);
	const userCommands = new UserCommands({
		configDirectory: activeProfile().configDirectory,
		directory: join(userDataPath, "user-commands"),
		said: (why) => {
			controller.extensionNotRunning(USER_COMMANDS_REPOSITORY, why);
		},
	});
	controller.setRunningExtensions(
		new RunningExtensions({
			root: extensionsRoot,
			lock,
			config: () => settings.config.extensions,
			localId: localRuntime().id,
			log: extensionLog,
			said: (repository, why) =>
				controller.extensionNotRunning(repository, why),
			user: () => userCommands.extension(),
		}),
	);
	// The person's commands follow their file as settings.toml does.
	watchSettingsFile(userCommands.file, () => {
		controller.extensionsInstalled();
		return Promise.resolve();
	});
	openShellPage();
	startupTrace("main:pages-opened");

	// The desktop's door, opened at the same moment and onto the same room.
	// `open-file` has been collecting paths since before `ready` (see
	// `openFromFinder.ts`); this is the point where there is a DevHub to open
	// them in, and what opens them is `openFromCli` — the `devhub` command's own
	// entry point, one line below where the socket is handed the same function.
	answerFinderOpens(finderOpen(controller), (error) =>
		controller.noteFailure(error),
	);

	// DevHub's own front door. It is opened here, once the model and the
	// runtimes behind it exist, because every request it accepts is answered by
	// them — and it is a startup failure rather than a warning if the socket
	// cannot be taken, since a `devhub` command that silently does nothing is
	// worse than one that says DevHub is not running.
	const socketPath = controlSocketPath(userDataPath);

	const control = await startControlServer(socketPath, {
		activate: (request) => controller.activateFromCli(request),
		open: (request) => controller.openFromCli(request),
		waitEnded: (waitMarkerPath) => controller.waitEndedFromCli(waitMarkerPath),
		addAgent: (profileId, args, cwd) =>
			controller.addAgentFromCli(profileId, args, cwd),
		version: () => controller.versionFromCli(),
		metrics: () => controller.metricsFromCli(),
		clipboardWrite: (text, machine) =>
			controller.clipboardWriteFromCli(text, machine),
		clipboardRead: (machine) => controller.clipboardReadFromCli(machine),
		toolchain: (request, connection) =>
			controller.toolchainFromCli(request, connection),
		tell: (command, origin, machine, as, context, gone) =>
			controller.tellFromCli(command, origin, machine, as, context, gone),
	});
	startupTrace("main:control-socket");

	// The page for a phone (`docs/web-ui.md`), only when `[web] enabled` asks.
	// A port that cannot be taken is a warning, not a startup failure: DevHub
	// works without it, and the person is told why it does not answer.
	// A phone signs in with a QR code Settings → Phone shows (`webSignIn.ts`);
	// the sessions it gets are kept in the user-data directory, so they
	// outlive a restart (`webSessions.ts`).
	const webConfig = settings.config.web;
	let web: WebServer | undefined;
	let webSessions: WebSessions | undefined;
	let webProblem: string | undefined;
	if (webConfig.enabled) {
		try {
			webSessions = new WebSessions(webSessionsPath(userDataPath));
			web = await startWebServer({
				host: webConfig.host,
				port: webConfig.port,
				sessions: webSessions,
				shellRoot: join(APP_ROOT, "dist", "shell"),
				palette: () => shellTheme().palette(),
				calls: controller.webCallTargets(),
				conversations: () => controller.webConversations(),
				onPush: (listener) => controller.onWebPush(listener),
				onError: (error) => controller.noteFailure(error),
			});
			console.log(`[devhub] web: listening on ${web.host}:${String(web.port)}`);
		} catch (error) {
			webProblem = `The page for a phone did not start: ${error instanceof Error ? error.message : String(error)}`;
			console.warn("[devhub] web: not started —", error);
		}
	}
	registerWebSignInIpc({
		pageIpc: pageIpc(),
		settingsPage: settingsWindowContents,
		state: () => ({
			config: webConfig,
			...(web === undefined
				? {}
				: { listening: { host: web.host, port: web.port } }),
			...(webSessions === undefined ? {} : { sessions: webSessions }),
			...(webProblem === undefined ? {} : { problem: webProblem }),
		}),
	});

	// macOS: the dock icon brings the shell back after its window was hidden.
	// DevHub is the app, not the window, and the window it comes back to is the
	// same one, with every workbench, terminal and agent still in it.
	//
	// What that means for a window that is already showing is
	// `ShellWindow.raiseFromAppActivation`, which is where every rule about
	// DevHub coming to the front lives.
	electron.app.on("activate", () => {
		const shell = shellWindowIfCreated();
		if (shell) {
			shell.raiseFromAppActivation();
			return;
		}
		// A window rebuilt after its own was closed has the whole app behind it
		// already, so its page runs at once.
		createShellWindow(
			shellPreload,
			`${SHELL_ORIGIN}/index.html`,
			shellTheme().palette(),
			titleBar,
		);
		openShellPage();
	});

	// Every quit — the menu, Command-Q, a signal (`quitTrace.ts`), the
	// coordinator's `detach` — arrives here, and every one is the one shutdown
	// (`lifecycle.ts`): the doors closed, the work stopped, the state written,
	// the pages closed, the runtimes let go of, in that order, and then
	// `app.exit`. Electron's own quit never runs: it would close the windows
	// under the shutdown, which is why the event is refused every time,
	// including a second quit while the first is under way (it joins it).
	//
	// It hangs off `before-quit` rather than `will-quit` because `will-quit`
	// comes after every window has agreed to close, and a page can hold that
	// negotiation open — which leaves the person with an app that will not
	// quit. `before-quit` always fires, so the state is always written and the
	// deadline always applies.
	electron.app.on("before-quit", (event) => {
		event.preventDefault();
		if (isQuitting()) {
			console.log(
				"[devhub] quit: asked again while shutting down; the shutdown under way goes on",
			);
			return;
		}
		// Whoever asked has said so already (`quitTrace.ts`); this is the one
		// shutdown, starting.
		console.log("[devhub] quit: before-quit — shutting down");
		const plan = controller.shutdownPlan();
		void shutdown(
			{
				stopping: [
					{
						// Nothing new is accepted from outside: the model behind every
						// request is about to be stopped. Not waited for: a
						// connection open on purpose (an EDITOR's `--wait`, a
						// toolchain stream) would hold the shutdown to its deadline.
						name: "close the control socket and the phone's page",
						run: () => {
							void control.close();
							void web?.close();
						},
					},
					...plan.stopping,
				],
				stopped: [...plan.stopped, ...lastSteps],
			},
			{ deadlineMs: SHUTDOWN_DEADLINE_MS },
		).then(() => {
			electron.app.exit(0);
		});
	});

	installSettingsWindow({
		settings,
		logDirectory: logDirectoryFor(userDataPath),
		preloadPath: join(preloadDirectory, "settings.js"),
		previousExit: () => controller.previousExit(),
		launchEnvironment: () => controller.launchEnvironmentValue(),
		loginEnvironment: () => controller.loginEnvironmentValue(),
		claudeApiKeyRegistered: () => controller.claudeApiKeyRegistered(),
		preflightSocket: async (name) => {
			const preflight = await controller.preflightTerminalSocket(name);
			return {
				requestedSocketName: preflight.requestedSocketName,
				state: preflight.state,
				ownedSessionCount: preflight.ownedSessionCount,
				unknownSessionCount: preflight.unknownSessionCount,
			};
		},
		changeSocket: (name) => controller.changeTerminalSocket(name),
		trust: controller.trustSettings(),
		extensions: extensionService,
		themes: themeSettings({ theme: shellTheme }),
	});

	installTaskManagerWindow({
		preloadPath: join(preloadDirectory, "taskManager.js"),
		snapshot: () => controller.taskManagerSnapshot(),
		commandOf,
		stopAgent: (agentId) => {
			controller.stopAgentFromTaskManager(agentId);
		},
		reveal: (target) => {
			controller.revealFromTaskManager(target);
		},
		signal: (pid) => {
			process.kill(pid, "SIGTERM");
		},
	});

	installTokenManagerWindow({
		preloadPath: join(preloadDirectory, "tokenManager.js"),
		tokens: (query) => controller.tokenReport(query),
	});

	controller.installChords();
	controller.installMenuBar();
	// As lazy.nvim's: the declared extensions against what is installed,
	// Settings ▸ Extensions opened while they differ. Installs nothing.
	checkExtensionsAtStart(
		extensionService,
		() => {
			openSettingsWindow("Extensions");
		},
		extensionLog,
	);
	// After the window is up and the runtimes are started: the readers need
	// the login environment, and nothing they do is on the way to a window.
	controller.startUsageReaders();
	// A Mac menu bar describes the key window, so it is rebuilt when the key
	// window changes as well as when the model does.
	electron.app.on("browser-window-focus", () => {
		refreshMenu();
	});
	electron.app.on("browser-window-blur", () => {
		refreshMenu();
	});
}
