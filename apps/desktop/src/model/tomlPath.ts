/**
 * A place in a TOML document: the steps to it, a table's key or a list's
 * index. Who finds something there, who writes there and who is asked about it
 * pass the steps; a sentence says them (`spelled`), and nothing reads that back.
 */

import { sameList } from "./sameList.js";
import { isRecord } from "./record.js";
import { renderKey } from "./tomlValue.js";

export type TomlStep = string | number;
export type TomlPath = readonly TomlStep[];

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

/** The table or list of `document` the last step of `path` is in; undefined where there is none. */
export function holderIn(
  document: unknown,
  path: TomlPath,
): Record<TomlStep, unknown> | undefined {
  return itemAt(document, path.slice(0, -1)) as
    | Record<TomlStep, unknown>
    | undefined;
}

export function startsWith(path: TomlPath, start: TomlPath): boolean {
  return (
    path.length >= start.length &&
    start.every((part, index) => part === path[index])
  );
}

export function samePath(left: TomlPath, right: TomlPath): boolean {
  return sameList(left, right);
}

/**
 * `path` as a sentence names it, each key as the file has it:
 * `agent_profiles[0].kind`, `extensions."me/tool".version`.
 */
export function spelled(path: TomlPath): string {
  return path.reduce<string>(
    (text, step) =>
      typeof step === "number"
        ? `${text}[${String(step)}]`
        : `${text}${text === "" ? "" : "."}${renderKey(step)}`,
    "",
  );
}

/** The heading the table at `path` is written under; `inList`: an entry of the list there. */
export function tableHeading(path: readonly string[], inList = false): string {
  const name = spelled(path);
  return inList ? `[[${name}]]` : `[${name}]`;
}

/**
 * What tells an entry of a list of tables from the rest of it, wherever it
 * stands: its `id`, else its `name`. Undefined: it has neither, and who asks
 * says what stands in for it. Not what the person calls it
 * (`calledBy`, `settingsGone.ts`), which need not be its own.
 */
export function entryName(entry: unknown): string | undefined {
  if (!isRecord(entry)) return undefined;
  return [entry["id"], entry["name"]].find((one) => typeof one === "string");
}
