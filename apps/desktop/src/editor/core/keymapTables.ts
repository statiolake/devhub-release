/**
 * The keymap's tables (`registry.ts`, "The keymap"): made from the entries
 * and checked, and looked up. One per mode, and what follows each operator.
 */

import {
  beginningsOf,
  keysOfSequence,
  sequenceId,
} from "../../model/keySequence";
import { CHAR_KEY, isPlainChar, parseKeys, printKeys } from "./keys";
import {
  type BoundTo,
  type KeymapMode,
  type Lookup,
  type LookupContext,
  RESERVED,
} from "./parser";
import { EDITOR_MODES, appliesOn } from "../../model/keybindings";
import type { Platform } from "../../model/keyNotation";
import type { Key } from "./types";
import { entryName, keyNotation } from "./entryKeys";
import type { When, CharCount, Entry } from "./registry";

interface Candidate {
  readonly binding: BoundTo;
  readonly when?: When;
  readonly chars?: CharCount;
  readonly source: string;
  /** One of the person's bindings (`Registry.withBindings`), not an entry's keys. */
  readonly person?: boolean;
}

export class Table {
  readonly bindings = new Map<string, Candidate[]>();
  readonly prefixes = new Map<string, string>();

  add(keys: readonly Key[], candidate: Candidate): void {
    const id = sequenceId(keys);
    const list = this.bindings.get(id) ?? [];
    list.push(candidate);
    this.bindings.set(id, list);
    this.#begins(keys, candidate.source);
  }

  /** What begins `keys` is a prefix from now on, of the first source that made it one. */
  #begins(keys: readonly Key[], source: string): void {
    for (const beginning of beginningsOf(keys)) {
      const id = sequenceId(beginning);
      if (!this.prefixes.has(id)) this.prefixes.set(id, source);
    }
  }

  /** What is bound on exactly `keys` goes; whether anything was. */
  remove(keys: readonly Key[]): boolean {
    if (!this.bindings.delete(sequenceId(keys))) return false;
    this.prefixes.clear();
    for (const [id, list] of this.bindings)
      this.#begins(keysOfSequence(id), list[0].source);
    return true;
  }

  /** The source of a binding whose keys are a strict prefix of `keys`, if any. */
  shorter(keys: readonly Key[]): string | undefined {
    for (const beginning of beginningsOf(keys)) {
      const list = this.bindings.get(sequenceId(beginning));
      if (list) return list[0].source;
    }
    return undefined;
  }

  clone(): Table {
    const t = new Table();
    for (const [id, list] of this.bindings) t.bindings.set(id, [...list]);
    for (const [id, source] of this.prefixes) t.prefixes.set(id, source);
    return t;
  }
}

const show = (id: string) => printKeys(keysOfSequence(id));

function checkTable(
  name: string,
  table: Table,
  reserved: readonly Key[],
): void {
  for (const [id, list] of table.bindings) {
    const first = keysOfSequence(id)[0];
    if (reserved.includes(first)) {
      throw new Error(
        `keymap: ${list[0].source} claims ${show(id)}, but ${first} is the grammar's own in ${name} mode (parser.ts RESERVED)`,
      );
    }
    if (table.prefixes.has(id)) {
      throw new Error(
        `keymap: ${show(id)} (${list[0].source}) is a prefix of another key of ${table.prefixes.get(id) ?? "?"} in ${name} mode`,
      );
    }
    checkCandidates(name, id, list);
  }
}

function checkCandidates(
  name: string,
  id: string,
  list: readonly Candidate[],
): void {
  if (list.length === 1) return;
  const [a, b] = list;
  const exclusive =
    list.length === 2 &&
    a.when !== undefined &&
    b.when !== undefined &&
    a.when.option === b.when.option &&
    a.when.is !== b.when.is;
  if (!exclusive) {
    throw new Error(
      `keymap: ${list.map((c) => c.source).join(" and ")} both claim ${show(id)} in ${name} mode`,
    );
  }
}

function choose(
  list: readonly Candidate[] | undefined,
  context: LookupContext,
): BoundTo | undefined {
  if (!list) return undefined;
  const found = list.find(
    (c) =>
      c.when === undefined || context.option(c.when.option.key) === c.when.is,
  );
  if (!found) return undefined;
  return withCharsOf(found.binding, found.chars, context.recording);
}

/** `binding`, the characters it takes counted as they are typed where its entry says so. */
export function withCharsOf(
  binding: BoundTo,
  count: CharCount | undefined,
  recording: boolean,
): BoundTo {
  if (count === undefined || typeof count === "number") return binding;
  const need = (got: readonly string[]) => count({ recording, chars: got });
  return binding.kind === "operator"
    ? { ...binding, charsAfterTarget: need }
    : ({ ...binding, chars: need } as BoundTo);
}

