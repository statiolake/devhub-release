/** A whole one of what `model/keybindings.ts` declares, for the tests that make them. */

import type { EditorBinding } from "./keybindings.js";
import type { Binding } from "./keybindings.js";
import type { KeybindingSpec } from "./keybindings.js";

/** A whole `KeybindingSpec`: a test names what its case is about. */
export const aKeybindingSpec = (
  over: Partial<KeybindingSpec> = {},
): KeybindingSpec => ({
  keys: "<D-q><D-y>",
  in: ["global"],
  command: "focus_sidebar",
  args: [],
  ...over,
});

/** A whole `Binding`: a test names what its case is about. */
export const aBinding = (over: Partial<Binding> = {}): Binding => ({
  keys: ["<C-k>"],
  place: "global",
  command: "pane",
  args: [],
  source: ["keybindings", 0],
  ...over,
});

/** A whole `EditorBinding`: a test names what its case is about. */
export const anEditorBinding = (
  over: Partial<EditorBinding> = {},
): EditorBinding => ({
  keys: ["g", "s"],
  place: "normal",
  command: "motion:searchForward",
  args: [],
  source: ["keybindings", 0],
  ...over,
});
