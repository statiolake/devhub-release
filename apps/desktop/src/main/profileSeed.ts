/**
 * A new profile's first settings.
 *
 * A profile that starts with an empty `~/.config/devhub-<profile>/` starts at
 * the defaults, with none of the person's workspace sources, Agent profiles or
 * keys — which is not a second DevHub, it is an unconfigured one, and the
 * first thing anybody would do is copy the file across by hand. So the first
 * launch does it: the default profile's `settings.toml` is copied in, once,
 * when the new profile's directory holds no settings of its own, and its
 * `editor-settings.toml` with it when there is one: a profile with the servers
 * but not what they are told would be half a copy.
 *
 * Copied, never symlinked. The two profiles are meant to drift — that is what
 * a development profile is for — and a symlink would make every experiment in
 * the development DevHub a change to the production one, silently, including
 * the ones made from its Settings window.
 */

import { PRIVATE_FOLDER } from "../model/atomicFile.js";
import { SETTINGS_FILE_NAME } from "../model/workspaceSettings.js";
import { copyFileSync, existsSync, lstatSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { retiredConfigFiles } from "../model/configPaths.js";
import type { ProfileLocations } from "../model/profile.js";
import { USER_SETTINGS } from "../model/workspaceSettings.js";

export type SeedOutcome =
	/** The default profile: its settings are the ones being copied *from*. */
	| { kind: "default-profile" }
	/** The profile already has settings; nothing was touched. */
	| { kind: "already-configured" }
	/** There was nothing to copy — a first DevHub on this machine. */
	| { kind: "nothing-to-copy" }
	| {
			kind: "copied";
			from: string;
			to: string;
			/**
			 * Settings files at a retired name in the profile's folder
			 * (`RETIRED_CONFIG_FILES`): not read, so they do not count as the
			 * profile's settings; said by the caller.
			 */
			notRead: readonly string[];
	  };

/**
 * Whether the profile has settings of its own: a file, or a link to one even
 * while its target is not there (a dotfiles folder not mounted yet), which
 * a copy would replace for good.
 */
function hasSettings(directory: string): boolean {
	try {
		lstatSync(join(directory, SETTINGS_FILE_NAME));
		return true;
	} catch {
		return false;
	}
}

/**
 * Seed `locations`' settings directory from `defaultLocations`', if it is new.
 *
 * Returns what it did rather than only doing it, so the caller can say so and
 * the tests can pin it.
 */
export function seedProfileSettings(
	locations: ProfileLocations,
	defaultLocations: ProfileLocations,
): SeedOutcome {
	if (locations.isDefault) {
		return { kind: "default-profile" };
	}
	if (hasSettings(locations.configDirectory)) {
		return { kind: "already-configured" };
	}
	const from = join(defaultLocations.configDirectory, SETTINGS_FILE_NAME);
	if (!existsSync(from)) {
		return { kind: "nothing-to-copy" };
	}
	const to = join(locations.configDirectory, SETTINGS_FILE_NAME);
	mkdirSync(locations.configDirectory, {
		recursive: true,
		mode: PRIVATE_FOLDER,
	});
	const notRead = retiredConfigFiles(locations.configDirectory);
	copyFileSync(from, to);
	const editorSettings = join(defaultLocations.configDirectory, USER_SETTINGS);
	if (existsSync(editorSettings))
		copyFileSync(
			editorSettings,
			join(locations.configDirectory, USER_SETTINGS),
		);
	return { kind: "copied", from, to, notRead };
}
