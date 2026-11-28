/**
 * Vim key notation (`docs/editor.md` "Keys and the pending-key parser"):
 * the `Key` strings the engine takes, parsed, printed and compared.
 *
 * **The canonical form.** Every `Key` the engine sees, and every key a
 * registry entry names, is in this form (`define*` throws on any other, so
 * two spellings never name one key twice):
 *
 * - A plain character is itself, one grapheme: `j`, `A`, `" "` (not
 *   `<Space>`), `"<"` (not `<lt>`), `"|"` (not `<Bar>`), `"\\"` (not
 *   `<Bslash>`), `あ`.
 * - A named key, or a key with a modifier, is `<…>`: the modifiers in the
 *   order `D-` (Cmd), `C-` (Ctrl), `M-` (Option as Meta; `A-` is read as
 *   `M-`), `S-` (Shift), then the key: `<Esc>`, `<CR>`, `<C-w>`, `<D-s>`,
 *   `<D-S-z>`, `<D-M-Down>`, `<S-Tab>`, `<C-Space>`, `<C-lt>`.
 * - A letter under a modifier is lower case. Shift is said with `S-`, so
 *   `<D-Z>` is read as `<D-S-z>`; under `C-` alone case means nothing, as in
 *   Vim (`<C-A>` is `<C-a>`; `<C-S-a>` says the Shift).
 * - Shift on a character that is not a letter is in the character already:
 *   `<S-!>` is `!`, `<S-a>` is `A`.
 * - Named keys are Vim's names; `parseKeys` reads the usual aliases
 *   (`<Return>`, `<Enter>`, `<Escape>`, `<BackSpace>`, `<Delete>`,
 *   `<Space>`, `<lt>`, `<Bar>`, `<Bslash>`) and case (`<esc>`, `<c-w>`).
 *
 * The names of `KeyboardEvent.key` values are `KEY_NAMES`, shared with the
 * Neovim page's `shell/neovim/keys.ts`, which spells its own output for
 * `nvim_input` (where Neovim reads `<D-Z>`), so both pages name a key alike.
 * The adapter's event-to-`Key` (`monaco/keys.ts`, F7) builds on this module.
 */

import type { Key } from "./types";
import { graphemes } from "./text";

/** `KeyboardEvent.key` values that have a name in Vim's notation. */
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

/** Characters that are spelled by name inside `<…>` (with a modifier). */
export const CHAR_NAMES: Readonly<Record<string, string>> = {
  "<": "lt",
  "\\": "Bslash",
  "|": "Bar",
  " ": "Space",
};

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

const NAMES = new Set([...Object.values(KEY_NAMES), "Char", "Commit"]);

/** Names `parseKeys` reads, lower-cased, and what they are. */
type Alias = { readonly name?: string; readonly char?: string };
const ALIASES: ReadonlyMap<string, Alias> = new Map<string, Alias>([
  ...[...NAMES].map((n): [string, Alias] => [n.toLowerCase(), { name: n }]),
  ["return", { name: "CR" }],
  ["enter", { name: "CR" }],
  ["escape", { name: "Esc" }],
  ["backspace", { name: "BS" }],
  ["delete", { name: "Del" }],
  ["space", { char: " " }],
  ["lt", { char: "<" }],
  ["bar", { char: "|" }],
  ["bslash", { char: "\\" }],
]);

const MODIFIER_ORDER = ["D", "C", "M", "S"] as const;
type Modifier = (typeof MODIFIER_ORDER)[number];

/** A key taken apart: its modifiers and either a name or a character. */
export interface KeyParts {
  readonly modifiers: ReadonlySet<Modifier>;
  readonly name?: string;
  readonly char?: string;
}

function spell(mods: ReadonlySet<Modifier>, key: string): Key {
  const prefix = MODIFIER_ORDER.filter((m) => mods.has(m))
    .map((m) => `${m}-`)
    .join("");
  return `<${prefix}${key}>`;
}

function build(mods: Set<Modifier>, name?: string, char?: string): Key {
  if (name !== undefined) return spell(mods, name);
  if (char === undefined) throw new Error("keys: a key with no name");
  let c = char;
  if (/^[A-Za-z]$/u.test(c)) {
    const upper = c !== c.toLowerCase();
    if (mods.has("D") || mods.has("M")) {
      if (upper) mods.add("S");
      c = c.toLowerCase();
    } else if (mods.has("C")) {
      c = c.toLowerCase(); // <C-A> is <C-a>; <C-S-a> keeps its S-
    } else if (mods.has("S") || upper) {
      mods.delete("S");
      c = c.toUpperCase(); // <S-a> is A
    }
  } else if (c !== " ") {
    mods.delete("S"); // Shift is in the character already
  }
  if (mods.size === 0) return c;
  return spell(mods, CHAR_NAMES[c] ?? c);
}

