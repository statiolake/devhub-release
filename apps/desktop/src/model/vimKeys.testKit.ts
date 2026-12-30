import type { KeyInput } from "./vimKeys.js";

export const aKeyInput = (over: Partial<KeyInput> = {}): KeyInput => ({
  key: "",
  code: "",
  ctrlKey: false,
  altKey: false,
  metaKey: false,
  shiftKey: false,
  ...over,
});
