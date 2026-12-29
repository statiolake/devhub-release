/** A whole one of what `model/vimKeys.ts` declares, for the tests that make them. */

import type { KeyInput } from "./vimKeys.js";

/** A whole `KeyInput`: a test names what its case is about. */
export const aKeyInput = (over: Partial<KeyInput> = {}): KeyInput => ({
  key: "",
  code: "",
  ctrlKey: false,
  altKey: false,
  metaKey: false,
  shiftKey: false,
  ...over,
});