export function charCount(chars: CharCount | undefined): number {
  return typeof chars === "number" ? chars : 0;
}

/** The keymap's tables: one per mode, and what follows each operator. */
export interface Tables {
  readonly modes: ReadonlyMap<KeymapMode, Table>;
  readonly extras: ReadonlyMap<string, Table>;
}

export function lookupIn(
  tables: Tables,
  mode: KeymapMode,
  keys: readonly Key[],
  context: LookupContext,
): Lookup {
  const id = sequenceId(keys);
  const tablesToSearch: Table[] = [];
  if (mode === "operator" && context.operator !== undefined) {
    const t = tables.extras.get(context.operator);
    if (t) tablesToSearch.push(t);
  }
  if (mode === "insert" && context.menu === true)
    tablesToSearch.push(tables.modes.get("completion") as Table);
  tablesToSearch.push(tables.modes.get(mode) as Table);
  for (const t of tablesToSearch) {
    const binding = choose(t.bindings.get(id), context);
    if (binding) return { kind: "binding", binding };
  }
  if (tablesToSearch.some((t) => t.prefixes.has(id))) return { kind: "prefix" };
  return { kind: "none" };
}

/** An entry that keys are bound to. */
export type KeyedEntry = Exclude<
  Entry,
  { readonly kind: "ex" | "option" | "hook" }
>;

/**
 * What a key bound to `entry` is bound to: DevHub's own keys, the
 * person's, and the entry asked for with no key (`Engine.act`) alike.
 */
export function bindingOf(entry: KeyedEntry): BoundTo {
  const { id } = entry;
  switch (entry.kind) {
    case "motion":
    case "action":
      return {
        kind: entry.kind,
        id,
        chars: charCount(entry.chars),
        line: entry.line,
      };
    case "insert":
      return { kind: "insert", id, chars: charCount(entry.chars) };
    case "operator":
      return {
        kind: "operator",
        id,
        charsAfterTarget: charCount(entry.charsAfterTarget),
      };
    case "textObject":
      return { kind: "textObject", id };
    case "alias":
      return { kind: "alias", id, keys: parseKeys(entry.to) };
  }
}

/** The keymap's modes an entry's keys are bound in (`buildKeymap`). */
export function entryModes(entry: Entry): readonly KeymapMode[] {
  switch (entry.kind) {
    case "motion":
      return entry.modes ?? ["normal", "visual", "operator"];
    case "textObject":
      return entry.bare === true ? ["operator", "visual"] : ["textObject"];
    case "operator":
      return entry.modes ?? ["normal", "visual"];
    case "action":
    case "alias":
      return entry.modes ?? ["normal"];
    case "insert":
      return entry.modes ?? ["insert", "replace"];
    default:
      return [];
  }
}

function parseEntryKeys(
  entry: { kind: string; id: string },
  notation: string,
): Key[] {
  const keys = parseKeys(notation);
  if (keys.length === 0 || printKeys(keys) !== notation) {
    throw new Error(
      `registry: ${entryName(entry)} has the key ${JSON.stringify(notation)}, not in the canonical form (${JSON.stringify(printKeys(keys))}; keys.ts)`,
    );
  }
  return keys;
}

