/**
 * What a rest, a hold and a small move of the hand mean, and how long a
 * word stays to be read (`docs/design-language.md`, "Time that is not
 * motion"). A delay that waits for the person is one of these four; a
 * surface names its own after what it waits for and takes its length from
 * here, so the same patience is asked for everywhere.
 */

/**
 * Settled: the pointer or the text has come to rest. Longer than a pointer
 * takes to cross a row or a gap on its way elsewhere, so what was only
 * passed through asks for nothing; shorter than a wait that is noticed.
 */
export const SETTLED_MS = 150;

/** The fast motion of the design language: `--motion-fast`. */
export const FAST_MOTION_MS = 120;

/** The slowest motion of the design language: `--motion-slower`. */
export const SLOWEST_MOTION_MS = 320;

/**
 * Meant: staying is a choice. As long as the slowest motion, so that nothing
 * answers a stay while something could still be moving under the pointer.
 */
export const MEANT_MS = SLOWEST_MOTION_MS;

/**
 * Held: longer than the gap between two keys of somebody typing and than a
 * tap, so a press that lasts this long is a hold and a silence this long is
 * a pause.
 */
export const HELD_MS = 500;

/**
 * Said: how long a word that confirms stays up (a copy done, a level
 * changed): time to read one or two words, and gone before it is in the
 * way.
 */
export const SAID_MS = 1500;

/**
 * Read: how long a sentence that passes by itself stays up (why a link did not
 * open, where on the desktop something is): time to look there and read it.
 */
export const READ_MS = 6000;

/**
 * How far the pointer moves with the button down before a press is a drag,
 * in CSS pixels: more than the drift of a click on a trackpad, tap-to-click
 * included, and less than any move meant as one.
 */
const DRAG_THRESHOLD = 4;

/** Whether a press whose pointer has gone this far from where it began is a drag. */
export function isDrag(across: number, down: number): boolean {
  return Math.hypot(across, down) >= DRAG_THRESHOLD;
}
