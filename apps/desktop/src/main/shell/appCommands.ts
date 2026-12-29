/**
 * DevHub's commands about DevHub itself: its log, its `devhub` command put
 * in PATH, the Inspector on one of its pages, the system's setting a refusal
 * is about. Each ends outside DevHub's own pages, and says so when it could
 * not.
 */

import { APP_ROOT, cliBinaryPath } from "./appRoot.js";
import { homedir } from "node:os";
import { noticeOf, type Notices } from "./notices.js";
import { electron } from "../electron.js";
import { openOutside, openWithSystem } from "./systemHandoff.js";
import {
	PRIVACY_PANE_NAMES,
	PRIVACY_PANE_URLS,
	type PrivacyPane,
} from "../../model/privacyPanes.js";
import { activeProfile } from "../../model/profile.js";
import { errorWire, withSummary } from "../../model/failure.js";
import { shellDocument } from "./shellWindow.js";
import { mainLogPath } from "../diagnostics/mainLog.js";
import { controlSocketPath } from "../cli/protocol.js";
import { childEnvironmentMade } from "./loginEnvironment.js";
import {
	installLauncher,
	launchCommandFor,
	type LauncherRequest,
} from "../cli/install.js";
import type { ChordEffects } from "./keyboard.js";
import { devhubProduct } from "../product.js";
import { openSettingsWindow } from "./settingsWindow.js";
import { openTaskManagerWindow } from "./taskManagerWindow.js";
import { openTokenManagerWindow } from "./tokenManagerWindow.js";
import { pageWindows } from "./pageWindow.js";

/**
 * The `devhub` launcher this DevHub writes (`cli/install.ts`): the one the
 * install command puts on the PATH and the one the `/devhub` skill names.
 *
 * It execs the `devhub` binary this app's build left for this machine
 * (`out/cli/<os>-<arch>/devhub`, Go, `docs/devhub-cli.md`), in a checkout and
 * in a bundle alike. How this DevHub is started is written down by the DevHub
 * that is running: a bundle the Finder can open, or the checkout's own dev.sh
 * (`launchCommandFor`).
 */
export function launcherRequest(userDataPath: string): LauncherRequest {
	return {
		cliBinary: cliBinaryPath(),
		socketPath: controlSocketPath(userDataPath),
		commandName: activeProfile().cliCommandName,
		profile: activeProfile().profile,
		launchCommand: launchCommandFor(APP_ROOT),
	};
}

export interface AppCommandsPorts {
	readonly notices: Pick<Notices, "answer">;
	readonly userDataPath: string;
	/** How many extensions wait on Install or Allow at Settings ▸ Extensions. */
	readonly extensionsAwaiting: () => number;
}

/** What DevHub does about itself, asked for as a command. */
export class AppCommands {
	readonly #ports: AppCommandsPorts;

	constructor(ports: AppCommandsPorts) {
		this.#ports = ports;
	}

	/** The commands carried out here (`chords.ts`): rows of the keys' table. */
	readonly commandActs = {
		open_settings: () => {
			// At Settings ▸ Extensions while one waits on Install or Allow
			// there, as Settings… in the menu says (`settingsLabel`).
			openSettingsWindow(
				this.#ports.extensionsAwaiting() === 0 ? undefined : "Extensions",
			);
		},
		open_log: () => this.openLog(),
		"open-privacy-settings": ({ pane }) => this.openPrivacySettings(pane),
		open_task_manager: () => {
			openTaskManagerWindow();
		},
		open_token_manager: () => {
			openTokenManagerWindow();
		},
		install_cli: () => this.installCli(),
		open_developer_tools: () => {
			this.openDeveloperTools();
		},
		open_help: () =>
			openOutside(`${devhubProduct().homepage}#readme`, "ヘルプ"),
		quit: () => {
			electron.app.quit();
		},
	} satisfies Partial<ChordEffects>;