/** The keymap of `entries` on `platform`, checked (`registry.ts`, "The keymap"). */
export function buildTables(
  entries: readonly Entry[],
  platform: Platform,
): Tables {
  const tables = new Map<KeymapMode, Table>(
    [...EDITOR_MODES, "textObject" as const].map((m) => [m, new Table()]),
  );
  const table = (m: KeymapMode) => tables.get(m) as Table;
  const operatorKeys = new Map<
    string,
    { id: string; source: string; keys: Key[] }
  >();
  const later: { keys: Key[]; candidate: Candidate; entry: Entry }[] = [];

  for (const entry of entries) {
    if (entry.kind === "ex" || entry.kind === "option" || entry.kind === "hook")
      continue;
    const source = entryName(entry);
    for (const one of entry.keys) {
      // Every key is checked, whatever platform it is for.
      const keys = parseEntryKeys(entry, keyNotation(one));
      const only = typeof one === "string" ? undefined : one.in;
      // Every key's modes are checked too, whatever platform it is for.
      const strange = only?.filter((m) => !entryModes(entry).includes(m));
      if (strange !== undefined && strange.length > 0) {
        throw new Error(
          `registry: ${source} has the key ${keyNotation(one)} in ${strange.join(", ")}, not a mode of its (${entryModes(entry).join(", ")})`,
        );
      }
      const here = (mode: KeymapMode) =>
        only === undefined || only.includes(mode);
      if (typeof one !== "string" && !appliesOn(one.on, platform)) continue;
      const add = (mode: KeymapMode, binding: BoundTo, chars?: CharCount) => {
        if (here(mode))
          table(mode).add(keys, { binding, when: entry.when, chars, source });
      };
      switch (entry.kind) {
        case "motion": {
          const binding = bindingOf(entry);
          for (const m of entryModes(entry)) {
            add(m, binding, entry.chars);
          }
          break;
        }
        case "textObject": {
          const binding = bindingOf(entry);
          if (entry.bare === true) {
            add("operator", binding);
            add("visual", binding);
          } else add("textObject", binding);
          break;
        }
        case "operator": {
          const binding = bindingOf(entry);
          const chars = entry.charsAfterTarget;
          const modes = entryModes(entry);
          if (modes.includes("normal") && here("normal")) {
            later.push({
              keys,
              candidate: { binding, when: entry.when, chars, source },
              entry,
            });
            operatorKeys.set(sequenceId(keys), {
              id: entry.id,
              source,
              keys,
            });
          }
          if (modes.includes("visual")) add("visual", binding, chars);
          break;
        }
        case "action": {
          if (
            entry.repeatable === true &&
            entryModes(entry).includes("visual")
          ) {
            throw new Error(
              `registry: ${source} is repeatable in visual mode; a visual change that . repeats is an operator bound in visual mode`,
            );
          }
          const binding = bindingOf(entry);
          for (const m of entryModes(entry)) {
            if (m === "normal") {
              if (here(m))
                later.push({
                  keys,
                  candidate: {
                    binding,
                    when: entry.when,
                    chars: entry.chars,
                    source,
                  },
                  entry,
                });
            } else add(m, binding, entry.chars);
          }
          break;
        }
        case "insert": {
          if (keys.length === 1 && isPlainChar(keys[0])) {
            throw new Error(
              `keymap: ${source} claims the character ${keys[0]} in insert mode; plain characters are ${CHAR_KEY}'s`,
            );
          }
          const binding = bindingOf(entry);
          for (const m of entryModes(entry)) add(m, binding, entry.chars);
          break;
        }
        case "alias": {
          const binding = bindingOf(entry);
          for (const m of entryModes(entry)) {
            if (m === "normal") {
              if (here(m))
                later.push({
                  keys,
                  candidate: { binding, when: entry.when, source },
                  entry,
                });
            } else add(m, binding);
          }
          break;
        }
      }
    }
  }

  // Normal mode: operators, and what continues an operator's keys.
  const extras = new Map<string, Table>();
  const extrasOf = (id: string) => {
    const t = extras.get(id) ?? new Table();
    extras.set(id, t);
    return t;
  };
  for (const { keys, candidate } of later) {
    // The operator whose keys begin these (at most one: the operators'
    // keys are prefix-free in normal mode), looked up by each prefix.
    let prefix: { id: string; keys: Key[] } | undefined;
    for (const beginning of beginningsOf(keys))
      prefix ??= operatorKeys.get(sequenceId(beginning));
    if (prefix)
      extrasOf(prefix.id).add(keys.slice(prefix.keys.length), candidate);
    else table("normal").add(keys, candidate);
  }
  // Each operator's own keys again: its linewise target.
  for (const op of operatorKeys.values()) {
    const line: Candidate = {
      binding: { kind: "operatorLine" },
      source: `${op.source} (doubled)`,
    };
    const t = extrasOf(op.id);
    t.add(op.keys, line);
    if (op.keys.length === 2) t.add([op.keys[1]], line);
  }

  for (const [mode, t] of tables) checkTable(mode, t, RESERVED[mode]);
  const base = table("operator");
  for (const [id, t] of extras) {
    const name = `operator-pending (after ${id})`;
    checkTable(name, t, []);
    for (const key of t.bindings.keys()) {
      if (base.prefixes.has(key)) {
        throw new Error(
          `keymap: ${show(key)} after the operator ${id} is a prefix of a motion's key in operator-pending mode`,
        );
      }
    }
    for (const key of base.bindings.keys()) {
      if (t.prefixes.has(key)) {
        throw new Error(
          `keymap: the motion key ${show(key)} is a prefix of a key after the operator ${id}`,
        );
      }
    }
  }

  return { modes: tables, extras };
}

/** Every table by name: the modes', then what follows each operator. */
export function namedTables({
  modes,
  extras,
}: Tables): readonly { readonly name: string; readonly table: Table }[] {
  return [
    ...[...modes].map(([mode, t]) => ({ name: mode as string, table: t })),
    ...[...extras].map(([id, t]) => ({
      name: `operator:${id}`,
      table: t,
    })),
  ];
}
