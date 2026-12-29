/**
 * Every built-in entry: the files of the registry folders, loaded with
 * `import.meta.glob` (`docs/editor.md` "The code"), so a new feature is a
 * new file and no list is edited. Each file must export at least one entry
 * and nothing else but state (`defineState`) and functions (helpers other
 * files may import); anything else is a mistake and throws.
 */

import { byCodeUnit } from "../../model/nameOrder";
import { isRecord } from "../../model/record";
import type { Platform } from "../../model/keyNotation";
import { isEntry, Registry, type Entry } from "./registry";

const modules: Record<string, Record<string, unknown>> = import.meta.glob(
  [
    "./motions/*.ts",
    "./operators/*.ts",
    "./textObjects/*.ts",
    "./actions/*.ts",
    "./insert/*.ts",
    "./ex/commands/*.ts",
    "./options/*.ts",
    "!./**/*.test.ts",
  ],
  { eager: true },
);

/** The entries of `files` (a glob's modules), checked. */
export function entriesOf(
  files: Record<string, Record<string, unknown>>,
): Entry[] {
  const out: Entry[] = [];
  for (const [path, exports] of Object.entries(files).sort(([a], [b]) =>
    byCodeUnit(a, b),
  )) {
    let found = 0;
    for (const [name, value] of Object.entries(exports)) {
      if (isEntry(value)) {
        out.push(value);
        found++;
      } else if (
        typeof value === "function" ||
        (isRecord(value) && (value as { kind?: unknown }).kind === "state")
      ) {
        continue;
      } else {
        throw new Error(
          `registry: ${path} exports ${name}, which is no entry (define*), state or function`,
        );
      }
    }
    if (found === 0) throw new Error(`registry: ${path} exports no entry`);
  }
  return out;
}

const builtin = new Map<Platform, Registry>();

/**
 * The registry of every built-in entry, its keymap for `platform` (the
 * page's is `hostPlatform()`, as main's table is), made once per platform.
 */
export function builtinRegistry(platform: Platform): Registry {
  const known = builtin.get(platform);
  if (known !== undefined) return known;
  const made = new Registry(entriesOf(modules), platform);
  builtin.set(platform, made);
  return made;
}
