/**
 * Bring up the App Shell, as one list of named steps (`startPlan.ts`) in an
 * order that is load-bearing at every step: the control socket, the settings,
 * the theme, the window, the controller with everything that does DevHub's
 * work, the window drawn from what is kept, and then, once the login shell has
 * answered, what starts programs.
 */

import { START_STEPS } from "./startSteps.js";
import { homedir } from "node:os";
import {
	childEnvironmentMade,
	resolveLoginEnvironment,
	type LoginEnvironment,
} from "./loginEnvironment.js";
import { join } from "node:path";
import { APP_ROOT, preloadPath } from "./appRoot.js";
import { devhubOwner } from "../terminal/owner.js";
import { machineIdentity } from "../terminal/machineIdentity.js";
import { askOwnerMoved, wasOnHosts } from "./ownerMoved.js";
import { createAppController, type AppController } from "./appController.js";
import { installMainFailureRoot } from "./mainFailureRoot.js";
import { appearanceMode } from "./appearanceMode.js";
import { installShellTheme, ShellTheme, shellTheme } from "./shellTheme.js";
import {
	installThemePublication,
	ThemePublication,
} from "./themePublication.js";
import { themeFilePath } from "../../model/publishedTheme.js";
import { themeSettings } from "./themeSettings.js";
import { registerShellPageProtocol } from "./shellPageProtocol.js";
import { electron } from "../electron.js";
import { installWebFrames } from "./framesProtocol.js";
import { pageIpc } from "../pageIpc.js";
import { changed, onPhoneState, stateNow } from "../pageStates.js";
import { createShellWindow, shellWindow } from "./shellWindow.js";
import { isQuitting, quitSignal, runs } from "./lifecycle.js";
import { noticeAbout } from "./notices.js";
import { installRendererRecovery } from "./pageRecovery.js";
import {
	installSettingsWindow,
	openSettingsWindow,
	settingsWindow,
} from "./settingsWindow.js";
import { logDirectoryFor } from "../diagnostics/mainLog.js";
import { installTaskManagerWindow } from "./taskManagerWindow.js";
import { installTokenManagerWindow } from "./tokenManagerWindow.js";
import { processAt } from "./taskManagerReading.js";
import { refreshMenu } from "./menu.js";
import {
	startControlServer,
	type ControlHandlers,
	type ControlServer,
} from "../cli/controlServer.js";
import { DevhubStart } from "../cli/devhubStart.js";
import { PhonePage } from "../web/phonePage.js";
import { WebSessions, webSessionsPath } from "../web/webSessions.js";
import { registerWebSignInIpc } from "../web/webSignIn.js";
import { controlSocketPath } from "../cli/protocol.js";
import { HostRoads } from "../cli/hostRoads.js";
import { activeProfile } from "../../model/profile.js";
import { customThemesOf } from "../../model/configTables/themes.js";
import { themeSelectionOf } from "../../model/config.js";
import { RunningSettings } from "./runningSettings.js";
import { checkExtensionsAtStart } from "../extensions/service.js";
import { ExtensionPresses } from "../extensions/presses.js";
import { EXTENSION_CALLS } from "../../ipc/extensions.js";
import { failureText } from "../../model/failure.js";
import { finderOpen, finderOpens } from "./openFromFinder.js";
import { mainWindowPlace } from "./mainWindowPlace.js";
import { pageWindows } from "./pageWindow.js";
import { THIS_MACHINE } from "../../model/machineId.js";

