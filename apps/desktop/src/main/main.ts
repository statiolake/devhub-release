/**
 * The file Electron runs (apps/desktop/package.json "main", and the packaged
 * app's `Resources/app/package.json`), in the order it has to happen.
 */

// MUST stay the first import.
import { PAGE_SCHEME_PRIVILEGES } from "../model/origins.js";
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
import { platformPowerBlocker } from "./shell/keepAwake.js";
import { appController } from "./shell/appController.js";
import { shellWindowIfCreated } from "./shell/shellWindow.js";
import { FRAME_SCHEME_PRIVILEGES } from "./shell/framesProtocol.js";
import { ownTemporaryPlace } from "./temporaryFolder.js";
import { activeProfile, ownDirectory } from "../model/profile.js";

const { app, protocol, Menu } = electron;
startupTrace("main:start");

const args = minimist(process.argv.slice(1), {
	string: ["user-data-dir"],
});

// Before anything derives a path or writes a line. An explicit --user-data-dir
// wins, for the scratch runs that pass one.
const profile = activeProfile();
const userDataPath =
	typeof args["user-data-dir"] === "string" && args["user-data-dir"] !== ""
		? args["user-data-dir"]
		: profile.userDataDirectory;
installMainLog(mainLogPath(userDataPath));
// Everything else follows the platform's power saving.
if (process.platform === "darwin") keepAppAwakeWith(platformPowerBlocker());
startEventLoopLagMonitor();

// The menu bar, the Dock and the window switcher read the running bundle's
// Info.plist instead, which is DevHub's in both modes: the packaged app
// (scripts/package-nightly.py) and, on a Mac, the branded clone of npm's
// Electron a source run boots (dev.sh).
//
// The single-instance lock is taken in `userData`: two DevHubs of one profile
// are one DevHub, two profiles are two.
app.setName(profile.applicationName);
app.setPath("userData", userDataPath);

if (!app.requestSingleInstanceLock()) {
	// The one that runs is the one the person means: a second launch from the Dock
	// or a shell brings it to the front (below) and ends.
	console.log(
		"[devhub] another DevHub of this profile is running; handing over to it",
	);
	app.exit(0);
} else {
	// The profile is this DevHub's from here on. The last of its end, so that
	// what the shutdown still runs has it.
	app.once("quit", ownTemporaryPlace(ownDirectory(userDataPath)));

	app.on("second-instance", (_event, argv) => {
		shellWindowIfCreated()?.raiseFromAppActivation();
		// A link opened by launching DevHub with it: macOS sends the running app
		// `open-url` instead.
		offerDevhubUrls(argv);
	});

	// The shell sets DevHub's own (`shell/menu.ts`).
	Menu.setApplicationMenu(null);

	// Before `ready`, as Electron requires.
	protocol.registerSchemesAsPrivileged([
		PAGE_SCHEME_PRIVILEGES,
		FRAME_SCHEME_PRIVILEGES,
	]);

	// Before `ready`, and so before there is a window or anything to stop.
	answerQuits(app);

	// Listened for before `ready`: a file dropped on a DevHub that is not running
	// arrives as `open-file` earlier.
	watchForFinderOpens();
	watchForDevhubUrls(process.argv.slice(1));
	claimDevhubScheme(profile.isDefault);

	// Closing the window hides it on macOS (`shellWindow.ts`), and the app stays
	// until it is quit. Elsewhere the last window closing is the end, as
	// Electron's default would have it.
	app.on("window-all-closed", () => {
		if (process.platform !== "darwin") app.quit();
	});

	app.once("ready", () => {
		startupTrace("main:ready");
		void onReady().catch((error: unknown) => {
			exitWithError(STARTUP_FAILED_TITLE, error);
		});
	});
}

async function onReady(): Promise<void> {
	// tmux, git and the Agents' host scripts are started by a utility process from
	// here on, not on main's thread, and so are the long-lived streams, a remote
	// Agent's journal among them.
	const processHost = processHostRunner();
	setChildRunner(processHost);
	setStreamRunner(processHost);
	const letGoOfProcessHost = () => {
		setChildRunner(undefined);
		setStreamRunner(undefined);
		processHost.dispose();
	};
	// Made first, so the shutdown lets go of it last: what shutting down still
	// runs needs it, and what runs after that step starts in main again.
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
	// For the ends that do not wait for that step: a shutdown past its deadline,
	// and an exit on an error (`exitWithError`).
	app.once("quit", letGoOfProcessHost);
	// Past this line only a start nobody quit (`shell/startPlan.ts`).
	await bootstrapShell(userDataPath);
	const controller = appController();
	// The process host has run commands since before there was anyone to tell, so
	// one given up on by now is said here.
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
	// What launched DevHub, or arrived while it started, has a model to find its
	// place in now.
	devhubUrlOpens.answerWith(
		(url) => controller.devhubLinks.openDevhubUrl(url),
		(error) => {
			controller.notices.noteFailure(error);
		},
	);
}
