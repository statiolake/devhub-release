/**
 * Which DevHub this process is (`DEVHUB_PROFILE`), and every place that
 * decides. A packaged DevHub and a `pnpm dev` one run at once only when they
 * share no location: the default profile's never move, and any other name
 * derives a complete, disjoint set.
 *
 * It is derived here alone. With a condition at each place that needs a
 * location, one is forgotten, and nobody sees it until two DevHubs fight over
 * one tmux socket.
 */

import { homedir } from "node:os";
import { join } from "node:path";
import { isAbsolutePath } from "./pathNames.ts";

export const DEFAULT_PROFILE = "default";

export const PROFILE_ENVIRONMENT_VARIABLE = "DEVHUB_PROFILE";

/**
 * A profile name is a path component, a socket name and a command name at
 * once, so it is held to what all three accept.
 */
const PROFILE_PATTERN = /^[a-z][a-z0-9-]*$/;

export interface ProfileLocations {
  readonly profile: string;
  readonly isDefault: boolean;
  readonly applicationName: string;
  readonly cliCommandName: string;
  readonly dataDirectory: string;
  /** Electron's user-data directory — the single-instance boundary. */
  readonly userDataDirectory: string;
  readonly configDirectory: string;
  /** What it tells programs outside it, under `$XDG_STATE_HOME`. */
  readonly stateDirectory: string;
  readonly tmuxSocketName: string;
}

/**
 * An unusable name is a startup failure: falling back to the default would put
 * a development DevHub on the production locations.
 */
export function resolveProfileName(
  environment: Readonly<Record<string, string | undefined>> = process.env,
): string {
  const raw = environment[PROFILE_ENVIRONMENT_VARIABLE];
  if (raw === undefined || raw === "") {
    return DEFAULT_PROFILE;
  }
  if (raw !== DEFAULT_PROFILE && !PROFILE_PATTERN.test(raw)) {
    throw new Error(
      `${PROFILE_ENVIRONMENT_VARIABLE}=${raw} is not a usable profile name: lower-case letters, digits and dashes, starting with a letter.`,
    );
  }
  return raw;
}

/** A folder of the XDG convention: the variable's when it is an absolute path, else its own place under the home folder. */
export function xdgFolder(
  environment: Readonly<Record<string, string | undefined>>,
  variable: string,
  home: string,
  ...otherwise: readonly string[]
): string {
  const xdg = environment[variable];
  return xdg !== undefined && isAbsolutePath(xdg)
    ? xdg
    : join(home, ...otherwise);
}

function titleCase(profile: string): string {
  return profile
    .split("-")
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}

/**
 * `home` and the environment are arguments so that the tests can pin the whole
 * derivation.
 */
export function profileLocations(
  profile: string,
  home: string,
  environment: Readonly<Record<string, string | undefined>> = process.env,
): ProfileLocations {
  const isDefault = profile === DEFAULT_PROFILE;
  const applicationName = isDefault ? "DevHub" : `DevHub ${titleCase(profile)}`;
  const dataDirectory = join(
    home,
    "Library",
    "Application Support",
    applicationName,
  );
  // The XDG variables let a test or a second instance be pointed somewhere else
  // without moving HOME and taking the Keychain, the caches and the app's whole
  // identity with it.
  const rootOf = (variable: string, ...otherwise: readonly string[]) =>
    xdgFolder(environment, variable, home, ...otherwise);
  const suffix = isDefault ? "" : `-${profile}`;
  return {
    profile,
    isDefault,
    applicationName,
    cliCommandName: `devhub${suffix}`,
    dataDirectory,
    userDataDirectory: join(dataDirectory, "editor"),
    configDirectory: join(
      rootOf("XDG_CONFIG_HOME", ".config"),
      `devhub${suffix}`,
    ),
    stateDirectory: join(
      rootOf("XDG_STATE_HOME", ".local", "state"),
      `devhub${suffix}`,
    ),
    tmuxSocketName: `devhub${suffix}`,
  };
}

/**
 * Where DevHub keeps what is its own in a user-data directory, apart from
 * what Electron keeps there: its state, its control socket, its skills.
 */
export function ownDirectory(userDataPath: string): string {
  return join(userDataPath, "devhub");
}

export function currentProfile(
  home: string,
  environment: Readonly<Record<string, string | undefined>> = process.env,
): ProfileLocations {
  return profileLocations(resolveProfileName(environment), home, environment);
}

/**
 * Resolved once: a second resolution that disagreed (the environment changed
 * underneath, another `home`) would put one half of DevHub on one profile's
 * locations and the other half on another's.
 */
let active: ProfileLocations | undefined;

export function activeProfile(): ProfileLocations {
  active ??= currentProfile(homedir());
  return active;
}