import {
	type PageIntent,
	INTENT_CALLS,
	PROJECTION_CALLS,
} from "../../ipc/appShell.js";
import { BROWSER_CALLS } from "../../ipc/browser.js";
import { CLIPBOARD_CALLS } from "../../ipc/clipboard.js";
import {
	COMMAND_LINE_CALLS,
	COMMAND_RUN_CALLS,
} from "../../ipc/commandLine.js";
import { CONTEXT_MENU_CALLS } from "../../ipc/contextMenu.js";
import { CONVERSATION_STREAM_CALLS } from "../../ipc/conversation.js";
import { DRAFT_CALLS } from "../../ipc/drafts.js";
import { EDITOR_CALLS } from "../../ipc/editor.js";
import { EDITOR_FILE_CALLS } from "../../ipc/editorFiles.js";
import { LIGHTBOX_CALLS } from "../../ipc/lightbox.js";
import { MODAL_CALLS } from "../../ipc/modals.js";
import { NOTICE_CALLS } from "../../ipc/notices.js";
import { PAGE_CALLS } from "../../ipc/page.js";
import { PAGE_HOST_CALLS } from "../../ipc/pageHost.js";
import { PAGE_NOTICE_CALLS } from "../../ipc/pageNotices.js";
import { PAGE_OVERLAY_CALLS } from "../../ipc/pageOverlay.js";
import { PANE_CALLS } from "../../ipc/panes.js";
import { WINDOW_CALLS } from "../../ipc/window.js";
import { callsOf, EVERYTHING, type Opened } from "../startGate.js";
import { StartPlan } from "./startPlan.js";
import { sayUnwrittenFiles } from "./startNotices.js";
import { extensionLog } from "./installedExtensions.js";
import { SHELL_DOCUMENT } from "../../model/origins.js";

export async function bootstrapShell(userDataPath: string): Promise<void> {
	const start = new DevhubStart<ControlHandlers>();
	// Whoever waits is told as the quit begins, not once the step it found
	// under way is over.
	quitSignal().addEventListener("abort", () => start.quit(), { once: true });
	const roads = new HostRoads({ userDataPath, home: homedir(), start });
	const doors = new Doors(roads);
	try {
		await startPlan({ userDataPath, start, roads, doors }).carryOut();
	} catch (error) {
		// Whoever waited is told before the person is: the native box this
		// ends in holds main for as long as it stands
		// (`diagnostics/mainErrors.ts`). The door is closed with it, so that a
		// command run while it stands does not wait for a main that is held.
		start.failed(error);
		await doors.close();
		throw error;
	}
}

/** What a `devhub` command comes in by: this machine's socket, and the hosts'. */
class Doors {
	readonly #roads: HostRoads;
	#control: ControlServer | undefined;

	constructor(roads: HostRoads) {
		this.#roads = roads;
	}

	async open(userDataPath: string, start: DevhubStart<ControlHandlers>) {
		this.#control = await startControlServer(
			controlSocketPath(userDataPath),
			start,
			THIS_MACHINE,
		);
	}

	/**
	 * What has been answered is written. The connections open on purpose (an
	 * EDITOR's `--wait`, a toolchain stream) are not waited for: they would
	 * hold a shutdown to its deadline.
	 */
	async close(): Promise<void> {
		void this.#control?.close();
		await this.#roads.close();
		await new Promise((written) => setImmediate(written));
	}
}

interface StartParts {
	readonly userDataPath: string;
	readonly start: DevhubStart<ControlHandlers>;
	readonly roads: HostRoads;
	readonly doors: Doors;
}

