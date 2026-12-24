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
 * one picker's, a field's, a terminal's screen's, …), which the page looks keys up in itself
 * (`lookupPlace`): DevHub's defaults until main has sent the person's
 * word (a document main sends nothing has the defaults). Every text field
 * DevHub draws submits by the `field` place's one binding
 * (`submitsField`), and names its keys from it (`submitKeys`).
 */

import { typedOf } from "../../model/keySequence";
import { Listeners } from "../../model/listeners";
import type { EditorKeybindingsWire } from "../../ipc/editor";
import {
  defaultBindings,
  placeTable,
  type Binding,
  type EditorBinding,
} from "../../model/keybindings";
import { displayKeys, hostPlatform } from "../../model/keyNotation";
import {
  boundPageCommandId,
  pageCommandName,
  type PageCommandIds,
  type PagePlaceName,
} from "../../model/pagePlaces";
import { ariaKey, type KeyInput } from "../../model/vimKeys";
import { readKey } from "../monaco/keys";
import type { Keymap } from "../core/parser";
import type { KeyedKind } from "../core/personBindings";
import type { Key } from "../core/types";
import type { Registry } from "../core/registry";

let person: readonly EditorBinding[] = [];
let places: Readonly<Record<PagePlaceName, readonly Binding[]>> | undefined;
let taken: readonly Binding[] = [];
let generation = 0;
const listeners = new Listeners<() => void>();

/** The bindings main sent (`ShellBridge.onEditorKeybindings`, heard once by the document). */
export function setPersonBindings(wire: EditorKeybindingsWire): void {
  ({ bindings: person, taken, places } = wire);
  generation++;
  listeners.tell();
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
  listeners.tell();
}

/** A page place's table now: DevHub's defaults after the person's word. */
export function placeBindings(place: PagePlaceName): readonly Binding[] {
  if (places !== undefined) return places[place];
  return placeTable(defaultBindings(hostPlatform()), [], place);
}

/** What `typed` comes to in a page place's table: a binding, the start of one (`"prefix"`), or none. */
export function lookupPlace(
  place: PagePlaceName,
  typed: readonly Key[],
): Binding | "prefix" | undefined {
  let prefix = false;
  for (const binding of placeBindings(place)) {
    const how = typedOf(binding.keys, typed);
    if (how === "all") return binding;
    if (how === "beginning") prefix = true;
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
  return placeCommandOf("field", event) === "submit";
}

/** The physical letter keys: what a chord on one means whatever its layout types. */
const LETTER = /^Key([A-Z])$/u;

/** The command of a page place whose one key `key` is, or undefined. */
export function placeCommandOfKey<P extends PagePlaceName>(
  place: P,
  key: Key,
): PageCommandIds[P] | undefined {
  const found = lookupPlace(place, [key]);
  return found === undefined || found === "prefix"
    ? undefined
    : boundPageCommandId(place, found.command);
}

/**
 * The command of a page place whose one key a `keydown` is, or undefined:
 * the key is the page's own. Option is Meta but in a field, where it types.
 *
 * A Command or Control chord on a letter key that types no ASCII (a Cyrillic
 * layout, an input method's) is the letter printed there, as the
 * platform's own chords are.
 */
export function placeCommandOf<P extends PagePlaceName>(
  place: P,
  event: KeyInput,
): PageCommandIds[P] | undefined {
  const letter =
    (event.metaKey || event.ctrlKey) &&
    !event.altKey &&
    !/^[\x21-\x7e]$/u.test(event.key)
      ? LETTER.exec(event.code)?.[1]
      : undefined;
  const read = readKey(
    letter === undefined
      ? event
      : {
          key: letter.toLowerCase(),
          code: event.code,
          metaKey: event.metaKey,
          ctrlKey: event.ctrlKey,
          altKey: false,
          shiftKey: event.shiftKey,
        },
    place !== "field",
  );
  return read.kind === "key" ? placeCommandOfKey(place, read.key) : undefined;
}

/**
 * The keys a page place's command has now, as the person reads them on this
 * machine (a hint, a button's title); undefined while it has none.
 */
export function placeKeys<P extends PagePlaceName>(
  place: P,
  id: PageCommandIds[P],
): string | undefined {
  const keys = boundIn(place, id).map((keys) => displayKeys(keys.join("")));
  return keys.length === 0 ? undefined : keys.join(" / ");
}

/** The same keys as `aria-keyshortcuts` writes them: `Meta+Enter`, `Alt+ArrowUp`. */
export function placeShortcuts<P extends PagePlaceName>(
  place: P,
  ...ids: readonly PageCommandIds[P][]
): string | undefined {
  // The attribute has no word for a sequence of keys.
  const keys = ids
    .flatMap((id) => boundIn(place, id))
    .flatMap((keys) => (keys.length === 1 ? [ariaKey(keys[0]!)] : []));
  return keys.length === 0 ? undefined : keys.join(" ");
}

function boundIn(
  place: PagePlaceName,
  id: string,
): readonly (readonly Key[])[] {
  return placeBindings(place)
    .filter((b) => b.command === pageCommandName(place, id))
    .map((b) => b.keys);
}

/** The keys `field:submit` has now (`placeKeys`). */
export function submitKeys(): string {
  return placeKeys("field", "submit") ?? "未割り当て";
}

/** Which word of main's the bindings are of: another once they changed. */
export function personGeneration(): number {
  return generation;
}

/** Hear each change of the bindings (an Editor says what its registry leaves out). */
export function onPersonBindings(listener: () => void): () => void {
  return listeners.add(listener);
}

/** What `registry` leaves out of the bindings now (`Registry.withBindings`). */
export function personProblems(registry: Registry): readonly string[] {
  return registry.withBindings(person, taken).problems;
}

/** The keys that run the entry `id` of `kind` in normal mode now, for a hint: none while it has none. */
export function keysOf(
  registry: Registry,
  kind: KeyedKind,
  id: string,
): readonly string[] {
  return registry.withBindings(person, taken).keysOf(kind, id);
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
