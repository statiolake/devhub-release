/**
 * What Electron calls a key, in an input event (`sendInputEvent`) as in a
 * menu's accelerator.
 */

const OWN_NAMES: Readonly<Record<string, string>> = {
  ArrowUp: "Up",
  ArrowDown: "Down",
  ArrowLeft: "Left",
  ArrowRight: "Right",
  " ": "Space",
  // It joins the parts of an accelerator.
  "+": "Plus",
};

export function electronKeyName(key: string): string {
  return OWN_NAMES[key] ?? key;
}

/** By `KeyboardEvent.key`, as Electron's input events name one that is held. */
export const ELECTRON_MODIFIERS = {
  Alt: "alt",
  Control: "control",
  Meta: "meta",
  Shift: "shift",
} as const;
