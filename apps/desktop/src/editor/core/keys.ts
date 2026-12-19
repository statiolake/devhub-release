/**
 * Vim key notation: the engine's `Key` strings, parsed, printed and
 * compared. It is DevHub's one way to write a key, so it lives in
 * `model/vimKeys.ts`, which main's key layer and the key-binding table
 * (`model/keybindings.ts`) read too; the engine reaches it here.
 */

export {
  ACT_KEYS,
  CHAR_KEY,
  CHAR_NAMES,
  COMMIT_KEY,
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
