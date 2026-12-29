import { join } from "node:path";
import type { AppError } from "../../model/appError.js";
import type { Config } from "../../model/config.js";
import type { ConfigDiagnostic } from "../../model/configError.js";
import { ConfigStore } from "../../model/configStore.js";
import { DEFAULT_PROFILE, profileLocations } from "../../model/profile.js";
import type { PendingChange } from "../../model/pendingChange.js";
import { spelled } from "../../model/tomlPath.js";
import { RunningSettings } from "./runningSettings.js";

/** The settings DevHub runs on, of the `settings.toml` in `directory`. */
export function settingsIn(directory: string): Promise<RunningSettings> {
	return RunningSettings.load(
		new ConfigStore({ file: join(directory, "settings.toml") }),
		profileLocations(DEFAULT_PROFILE, directory),
	);
}

/** What a subscriber is told, in order. */
export function heard(settings: RunningSettings): {
	readonly accepted: Config[];
	readonly refused: AppError[];
	/** The paths of the entries said to be left out, each time they are said. */
	readonly leftOut: (string | undefined)[][];
	/** Those entries themselves. */
	readonly leftOutEntries: (readonly ConfigDiagnostic[])[];
	readonly pending: (PendingChange | undefined)[];
} {
	const accepted: Config[] = [];
	const refused: AppError[] = [];
	const leftOut: string[][] = [];
	const leftOutEntries: (readonly ConfigDiagnostic[])[] = [];
	const pending: (PendingChange | undefined)[] = [];
	settings.subscribe({
		accepted: (config) => accepted.push(config),
		refused: (notice) => refused.push(notice),
		leftOut: (entries) => {
			leftOut.push(entries.map(({ path }) => spelled(path ?? [])));
			leftOutEntries.push(entries);
		},
		pending: (change) => pending.push(change),
	});
	return { accepted, refused, leftOut, leftOutEntries, pending };
}