export function startPlan({ userDataPath, start, roads, doors }: StartParts) {
	return (
		StartPlan.begin
			.step({
				name: START_STEPS.commands,
				// A socket that cannot be taken fails the start, with no warning in
				// its place: a `devhub` command that silently does nothing is worse
				// than one that says DevHub is not running.
				run: async () => {
					await doors.open(userDataPath, start);
					runs({
						doors: [
							{ name: "close the control sockets", run: () => doors.close() },
						],
					});
				},
			})
			// Loaded before anything is made from them: the window is made with
			// `appearance.title_bar` and in the colour theme they name. A file DevHub
			// cannot use is the defaults here, and one notice once there is a page to
			// show it on.
			.step({
				name: START_STEPS.settings,
				run: async () => ({
					settings: await RunningSettings.open(activeProfile(), homedir()),
				}),
			})
			// Asked now, and waited for once the window is drawn: a person's shell
			// start-up can take a good part of a second. A quit ends the shell,
			// whichever step it finds.
			.step({
				name: "ログインシェルの起動",
				run: ({ settings }) => ({
					login: resolveLoginEnvironment({
						enabled: settings.config.general.import_login_environment,
						quit: quitSignal(),
					}),
				}),
			})
			.step({
				name: "配色の用意",
				run: ({ settings }) => {
					wearTheme(settings);
				},
			})
			.step({
				name: START_STEPS.window,
				run: ({ settings }) => {
					registerShellPageProtocol(join(APP_ROOT, "dist", "shell"), () =>
						shellTheme().palette(),
					);
					installWebFrames();
					const { place, refused } = mainWindowPlace(userDataPath);
					createShellWindow(
						preloadPath("shell"),
						SHELL_DOCUMENT,
						shellTheme().palette(),
						settings.config.appearance.title_bar,
						place,
					);
					return { placeRefused: refused };
				},
			})
			// Before anything is made or ended by it: a data folder brought from another
			// machine is asked about here.
			.step({
				name: START_STEPS.owner,
				run: async () => ({
					owner: await devhubOwner(userDataPath, {
						machine: machineIdentity,
						elsewhere: () => wasOnHosts(userDataPath),
						ask: askOwnerMoved,
					}),
				}),
			})
			.step({
				name: START_STEPS.lastState,
				run: async ({ settings, owner }) => {
					const controller = await createAppController(
						userDataPath,
						settings,
						roads,
						owner,
					);
					runs(controller.shutdownPlan());
					return { controller };
				},
			})
			// The window appears in the theme's ground while the rest is made, and the
			// page is there once what it draws is.
			.step({
				name: "画面の読み込みの開始",
				run: ({ controller }) => {
					sayOnThePages(controller);
					shellWindow().openPage();
				},
				opens: () => OPENS_PAGE_READ,
			})
			.step({
				name: "ほかのウインドウとメニューの用意",
				run: ({ controller, settings, login }) => {
					installWindows(controller, settings, login, userDataPath);
					controller.installMenuBar();
					controller.installChords();
				},
			})
			// Main serves the page its files, so what has main's thread to itself
			// waits until it has them.
			.step({
				name: "画面の読み込み",
				run: () => shellWindow().pageRead(quitSignal()),
			})
			// Nothing that is drawn waits for the login shell. What starts no program is
			// opened here; every other ask waits for the last step, and so does one
			// nobody has thought of. A state is never among those that wait: it says
			// what stands, or nothing yet.
			.step({
				name: START_STEPS.screen,
				run: ({ controller }) => {
					// Registering this listener publishes the current answer, so it is
					// made before the first thing the document is told.
					shellWindow().onWindowFocusChanged((focused) => {
						controller.windowFocusChanged(focused);
					});
					controller.openWindow();
				},
				opens: ({ controller }) =>
					opensWithoutPrograms((editor) => controller.filesHere(editor)),
			})
			.step({
				name: START_STEPS.loginEnvironment,
				run: async ({ controller, login }) => {
					const answered = await login;
					if (!isQuitting()) controller.adoptEnvironment(answered);
				},
			})
			.step({
				name: START_STEPS.terminals,
				run: ({ controller }) => {
					controller.startTerminals();
				},
			})
			.step({
				name: "Orchestrator の開始",
				run: ({ controller }) => {
					controller.beginOrchestrating();
				},
			})
			.step({
				name: START_STEPS.record,
				run: ({ controller }) => controller.recordRun(),
			})
			.step({
				name: "マシンの追跡の開始",
				run: ({ controller }) => {
					controller.watchMachines();
					controller.sweepOnceDrawn();
				},
			})
			.step({
				name: "拡張機能ホストの起動",
				run: ({ controller }) => {
					controller.startExtensionHosts();
				},
			})
			// DevHub is opened to the person, to `devhub` and to a phone in one
			// turn, which no quit comes into.
			.step({
				name: "起動の完了",
				run: ({ controller, settings, placeRefused }) => {
					controller.notices.fileSaid(placeRefused);
					openToTheDesktop(controller);
					const phone = phonePage(controller, settings, userDataPath);
					checkExtensionsAtStart(
						controller.extensions.service,
						() => {
							openSettingsWindow("Extensions");
						},
						extensionLog,
					);
					// The readers need the login environment, and nothing they do is on
					// the way to a window.
					controller.usage.start();
					start.done(controller.controlHandlers());
					// Last: a phone, too, only ever asks a DevHub that has started. What
					// keeps it from being served is said by the page itself.
					void phone.start();
				},
				opens: () => [EVERYTHING],
			})
	);
}