	/**
	 * A pane of macOS's privacy settings (Files and Folders, Full Disk
	 * Access), in System Settings: the button of a refusal's notice
	 * (`privacyRefusals.ts`). There is no such pane off the Mac, and that
	 * is said.
	 */
	async openPrivacySettings(pane: PrivacyPane): Promise<void> {
		if (process.platform !== "darwin") {
			this.#ports.notices.answer({
				level: "info",
				summary: `「${PRIVACY_PANE_NAMES[pane]}」の設定は macOS にだけあります。`,
			});
			return;
		}
		await openOutside(
			PRIVACY_PANE_URLS[pane],
			`「${PRIVACY_PANE_NAMES[pane]}」の設定を開く`,
		);
	}

	/**
	 * `DevHub: Open Log`: main's log (`diagnostics/mainLog.ts`), in whatever
	 * the Mac opens a `.log` file with — Console, unless the person chose
	 * another app.
	 *
	 * Not in a workbench: the log is most wanted when a workbench is the thing
	 * misbehaving (or asleep, and opening one would wake it and write more of
	 * the log being read), a five-megabyte file is not a thing to put in an
	 * editor's history, and Console follows the file as it grows. Settings'
	 * log folder button opens the folder it is in.
	 */
	async openLog(): Promise<void> {
		const file = mainLogPath(this.#ports.userDataPath);
		// Said before it is opened, so the file exists and ends with this.
		console.log(`[devhub] log: opening ${file}`);
		try {
			await openWithSystem(file);
		} catch (error) {
			this.#ports.notices.answer(
				noticeOf(withSummary(errorWire(error), "ログを開けませんでした。"), {
					retry: () => this.openLog(),
				}),
			);
		}
	}

	/**
	 * `DevHub: Install 'devhub' command in PATH`: write the launcher
	 * (`cli/install.ts`) and say where it went, or why it went nowhere.
	 *
	 * DevHub's own command rather than a workbench's, because the launcher is
	 * DevHub's and DevHub has no workbench to run a command in. The answer is
	 * a notice, modeless: it is the one sentence the person asked for, and it
	 * may tell them to change their PATH, which they do afterwards.
	 */
	async installCli(): Promise<void> {
		let message: string;
		try {
			message = installLauncher({
				...launcherRequest(this.#ports.userDataPath),
				home: homedir(),
				pathValue: (await childEnvironmentMade())["PATH"] ?? "",
			}).message;
		} catch (error) {
			// Not `answerFailure`: a refusal here (no folder to write in) is one
			// the person can mend, so it is offered again, and says of what it is.
			this.#ports.notices.answer(
				noticeOf(
					errorWire(
						error,
						`${activeProfile().cliCommandName} コマンドのインストール`,
					),
					{ retry: () => this.installCli() },
				),
			);
			return;
		}
		console.log(`[devhub] cli: ${message}`);
		this.#ports.notices.answer({
			level: "info",
			summary: `'${activeProfile().cliCommandName}' コマンドを PATH にインストール`,
			detail: message,
		});
	}

	/**
	 * Open the Web Inspector on whatever the keyboard is in.
	 *
	 * One DevHub window holds its document and the browsers' pages in it, and
	 * Settings is a window of its own. "The page" therefore names nothing on
	 * its own, so this asks
	 * the same question the focus rule asks and gets the same answer: Settings
	 * when Settings has the keyboard (or the Task or Token Manager, theirs), and otherwise whatever `focusTarget` says
	 * is on screen. Two rules would drift; there is one, and the Inspector opens
	 * on the thing the person is looking at.
	 *
	 * Detached, because a panel docked inside a workbench view would be laid out
	 * inside the rectangle DevHub positions, and the surface would appear to
	 * shrink for reasons nothing on screen explains.
	 */
	openDeveloperTools(): void {
		const front = pageWindows().find((one) => one.isFocused());
		const contents = front === undefined ? shellDocument() : front.contents();
		if (!contents || contents.isDestroyed()) return;
		contents.openDevTools({ mode: "detach" });
	}
}
