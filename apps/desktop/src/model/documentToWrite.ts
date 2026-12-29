/**
 * What a save has `settings.toml` say, as a document; `tomlDocument.ts` puts
 * it into the file's text.
 *
 * One rule for the whole file, its tables and its lists alike: what the person
 * left out stays left out. A key is in the file after a save when it was
 * there before, or when the file without it would read as something else than
 * is wanted. So:
 *
 * - a key of the file that means what it meant is as it was written, however
 *   that is spelled;
 * - one that changed has the new value, a value set back to its default too:
 *   the key stays. It goes only when nothing is its value any more;
 * - one the file does not have is written when its value changed, and never
 *   because of a save of something else.
 *
 * What the file reads as without a key is asked of the reader (`reads`), and
 * not known here: the defaults are the reader's, and one can hang on another
 * key (a profile's `command`, on its `kind`).
 *
 * Pure.
 */

import { holderIn } from "./tomlPath.js";
import { align } from "./listAlignment.js";
import {
  isTable,
  isTableList,
  valuesEqual,
  type TomlValue,
  type TomlTable,
} from "./tomlValue.js";
import type { TomlPath } from "./tomlPath.js";

/** A key the file does not have, which may be left out of it. */
interface Absent {
  readonly path: TomlPath;
  /**
   * The number of parts of `path` that name the first table the file does not
   * have on the way to the key (the key itself, when it has them all): one
   * left with nothing in it is left out as well.
   */
  readonly from: number;
}

export function documentToWrite({
  written,
  blocks,
  meant,
  wanted,
  reads,
}: {
  /** What the file says, literally. */
  readonly written: Readonly<Record<string, unknown>>;
  /** Its lists that are `[[blocks]]` (`blockLists`), and so have no key of their own. */
  readonly blocks: ReadonlySet<unknown>;
  /** What it means, each key that has a value stated. */
  readonly meant: Readonly<TomlTable>;
  /** What it is to mean, stated the same way. */
  readonly wanted: Readonly<TomlTable>;
  /** What a document means, stated the same way; undefined: it does not read. */
  readonly reads: (document: TomlTable) => TomlTable | undefined;
}): TomlTable {
  /** What may be left out: of what is changed, and of what is not. */
  const changed: Absent[] = [];
  const unchanged: Absent[] = [];
  /** Lists of the file whose value is now stated as one string. */
  const lists: TomlPath[] = [];

  /** The value at `path`, which the file has. */
  const kept = (
    is: unknown,
    was: unknown,
    want: TomlValue | undefined,
    path: TomlPath,
  ): TomlValue | undefined => {
    if (isTable(is) && isTable(want)) return table(is, was, want, path);
    if (isTableList(is) && isTableList(want)) return list(is, was, want, path);
    if (valuesEqual(was, want)) return is as TomlValue;
    // `[[blocks]]` that are all gone: the key is written, empty, only where a
    // file without it has some.
    if (blocks.has(is) && Array.isArray(want))
      changed.push({ path, from: path.length });
    if (Array.isArray(is) && typeof want === "string") lists.push(path);
    return want;
  };

  /** `want`, at `path`, which the file does not have: all of it, and what of it may be left out. */
  const added = (
    was: unknown,
    want: TomlValue,
    path: TomlPath,
    from: number,
  ): TomlValue => {
    if (valuesEqual(was, want)) unchanged.push({ path, from });
    else if (isTable(want) && Object.keys(want).length > 0)
      for (const [key, value] of Object.entries(want))
        added(isTable(was) ? was[key] : undefined, value, [...path, key], from);
    else if (isTableList(want))
      want.forEach((entry, index) => newEntry(entry, [...path, index]));
    else changed.push({ path, from });
    return want;
  };

  /** An entry a list is to have, which the file does not: it is there, whatever of it is left out. */
  const newEntry = (entry: TomlTable, path: TomlPath): TomlTable => {
    for (const [key, value] of Object.entries(entry))
      added(undefined, value, [...path, key], path.length + 1);
    return entry;
  };

  const table = (
    is: Readonly<Record<string, unknown>>,
    was: unknown,
    want: Readonly<TomlTable>,
    path: TomlPath,
  ): TomlTable => {
    const out: TomlTable = {};
    for (const key of new Set([...Object.keys(is), ...Object.keys(want)])) {
      const meaning = isTable(was) ? was[key] : undefined;
      const value = Object.hasOwn(is, key)
        ? kept(is[key], meaning, want[key], [...path, key])
        : added(meaning, want[key], [...path, key], path.length + 1);
      if (value !== undefined) out[key] = value;
    }
    return out;
  };

  const list = (
    is: readonly Readonly<Record<string, unknown>>[],
    was: unknown,
    want: readonly TomlTable[],
    path: TomlPath,
  ): TomlValue[] => {
    const meanings: readonly unknown[] =
      Array.isArray(was) && was.length === is.length ? was : is;
    return align(meanings, want).map(({ from }, index) =>
      from === undefined
        ? newEntry(want[index], [...path, index])
        : (kept(is[from], meanings[from], want[index], [
            ...path,
            index,
          ]) as TomlValue),
    );
  };

  // Every key stated, then as many as may be are left out.
  let document = table(written, meant, wanted, []);
  const meaning = reads(document);
  // One that does not read is the refusal of the save, said by who writes it.
  if (meaning === undefined) return document;

  const meansTheSame = (other: TomlTable): boolean => {
    const read = reads(other);
    return read !== undefined && valuesEqual(read, meaning);
  };

  // A list the person wrote stays one, where its one entry means the same.
  for (const path of lists) {
    const rest = withList(document, path);
    if (meansTheSame(rest)) document = rest;
  }

  /** Leave out as many of `absent` as leave the document meaning what it means. */
  const leaveOut = (absent: readonly Absent[]): void => {
    if (absent.length === 0) return;
    const rest = without(document, absent);
    if (meansTheSame(rest)) {
      document = rest;
      return;
    }
    if (absent.length === 1) return;
    const half = absent.length >> 1;
    leaveOut(absent.slice(0, half));
    leaveOut(absent.slice(half));
  };
  leaveOut(changed);
  leaveOut(unchanged);
  return document;
}

/** `document` with the value at `path` as the one entry of a list. */
function withList(document: TomlTable, path: TomlPath): TomlTable {
  const rest = structuredClone(document);
  const holder = holderIn(rest, path)!;
  const key = path[path.length - 1];
  holder[key] = [holder[key]];
  return rest;
}

/** `document` without the keys `absent`, and without each table of theirs left with nothing in it. */
function without(document: TomlTable, absent: readonly Absent[]): TomlTable {
  const rest = structuredClone(document);
  for (const { path, from } of absent) {
    const holders: Record<string | number, unknown>[] = [rest];
    for (const step of path.slice(0, -1))
      holders.push(
        holders[holders.length - 1][step] as Record<string | number, unknown>,
      );
    for (let at = path.length - 1; at >= from - 1; at -= 1) {
      delete holders[at][path[at]];
      if (Object.keys(holders[at]).length > 0) break;
    }
  }
  return rest;
}
