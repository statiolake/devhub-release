/**
 * The main process's root failure boundary: a rejection nothing awaited is told
 * to the person, where Node would only warn on a stderr that a packaged app
 * writes to a file nobody opens. So a `void somePromise()` in main swallows
 * nothing and needs no `.catch(report)` of its own.
 *
 * Only rejections: an exception nothing caught ends the process
 * (`diagnostics/mainErrors.ts`).
 *
 * A cancellation is dropped here, at the one boundary, and logged, since one
 * nobody expected is worth looking up.
 */

import {
	failureText,
	alreadyReported,
	isCancellation,
} from "../../model/failure.js";
import { noteMainError } from "../diagnostics/mainErrors.js";
import type { Notices } from "./notices.js";

export interface FailureRoot {
	readonly raiseUnhandled: Notices["raiseUnhandled"];
}

type Hearing = (
	event: "unhandledRejection",
	listener: (reason: unknown) => void,
) => unknown;

/** @returns what takes the listener off again. */
export function installMainFailureRoot(
	root: FailureRoot,
	on: Hearing = (event, listener) => process.on(event, listener),
	off: Hearing = (event, listener) => process.off(event, listener),
): () => void {
	const listener = (reason: unknown) => {
		if (isCancellation(reason)) {
			console.log(`[devhub] cancelled: ${failureText(reason)}`);
			return;
		}
		// Main drew it already, and nobody awaited the request it was handed to.
		if (alreadyReported(reason)) {
			return;
		}
		noteMainError("unhandled-rejection", reason);
		root.raiseUnhandled(reason);
	};
	on("unhandledRejection", listener);
	return () => {
		off("unhandledRejection", listener);
	};
}
