/**
 * What a change to one of the person's settings files would change, key by
 * key, and the words that ask the person whether to reload it
 * (`docs/decisions/settings-reload.md`).
 *
 * A file changed by something other than DevHub is not applied: DevHub keeps
 * running on what it has, and asks, showing this diff — always from what it
 * runs on to what the file says now. One diff for every such file: a TOML
 * file's by key (`documentChanges`; `settings.toml` through the document
 * that states every key, `configChanges` of `config.ts`, so a key at its
 * default and a key not written are the same, and a comment or an order
 * moved is no change), a program's (`commands.ts`) by line (`programChanges`).
 *
 * The question's words are `pendingChange.ts`.
 *
 * Pure.
 */

import { sharedEnds } from "./lineDiff.js";
import { parseTomlValue } from "./tomlSource.js";
import {
  isTable,
  isTableList,
  renderKey,
  renderValue,
  valuesEqual,
  type TomlValue,
} from "./tomlValue.js";

/** One key the file would change: its value before and after, as TOML spells them. */
export interface SettingChange {
  /** The key as the file names it (`secrets.agent_access`, `agent_profiles[claude].model`). */
  readonly key: string;
  /** Absent: the key is not set. */
  readonly before?: string;
  readonly after?: string;
  /** The value is one never shown (a key of the file given in plain text): only that it changed. */
  readonly hidden?: true;
}

/**
 * What names each element of an array of tables: its `id`, else its `name`,
 * when every element has one of its own; else its place in the array.
 */
function elementNames(
  elements: readonly Record<string, TomlValue>[],
): string[] {
  for (const field of ["id", "name"]) {
    const names = elements.map((element) => element[field]);
    if (
      names.every((name) => typeof name === "string" && name !== "") &&
      new Set(names).size === names.length
    )
      return names as string[];
  }
  return elements.map((_, index) => String(index));
}

/**
 * Every leaf of `document`, by its key path, an array of tables by element;
 * and the order of each array of tables whose elements are named: a named
 * element's key does not say where it stands.
 */
function flattened(document: Record<string, TomlValue>): {
  readonly leaves: Map<string, TomlValue>;
  readonly orders: Map<string, readonly string[]>;
} {
  const leaves = new Map<string, TomlValue>();
  const orders = new Map<string, readonly string[]>();
  const walk = (prefix: string, value: TomlValue): void => {
    if (isTable(value)) {
      const entries = Object.entries(value);
      // An empty table is a thing the file says: a leaf.
      if (entries.length === 0 && prefix !== "") leaves.set(prefix, value);
      for (const [key, item] of entries)
        walk(
          prefix === "" ? renderKey(key) : `${prefix}.${renderKey(key)}`,
          item,
        );
      return;
    }
    if (isTableList(value)) {
      const elements = value as readonly Record<string, TomlValue>[];
      const names = elementNames(elements);
      if (names.some((name, index) => name !== String(index)))
        orders.set(prefix, names);
      elements.forEach((element, index) => {
        const at = `${prefix}[${names[index] ?? String(index)}]`;
        if (Object.keys(element).length === 0) leaves.set(at, element);
        else walk(at, element);
      });
      return;
    }
    leaves.set(prefix, value);
  };
  walk("", document);
  return { leaves, orders };
}

/** What is at `path` of a document, in lines: each key in it and its value, as TOML spells them. */
export function contentLines(path: string, value: TomlValue): string[] {
  const { leaves } = flattened({ "": value });
  return [...leaves].map(
    // The one key it was given is `""`, which `path` stands for.
    ([key, item]) => `${path}${key.slice(2)} = ${renderValue(item)}`,
  );
}

/** What a diff says when the documents differ and no key's line shows it. */
export const UNSHOWN_CHANGE = "内容が変わります（項目ごとの差分は示せません）";

function shown(value: TomlValue | undefined): string | undefined {
  return value === undefined ? undefined : renderValue(value);
}

/** Whether a leaf of `leaves` is a key, or an element, of the table or list `key`. */
function hasUnder(leaves: ReadonlyMap<string, TomlValue>, key: string) {
  return [...leaves.keys()].some(
    (one) => one.startsWith(`${key}.`) || one.startsWith(`${key}[`),
  );
}