/**
 * The document's word that it is read, which the start waits for
 * (`ShellWindow.pageRead`): held at the gate, it would come only after the wait
 * for it had run out. Exported for its test.
 */
export const OPENS_PAGE_READ: readonly Opened[] = [
	callsOf(WINDOW_CALLS, ["started"]),
];

/**
 * What the window drawn before the login shell has answered may ask and do:
 * all of it is read from the model, the settings and this machine's files, and
 * starts no program. Exported for its test.
 */
export function opensWithoutPrograms(
	filesHere: (editor: unknown) => boolean,
): readonly Opened[] {
	return [
		{ kind: "effect", effect: "detach" },
		{ kind: "effect", effect: "persist_state" },
		{ kind: "family", family: WINDOW_CALLS },
		{ kind: "family", family: PAGE_CALLS },
		{ kind: "family", family: PAGE_NOTICE_CALLS },
		{ kind: "family", family: PROJECTION_CALLS },
		{ kind: "family", family: NOTICE_CALLS },
		{ kind: "family", family: MODAL_CALLS },
		{ kind: "family", family: LIGHTBOX_CALLS },
		{ kind: "family", family: CONTEXT_MENU_CALLS },
		{ kind: "family", family: CLIPBOARD_CALLS },
		{ kind: "family", family: DRAFT_CALLS },
		{ kind: "family", family: BROWSER_CALLS },
		{ kind: "family", family: COMMAND_LINE_CALLS },
		{ kind: "family", family: COMMAND_RUN_CALLS },
		{ kind: "family", family: PANE_CALLS },
		// A conversation is read from its host's files; what is said to it waits.
		{ kind: "family", family: CONVERSATION_STREAM_CALLS },
		{ kind: "family", family: PAGE_HOST_CALLS },
		{ kind: "family", family: PAGE_OVERLAY_CALLS },
		// The model moves at once, and what that asks of the world waits
		// (`AppController.perform`). A session gone on with, and an Agent
		// handed over, ask a CLI before the model moves.
		callsOf(INTENT_CALLS, ["dispatch"], ([wire]) => {
			const intent = wire as PageIntent;
			return !(
				intent.kind === "set_agent_managed" ||
				(intent.kind === "create_agent" && "resume" in intent)
			);
		}),
		callsOf(
			EDITOR_CALLS,
			[
				"getEditorStart",
				"runBoundCommand",
				"setEditorSetting",
				"persistEditorSetting",
				"saveEditorSession",
				"reportEditorNotice",
				"resolveEditorNotice",
				"tellEditorModified",
				"takeEditorOpens",
				"tellEditorClosed",
				"tellEditorWindows",
				"takeEditorPaneAsks",
				"answerEditorPane",
				"backupEditorBuffer",
				"discardEditorBackup",
				"editorFlushed",
			],
			([editor]) => filesHere(editor),
		),
		callsOf(
			EDITOR_FILE_CALLS,
			[
				"readEditorFile",
				"getEditorContainer",
				"writeEditorFile",
				"watchEditorFiles",
				"listEditorDirectory",
				"watchEditorDirectories",
			],
			([editor]) => filesHere(editor),
		),
	];
}

/**
 * Before the page is servable and before the window exists, because both are
 * created wearing it.
 */
