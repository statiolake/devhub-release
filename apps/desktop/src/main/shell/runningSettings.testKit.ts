import { join } from "node:path";
import { ConfigStore } from "../../model/configStore.js";
import { DEFAULT_PROFILE, profileLocations } from "../../model/profile.js";
import { RunningSettings } from "./runningSettings.js";

/** The settings DevHub runs on, of the `settings.toml` in `directory`. */
export function settingsIn(directory: string): Promise<RunningSettings> {
	return RunningSettings.load(
		new ConfigStore({ file: join(directory, "settings.toml") }),
		profileLocations(DEFAULT_PROFILE, directory),
	);
}
