/**
 * What a change to one of the person's settings files would change
 * (`docs/decisions/settings-reload.md`): a TOML file's by key
 * (`documentChanges`), a program's (`commands.ts`) by line (`programChanges`).
 * The question that shows it is `pendingChange.ts`.
 *
 * Pure.
 */

import { LINE_SIGNS, mergeDiff } from "./lineDiff.js";
import { parseTomlValue } from "./tomlSource.js";
import { entryName } from "./tomlPath.js";
import {
  isTable,
  isTableList,
  renderKey,
  renderValue,
  valuesEqual,
  type TomlValue,
} from "./tomlValue.js";

/** The values as TOML spells them. */
export interface SettingChange {
  /**
   * The key as the file names it (`secrets.agent_access`,
   * `agent_profiles[claude].model`).
   */
  readonly key: string;
  /** Absent: the key is not set. */
  readonly before?: string;
  readonly after?: string;
  /** The value is one never shown (a key of the file given in plain text): only that it changed. */
  readonly hidden?: true;
}

/**
 * Its own name (`entryName`), when every element has one no other has; else its
 * place in the array.
 */
function elementNames(
  elements: readonly Record<string, TomlValue>[],
): string[] {
  const names = elements.map((element) => entryName(element) ?? "");
  return !names.includes("") && new Set(names).size === names.length
    ? names
    : elements.map((_, index) => String(index));
}

/**
 * Every leaf of `document`, by its key path, an array of tables by element; and
 * the order of each array of tables whose elements are named: a named element's
 * key does not say where it stands.
 */
function flattened(
  document: TomlValue,
  at = "",
): {
  readonly leaves: Map<string, TomlValue>;
  readonly orders: Map<string, readonly string[]>;
  /** The tables and lists that have something in them. */
  readonly holders: ReadonlySet<string>;
} {
  const leaves = new Map<string, TomlValue>();
  const orders = new Map<string, readonly string[]>();
  const holders = new Set<string>();
  const walk = (prefix: string, value: TomlValue): void => {
    if (isTable(value)) {
      const entries = Object.entries(value);
      // An empty table is a thing the file says: a leaf.
      if (entries.length > 0) holders.add(prefix);
      else if (prefix !== "") leaves.set(prefix, value);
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
      holders.add(prefix);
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
  walk(at, document);
  return { leaves, orders, holders };
}

/** What is at `path` of a document, in lines, as TOML spells them. */
export function contentLines(path: string, value: TomlValue): string[] {
  const { leaves } = flattened(value, path);
  return [...leaves].map(([key, item]) => `${key} = ${renderValue(item)}`);
}

export const UNSHOWN_CHANGE = "内容が変わります（項目ごとの差分は示せません）";

function shown(value: TomlValue | undefined): string | undefined {
  return value === undefined ? undefined : renderValue(value);
}

/** In the order the documents name them. */
export function documentChanges(
  before: Record<string, TomlValue>,
  after: Record<string, TomlValue>,
): SettingChange[] {
  const { leaves: was, orders: wasOrders, holders: held } = flattened(before);
  const { leaves: is, orders: isOrders, holders: holds } = flattened(after);
  const changes: SettingChange[] = [];
  for (const key of new Set([...was.keys(), ...is.keys()])) {
    const from = shown(was.get(key));
    const to = shown(is.get(key));
    if (from === to) continue;
    // An empty table or list that has something, or that had: its keys say it.
    if (
      (to === undefined && holds.has(key)) ||
      (from === undefined && held.has(key))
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
 * Never none for two documents that differ: a difference no key's line shows is
 * still said (`UNSHOWN_CHANGE`).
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
 * `shownBefore` and `shownAfter` are the same documents as they may be shown (a
 * key given in plain text masked).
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

export function changeLine(change: SettingChange): string {
  if (change.hidden === true)
    return `${change.key}: 値が変わります（値は表示しません）`;
  if (change.before === undefined)
    return `${change.key}:（未設定）→ ${change.after ?? ""}`;
  if (change.after === undefined)
    return `${change.key}: ${change.before} →（未設定）`;
  return `${change.key}: ${change.before} → ${change.after}`;
}

/** A text not there is no lines; how its lines end is no change of a program. */
export function programChanges(
  before: string | undefined,
  after: string | undefined,
): string[] {
  return mergeDiff(before ?? "", after ?? "").flatMap(({ kind, text }) =>
    kind === "same" ? [] : [`${LINE_SIGNS[kind]} ${text}`],
  );
}

/**
 * Of a TOML file read as it is written (`editor-settings.toml`); a file not
 * there is an empty one. `undefined`: `after` is not TOML, so there is no diff
 * to show (what reads the file says that).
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
