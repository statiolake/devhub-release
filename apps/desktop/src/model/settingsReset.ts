/**
 * Resetting a page of Settings: the settings the page has rows for go back to
 * DevHub's defaults, and nothing else does. Each is said by its key in the
 * file (`terminal.history_lines`), a page that lists the whole of a part by
 * the part's (`agent_profiles`).
 */

import { LANGUAGE_SECTION } from "./settingLayers.js";
import { startsWith, type TomlPath } from "./tomlPath.js";
import { isTable } from "./tomlValue.js";

/** The keys of the settings a page has rows for. */
export type ResetRows = readonly string[];

/**
 * Whether a reset of `rows` takes the entry of the file at `path`: one of
 * them, in one of them, or a table that does not read and has one of them in
 * it. `[language.<id>]` is the Editor's.
 */
export function resetTakes(rows: ResetRows, path: TomlPath): boolean {
  const at = path[0] === LANGUAGE_SECTION ? ["editor"] : path;
  return rows.some((row) => {
    const key = row.split(".");
    return startsWith(at, key) || startsWith(key, at);
  });
}

/** `values` with `row` as `defaults` has it. */
export function withDefault<T extends object>(
  values: T,
  defaults: T,
  row: string,
): T {
  const [key, ...rest] = row.split(".") as [keyof T & string, ...string[]];
  const [own, shipped] = [values[key], defaults[key]];
  if (rest.length > 0) {
    if (!isTable(own) || !isTable(shipped))
      throw new Error(`no setting is at ${row}`);
    return { ...values, [key]: withDefault(own, shipped, rest.join(".")) };
  }
  return { ...values, [key]: shipped };
}
