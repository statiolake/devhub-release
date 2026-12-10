/**
 * A `keydown` as the Editor's engine takes it (`docs/editor.md` "Keys: what
 * reaches Monaco"): one `Key` in the canonical Vim notation of
 * `core/keys.ts`, the key names shared with the Neovim page.
 *
 * Pure: it is handed what a `keydown` says, whether Option is Meta for this
 * key (`[terminal] mac_option_is_meta`, as for DevHub's terminals and the
 * Neovim page) and what each physical key types without Option
 * (`surfaces/baseKeys.ts`), and answers:
 *
 * - `{ kind: "key", key }`: give `key` to the engine;
 * - `{ kind: "compose" }`: the key belongs to an IME composition or a dead
 *   key (`isComposing`, `Process`, `Dead`, keyCode 229). The capture
 *   listener lets it through to Monaco's textarea, which is writable only in
 *   insert and replace mode;
 * - `{ kind: "none" }`: a lone modifier. The listener swallows it like every
 *   other key, and the engine never hears of it.
 *
 * Unlike the Neovim page, a printable key is a key here (`j`, `A`, `" "`):
 * nothing arrives as text through the textarea outside a composition, and in
 * insert mode the engine types it through Monaco's own `type` command.
 */

import { BaseKeys } from "../../shell/surfaces/baseKeys";
import { CHAR_NAMES, KEY_NAMES, canonicalKey } from "../core/keys";
import type { Key } from "../core/types";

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

const MODIFIER_KEYS = new Set([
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
  "NumLock",
  "ScrollLock",
]);

const MODIFIER_CODE = /^(Shift|Control|Alt|Meta|OS)(Left|Right)$|^Lang[0-9]$/u;

/** Named keys by `code`, for a Meta chord whose `key` Option replaced. */
const NAMED_CODES: Readonly<Record<string, string>> = {
  Enter: "CR",
  NumpadEnter: "CR",
  Tab: "Tab",
  Backspace: "BS",
  Escape: "Esc",
};

/** No layout learned: what `code` says, the US layout. */
const US_ONLY = new BaseKeys();

/**
 * Keys that type nothing, so Option has no character of the layout's to
 * reach with them: Option with one is Meta whatever `optionIsMeta` says
 * (`<M-Left>`, MacVim's Option+arrow; `<D-M-Down>`, decision 7's).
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

const NONE: KeyRead = { kind: "none" };
const COMPOSE: KeyRead = { kind: "compose" };

function key(spelled: string): KeyRead {
  return { kind: "key", key: canonicalKey(spelled) };
}

/** `<…>` with these modifiers (any order: `canonicalKey` puts them in Vim's). */
function chord(mods: string, name: string): string {
  return `<${mods}${CHAR_NAMES[name] ?? name}>`;
}

export function readKey(
  event: KeyInput,
  optionIsMeta: boolean,
  layout: BaseKeys = US_ONLY,
): KeyRead {
  if (MODIFIER_KEYS.has(event.key) || MODIFIER_CODE.test(event.code)) {
    return NONE;
  }
  const meta = event.altKey && optionIsMeta;
  // A Meta chord is the physical key's, even when Chromium handed it to the
  // input method (a dead key's "Dead", keyCode 229's "Process").
  if (
    !meta &&
    (event.isComposing === true ||
      event.key === "Process" ||
      event.key === "Dead" ||
      event.keyCode === 229)
  ) {
    return COMPOSE;
  }
  const mods =
    (event.metaKey ? "D-" : "") +
    (event.ctrlKey ? "C-" : "") +
    (meta || (event.altKey && NAVIGATION.has(event.key)) ? "M-" : "");
  const named =
    KEY_NAMES[event.key] ?? (meta ? NAMED_CODES[event.code] : undefined);
  if (named !== undefined) {
    return key(chord(mods + (event.shiftKey ? "S-" : ""), named));
  }
  let ch = event.key;
  if (meta) {
    const base = layout.base(event.code, event.shiftKey);
    if (base !== undefined) {
      ch = base;
    } else {
      // A key whose Shift this layout has not shown: the key, and Shift.
      const unshifted = layout.base(event.code, false);
      if (unshifted === undefined) return NONE;
      return key(chord(mods + "S-", unshifted));
    }
  }
  // One character from here on; a key with no character (`Unidentified`,
  // `AudioVolumeUp`) is none of the engine's.
  if ([...new Intl.Segmenter().segment(ch)].length !== 1) return NONE;
  if (mods === "") return key(ch === "<" ? "<lt>" : ch);
  // Under a modifier a letter is lower case and Shift is said (`<D-S-z>`:
  // Chrome on a Mac reports Cmd+Shift+Z as "z", with shiftKey).
  if (/^[a-z]$/iu.test(ch)) {
    const shift = event.shiftKey || ch !== ch.toLowerCase();
    return key(chord(mods + (shift ? "S-" : ""), ch.toLowerCase()));
  }
  return key(chord(mods, ch));
}
