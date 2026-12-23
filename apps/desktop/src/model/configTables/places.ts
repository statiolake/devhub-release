/**
 * Where a document or the settings in use have something the declarations
 * mark, by the path each mark is declared at (`settingsOf`).
 *
 * Pure.
 */

import { isRecord } from "../record.js";
import {
  ANY_ENTRY,
  ANY_NAME,
  settingsOf,
  type ConfigSetting,
  type KeyPath,
} from "./declare.js";
import { SETTINGS_FILE } from "./index.js";
import type { TomlPath } from "../tomlPath.js";

type Table = Readonly<Record<string, unknown>>;

/** One place that has a value. */
export interface ValuePlace {
  readonly path: TomlPath;
  readonly value: unknown;
  /** The entry of a list it is in, the nearest. */
  readonly entry?: Table;
  /**
   * The same place in another version of the settings has the same one: its
   * path, an entry of a list by its `id` where it has one, wherever in the
   * list it is.
   */
  readonly known: string;
}

/** Every place under `document` that `at` is the path of. A part that is not what `at` says has none. */
export function valuePlaces(
  document: unknown,
  at: KeyPath,
): readonly ValuePlace[] {
  let found: readonly (Omit<ValuePlace, "known"> & {
    readonly steps: readonly unknown[];
  })[] = [{ path: [], value: document, steps: [] }];
  for (const step of at)
    found = found.flatMap((one) => {
      const { value, path, steps } = one;
      if (step === ANY_ENTRY)
        return Array.isArray(value)
          ? (value as readonly unknown[]).map((inner, index) => ({
              path: [...path, index],
              value: inner,
              ...(isRecord(inner) ? { entry: inner } : {}),
              steps: [
                ...steps,
                isRecord(inner) && typeof inner["id"] === "string"
                  ? inner["id"]
                  : index,
              ],
            }))
          : [];
      if (!isRecord(value)) return [];
      const keys =
        step === ANY_NAME
          ? Object.keys(value)
          : Object.hasOwn(value, step)
            ? [step]
            : [];
      return keys
        .filter((key) => value[key] !== undefined)
        .map((key) => ({
          ...one,
          path: [...path, key],
          value: value[key],
          steps: [...steps, key],
        }));
    });
  return found.map(({ steps, ...one }) => ({
    ...one,
    known: JSON.stringify(steps),
  }));
}

/** `document` with `value` at `path`, which it has a place for; what is not on the way is shared. */
export function withValueAt<D>(document: D, path: TomlPath, value: unknown): D {
  const [step, ...rest] = path;
  if (step === undefined) return value as D;
  if (Array.isArray(document))
    return (document as readonly unknown[]).map((one, index) =>
      index === step ? withValueAt(one, rest, value) : one,
    ) as D;
  const table = document as Table;
  return { ...table, [step]: withValueAt(table[step], rest, value) } as D;
}

/** The settings that `marked` says something of. */
const settingsWith = (marked: (one: ConfigSetting) => boolean) =>
  settingsOf(SETTINGS_FILE).filter(([, one]) => marked(one));

/** The settings whose values are secrets' references, each with its path. */
export const SECRET_SETTINGS = settingsWith((one) => one.secret !== undefined);

/** Where the file may have a key in plain text, each a table of variables or a program's arguments. */
export const KEY_HOLDERS: readonly {
  readonly at: KeyPath;
  readonly holds: "variables" | "arguments";
}[] = settingsWith((one) => one.mayHoldKey === true).map(([at]) =>
  at[at.length - 1] === ANY_NAME
    ? { at: at.slice(0, -1), holds: "variables" }
    : { at, holds: "arguments" },
);

/** Every text under `document` where the settings take a secret's reference, one of them or not. */
export function secretPlaces(document: unknown): readonly (ValuePlace & {
  readonly value: string;
  readonly setting: ConfigSetting;
})[] {
  return SECRET_SETTINGS.flatMap(([at, setting]) =>
    valuePlaces(document, at)
      .flatMap((place) =>
        Array.isArray(place.value)
          ? (place.value as readonly unknown[]).map((value, index) => ({
              ...place,
              path: [...place.path, index],
              value,
            }))
          : [place],
      )
      .flatMap((place) =>
        typeof place.value === "string"
          ? [{ ...place, value: place.value, setting }]
          : [],
      ),
  );
}
