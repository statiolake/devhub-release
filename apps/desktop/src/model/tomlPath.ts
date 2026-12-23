/**
 * A place in a TOML document: the steps to it, a table's key or a list's
 * index. Who finds something there, who writes there and who is asked about it
 * pass the steps; a sentence says them (`spelled`), and nothing reads that back.
 */

import { renderKey } from "./tomlValue.js";

export type TomlStep = string | number;
export type TomlPath = readonly TomlStep[];

export function startsWith(path: TomlPath, start: TomlPath): boolean {
  return (
    path.length >= start.length &&
    start.every((part, index) => part === path[index])
  );
}

export function samePath(left: TomlPath, right: TomlPath): boolean {
  return left.length === right.length && startsWith(left, right);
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
