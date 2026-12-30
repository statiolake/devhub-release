/**
 * Vim key notation (`docs/keybindings.md`): DevHub's one way to write a key, in
 * the Editor and in the key-binding table.
 *
 * **The canonical form.** Every `Key` the engine sees, and every key a registry
 * entry names, is in this form (`define*` throws on any other, so two spellings
 * never name one key twice):
 * - A plain character is itself, one grapheme: `j`, `A`, `" "` (not `<Space>`),
 *   `"<"` (not `<lt>`), `"|"` (not `<Bar>`), `"\\"` (not `<Bslash>`), `あ`.
 * - A named key, or a key with a modifier, is `<…>`: the modifiers in the order
 *   `D-` (Cmd), `C-` (Ctrl), `M-` (Option as Meta; `A-` is read as `M-`), `S-`
 *   (Shift), then the key: `<Esc>`, `<CR>`, `<C-w>`, `<D-s>`, `<D-S-z>`,
 *   `<D-M-Down>`, `<S-Tab>`, `<C-Space>`, `<C-lt>`.
 * - A letter under a modifier is lower case. Shift is said with `S-`, so
 *   `<D-Z>` is read as `<D-S-z>`; under `C-` alone case means nothing, as in
 *   Vim (`<C-A>` is `<C-a>`; `<C-S-a>` says the Shift).
 * - Shift on a character that is not a letter is in the character already:
 *   `<S-!>` is `!`, `<S-a>` is `A`.
 * - Named keys are Vim's names; `parseKeys` reads the usual aliases and case
 *   (`<Return>`, `<esc>`, `<c-w>`).
 */

import { graphemes, isOneCharacter } from "./graphemes.js";
import { isImeComposing } from "./ime.js";
import { chordKey, typesCharacter } from "./keyPress.js";
import { Refusal } from "./refusal.js";

/** In the canonical form. */
export type Key = string;

/** To the Editor's engine in every mode, and to its command line. */
export const ESCAPE_KEYS: readonly Key[] = ["<Esc>", "<C-[>", "<C-c>"];

export const KEY_NAMES: Readonly<Record<string, string>> = {
  Escape: "Esc",
  Enter: "CR",
  Tab: "Tab",
  Backspace: "BS",
  Delete: "Del",
  Insert: "Insert",
  Home: "Home",
  End: "End",
  PageUp: "PageUp",
  PageDown: "PageDown",
  ArrowUp: "Up",
  ArrowDown: "Down",
  ArrowLeft: "Left",
  ArrowRight: "Right",
  Help: "Help",
  F1: "F1",
  F2: "F2",
  F3: "F3",
  F4: "F4",
  F5: "F5",
  F6: "F6",
  F7: "F7",
  F8: "F8",
  F9: "F9",
  F10: "F10",
  F11: "F11",
  F12: "F12",
};

export function keyOfName(name: string | undefined): string | undefined {
  return Object.keys(KEY_NAMES).find((one) => KEY_NAMES[one] === name);
}

/** Inside `<…>` (with a modifier). */
export const CHAR_NAMES: Readonly<Record<string, string>> = {
  "<": "lt",
  "\\": "Bslash",
  "|": "Bar",
  " ": "Space",
};

const ARIA_MODIFIERS: Readonly<Record<KeyModifier, string>> = {
  D: "Meta",
  C: "Control",
  M: "Alt",
  S: "Shift",
};

/** As `aria-keyshortcuts` writes it: `<D-CR>` is `Meta+Enter`. */
export function ariaKey(key: Key): string {
  const { modifiers, name, char } = keyParts(key);
  return [
    ...[...modifiers].map((m) => ARIA_MODIFIERS[m]),
    char === " " ? "Space" : (char ?? keyOfName(name) ?? name),
  ].join("+");
}

/**
 * The pseudo-key of insert and replace mode's typing: the entry bound to it
 * gets every plain character no other entry claims (`parser.ts`). It names
 * an entry, never a key that is pressed.
 */
export const CHAR_KEY: Key = "<Char>";

/**
 * The pseudo-key of an IME commit in insert and replace mode: Monaco has
 * typed the text before each cursor already, and the entry bound to it in
 * the mode then runs with the whole text as `ctx.chars[0]` (replace mode's
 * overwrites what follows). With none bound, the commit only moves the
 * cursors (`engine.ts`). It names an entry, never a key that is pressed.
 */
