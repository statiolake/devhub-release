/**
 * A registry entry's name and its keys: what the entries declare
 * (`registry.ts`) and the tables are built from (`keymapTables.ts`).
 */

import type { Entry, KeylessEntry } from "./registry";
import { OFF_MAC, type Platform } from "../../model/keyNotation";
import type { KeymapMode } from "./parser";

/** The entries a line or a menu runs by name. */
export type NamedEntryKind = "action" | "alias";

export interface EntryRef {
  readonly kind: string;
  readonly id: string;
}

export interface NamedEntryRef extends EntryRef {
  readonly kind: NamedEntryKind;
}

/**
 * An entry's one name: what a binding gives as its command, what the
 * command line runs an action by, and what a clash of keys is said with.
 */
export function entryName(entry: EntryRef): string {
  return `${entry.kind}:${entry.id}`;
}

/** The action or alias a text starts with the name of (`entryName`). */
export function readActionName(
  text: string,
): (NamedEntryRef & { readonly rest: string }) | undefined {
  const m = /^(action|alias):([A-Za-z0-9_]+)(.*)$/su.exec(text);
  return m === null
    ? undefined
    : { kind: m[1] as NamedEntryKind, id: m[2], rest: m[3] };
}

/**
 * One of an entry's keys: a row of the one table (`model/keybindings.ts`
 * `KeybindingSpec`) without its command, which is the entry. Keys alone are its
 * keys in every mode of the entry's, on every platform; `on` names the
 * platforms they are for (`appliesOn`, the test of a person's row too); `in`,
 * the modes of the entry's they are in (a mode it has not throws).
 */
export type EntryKey =
  | string
  | {
      readonly keys: string;
      readonly on?: readonly Platform[];
      readonly in?: readonly KeymapMode[];
    };

export function onMac(keys: string): EntryKey {
  return { keys, on: ["mac"] };
}

export function offMac(keys: string): EntryKey {
  return { keys, on: OFF_MAC };
}

export function keyNotation(key: EntryKey): string {
  return typeof key === "string" ? key : key.keys;
}

export function isKeyless(entry: Entry): entry is KeylessEntry {
  return (
    entry.kind === "ex" || entry.kind === "option" || entry.kind === "hook"
  );
}
