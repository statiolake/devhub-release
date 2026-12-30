/**
 * Why something failed, as a part of a sentence the person reads that is kept
 * rather than thrown. What is thrown is worded by the boundary it crosses
 * (`model/failure.ts`).
 */

import { drawnFailure, errorWire, reasonOf } from "../model/failure.js";
import { withoutLinks } from "../model/withoutLinks.js";

/**
 * What follows "…できませんでした: " (`reasonOf`). A sentence that is kept has
 * no 「詳細をコピー」, so the program's words are on the log, with `what` was
 * being done.
 */
export function failureReason(failure: unknown, what: string): string {
	const { message, shown } = reasonOf(failure);
	if (drawnFailure(errorWire(failure)).technical !== undefined)
		console.warn(`[devhub] ${what}: ${withoutLinks(message)}`);
	return shown;
}

/** `what`: what was being read. */
export const unreadReason = (failure: unknown, what: string): string =>
	failureReason(failure, `${what} was not read`);
