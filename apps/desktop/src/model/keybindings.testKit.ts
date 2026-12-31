import type { EditorBinding } from "./keybindings.js";
import type { Binding } from "./keybindings.js";
import type { KeybindingSpec } from "./keybindings.js";

export const aKeybindingSpec = (
  over: Partial<KeybindingSpec> = {},
): KeybindingSpec => ({
  keys: "<D-q><D-y>",
  in: ["global"],
  command: "focus_sidebar",
  args: [],
  ...over,
});

export const aBinding = (over: Partial<Binding> = {}): Binding => ({
  keys: ["<C-k>"],
  place: "global",
  command: "pane",
  args: [],
  source: { kind: "person", row: 0 },
  ...over,
});

export const anEditorBinding = (
  over: Partial<EditorBinding> = {},
): EditorBinding => ({
  keys: ["g", "s"],
  place: "normal",
  command: "motion:searchForward",
  args: [],
  source: { kind: "person", row: 0 },
  ...over,
});
