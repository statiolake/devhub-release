/**
 * The person's bindings in the Editor's modes (`docs/keybindings.md`), as
 * the page has them now: every engine of the page looks up through
 * `personKeymap(registry)`, its windows' and an extension page's code
 * views' alike (the Editor's component embedded whole), so one binding
 * holds wherever the Editor's engine takes keys. What a binding's DevHub
 * command runs through is each engine's owner's, for its Workspace (the
 * controller's, a page surface's `commands`, a command line's).
 */

import type { EditorKeybindingsWire } from "../../ipc/contract";
import { parseKeys } from "../core/keys";
import type { Keymap } from "../core/parser";
import type { Key } from "../core/types";
import type { PersonBinding, Registry, TakenKeys } from "../core/registry";

let person: readonly PersonBinding[] = [];
let files: readonly FilesBinding[] = [];
let taken: readonly TakenKeys[] = [];
let generation = 0;
const listeners = new Set<() => void>();

/** The bindings main sent (`ShellBridge.onEditorKeybindings`, heard once by the document). */
export function setPersonBindings(wire: EditorKeybindingsWire): void {
  person = wire.bindings.map((b) => ({ ...b, keys: parseKeys(b.keys) }));
  taken = wire.taken.map((t) => ({ ...t, keys: parseKeys(t.keys) }));
  files = wire.files.map((f) => ({ ...f, keys: parseKeys(f.keys) }));
  generation++;
  for (const listener of listeners) listener();
}

/** One binding of the file tree's table (`files`): keys to a `files:<id>` command. */
export interface FilesBinding {
  readonly keys: readonly Key[];
  readonly command: string;
  readonly source: string;
}

/** The file tree's table as main sent it: DevHub's defaults after the person's word (`fileTree/tree.ts` looks keys up in it). */
export function filesBindings(): readonly FilesBinding[] {
  return files;
}

/** Hear each change of the bindings (an Editor says what its registry leaves out). */
export function onPersonBindings(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** What `registry` leaves out of the bindings now (`Registry.withBindings`). */
export function personProblems(registry: Registry): readonly string[] {
  return registry.withBindings(person, taken).problems;
}

/** `registry`'s keymap with the person's bindings, following them as they change. */
export function personKeymap(registry: Registry): Keymap {
  let built: { generation: number; keymap: Keymap } | undefined;
  return {
    lookup: (mode, keys, context) => {
      if (built?.generation !== generation)
        built = {
          generation,
          keymap: registry.withBindings(person, taken).keymap,
        };
      return built.keymap.lookup(mode, keys, context);
    },
  };
}
