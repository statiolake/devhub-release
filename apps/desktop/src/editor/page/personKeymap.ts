/**
 * The person's bindings in the Editor's modes (`docs/keybindings.md`), as
 * the page has them now: every engine of the page looks up through
 * `personKeymap(registry)`, its windows' and an extension page's code
 * views' alike (the Editor's component embedded whole), so one binding
 * holds wherever the Editor's engine takes keys. What a binding's DevHub
 * command runs through is each engine's owner's, for its Workspace (the
 * controller's, a page surface's `commands`, a command line's).
 *
 * And the page places' tables (`model/pagePlaces.ts`: the file tree's, the
 * one picker's, a field's), which the page looks keys up in itself
 * (`lookupPlace`): DevHub's defaults until main has sent the person's
 * word (a document main sends nothing has the defaults). Every text field
 * DevHub draws submits by the `field` place's one binding
 * (`submitsField`), and names its keys from it (`submitKeys`).
 */

import type { EditorKeybindingsWire } from "../../ipc/contract";
import { defaultBindings, placeTable } from "../../model/keybindings";
import { displayKeys, hostPlatform } from "../../model/keyNotation";
import {
  pageCommandId,
  pageCommandName,
  type PagePlaceName,
} from "../../model/pagePlaces";
import type { KeyInput } from "../../model/vimKeys";
import { readKey } from "../monaco/keys";
import { parseKeys } from "../core/keys";
import type { Keymap } from "../core/parser";
import type { Key } from "../core/types";
import type { PersonBinding, Registry, TakenKeys } from "../core/registry";

let person: readonly PersonBinding[] = [];
let places:
  | Readonly<Record<PagePlaceName, readonly PlaceBinding[]>>
  | undefined;
let taken: readonly TakenKeys[] = [];
let generation = 0;
const listeners = new Set<() => void>();

/** The bindings main sent (`ShellBridge.onEditorKeybindings`, heard once by the document). */
export function setPersonBindings(wire: EditorKeybindingsWire): void {
  person = wire.bindings.map((b) => ({ ...b, keys: parseKeys(b.keys) }));
  taken = wire.taken.map((t) => ({ ...t, keys: parseKeys(t.keys) }));
  const read = (place: PagePlaceName): readonly PlaceBinding[] =>
    wire.places[place].map((b) => ({ ...b, keys: parseKeys(b.keys) }));
  places = {
    files: read("files"),
    picker: read("picker"),
    field: read("field"),
  };
  generation++;
  for (const listener of listeners) listener();
}

/**
 * Back to what a page holds before main has sent its bindings: DevHub's
 * defaults for this platform. For a test that set its own table, which
 * would otherwise stay for the files run after it in the same worker.
 */
export function forgetPersonBindings(): void {
  person = [];
  taken = [];
  places = undefined;
  generation++;
  for (const listener of listeners) listener();
}

/** One binding of a page place's table: keys to a `<place>:<id>` command. */
export interface PlaceBinding {
  readonly keys: readonly Key[];
  readonly command: string;
  readonly source: string;
}

/** A page place's table now: DevHub's defaults after the person's word. */
export function placeBindings(place: PagePlaceName): readonly PlaceBinding[] {
  if (places !== undefined) return places[place];
  return placeTable(defaultBindings(hostPlatform()), [], place);
}

/** What `typed` comes to in a page place's table: a binding, the start of one (`"prefix"`), or none. */
export function lookupPlace(
  place: PagePlaceName,
  typed: readonly Key[],
): PlaceBinding | "prefix" | undefined {
  let prefix = false;
  for (const binding of placeBindings(place)) {
    const n = Math.min(binding.keys.length, typed.length);
    let same = true;
    for (let i = 0; i < n; i++)
      if (binding.keys[i] !== typed[i]) {
        same = false;
        break;
      }
    if (!same) continue;
    if (binding.keys.length === typed.length) return binding;
    if (binding.keys.length > typed.length) prefix = true;
  }
  return prefix ? "prefix" : undefined;
}

/**
 * Whether a `keydown` in a text field DevHub draws is its submit: the
 * `field` place's `field:submit` (`<D-CR>` on the Mac, `<C-CR>` on Windows
 * and Linux, unless the person bound it otherwise). The one test every
 * such field makes, whatever its submit does (send, save, answer).
 */
export function submitsField(event: KeyInput): boolean {
  const read = readKey(event, false);
  if (read.kind !== "key") return false;
  const found = lookupPlace("field", [read.key]);
  return (
    found !== undefined &&
    found !== "prefix" &&
    pageCommandId("field", found.command) === "submit"
  );
}

/**
 * The keys a page place's command has now, as the person reads them on this
 * machine (a hint, a button's title); undefined while it has none.
 */
export function placeKeys(
  place: PagePlaceName,
  id: string,
): string | undefined {
  const keys = placeBindings(place)
    .filter((b) => b.command === pageCommandName(place, id))
    .map((b) => displayKeys(b.keys.join("")));
  return keys.length === 0 ? undefined : keys.join(" / ");
}

/** The keys `field:submit` has now (`placeKeys`). */
export function submitKeys(): string {
  return placeKeys("field", "submit") ?? "未割り当て";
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
