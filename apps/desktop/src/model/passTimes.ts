/**
 * How often the loop passes. In a file that imports nothing, as what is
 * worked out from it (`PASS_GAP_MAX_MS`) is made when the file is loaded:
 * between files that import each other it could be read before it is there.
 */

/** While no projection arrives. */
export const SWEEP_INTERVAL_MS = 30_000;

/**
 * While DevHub runs. A longer gap is the machine asleep, or DevHub not running
 * (`passedOn`).
 */
export const PASS_GAP_MAX_MS = 3 * SWEEP_INTERVAL_MS;

/** What a pass may do again then, and no sooner. */
export function sweptSince(at: number, now: number): boolean {
  return now - at >= SWEEP_INTERVAL_MS;
}

/**
 * A longer gap is no time in which a step stood, or in which nobody tried what
 * was due.
 */
export function passedOn(from: number, now: number): boolean {
  return now - from <= PASS_GAP_MAX_MS;
}
