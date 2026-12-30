/**
 * What a loop over a machine may cost: the number that is right for a fork on
 * this Mac is a flood on a host across an ocean, so the loops read
 * `Runtime.cadence`, which a runtime over a network derives here.
 *
 * A reconcile loop keeps to its share of the wall clock
 * (`RECONCILE_DUTY_CYCLE`) up to the ceiling, which wins on a slower link. That
 * an Agent's status then lags by seconds is reported in `devhub --metrics`
 * rather than hidden by polling harder.
 *
 * This machine's numbers (`LOCAL_CADENCE`, `local.ts`) are stated and not
 * derived: a local exec has no round trip, and a multiple of zero held to the
 * floor would slow the loop for nothing.
 */
import { clamp } from "../../model/clamp.js";

/** A reconcile loop may spend one part in this many of the wall clock in flight. */
export const RECONCILE_DUTY_CYCLE = 8;
/**
 * A link fast enough to poll faster than this is one whose cost is not the
 * round trip.
 */
export const REMOTE_RECONCILE_FLOOR_MS = 500;
/**
 * A status staler than this, a person would rather DevHub kept asking than gave
 * up.
 */
export const REMOTE_RECONCILE_CEILING_MS = 3_000;

/**
 * A median that has not been measured yet is zero, which lands on the floor:
 * the first round is how it gets its first sample.
 */
export function remoteReconcileIntervalMs(medianRoundTripMs: number): number {
	if (!Number.isFinite(medianRoundTripMs) || medianRoundTripMs < 0) {
		// The measurement went wrong: the cheapest cadence, since what this link
		// costs is not known.
		return REMOTE_RECONCILE_CEILING_MS;
	}
	return clamp(
		Math.round(RECONCILE_DUTY_CYCLE * medianRoundTripMs),
		REMOTE_RECONCILE_FLOOR_MS,
		REMOTE_RECONCILE_CEILING_MS,
	);
}

/**
 * A focus asks only when the machine's last full round is older than this: a
 * person alt-tabs back a dozen times while they work. Ten seconds is the
 * longest a person who has just come back would call a row current, and the
 * shortest that stops a rapid tab-dance from turning into traffic.
 */
export const REPOSITORY_FOCUS_REFRESH_MIN_INTERVAL_MS = 10_000;

/**
 * Longer over a network: a focus round costs one exec per open Workspace over
 * ssh, the person who alt-tabs does not wait on it, and the poll runs
 * underneath. A choice and not a derivation: nothing is measured here that
 * would give it.
 */
export const REMOTE_REPOSITORY_FOCUS_REFRESH_MIN_INTERVAL_MS = 30_000;

/**
 * How long a lookup started from the picker may run before it is refused: the
 * whole question, a source walk and then one `git` per named-alike directory,
 * whose own bounds say nothing about the sum. Longer than a cold `git` on a
 * large checkout, and shorter than a person's patience in front of a spinner.
 */
export const REPOSITORY_LOOKUP_DEADLINE_MS = 20_000;
