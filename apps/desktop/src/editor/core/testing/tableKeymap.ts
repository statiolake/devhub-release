/**
 * A keymap from plain tables, for tests of the parser and the engine loop
 * that do not go through the registries (`registry.ts` builds the real one).
 * Each table maps a key sequence, written as notation (`"gg"`, `"<C-w>j"`),
 * to its binding; every proper prefix of a sequence is a prefix.
 */

import { parseKeys } from "../keys";
import type { Binding, Keymap, KeymapMode, Lookup } from "../parser";
import type { Key } from "../types";

export type Tables = Partial<
  Record<KeymapMode, Readonly<Record<string, Binding>>>
>;

export function tableKeymap(tables: Tables): Keymap {
  const index = new Map<KeymapMode, Map<string, Binding>>();
  const prefixes = new Map<KeymapMode, Set<string>>();
  for (const [mode, table] of Object.entries(tables) as [
    KeymapMode,
    Record<string, Binding>,
  ][]) {
    const bindings = new Map<string, Binding>();
    const pre = new Set<string>();
    for (const [notation, binding] of Object.entries(table)) {
      const keys = parseKeys(notation);
      bindings.set(keys.join("\u0000"), binding);
      for (let i = 1; i < keys.length; i++)
        pre.add(keys.slice(0, i).join("\u0000"));
    }
    index.set(mode, bindings);
    prefixes.set(mode, pre);
  }
  return {
    lookup(mode: KeymapMode, keys: readonly Key[]): Lookup {
      const id = keys.join("\u0000");
      const binding = index.get(mode)?.get(id);
      if (binding) return { kind: "binding", binding };
      if (prefixes.get(mode)?.has(id)) return { kind: "prefix" };
      return { kind: "none" };
    },
  };
}