/**
 * Read one `<…>` spelling (without the brackets), or `undefined` when it
 * is not a key's: `parseKeys` then reads the `<` as a character, as Vim does.
 */
function readBracketed(inner: string): Key | undefined {
  const mods = new Set<Modifier>();
  let rest = inner;
  for (;;) {
    const m = /^([DdCcMmAaSs])-(.+)$/u.exec(rest);
    if (!m) break;
    const letter = m[1].toUpperCase();
    mods.add(letter === "A" ? "M" : (letter as Modifier));
    rest = m[2];
  }
  const alias = ALIASES.get(rest.toLowerCase());
  if (alias?.name !== undefined) return build(mods, alias.name);
  if (alias?.char !== undefined) return build(mods, undefined, alias.char);
  if (mods.size > 0 && graphemes(rest).length === 1) {
    return build(mods, undefined, rest);
  }
  return undefined;
}

/**
 * Split Vim notation into keys, each in the canonical form: `"d2w<Esc>"` is
 * `d 2 w <Esc>`, `"<lt>"` is `<`. A `<` that does not start a key's spelling
 * is the character `<` (Vim's reading), but a spelling that looks like a
 * named key and is none (`<Ecs>`, `<C-Foo>`) throws: it is a typo, not text.
 */
export function parseKeys(text: string): Key[] {
  const out: Key[] = [];
  const chars = graphemes(text).map((g) => g.text);
  for (let i = 0; i < chars.length; i++) {
    if (chars[i] === "<") {
      const close = chars.indexOf(">", i + 2);
      if (close > i) {
        const inner = chars.slice(i + 1, close).join("");
        const key = readBracketed(inner);
        if (key !== undefined) {
          out.push(key);
          i = close;
          continue;
        }
        if (/^(?:[A-Za-z]-)*[A-Za-z][A-Za-z0-9]+$/u.test(inner)) {
          throw new Error(
            `keys: <${inner}> is not a key in ${JSON.stringify(text)}`,
          );
        }
      }
    }
    out.push(chars[i]);
  }
  return out;
}

/** `key` in the canonical form; throws when it is not one key. */
export function canonicalKey(key: Key): Key {
  const keys = parseKeys(key);
  if (keys.length !== 1) {
    throw new Error(`keys: ${JSON.stringify(key)} is not one key`);
  }
  return keys[0];
}

/** Whether `key` is one key, spelled canonically. */
export function isCanonicalKey(key: Key): boolean {
  try {
    return canonicalKey(key) === key;
  } catch {
    return false;
  }
}

/** A canonical key taken apart. */
export function keyParts(key: Key): KeyParts {
  if (!key.startsWith("<") || key.length === 1) {
    return { modifiers: new Set(), char: key };
  }
  const inner = key.slice(1, -1);
  const mods = new Set<Modifier>();
  let rest = inner;
  for (;;) {
    const m = /^([DCMS])-(.+)$/u.exec(rest);
    if (!m) break;
    mods.add(m[1] as Modifier);
    rest = m[2];
  }
  if (NAMES.has(rest)) return { modifiers: mods, name: rest };
  const char = ALIASES.get(rest.toLowerCase())?.char ?? rest;
  return { modifiers: mods, char };
}

/**
 * The character a key stands for as a character argument (`f` `t` `r` `m`
 * `"` `@` `q` …): a plain character is itself, `<Tab>` is a tab and `<CR>`
 * a carriage return (`r<CR>`); any other key is none.
 */
export function keyChar(key: Key): string | undefined {
  if (key === "<Tab>") return "\t";
  if (key === "<CR>") return "\r";
  return isPlainChar(key) ? key : undefined;
}

/** Whether `key` types a character by itself: one grapheme, no modifier. */
export function isPlainChar(key: Key): boolean {
  return key.length > 0 && !(key.startsWith("<") && key.length > 1);
}

/** Keys as notation, readable by `parseKeys` again (`<` is `<lt>`). */
export function printKeys(keys: readonly Key[]): string {
  return keys.map((k) => (k === "<" ? "<lt>" : k)).join("");
}
