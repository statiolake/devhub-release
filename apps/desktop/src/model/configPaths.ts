import { existsSync } from "node:fs";
import { join } from "node:path";
import { currentProfile } from "./profile.js";
import { SETTINGS_FILE_NAME, USER_SETTINGS } from "./workspaceSettings.js";

/**
 * Settings files by names DevHub no longer reads, and what each was: said where
 * found, so a file left behind is not quietly ignored.
 */
export const RETIRED_CONFIG_FILES: Readonly<Record<string, string>> = {
  "config.toml": `the one settings file of a DevHub from before ${SETTINGS_FILE_NAME}`,
  "settings.local.toml":
    "the per-machine half the settings were once split into",
};

export function retiredConfigFileText(name: string): string {
  const what = RETIRED_CONFIG_FILES[name];
  if (what === undefined) throw new Error(`${name} is not a retired file name`);
  return `not read: ${what}. DevHub reads ${SETTINGS_FILE_NAME} alone; move what you still want into it, and delete this file`;
}

export function retiredConfigPaths(directory: string): string[] {
  return Object.keys(RETIRED_CONFIG_FILES).map((name) => join(directory, name));
}

export function retiredConfigFiles(directory: string): string[] {
  return retiredConfigPaths(directory).filter((path) => existsSync(path));
}

export interface ConfigPaths {
  readonly file: string;
  /** The settings tree's person layer beside `file` (`USER_SETTINGS`). */
  readonly editorSettings?: string;
}

/**
 * Where the settings live. The directory is not spelled here: `profile.ts`
 * derives it along with every other location a profile decides, so a second
 * DevHub cannot end up separated everywhere but its settings.
 */
export function defaultConfigPaths(
  home: string,
  environment: Readonly<Record<string, string | undefined>> = process.env,
): ConfigPaths {
  return configPathsIn(currentProfile(home, environment).configDirectory);
}

export function configPathsIn(directory: string): Required<ConfigPaths> {
  return {
    file: join(directory, SETTINGS_FILE_NAME),
    editorSettings: join(directory, USER_SETTINGS),
  };
}
