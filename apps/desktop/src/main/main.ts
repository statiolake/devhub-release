/**
 * The file Electron runs (apps/desktop/package.json "main", and the packaged
 * app's `Resources/app/package.json`): DevHub's main process, from the first
 * line.
 *
 * What it does, in the order it has to happen:
 *
 *   1. `./shimEntry.js` first: the quit trace and the microphone permission,
 *      before anything can quit or ask.
 *   2. The profile's user-data directory, its one-time migration, the main
 *      log and the event-loop monitor — before anything derives a path or
 *      writes a line.
 *   3. The app's name and `userData` path, then the single-instance lock,
 *      which Electron takes in that directory: two DevHubs of one profile are
 *      one DevHub, two profiles are two.
 *   4. `devhub-app:`, the pages' scheme, registered as privileged before
 *      `ready`, as Electron requires.
 *   5. What answers a quit, for as long as this process runs
 *      (`shell/lifecycle.ts`).
 *   6. Finder's `open-file` and the system's `open-url` (a `devhub:` link
 *      from Slack or a browser), listened for before `ready` (they fire
 *      earlier), and the `devhub` scheme claimed for this DevHub.
 *   7. On `ready`: the process host, then the shell (`bootstrapShell`), then
 *      the links that waited are followed.
 */

// The quit trace and the microphone permission. MUST stay the first import.
import { PAGE_SCHEME } from "../ipc/origins.js";
import "./shimEntry.js";

import minimist from "minimist";
import { electron } from "./electron.js";
import { startupTrace } from "./diagnostics/startupTrace.js";
import {
	exitWithError,
	STARTUP_FAILED_TITLE,
} from "./diagnostics/mainErrors.js";
import { installMainLog, mainLogPath } from "./diagnostics/mainLog.js";
import { startEventLoopLagMonitor } from "./diagnostics/eventLoopLag.js";
import {
	PROCESS_HOST_GIVEN_UP,
	processHostRunner,
} from "./processHost/client.js";
import { setChildRunner } from "./terminal/command.js";
import { setStreamRunner } from "./runtime/byteStream.js";
import { watchForFinderOpens } from "./shell/openFromFinder.js";
import {
	claimDevhubScheme,
	devhubUrlOpens,
	offerDevhubUrls,
	watchForDevhubUrls,
} from "./shell/openFromUrl.js";
import { bootstrapShell } from "./shell/bootstrapShell.js";
import { answerQuits, runs } from "./shell/lifecycle.js";
import { keepAppAwakeWith } from "./browser/agentHold.js";
import { appController } from "./shell/appController.js";
import { shellWindowIfCreated } from "./shell/shellWindow.js";
import { FRAME_SCHEME_PRIVILEGES } from "./shell/framesProtocol.js";
import { activeProfile } from "../model/profile.js";

const { app, protocol, Menu } = electron;
startupTrace("main:start");

const args = minimist(process.argv.slice(1), {
	string: ["user-data-dir"],
});

// 2. Which DevHub this is (model/profile.ts derives every location from it).
// An explicit --user-data-dir still wins, for the scratch runs that pass one.
const profile = activeProfile();
const userDataPath =
	typeof args["user-data-dir"] === "string" && args["user-data-dir"] !== ""
		? args["user-data-dir"]
		: profile.userDataDirectory;
// Main's console goes to <userData>/logs/devhub-main.log as well, from here
// on — a packaged app's stdout is nobody's (diagnostics/mainLog.ts).
installMainLog(mainLogPath(userDataPath));
// A page an Agent works on is a page in front (`browser/agentHold.ts`): on
// macOS, App Nap would slow a hidden app's timers whatever Chromium does, so
// the app is kept from being suspended while some page is held, and only
// then. Everything else follows the platform's power saving.
if (process.platform === "darwin")
	keepAppAwakeWith({
		start: () => electron.powerSaveBlocker.start("prevent-app-suspension"),
		stop: (id) => electron.powerSaveBlocker.stop(id),
	});
// A line in that log whenever main's event loop was held up, and by what.
startEventLoopLagMonitor();

// 3. Electron's name for the app. The menu bar, the Dock and the window
// switcher read the running bundle's Info.plist instead, which is DevHub's in
// both modes: the packaged app (scripts/package-nightly.py) and, on a Mac,
// the branded clone of npm's Electron a source run boots (dev.sh).
app.setName(profile.applicationName);
app.setPath("userData", userDataPath);

