/**
 * What a reset takes that is more than a value: the profiles, sources,
 * actions, extensions and the like that the person made, which DevHub does
 * not come with and no default stands in for. A reset names them before it is
 * answered (`docs/decisions/settings.md`).
 */

import type { ChangedEntry } from "./configPermissions.js";
import { configDocument, defaultConfig, type Config } from "./config.js";
import { isTable, isTableList } from "./tomlValue.js";
import { entryName, tableHeading } from "./tomlPath.js";

/** What was made in the settings and a reset deletes, each by its header in the file and what it is called. */
export function goneByReset(config: Config): readonly ChangedEntry[] {
  return madeIn(configDocument(config), configDocument(defaultConfig()), []);
}

/** The tables of `own` that `shipped` has not got, each at its outermost. */
function madeIn(
  own: Readonly<Record<string, unknown>>,
  shipped: Readonly<Record<string, unknown>>,
  at: readonly string[],
): readonly ChangedEntry[] {
  return Object.entries(own).flatMap(
    ([key, value]): readonly ChangedEntry[] => {
      const path = [...at, key];
      const there = shipped[key];
      if (isTableList(value)) {
        const known = isTableList(there) ? there.map(entryName) : [];
        return value
          .filter((one) => {
            const name = entryName(one);
            return name === undefined || !known.includes(name);
          })
          .map((one) => ({
            path,
            line: called(tableHeading(path, true), calledBy(one)),
          }));
      }
      if (!isTable(value)) return [];
      if (isTable(there)) return madeIn(value, there, path);
      // A place that holds only tables is not itself something made: each in it is.
      return Object.values(value).every(isTable)
        ? madeIn(value, {}, path)
        : [{ path, line: called(tableHeading(path), calledBy(value)) }];
    },
  );
}

function called(header: string, name: string): string {
  return name === "" ? header : `${header} ${name}`;
}

/** What the person knows an entry by: the first of its words. */
function calledBy(entry: Readonly<Record<string, unknown>>): string {
  const word = ["display_name", "name", "id", "path"].find(
    (key) => typeof entry[key] === "string",
  );
  return word === undefined ? "" : String(entry[word]);
}
