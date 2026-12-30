/**
 * What a key press is, apart from which key: the page's rules for all of them.
 */

import { isOneCharacter } from "./graphemes.js";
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

/** Whether the key is pressed alone: a control's own key. */
export function isAlone(
  event: Pick<KeyInput, "metaKey" | "ctrlKey" | "altKey" | "shiftKey">,
): boolean {
  return !isChord(event) && !event.shiftKey;
}

/**
 * What a key does to the control that has the keys: Return and Space press it,
 * as a click does; `held` is one of them still down, whose press was made.
 */
export function pressesControl(
  event: Pick<KeyInput, "key" | "metaKey" | "ctrlKey" | "altKey"> & {
    readonly repeat: boolean;
  },
): "press" | "held" | undefined {
  if (isChord(event) || (event.key !== "Enter" && event.key !== " "))
    return undefined;
  return event.repeat ? "held" : "press";
}

export type Axis = "vertical" | "horizontal" | "both";

const ARROWS: Readonly<Record<string, readonly [Axis, 1 | -1]>> = {
  ArrowDown: ["vertical", 1],
  ArrowUp: ["vertical", -1],
  ArrowRight: ["horizontal", 1],
  ArrowLeft: ["horizontal", -1],
};

export function arrowBy(key: string, axis: Axis): 1 | -1 | undefined {
  const [along, by] = ARROWS[key] ?? [];
  return axis === "both" || axis === along ? by : undefined;
}

/** Whether `key` is one character, and not a key's name (`Enter`). */
export function typesCharacter(key: string): boolean {
  return isOneCharacter(key);
}

export function typesAscii(key: string): boolean {
  return /^[\x21-\x7e]$/u.test(key);
}

/** A capital, whatever the layout types on the key. */
export function letterOfCode(code: string): string | undefined {
  return /^Key([A-Z])$/u.exec(code)?.[1];
}

/** Command on a Mac, Control elsewhere, alone of the two. */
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

function onLetter(
  event: Pick<KeyInput, "key" | "code" | "altKey" | "shiftKey">,
  letter: string,
): boolean {
  return (
    !event.altKey && !event.shiftKey && chordKey(event).toLowerCase() === letter
  );
}

/** Whether `event` is the platform's own chord on `letter`: its Copy (`c`), its Find (`f`). */
export function platformChord(
  event: Pick<
    KeyInput,
    "key" | "code" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey"
  >,
  letter: string,
): boolean {
  return commandHeld(event) && onLetter(event, letter);
}

/** Whether `event` is Control+C, which stops what runs, as in a terminal: on every platform. */
export function interrupts(
  event: Pick<
    KeyInput,
    "key" | "code" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey"
  >,
): boolean {
  return event.ctrlKey && !event.metaKey && onLetter(event, "c");
}
