/**
 * What Electron calls a key, in an input event (`sendInputEvent`) as in a
 * menu's accelerator.
 */

/** The keys it calls otherwise than `KeyboardEvent.key` does. */
const OWN_NAMES: Readonly<Record<string, string>> = {
  ArrowUp: "Up",
  ArrowDown: "Down",
  ArrowLeft: "Left",
  ArrowRight: "Right",
  " ": "Space",
  // It joins the parts of an accelerator.
  "+": "Plus",
};

/** Electron's name for the key a `KeyboardEvent.key` names. */
export function electronKeyName(key: string): string {
  return OWN_NAMES[key] ?? key;
}