function wearTheme(settings: RunningSettings): void {
	// Which of the two is the appearance's answer, so the appearance the settings
	// ask for is applied first.
	appearanceMode().ownNativeTheme(electron.nativeTheme);
	appearanceMode().apply(settings.config.appearance.mode);
	installThemePublication(
		new ThemePublication({
			file: themeFilePath(activeProfile()),
			onFailure: (what, error) => {
				console.error(
					`[devhub] the colour theme was not published to ${what}: ${failureText(error)}`,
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
	electron.nativeTheme.on("updated", () => {
		shellTheme().appearanceChanged();
	});
}

function sayOnThePages(controller: AppController): void {
	// The GPU process going, and waking up: every page repaints. The pages'
	// own renderers are watched where each page is made (`supervisePage`),
	// and one reloaded is said on the toast. No page is loaded before this.
	installRendererRecovery(isQuitting, (page, what) => {
		controller.pageNotices.reloaded(page, what);
	});
	// From here main has somewhere to put a failure nobody caught. Installed as
	// early as there is a controller to publish through, because everything
	// after this line is a thing that can fail.
	installMainFailureRoot(controller.notices);
	sayUnwrittenFiles(controller.notices);
	shellTheme().onDidChange(() => {
		const next = shellTheme().palette();
		shellWindow().applyPalette(next);
		for (const window of pageWindows()) window.applyPalette(next);
		changed(PAGE_CALLS.onTheme);
		controller.windowLook.publishAppearance();
	});
	for (const problem of shellTheme().takeProblems()) {
		controller.notices.report(noticeAbout("color_theme_unavailable", problem));
	}
}

function installWindows(
	controller: AppController,
	settings: RunningSettings,
	login: Promise<LoginEnvironment>,
	userDataPath: string,
): void {
	installSettingsWindow({
		settings,
		logDirectory: logDirectoryFor(userDataPath),
		preloadPath: preloadPath("settings"),
		previousExit: () => controller.previousExit(),
		launchEnvironment: childEnvironmentMade,
		loginEnvironment: () => login,
		claudeApiKeyState: () => controller.usage.keyState(),
		readApiKeyAgain: () => controller.readApiKeyAgain(),
		preflightSocket: (name) => controller.socket.preflight(name),
		changeSocket: (name) => controller.socket.change(name),
		trust: controller.trustSettings(),
		secrets: controller.secrets.desk,
		extensions: new ExtensionPresses({
			service: controller.extensions.service,
			settings,
			changed: () => changed(EXTENSION_CALLS.onExtensions),
		}),
		themes: themeSettings({ theme: shellTheme }),
	});

	installTaskManagerWindow({
		preloadPath: preloadPath("taskManager"),
		read: () => controller.taskManager.read(),
		processAt,
		stopAgent: (agentId) => {
			controller.taskManager.stopAgent(agentId);
		},
		reveal: (target) => {
			controller.taskManager.reveal(target);
		},
		signal: (pid) => {
			process.kill(pid, "SIGTERM");
		},
	});

	installTokenManagerWindow({
		preloadPath: preloadPath("tokenManager"),
		tokens: (query) => controller.tokenReports.report(query),
	});
}

function openToTheDesktop(controller: AppController): void {
	// `open-file` has been collecting paths since before `ready`
	// (`openFromFinder.ts`): this is where there is a DevHub to open them in, by
	// the `devhub` command's own entry point.
	finderOpens.answerWith(finderOpen(controller.cliOpens), (error) =>
		controller.notices.noteFailure(error),
	);

	// macOS: the dock icon brings the shell back after its window was hidden.
	electron.app.on("activate", () => {
		shellWindow().raiseFromAppActivation();
	});

	// A Mac menu bar describes the key window, so it is rebuilt when the key
	// window changes as well as when the model does.
	electron.app.on("browser-window-focus", () => {
		refreshMenu();
	});
	electron.app.on("browser-window-blur", () => {
		refreshMenu();
	});
}

/**
 * The page for a phone (`docs/web-ui.md`), served while `[web] enabled` asks.
 * What keeps it from starting, or from an address, is a warning, not a startup
 * failure: DevHub works without it, and Settings → Phone says why.
 */
function phonePage(
	controller: AppController,
	settings: RunningSettings,
	userDataPath: string,
): PhonePage {
	const webSessions = new WebSessions(webSessionsPath(userDataPath));
	controller.notices.fileSaid(webSessions.problem);
	const page = new PhonePage({
		settings,
		sessions: webSessions,
		shellRoot: join(APP_ROOT, "dist", "shell"),
		palette: () => shellTheme().palette(),
		...controller.answerPhone(),
		stateNow,
		onPhoneState,
		onPhoneFailure: (listener) => controller.phoneFailures.add(listener),
		onError: (error) => controller.notices.noteFailure(error),
	});
	runs({
		doors: [
			{
				name: "close the phone's page",
				// Not waited for, as the socket's connections are not.
				run: () => {
					void page.close();
				},
			},
		],
	});
	registerWebSignInIpc({
		pageIpc: pageIpc(),
		settingsPage: () => settingsWindow.contents(),
		page,
		sessions: webSessions,
	});
	return page;
}
