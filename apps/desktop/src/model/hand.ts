/**
 * What a rest, a hold and a small move of the hand mean, and how long a word
 * stays to be read (`docs/design-language.md`, "Time that is not motion"). A
 * surface names its own delay after what it waits for and takes its length from
 * here.
 */

/** Settled: the pointer or the text has come to rest. */
export const SETTLED_MS = 150;

/** The fast motion of the design language: `--motion-fast`. */
export const FAST_MOTION_MS = 120;

/** The slowest motion of the design language: `--motion-slower`. */
export const SLOWEST_MOTION_MS = 320;

/**
 * Meant: staying is a choice. As long as the slowest motion, so nothing answers
 * a stay while something could still be moving under the pointer.
 */
export const MEANT_MS = SLOWEST_MOTION_MS;

/** Held: a press this long is a hold, a silence this long a pause. */
export const HELD_MS = 500;

/** Said: a word that confirms stays up (a copy done, a level changed). */
export const SAID_MS = 1500;

/** Read: a sentence that passes by itself stays up (why a link did not open). */
export const READ_MS = 6000;

/**
 * How far the pointer moves with the button down before a press is a drag,
 * in CSS pixels: more than the drift of a click on a trackpad, tap-to-click
 * included, and less than any move meant as one.
 */
const DRAG_THRESHOLD = 4;

export function isDrag(across: number, down: number): boolean {
  return Math.hypot(across, down) >= DRAG_THRESHOLD;
}
