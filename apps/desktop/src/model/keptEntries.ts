/**
 * What `settings.toml` is to say after a write, when DevHub does not use all
 * of it: what it says now, with the change that was asked for made to it and
 * nothing else.
 *
 * DevHub reads the file without the entries it cannot use (`readConfig`), so
 * what a write is asked for says nothing of them. What was asked for is
 * therefore the difference between the part of the file DevHub uses and what
 * that part is to be, never between the file and the settings: an entry left
 * out is in neither, and is not taken for one that was removed.
 *
 * - An entry left out stays as it is written, one of a list after what it was
 *   after.
 * - A key left out that is given a value has that value: its wrong one is
 *   what was changed. Which those are is said (`replaced`), for who writes the
 *   file to refuse where more than a value would go with it.
 * - A key that is taken away, or an entry of a list, goes with everything
 *   written in it.
 *
 * Pure.
 */

import { align } from "./listAlignment.js";
import { isTable, valuesEqual, type TomlValue } from "./tomlValue.js";
import { samePath, startsWith, type TomlPath } from "./tomlPath.js";

type Table = Record<string, TomlValue>;

/** Whether `value` is a list of things, or one with nothing in it. */
function isTables(value: unknown): value is readonly Table[] {
  return Array.isArray(value) && value.every(isTable);
}

export function keptEntries({
  written,
  used,
  wanted,
  leftOut,
}: {
  /** What the file says. */
  readonly written: Readonly<Record<string, unknown>>;
  /** The part of it that is used: without what is left out, a permission that cannot be read at its strictest. */
  readonly used: Readonly<Record<string, unknown>>;
  /** What that part is to be. */
  readonly wanted: Readonly<Table>;
  /** Where in `written` what is not used is. */
  readonly leftOut: readonly TomlPath[];
}): {
  readonly document: Table;
  /** Where in `document` what was left out is now. */
  readonly kept: readonly TomlPath[];
  /** Those of `leftOut` that have the value asked for in their place. */
  readonly replaced: readonly TomlPath[];
} {
  const kept: TomlPath[] = [];
  const replaced: TomlPath[] = [];

  /** `want`, in place of what is written at `from`. */
  const instead = (want: TomlValue, from: TomlPath): TomlValue => {
    replaced.push(...leftOut.filter((path) => samePath(path, from)));
    return want;
  };

  /** `value`, at `from`, as it is written, now at `to`. */
  const asWritten = (
    value: unknown,
    from: TomlPath,
    to: TomlPath,
  ): TomlValue => {
    for (const path of leftOut)
      if (startsWith(path, from))
        kept.push([...to, ...path.slice(from.length)]);
    return value as TomlValue;
  };

  const changed = (
    is: unknown,
    was: unknown,
    want: TomlValue,
    from: TomlPath,
    to: TomlPath,
  ): TomlValue => {
    if (valuesEqual(was, want)) return asWritten(is, from, to);
    if (isTable(is) && isTable(was) && isTable(want))
      return table(is, was, want, from, to);
    if (isTables(is) && isTables(was) && isTables(want))
      return list(is, was, want, from, to);
    return instead(want, from);
  };

  const table = (
    is: Readonly<Record<string, unknown>>,
    was: Readonly<Record<string, unknown>>,
    want: Readonly<Table>,
    from: TomlPath,
    to: TomlPath,
  ): Table => {
    const out: Table = {};
    for (const key of new Set([...Object.keys(is), ...Object.keys(want)])) {
      const [at, now] = [
        [...from, key],
        [...to, key],
      ];
      const isUsed = Object.hasOwn(was, key);
      if (Object.hasOwn(want, key))
        out[key] = isUsed
          ? changed(is[key], was[key], want[key], at, now)
          : instead(want[key], at);
      else if (!isUsed) out[key] = asWritten(is[key], at, now);
      // A list whose entries are all taken away still has the ones left out.
      else if (isTables(is[key]) && isTables(was[key])) {
        const rest = list(is[key], was[key], [], at, now);
        if (rest.length > 0) out[key] = rest;
      }
    }
    return out;
  };

  const list = (
    is: readonly Table[],
    was: readonly Table[],
    want: readonly Table[],
    from: TomlPath,
    to: TomlPath,
  ): TomlValue[] => {
    const isLeftOut = (index: number): boolean =>
      leftOut.some((path) => samePath(path, [...from, index]));
    /** Where in the file each entry that is used is. */
    const places = [...is.keys()].filter((index) => !isLeftOut(index));
    const entries: {
      readonly at: number | undefined;
      readonly say: (to: TomlPath) => TomlValue;
    }[] = align(was, want).map((placed, index) => {
      const at = placed.from === undefined ? undefined : places[placed.from];
      return {
        at,
        say: (now) =>
          at === undefined || placed.from === undefined
            ? want[index]
            : changed(
                is[at],
                was[placed.from],
                want[index],
                [...from, at],
                now,
              ),
      };
    });
    for (const at of is.keys()) {
      if (!isLeftOut(at)) continue;
      let before = -1;
      for (let one = at - 1; one >= 0 && before === -1; one -= 1)
        before = entries.findIndex((entry) => entry.at === one);
      entries.splice(before + 1, 0, {
        at,
        say: (now) => asWritten(is[at], [...from, at], now),
      });
    }
    return entries.map(({ say }, index) => say([...to, index]));
  };

  return { document: table(written, used, wanted, [], []), kept, replaced };
}

/** What is at `path` of `document`, undefined where there is nothing. */
export function itemAt(document: unknown, path: TomlPath): unknown {
  return path.reduce<unknown>(
    (at, step) =>
      typeof at === "object" && at !== null
        ? (at as Record<string | number, unknown>)[step]
        : undefined,
    document,
  );
}

/**
 * Take what is at `paths` out of `document`, in place: a key of its table, an
 * entry of its list.
 */
export function takeOut(
  document: Record<string, unknown>,
  paths: readonly TomlPath[],
): void {
  // The last first, and what is in an entry before the entry: none moves
  // another that is still to go.
  for (const path of [...paths].sort(lastFirst)) {
    const holder = itemAt(document, path.slice(0, -1));
    const last = path[path.length - 1];
    if (Array.isArray(holder)) holder.splice(last as number, 1);
    else if (holder !== undefined)
      delete (holder as Record<string, unknown>)[last as string];
  }
}

/** The order of two paths: the later entry of a list first, and what is in something before it. */
function lastFirst(left: TomlPath, right: TomlPath): number {
  for (const [index, step] of left.entries()) {
    const other = right[index];
    if (other === undefined) return -1;
    if (step === other) continue;
    return typeof step === "number" && typeof other === "number"
      ? other - step
      : step < other
        ? 1
        : -1;
  }
  return right.length - left.length;
}