export const COMMIT_KEY: Key = "<Commit>";

export function isEntryMark(key: Key): boolean {
  return key === CHAR_KEY || key === COMMIT_KEY;
}

/**
 * The Editor's edit acts as keys of their own, which no key event reads as
 * (`docs/editor.md`, "Paste and the mouse").
 */
export const ACT_KEYS = {
  cut: "<Cut>",
  copy: "<Copy>",
  paste: "<Paste>",
  selectAll: "<SelectAll>",
  save: "<Save>",
  find: "<Find>",
} as const satisfies Readonly<Record<string, Key>>;

const NAMES = new Set([
  ...Object.values(KEY_NAMES),
  "Char",
  "Commit",
  ...Object.values(ACT_KEYS).map((key) => key.slice(1, -1)),
]);

/** By the lower-cased name `parseKeys` reads. */
type Alias = Pick<KeyParts, "name" | "char">;
const ALIASES: ReadonlyMap<string, Alias> = new Map<string, Alias>([
  ...[...NAMES].map((n): [string, Alias] => [n.toLowerCase(), { name: n }]),
  ["return", { name: "CR" }],
  ["enter", { name: "CR" }],
  ["escape", { name: "Esc" }],
  ["backspace", { name: "BS" }],
  ["delete", { name: "Del" }],
  ...Object.entries(CHAR_NAMES).map(([char, name]): [string, Alias] => [
    name.toLowerCase(),
    { char },
  ]),
]);

const MODIFIER_ORDER = ["D", "C", "M", "S"] as const;
type KeyModifier = (typeof MODIFIER_ORDER)[number];

/** Either `name` or `char` is there. */
export interface KeyParts {
  readonly modifiers: ReadonlySet<KeyModifier>;
  readonly name?: string;
  readonly char?: string;
}

function spell(mods: ReadonlySet<KeyModifier>, key: string): Key {
  const prefix = MODIFIER_ORDER.filter((m) => mods.has(m))
    .map((m) => `${m}-`)
    .join("");
  return chord(prefix, key);
}

function build(mods: Set<KeyModifier>, name?: string, char?: string): Key {
  if (name !== undefined) return spell(mods, name);
  if (char === undefined) throw new Error("keys: a key with no name");
  let c = char;
  if (/^[A-Za-z]$/u.test(c)) {
    const upper = c !== c.toLowerCase();
    if (mods.has("D") || mods.has("M")) {
      if (upper) mods.add("S");
      c = c.toLowerCase();
    } else if (mods.has("C")) {
      c = c.toLowerCase();
    } else if (mods.has("S") || upper) {
      mods.delete("S");
      c = c.toUpperCase();
    }
  } else if (c !== " ") {
    mods.delete("S");
  }
  if (mods.size === 0) return c;
  return spell(mods, c);
}

/**
 * Without the brackets; `undefined` when it is no key's spelling: `parseKeys`
 * then reads the `<` as a character, as Vim does.
 */
function readBracketed(inner: string): Key | undefined {
  const mods = new Set<KeyModifier>();
  let rest = inner;
  for (;;) {
    const m = /^([DdCcMmAaSs])-(.+)$/u.exec(rest);
    if (!m) break;
    const letter = m[1].toUpperCase();
    mods.add(letter === "A" ? "M" : (letter as KeyModifier));
    rest = m[2];
  }
  const alias = ALIASES.get(rest.toLowerCase());
  if (alias?.name !== undefined) return build(mods, alias.name);
  if (alias?.char !== undefined) return build(mods, undefined, alias.char);
  if (mods.size > 0 && isOneCharacter(rest)) {
    return build(mods, undefined, rest);
  }
  return undefined;
}

export function typedText(text: string): Key[] {
  return graphemes(text).map((g) => g.text);
}

/**
 * Split Vim notation into keys: `"d2w<Esc>"` is `d 2 w <Esc>`. A `<` that does
 * not start a key's spelling is the character `<` (Vim's reading), but a
 * spelling that looks like a named key and is none (`<Ecs>`, `<C-Foo>`) throws:
 * it is a typo, not text.
 */
