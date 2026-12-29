/** A program the settings name (`[tools]`, a profile's `command`), as DevHub found it on the machine it runs on, or did not. */

import type { MachineNames } from "./machineName.js";
import type { ProgramLookup } from "./missingProgram.js";

/**
 * A configured program that is not there. How it was looked for travels with it because
 * "unavailable" on its own is the least useful thing DevHub can say about a
 * missing executable: it names neither the tool nor the search that failed, so
 * a person cannot tell a typo from a PATH that never reached their Homebrew.
 */
export interface MissingProgram {
  readonly kind: "unavailable";
  /** The configured value, verbatim: a command name or a path. */
  readonly configured: string;
  readonly lookup: ProgramLookup;
  /** The machine the search ran on (`Runtime.names`). Absent for this Mac. */
  readonly machine?: MachineNames;
}

/** A program the settings name, as it is on the machine it runs on: by its path, or by a name that machine resolves; or not there. */
export type ConfiguredProgram =
  | { readonly kind: "absolute_path"; readonly value: string }
  | { readonly kind: "command_name"; readonly value: string }
  | MissingProgram;

/** The programs DevHub runs that the settings name. */
export interface ResolvedPrograms {
  readonly shell: ConfiguredProgram;
  readonly git: ConfiguredProgram;
  /** The 1Password CLI: optional, so not in `SettingsRuntimeHealthWire` (`ipc/settings.ts`). */
  readonly op: ConfiguredProgram;
  readonly tmux: ConfiguredProgram;
}
