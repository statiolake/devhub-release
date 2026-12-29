/**
 * A registry entry's name and its keys: what the entries declare
 * (`registry.ts`) and the tables are built from (`keymapTables.ts`).
 */

import type { Entry, KeylessEntry } from "./registry";
import { OFF_MAC, type Platform } from "../../model/keyNotation";
import type { KeymapMode } from "./parser";

/** The entries a line or a menu runs by name. */
export type NamedEntryKind = "action" | "alias";

/** An entry by its kind and id, which name one at most. */
export interface EntryRef {
  readonly kind: string;
  readonly id: string;
}

/** One a line or a menu runs. */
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

/** The action or alias a text starts with the name of (`entryName`), and what comes after it. */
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
 * `KeybindingSpec`) without its command, which is the entry. Keys alone
 * are its keys in every mode of the entry's, on every platform; `on` names
 * the platforms they are for (`appliesOn`, the test of a person's row
 * too): `<D-v>` on the Mac, `<C-v>` on Windows and Linux; `in`, the modes
 * of the entry's they are in (a mode it has not throws): the Mac's `<D-s>`
 * writes in visual mode, where normal mode's opens the last picker.
 */
export type EntryKey =
  | string
  | {
      readonly keys: string;
      readonly on?: readonly Platform[];
      readonly in?: readonly KeymapMode[];
    };

/** A key of the Mac's alone (a chord of Command's). */
export function onMac(keys: string): EntryKey {
  return { keys, on: ["mac"] };
}

/** A key of Windows' and Linux's (a chord of Control's, where the Mac has Command's). */
export function offMac(keys: string): EntryKey {
  return { keys, on: OFF_MAC };
}

/** An entry's key as notation, whatever platforms it is for. */
export function keyNotation(key: EntryKey): string {
  return typeof key === "string" ? key : key.keys;
}

/** Whether no key is bound to `entry`. */
export function isKeyless(entry: Entry): entry is KeylessEntry {
  return (
    entry.kind === "ex" || entry.kind === "option" || entry.kind === "hook"
  );
}
