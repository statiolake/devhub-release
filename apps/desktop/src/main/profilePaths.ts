/**
 * The profile's locations, for whoever starts a DevHub from outside it: the
 * shell, and the tests' scripts.
 *
 * `dev.sh` has to know the user-data directory before the app exists — it is a
 * command-line argument to it — so it cannot ask the running DevHub. Rather than spelling the paths a second time in shell, where they
 * would be one rename away from disagreeing with `model/profile.ts`, it runs
 * this and evals the answer: one derivation, two readers.
 *
 *     DEVHUB_PROFILE=dev ELECTRON_RUN_AS_NODE=1 <electron> out/main/profilePaths.js
 *
 * An argument is the user-data directory of a run that is started on one of
 * its own (`--user-data-dir`), where the profile's is not the answer.
 */

import { DEVHUB_VARIABLES } from "./cli/devhubLine.js";
import { homedir } from "node:os";
import { defaultConfigPaths } from "../model/configPaths.js";

import { activeProfile } from "../model/profile.js";
import { THEME_ENV, themeFilePath } from "../model/publishedTheme.js";
import { shellQuote } from "../model/shellQuote.js";
import { controlSocketPath } from "./cli/protocol.js";

const locations = activeProfile();
const userData = process.argv[2] ?? locations.userDataDirectory;
const lines = [
	`DEVHUB_PROFILE_NAME=${shellQuote(locations.profile)}`,
	`DEVHUB_APPLICATION_NAME=${shellQuote(locations.applicationName)}`,
	`DEVHUB_DATA_DIR=${shellQuote(locations.dataDirectory)}`,
	`DEVHUB_USER_DATA_DIR=${shellQuote(userData)}`,
	`DEVHUB_CONFIG_DIR=${shellQuote(locations.configDirectory)}`,
	`DEVHUB_SETTINGS_FILE=${shellQuote(defaultConfigPaths(homedir()).file)}`,
	`${THEME_ENV.file}=${shellQuote(themeFilePath(locations))}`,
	`${DEVHUB_VARIABLES.controlSocket}=${shellQuote(controlSocketPath(userData))}`,
	`DEVHUB_TMUX_SOCKET_NAME=${shellQuote(locations.tmuxSocketName)}`,
];
process.stdout.write(`${lines.join("\n")}\n`);
