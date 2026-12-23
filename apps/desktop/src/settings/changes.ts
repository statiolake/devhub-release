/**
 * The changes made in Settings that main has not taken yet, in the order they
 * were made: what is drawn is the settings heard with these made to them
 * (`drawn`), and each goes with its own answer.
 */

import type { Config } from "../model/config";
import { ConfigError } from "../model/configError";
import { withEdits, type SettingsChange } from "../model/settingsChange";

export interface Made {
  readonly change: SettingsChange;
  /** The row it was made in; none: outside every row. */
  readonly row?: string;
}

/**
 * The settings `heard` as they are to be with `made`. A change of what is not
 * there any more shows nothing: main says so of it. Nor does one that is no
 * edit of a value (a reset), until it is done.
 */
export function drawn(heard: Config, made: readonly Made[]): Config {
  return made.reduce((config, { change }) => {
    if (change.kind !== "edit") return config;
    try {
      return withEdits(config, change.edits);
    } catch (error) {
      if (error instanceof ConfigError) return config;
      throw error;
    }
  }, heard);
}
