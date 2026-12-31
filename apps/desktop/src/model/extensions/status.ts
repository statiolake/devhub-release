/**
 * How an extension of the settings or the lock stands. Made anew at each asking
 * by `main/extensions/service.ts` and never kept; what it is called and what is
 * offered for it is `model/extensionStanding.ts`'s.
 */

import type { ExtensionKey } from "../extensionKey.js";
import type {
  PartRole,
  Capability,
} from "../../../../../packages/extension-api/devhub.js";
export type ExtensionState =
  | "not-installed"
  | "not-allowed"
  | "installed"
  /** What is on disk cannot be read as it was. */
  | "damaged"
  /** Installing it again does not help, its release for this DevHub's API does. */
  | "older-api"
  /** DevHub's update helps. */
  | "newer-api"
  | "conflicting"
  /** Listed, never run, and no reason by itself to open the window at start. */
  | "not-in-settings";

/**
 * In words a person reads: a capability's (`capability` its id, which a
 * per-host grant names), a `node` flag or a server it starts. What of it comes
 * from the manifest is spelled so that all of it is seen.
 */
export interface ExtensionAskItem {
  readonly text: string;
  readonly capability?: Capability;
  /** Every thing the manifest declares under it, none left out. */
  readonly details?: readonly string[];
}

/** One part's line of what a version asks for. */
export interface ExtensionAsk {
  readonly role: PartRole;
  /** Where that part runs. */
  readonly runs: string;
  readonly items: readonly ExtensionAskItem[];
}

/**
 * As the broker has them: `idle` none started (each starts when used),
 * `running` one is, `failed` one did not activate, died more often than the
 * restart rule allows or is restarting after a crash (`message` says which and
 * how).
 */
export interface ExtensionRuntime {
  readonly state: "idle" | "running" | "failed";
  readonly message?: string;
}

export interface ExtensionStatus {
  readonly repository: ExtensionKey;
  readonly state: ExtensionState;
  readonly title?: string;
  /** The tag the settings name. */
  readonly version: string;
  /** The tag the lock holds, when it is not `version`. */
  readonly installedTag?: string;
  readonly enabled: boolean;
  /** Shown before Allow. */
  readonly asks?: readonly ExtensionAsk[];
  /** Its manifest's `activation`. */
  readonly activation?: readonly string[];
  /** Set while it is `installed` and enabled. */
  readonly runtime?: ExtensionRuntime;
  /** Each a sentence: the manifest against the person's settings, a refusal. */
  readonly problems: readonly string[];
  /** Each a sentence for who writes the extension; nothing of it is broken here. */
  readonly remarks?: readonly string[];
  /** A newer release's tag. */
  readonly available?: string;
  readonly updateError?: string;
}