export function parseKeys(text: string): Key[] {
  const out: Key[] = [];
  const chars = typedText(text);
  for (let i = 0; i < chars.length; i++) {
    if (chars[i] === "<") {
      let close = chars.indexOf(">", i + 2);
      // `<C->>` is Ctrl with `>`: the first `>` is the key.
      if (close > i + 2 && chars[close - 1] === "-" && chars[close + 1] === ">")
        close += 1;
      if (close > i) {
        const inner = chars.slice(i + 1, close).join("");
        const key = readBracketed(inner);
        if (key !== undefined) {
          out.push(key);
          i = close;
          continue;
        }
        if (/^(?:[A-Za-z]-)*[A-Za-z][A-Za-z0-9]+$/u.test(inner)) {
          throw new Refusal(
            `${JSON.stringify(text)} の <${inner}> というキーはありません`,
          );
        }
      }
    }
    out.push(chars[i]);
  }
  return out;
}

/** Throws when `key` is not one key. */
export function canonicalKey(key: Key): Key {
  const keys = parseKeys(key);
  if (keys.length !== 1) {
    throw new Error(`keys: ${JSON.stringify(key)} is not one key`);
  }
  return keys[0];
}

export function isCanonicalKey(key: Key): boolean {
  try {
    return canonicalKey(key) === key;
  } catch {
    return false;
  }
}

export function keyParts(key: Key): KeyParts {
  if (isPlainChar(key)) {
    return { modifiers: new Set(), char: key };
  }
  const inner = key.slice(1, -1);
  const mods = new Set<KeyModifier>();
  let rest = inner;
  for (;;) {
    const m = /^([DCMS])-(.+)$/u.exec(rest);
    if (!m) break;
    mods.add(m[1] as KeyModifier);
    rest = m[2];
  }
  if (NAMES.has(rest)) return { modifiers: mods, name: rest };
  const char = ALIASES.get(rest.toLowerCase())?.char ?? rest;
  return { modifiers: mods, char };
}

/**
 * The character a key stands for as a character argument (`f` `t` `r` `m` `"`
 * `@` `q` …).
 */
export function keyChar(key: Key): string | undefined {
  if (key === "<Tab>") return "\t";
  if (key === "<CR>") return "\r";
  return isPlainChar(key) ? key : undefined;
}

/** The keys that begin a count: `0` is a key of its own until one is begun. */
export const COUNT_STARTS: readonly Key[] = [..."123456789"];

/** `begun`: a count is being typed already. */
export const isCountKey = (key: Key, begun: boolean): boolean =>
  COUNT_STARTS.includes(key) || (begun && key === "0");

export function isPlainChar(key: Key): boolean {
  return key.length > 0 && !(key.startsWith("<") && key.length > 1);
}

/**
 * Keys as notation, readable by `parseKeys` again: `<` is `<lt>`, and a
 * space `<Space>`, as Vim's `:map` lists it (a space alone in a message is
 * no key one can see).
 */
export function printKeys(keys: readonly Key[]): string {
  return keys.map((k) => (k === "<" || k === " " ? chord("", k) : k)).join("");
}

/*
 * What a `keydown` is (`docs/editor.md`, "Keys: what reaches Monaco"):
 * - `key`: give it to the engine, a printable one too;
 * - `compose`: it belongs to an IME composition or a dead key;
 * - `none`: a lone modifier, or a key with no character.
 */

/**
 * What a physical key types without Option (`shell/surfaces/baseKeys.ts`);
 * `undefined`: not known.
 */
export interface KeyLayout {
  base(code: string, shift: boolean): string | undefined;
}

export interface KeyInput {
  readonly key: string;
  readonly code: string;
  readonly keyCode?: number;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly metaKey: boolean;
  readonly shiftKey: boolean;
  readonly isComposing?: boolean;
}

export type KeyRead =
  | { readonly kind: "key"; readonly key: Key }
  | { readonly kind: "compose" }
  | { readonly kind: "none" };

/**
 * By `KeyboardEvent.key`. Read by the script of a frame too, which can call
 * nothing here.
 */
export const MODIFIER_KEYS: ReadonlySet<string> = new Set([
  "Shift",
  "Control",
  "Alt",
  "AltGraph",
  "Meta",
  "CapsLock",
  "Fn",
  "FnLock",
  "Hyper",
  "Super",
  "OS",
  "Symbol",
  "SymbolLock",
  "NumLock",
  "ScrollLock",
]);

const MODIFIER_CODE = /^(Shift|Control|Alt|Meta|OS)(Left|Right)$|^Lang[0-9]$/u;

