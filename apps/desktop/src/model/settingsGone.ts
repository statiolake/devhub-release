/**
 * What a reset takes that is more than a value: the profiles, sources,
 * actions, extensions and the like that the person made, which DevHub does
 * not come with and no default stands in for. A reset names them before it is
 * answered (`docs/decisions/settings.md`).
 */

import { configDocument, defaultConfig, type Config } from "./config.js";
import { isTable, isTableList } from "./tomlValue.js";
import { entryName, tableHeading, type TomlPath } from "./tomlPath.js";

/** Something made in the settings, that a reset of `path` deletes. */
export interface GoneByReset {
  readonly path: TomlPath;
  /** Its header in the file, and what it is called. */
  readonly line: string;
}

export function goneByReset(config: Config): readonly GoneByReset[] {
  return madeIn(configDocument(config), configDocument(defaultConfig()), []);
}

/** The tables of `own` that `shipped` has not got, each at its outermost. */
function madeIn(
  own: Readonly<Record<string, unknown>>,
  shipped: Readonly<Record<string, unknown>>,
  at: readonly string[],
): readonly GoneByReset[] {
  return Object.entries(own).flatMap(([key, value]): readonly GoneByReset[] => {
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
  });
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
