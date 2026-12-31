/**
 * The person's bindings (`docs/keybindings.md`) as the page has them now: every
 * engine of the page looks up through `personKeymap(registry)`, its windows'
 * and an extension page's code views' alike. What a binding's DevHub command
 * runs through is each engine's owner's, for its Workspace.
 *
 * And the page places' tables (`model/pagePlaces.ts`): DevHub's defaults until
 * main has sent the person's word (a document main sends nothing has the
 * defaults).
 */

import type { BaseKeys } from "../../shell/surfaces/baseKeys";
import { typedOf } from "../../model/keySequence";
import { Listeners } from "../../model/listeners";
import {
  defaultBindings,
  placeTable,
  type Binding,
  type EditorBinding,
  type EditorKeybindings,
} from "../../model/keybindings";
import { displayKeys, hostPlatform, NO_KEYS } from "../../model/keyNotation";
import {
  boundPageCommandId,
  optionIsMeta,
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

/** Heard once by the document (`ShellBridge.onEditorKeybindings`). */
export function setPersonBindings(wire: EditorKeybindings): void {
  ({ bindings: person, taken, places } = wire);
  generation++;
  listeners.tell();
}

/**
 * For a test that set its own table, which would otherwise stay for the files
 * run after it in the same worker.
 */
export function forgetPersonBindings(): void {
  person = [];
  taken = [];
  places = undefined;
  generation++;
  listeners.tell();
}

function placeBindings(place: PagePlaceName): readonly Binding[] {
  if (places !== undefined) return places[place];
  return placeTable(defaultBindings(hostPlatform()), [], place);
}

type PlaceFound =
  | { readonly kind: "binding"; readonly binding: Binding }
  /** `typed` begins a binding's keys. */
  | { readonly kind: "prefix" };

export function lookupPlace(
  place: PagePlaceName,
  typed: readonly Key[],
): PlaceFound | undefined {
  let prefix = false;
  for (const binding of placeBindings(place)) {
    const how = typedOf(binding.keys, typed);
    if (how === "all") return { kind: "binding", binding };
    if (how === "beginning") prefix = true;
  }
  return prefix ? { kind: "prefix" } : undefined;
}

/**
 * The one test every text field DevHub draws makes, whatever its submit does
 * (send, save, answer).
 */
export function submitsField(event: KeyInput): boolean {
  return placeCommandOf("field", event) === "submit";
}

export function placeCommandOfKey<P extends PagePlaceName>(
  place: P,
  key: Key,
): PageCommandIds[P] | undefined {
  const found = lookupPlace(place, [key]);
  return found?.kind === "binding"
    ? boundPageCommandId(place, found.binding.command)
    : undefined;
}

/** Undefined: the key is the page's own. */
export function placeCommandOf<P extends PagePlaceName>(
  place: P,
  event: KeyInput,
  layout?: BaseKeys,
): PageCommandIds[P] | undefined {
  const read = readKey(event, optionIsMeta(place), layout);
  return read.kind === "key" ? placeCommandOfKey(place, read.key) : undefined;
}

/**
 * As the person reads them on this machine; undefined while the command has
 * none.
 */
export function placeKeys<P extends PagePlaceName>(
  place: P,
  id: PageCommandIds[P],
): string | undefined {
  const keys = placeSequences(place, id).map((keys) =>
    displayKeys(keys.join("")),
  );
  return keys.length === 0 ? undefined : keys.join(" / ");
}

/** As `aria-keyshortcuts` writes them: `Meta+Enter`, `Alt+ArrowUp`. */
export function placeShortcuts<P extends PagePlaceName>(
  place: P,
  ...ids: readonly PageCommandIds[P][]
): string | undefined {
  // The attribute has no word for a sequence of keys.
  const keys = ids
    .flatMap((id) => placeSequences(place, id))
    .flatMap((keys) => (keys.length === 1 ? [ariaKey(keys[0]!)] : []));
  return keys.length === 0 ? undefined : keys.join(" ");
}

/** The first written is first. */
export function placeSequences<P extends PagePlaceName>(
  place: P,
  id: PageCommandIds[P],
): readonly (readonly Key[])[] {
  return placeBindings(place)
    .filter((b) => b.command === pageCommandName(place, id))
    .map((b) => b.keys);
}

export function submitKeys(): string {
  return placeKeys("field", "submit") ?? NO_KEYS;
}

/** Another number once the bindings changed. */
export function personGeneration(): number {
  return generation;
}

export function onPersonBindings(listener: () => void): () => void {
  return listeners.add(listener);
}

export function personProblems(registry: Registry): readonly string[] {
  return registry.withBindings(person, taken).problems;
}

export function keysOf(
  registry: Registry,
  kind: KeyedKind,
  id: string,
): readonly string[] {
  return registry.withBindings(person, taken).keysOf(kind, id);
}

/** Follows the bindings as they change. */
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