/** Keys whose `code` is the `key` they have a name by, for a Meta chord whose `key` Option replaced. */
const NAMED_CODES: Readonly<Record<string, string>> = {
  Enter: "Enter",
  NumpadEnter: "Enter",
  Tab: "Tab",
  Backspace: "Backspace",
  Escape: "Escape",
};

/**
 * Keys that type nothing, so Option has no character of the layout's to
 * reach with them: Option with one is Meta whatever `optionIsMeta` says
 * (`<M-Left>`, MacVim's Option+arrow; `<D-M-Down>`, a cursor on the line below).
 */
const NAVIGATION = new Set([
  "ArrowLeft",
  "ArrowRight",
  "ArrowUp",
  "ArrowDown",
  "Home",
  "End",
  "PageUp",
  "PageDown",
]);

export const NAVIGATION_SAID = [
  ...new Set(
    [...NAVIGATION].map((one) => (one.startsWith("Arrow") ? "矢印" : one)),
  ),
].join("、");

const NONE: KeyRead = { kind: "none" };
const COMPOSE: KeyRead = { kind: "compose" };

function key(spelled: string): KeyRead {
  return { kind: "key", key: canonicalKey(spelled) };
}

/** The modifiers in any order: `canonicalKey` puts them in Vim's. */
function chord(mods: string, name: string): string {
  return `<${mods}${CHAR_NAMES[name] ?? name}>`;
}

export function withoutModifier(key: Key, modifier: KeyModifier): Key {
  const { modifiers, name, char = "" } = keyParts(key);
  const left = [...modifiers].filter((one) => one !== modifier);
  return left.length === 0 && name === undefined
    ? char
    : canonicalKey(chord(left.map((one) => `${one}-`).join(""), name ?? char));
}

/** No key: Shift, ⌘, an input source key. */
export function isModifierEvent(
  event: Pick<KeyInput, "key" | "code">,
): boolean {
  return MODIFIER_KEYS.has(event.key) || MODIFIER_CODE.test(event.code);
}

export function readKey(
  event: KeyInput,
  optionIsMeta: boolean,
  layout: KeyLayout,
): KeyRead {
  if (isModifierEvent(event)) return NONE;
  const meta = event.altKey && optionIsMeta;
  // A Meta chord is the physical key's, even when Chromium handed it to the
  // input method (a dead key's "Dead", `IME_KEY_CODE`'s "Process").
  if (
    !meta &&
    (isImeComposing(event) || event.key === "Process" || event.key === "Dead")
  ) {
    return COMPOSE;
  }
  const mods =
    (event.metaKey ? "D-" : "") +
    (event.ctrlKey ? "C-" : "") +
    (meta || (event.altKey && NAVIGATION.has(event.key)) ? "M-" : "");
  const named =
    KEY_NAMES[event.key] ??
    (meta ? KEY_NAMES[NAMED_CODES[event.code] ?? ""] : undefined);
  if (named !== undefined) {
    return key(chord(mods + (event.shiftKey ? "S-" : ""), named));
  }
  // A Command or Control chord is on the key `chordKey` says, on every layout.
  let ch =
    (event.metaKey || event.ctrlKey) && !event.altKey
      ? chordKey(event)
      : event.key;
  if (meta) {
    const base = layout.base(event.code, event.shiftKey);
    if (base !== undefined) {
      ch = base;
    } else {
      // A key whose Shift this layout has not shown: the key, and Shift.
      const unshifted = layout.base(event.code, false);
      if (unshifted !== undefined) return key(chord(mods + "S-", unshifted));
      // No layout names the key (a keypad's `+`): Option made nothing of it,
      // so its `key` is what it types.
    }
  }
  // One character from here on; a key with no character (`Unidentified`,
  // `AudioVolumeUp`) is none of the engine's.
  if (!typesCharacter(ch)) return NONE;
  if (mods === "") return key(ch === "<" ? chord("", ch) : ch);
  // A letter under a modifier, as the module says it: Chrome on a Mac
  // reports Cmd+Shift+Z as "z", with shiftKey.
  if (/^[a-z]$/iu.test(ch)) {
    const shift = event.shiftKey || ch !== ch.toLowerCase();
    return key(chord(mods + (shift ? "S-" : ""), ch.toLowerCase()));
  }
  return key(chord(mods, ch));
}
