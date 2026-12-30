/**
 * What is done with a failure that is DevHub's own bug.
 *
 * A fact about the world (a host that will not answer, a folder that is not
 * there) is news for the person. A broken assumption inside DevHub is not:
 * nobody can act on "an operation the coordinator never started was completed",
 * and the paths that violate an invariant are loops (a reconcile round, a
 * projection tick), so a notice would go up again at the loop's cadence, which
 * a person sees as flickering.
 *
 * So a broken assumption crashes. The stack at the moment it broke is the whole
 * diagnosis, and a process that carried on would produce its symptoms somewhere
 * else entirely, which costs far more than the restart does.
 */

import { failureStack, asError } from "../../model/failure.js";
import { InvariantViolation } from "../../model/invariant.js";

export function isInvariantViolation(error: unknown): boolean {
	return error instanceof InvariantViolation;
}

/**
 * End the process, with this as the reason. Thrown from a timer because every
 * caller is inside a `catch` whose whole job is to keep going, which would
 * swallow it. A timer's throw is an `uncaughtException`.
 */
export function crash(error: unknown): void {
	console.error("[devhub] invariant violated — stopping", failureStack(error));
	setTimeout(() => {
		throw asError(error);
	}, 0);
}
