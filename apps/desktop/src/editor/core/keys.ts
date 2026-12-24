/**
 * Vim key notation: the engine's `Key` strings, parsed, printed and
 * compared. It is DevHub's one way to write a key, so it lives in
 * `model/vimKeys.ts`, which main's key layer and the key-binding table
 * (`model/keybindings.ts`) read too; the engine reaches it here.
 */

import { parseKeys, type Key } from "../../model/vimKeys";
import { graphemes } from "./text";

export {
  ACT_KEYS,
  CHAR_KEY,
  CHAR_NAMES,
  COMMIT_KEY,
  ESCAPE_KEYS,
  KEY_NAMES,
  canonicalKey,
  isCanonicalKey,
  isPlainChar,
  keyChar,
  keyParts,
  parseKeys,
  printKeys,
  type KeyParts,
} from "../../model/vimKeys";

/** The keys that type `text`. */
export function typedText(text: string): Key[] {
  return graphemes(text).map((g) => g.text);
}

/** The keys that run `line` at the command line, whatever it starts with there (`lineStart`). */
export function typedLine(line: string): Key[] {
  return [":", "<C-u>", ...typedText(line), "<CR>"];
}

/** The keys a text stands for (a register run, `:normal`'s argument): Vim notation, and raw control characters as the keys they are. */
export function keysOfText(text: string): Key[] {
  return parseKeys(
    text
      .replaceAll("\x1b", "<Esc>")
      .replaceAll("\r", "<CR>")
      .replaceAll("\n", "<CR>")
      .replaceAll("\t", "<Tab>"),
  );
}

/** Keys as a register keeps them: the text `keysOfText` reads them back from. */
export function textOfKeys(keys: readonly Key[]): string {
  return keys.map((k) => (k === "<" ? "<lt>" : k)).join("");
}
