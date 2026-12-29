/**
 * What a key press is, apart from which key: the page's rules for all of them.
 */

import { hostPlatform } from "./keyNotation.js";
import type { KeyInput } from "./vimKeys.js";

/**
 * Whether Command, Control or Option is held with it: a command's chord,
 * never a control's own key nor text. Shift is not one of them: it types.
 */
export function isChord(
  event: Pick<KeyInput, "metaKey" | "ctrlKey" | "altKey">,
): boolean {
  return event.metaKey || event.ctrlKey || event.altKey;
}

/** Whether the key is pressed alone, no other held with it: a control's own key. */
export function isAlone(
  event: Pick<KeyInput, "metaKey" | "ctrlKey" | "altKey" | "shiftKey">,
): boolean {
  return !isChord(event) && !event.shiftKey;
}

/** Whether `key` presses the control that has the keys, as a click does. */
export function pressesControl(key: string): boolean {
  return key === "Enter" || key === " ";
}

/** Whether a key's name is a function key's: `F1` … `F24`. */
export function isFunctionKey(name: string): boolean {
  return /^F\d{1,2}$/u.test(name);
}

/** Whether what a key press types is one character of ASCII that shows. */
export function typesAscii(key: string): boolean {
  return /^[\x21-\x7e]$/u.test(key);
}

/** The letter printed on the key of a press's `code`, a capital, whatever the layout types there. */
export function letterOfCode(code: string): string | undefined {
  return /^Key([A-Z])$/u.exec(code)?.[1];
}

/** Whether the platform's own command key is held, alone of the two: Command on a Mac, Control elsewhere. */
export function commandHeld(
  event: Pick<KeyInput, "metaKey" | "ctrlKey">,
): boolean {
  return hostPlatform() === "mac"
    ? event.metaKey && !event.ctrlKey
    : event.ctrlKey && !event.metaKey;
}

/**
 * The key a Command or Control chord on `event`'s key is: what it types, or
 * the letter printed there where that is no ASCII (a Cyrillic layout, an
 * input method's), as the platform's own chords are.
 */
export function chordKey(event: Pick<KeyInput, "key" | "code">): string {
  return typesAscii(event.key)
    ? event.key
    : (letterOfCode(event.code)?.toLowerCase() ?? event.key);
}

/** Whether `event` is the platform's own chord on `letter`: its Copy (`c`), its Find (`f`). */
export function platformChord(
  event: Pick<
    KeyInput,
    "key" | "code" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey"
  >,
  letter: string,
): boolean {
  return (
    commandHeld(event) &&
    !event.altKey &&
    !event.shiftKey &&
    chordKey(event).toLowerCase() === letter
  );
}
