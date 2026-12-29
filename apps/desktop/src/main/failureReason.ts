/**
 * Why something failed, as a part of a sentence the person reads that is kept
 * rather than thrown: a row that could not be read, a page's problem, a
 * message that waits. What is thrown needs none of this: it crosses a boundary
 * as itself, and the boundary words it (`model/failure.ts`). What is kept for
 * an Agent to read too is kept as both (`reasonOf`).
 */

import { drawnFailure, errorWire, reasonOf } from "../model/failure.js";
import { withoutLinks } from "../model/withoutLinks.js";

/**
 * What the person reads of `failure` after "…できませんでした: ": its own
 * sentence where it has one, what a file system said in plain words, else that
 * it was DevHub's (`reasonOf`). A sentence that is kept has no
 * 「詳細をコピー」, so the program's words are on the log, with `what` was
 * being done.
 */
export function failureReason(failure: unknown, what: string): string {
	const { message, shown } = reasonOf(failure);
	if (drawnFailure(errorWire(failure)).technical !== undefined)
		console.warn(`[devhub] ${what}: ${withoutLinks(message)}`);
	return shown;
}

/** `failureReason` of reading `what`, which failed. */
export const unreadReason = (failure: unknown, what: string): string =>
	failureReason(failure, `${what} was not read`);