/** The keys whose values differ between two documents, in the order the documents name them. */
export function documentChanges(
  before: Record<string, TomlValue>,
  after: Record<string, TomlValue>,
): SettingChange[] {
  const { leaves: was, orders: wasOrders } = flattened(before);
  const { leaves: is, orders: isOrders } = flattened(after);
  const changes: SettingChange[] = [];
  for (const key of new Set([...was.keys(), ...is.keys()])) {
    const from = shown(was.get(key));
    const to = shown(is.get(key));
    if (from === to) continue;
    // An empty table or list that has something, or that had: its keys say it.
    if (
      (to === undefined && hasUnder(is, key)) ||
      (from === undefined && hasUnder(was, key))
    )
      continue;
    changes.push({
      key,
      ...(from === undefined ? {} : { before: from }),
      ...(to === undefined ? {} : { after: to }),
    });
  }
  // Named elements that stand in another order: none of their keys says so.
  for (const [prefix, names] of isOrders) {
    const before = wasOrders.get(prefix);
    if (before === undefined) continue;
    const kept = before.filter((name) => names.includes(name));
    const still = names.filter((name) => before.includes(name));
    if (kept.join("\n") === still.join("\n")) continue;
    changes.push({
      key: `${prefix} の順序`,
      before: renderValue(kept),
      after: renderValue(still),
    });
  }
  return changes;
}

/**
 * `documentChanges` in lines, never none for two documents that differ: a
 * difference no key's line shows is still said (`UNSHOWN_CHANGE`).
 */
export function documentLines(
  before: Record<string, TomlValue>,
  after: Record<string, TomlValue>,
  changes: readonly SettingChange[] = documentChanges(before, after),
): string[] {
  if (changes.length === 0 && !valuesEqual(before, after))
    return [UNSHOWN_CHANGE];
  return changes.map(changeLine);
}

/**
 * `changes` of two documents, without the values that are never shown:
 * `shownBefore` and `shownAfter` are the same documents as they may be shown
 * (a key given in plain text masked). A change whose value is not the one
 * shown names its key, and that it changed.
 */
export function withoutHidden(
  changes: readonly SettingChange[],
  shownBefore: Record<string, TomlValue>,
  shownAfter: Record<string, TomlValue>,
): SettingChange[] {
  const { leaves: was } = flattened(shownBefore);
  const { leaves: is } = flattened(shownAfter);
  return changes.map((change) =>
    shown(was.get(change.key)) === change.before &&
    shown(is.get(change.key)) === change.after
      ? change
      : { key: change.key, hidden: true as const },
  );
}

/** One change, as a line: `key: before → after`. */
export function changeLine(change: SettingChange): string {
  if (change.hidden === true)
    return `${change.key}: 値が変わります（値は表示しません）`;
  if (change.before === undefined)
    return `${change.key}:（未設定）→ ${change.after ?? ""}`;
  if (change.after === undefined)
    return `${change.key}: ${change.before} →（未設定）`;
  return `${change.key}: ${change.before} → ${change.after}`;
}

/**
 * What `after` changes of `before`, two texts of a program (`commands.ts`),
 * by line: the lines between what the two begin and end with alike, the old
 * ones marked `-`, the new ones `+`. A text not there is no lines.
 */
export function programChanges(
  before: string | undefined,
  after: string | undefined,
): string[] {
  const was = before === undefined ? [] : before.split("\n");
  const is = after === undefined ? [] : after.split("\n");
  const { head, tail } = sharedEnds(was, is);
  return [
    ...was.slice(head, was.length - tail).map((line) => `- ${line}`),
    ...is.slice(head, is.length - tail).map((line) => `+ ${line}`),
  ];
}

/**
 * What `after` changes of `before`, two texts of a TOML file read as it is
 * written (`editor-settings.toml`), in lines; a file not there is an empty
 * one. `undefined`: `after` is not TOML, so there is no diff to show (what
 * reads the file says that, as it does today).
 */
export function tomlChanges(
  before: string | undefined,
  after: string | undefined,
): string[] | undefined {
  let is: Record<string, unknown>;
  try {
    is = after === undefined ? {} : parseTomlValue(after);
  } catch {
    return undefined;
  }
  let was: Record<string, unknown>;
  try {
    was = before === undefined ? {} : parseTomlValue(before);
  } catch {
    was = {};
  }
  return documentLines(
    was as Record<string, TomlValue>,
    is as Record<string, TomlValue>,
  );
}
