/**
 * What installs the extensions the settings name and what runs them, over the
 * one lock both share, and the person's own commands beside them
 * (`userCommands.ts`).
 *
 * Nothing is installed, updated or asked about at start: Settings ▸ Extensions
 * lists each configured extension with its Install, Allow and Retry (and opens
 * itself when they differ from the settings, `checkExtensionsAtStart`), and a
 * press there is the only way one starts to run.
 */

import { join } from "node:path";
import {
	USER_COMMANDS_FILE,
	USER_COMMANDS_REPOSITORY,
} from "../../model/keybindings.js";
import { activeProfile } from "../../model/profile.js";
import { programChanges } from "../../model/settingsDiff.js";
import { runGhProgram } from "../extensions/install.js";
import { ExtensionLock } from "../extensions/lock.js";
import { RunningExtensions } from "../extensions/running.js";
import { ExtensionService } from "../extensions/service.js";
import { UserCommands } from "../extensions/userCommands.js";
import { localRuntime } from "../runtime/registry.js";
import type {
	EnabledExtensions,
	InstalledExtensions,
} from "./enabledExtensions.js";
import { childEnvironmentMade } from "./loginEnvironment.js";
import type { Notices } from "./notices.js";
import type { RunningSettings } from "./runningSettings.js";
import { heldSettingsFile } from "./settingsFilePending.js";
import { USER_DATA_FILES } from "../storage/recordFiles.js";

export const extensionLog = (line: string): void =>
	console.warn(`[extensions] ${line}`);

export function openInstalledExtensions(
	parts: {
		readonly userDataPath: string;
		readonly settings: RunningSettings;
		readonly notices: Notices;
	},
	heard: EnabledExtensions,
): InstalledExtensions {
	const { userDataPath, settings, notices } = parts;
	const root = join(userDataPath, "extensions");
	let read: ExtensionLock | undefined;
	const lock = (): ExtensionLock =>
		(read ??= new ExtensionLock(
			join(userDataPath, USER_DATA_FILES.extensionsLock),
		));
	const config = () => settings.config.extensions;
	// The person's commands, held as settings.toml is: a change made outside
	// DevHub waits for the person's answer, with its diff.
	const commandsFile = heldSettingsFile(notices, {
		file: join(activeProfile().configDirectory, USER_COMMANDS_FILE),
		diff: programChanges,
		applied: () => {
			heard.changed();
		},
	});
	const userCommands = new UserCommands({
		configDirectory: activeProfile().configDirectory,
		directory: join(userDataPath, "user-commands"),
		read: () => commandsFile.text(),
		said: (why) => {
			heard.sayNotRunning(USER_COMMANDS_REPOSITORY, why);
		},
	});
	return {
		service: new ExtensionService({
			root,
			lock,
			gh: runGhProgram(childEnvironmentMade),
			config,
			info: (repository) => heard.info(repository),
			retry: (repository) => heard.retry(repository),
			changed: () => {
				heard.changed();
			},
		}),
		running: new RunningExtensions({
			root,
			lock,
			config,
			localId: localRuntime().id,
			log: extensionLog,
			said: (repository, why) => heard.sayNotRunning(repository, why),
			user: () => userCommands.extension(),
		}),
	};
}
