/**
 * How often the loop passes. In a file that imports nothing, as what is
 * worked out from it (`PASS_GAP_MAX_MS`) is made when the file is loaded:
 * between files that import each other it could be read before it is there.
 */

/** How often task handling is looked at again when no projection arrives. */
export const SWEEP_INTERVAL_MS = 30_000;

/**
 * The longest between two passes while DevHub runs. A longer gap is the
 * machine asleep, and is no time a step stood (`StalledTasks.step`).
 */
export const PASS_GAP_MAX_MS = 3 * SWEEP_INTERVAL_MS;
