/**
 * How an extension of the settings or the lock stands: installed, allowed,
 * running, and why not. Made anew at each asking by `main/extensions/service.ts`
 * and never kept; what it is called and what is offered for it is
 * `model/extensionStanding.ts`'s.
 */

import type {
  PartRole,
  Capability,
} from "../../../../../packages/extension-api/devhub.js";
export type ExtensionState =
  /**
   * Configured, and its version is not installed: never installed, or
   * another tag is (`installedTag`).
   */
  | "not-installed"
  /**
   * Its configured version is installed and has not been allowed what it
   * asks for (`asks`), or asks for more than was allowed: it does not run.
   */
  | "not-allowed"
  /** Its configured version is installed and allowed: it may run. */
  | "installed"
  /** Installed, and what is on disk cannot be read as it was. */
  | "damaged"
  /**
   * Installed, and written for an older extension API: installing it
   * again does not help, its release for this DevHub's API does.
   */
  | "older-api"
  /** Installed, and written for a newer extension API: DevHub's update does. */
  | "newer-api"
  /**
   * Installed and allowed, and it takes what an enabled extension before it
   * in the settings has (`extensionConflict`): it does not run.
   */
  | "conflicting"
  /**
   * Installed (in the lock) and not named in the settings: listed, never
   * run, and no reason by itself to open the window at start.
   */
  | "not-in-settings";

/**
 * One thing a part asks for, in words a person reads: a capability's
 * (`capability` its id, which a per-host grant names), a `node` flag or a
 * server it starts.
 */
export interface ExtensionAskItem {
  readonly text: string;
  readonly capability?: Capability;
}

/** One part's line of what a version asks for: its role and each thing it asks. */
export interface ExtensionAsk {
  readonly role: PartRole;
  readonly items: readonly ExtensionAskItem[];
}

/**
 * What an allowed extension's parts are doing, as the broker has them:
 * `idle` none started (each starts when used), `running` one is,
 * `failed` one did not activate, died more often than the restart rule
 * allows or is restarting after a crash (`message` says which and how).
 */
export interface ExtensionRuntime {
  readonly state: "idle" | "running" | "failed";
  readonly message?: string;
}

export interface ExtensionStatus {
  readonly repository: string;
  readonly state: ExtensionState;
  /** The manifest's title, when it has been read. */
  readonly title?: string;
  /** The tag the settings name. */
  readonly version: string;
  /** The tag the lock holds, when it is not `version`. */
  readonly installedTag?: string;
  readonly enabled: boolean;
  /** What the installed version asks for: shown before Allow. */
  readonly asks?: readonly ExtensionAsk[];
  /**
   * What starts the installed version earlier than its first use (the
   * manifest's `activation`: `startup`, `language:<id>`).
   */
  readonly activation?: readonly string[];
  /** `installed` and enabled: what its parts are doing. */
  readonly runtime?: ExtensionRuntime;
  /** Each a sentence: the manifest against the person's settings, a refusal. */
  readonly problems: readonly string[];
  /** Each a sentence for who writes the extension; nothing of it is broken here. */
  readonly remarks?: readonly string[];
  /** A newer release's tag: "v1.3.0 available". */
  readonly available?: string;
  /** Why the update check could not answer. */
  readonly updateError?: string;
}