if (!app.requestSingleInstanceLock()) {
	// Another DevHub of this profile is running: it is the one the person
	// means. The `devhub` command reaches it over its control socket; a second
	// launch from the Dock or a shell brings it to the front (below) and ends.
	console.log(
		"[devhub] another DevHub of this profile is running; handing over to it",
	);
	app.exit(0);
} else {
	app.on("second-instance", (_event, argv) => {
		shellWindowIfCreated()?.raiseFromAppActivation();
		// A link opened by launching DevHub with it (not macOS, which sends
		// the running app `open-url` instead): followed here.
		offerDevhubUrls(argv);
	});

	// No default menu: the shell sets DevHub's own (`shell/menu.ts`).
	Menu.setApplicationMenu(null);

	// 4. The pages' own scheme, served from one directory only
	// (shell/shellPageProtocol.ts).
	protocol.registerSchemesAsPrivileged([
		{
			scheme: PAGE_SCHEME,
			privileges: {
				secure: true,
				standard: true,
				supportFetchAPI: true,
				corsEnabled: true,
				codeCache: true,
			},
		},
		// Extension pages' web frames (shell/framesProtocol.ts).
		FRAME_SCHEME_PRIVILEGES,
	]);

	// 5. Before `ready`, and so before there is a window or anything to stop:
	// a quit is DevHub's to answer at every moment from here on.
	answerQuits(app);

	// 6. macOS: a file dropped on a DevHub that is not running yet arrives as
	// `open-file` before `ready`; `openFromFinder.ts` queues it until there is
	// a shell to open it in.
	watchForFinderOpens();
	// And a `devhub:` link, the same way (`openFromUrl.ts`).
	watchForDevhubUrls(process.argv.slice(1));
	claimDevhubScheme(profile.isDefault);

	// DevHub is the app, not its window: closing the window hides it on macOS
	// (`shellWindow.ts`), and the app stays until it is quit. Elsewhere the
	// last window closing is the end, as Electron's default would have it.
	app.on("window-all-closed", () => {
		if (process.platform !== "darwin") app.quit();
	});

	app.once("ready", () => {
		startupTrace("main:ready");
		// A launch that failed is said in a native box (there may be no window
		// to say it in) and is the end of the process (`mainErrors.ts`).
		void onReady().catch((error: unknown) => {
			exitWithError(STARTUP_FAILED_TITLE, error);
		});
	});
}

async function onReady(): Promise<void> {
	// tmux, git and the Agents' host scripts are started by a utility process
	// from here on, not on main's thread (processHost/client.ts), and so are
	// the long-lived streams, a remote Agent's journal among them.
	const processHost = processHostRunner();
	setChildRunner(processHost);
	setStreamRunner(processHost);
	const letGoOfProcessHost = () => {
		setChildRunner(undefined);
		setStreamRunner(undefined);
		processHost.dispose();
	};
	// Made first, so the shutdown lets go of it last (`shell/lifecycle.ts`):
	// what shutting down still runs needs it, and what runs after that step
	// starts in main again.
	runs({
		stopped: [
			{
				name: "let go of the process host",
				run: async () => {
					// What the steps before this one ended is ended by it.
					await processHost.killed();
					letGoOfProcessHost();
				},
			},
		],
	});
	// And at `quit`, for the ends that do not wait for that step: a shutdown
	// past its deadline, and an exit on an error (`exitWithError`). Letting go
	// twice is once (`processHost/client.ts`, `dispose`).
	app.once("quit", letGoOfProcessHost);
	// Past this line only a start nobody quit (`shell/startPlan.ts`).
	await bootstrapShell(userDataPath);
	const controller = appController();
	// Commands go on without the process host, from main's thread: the person
	// is told, and starts it again from the notice. It has run commands since
	// before there was anyone to tell, so one given up on by now is said here.
	processHost.onGaveUp(() => {
		const { key, summary, detail, restart } = PROCESS_HOST_GIVEN_UP;
		controller.notices.report({
			key,
			summary,
			detail,
			actions: [
				{
					label: restart,
					run: () => {
						processHost.restart();
						controller.notices.resolve(key);
					},
				},
			],
		});
	});
	// A link that launched DevHub, or arrived while it started, is followed
	// now that there is a model to find its place in.
	devhubUrlOpens.answerWith(
		(url) => controller.devhubLinks.openDevhubUrl(url),
		(error) => {
			controller.notices.noteFailure(error);
		},
	);
}
