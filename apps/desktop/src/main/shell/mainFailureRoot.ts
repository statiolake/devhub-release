/**
 * The main process's root failure boundary.
 *
 * Every page has one: `shell/failure.ts` puts `error` and `unhandledrejection`
 * on the window, so a promise nobody awaited still reaches somewhere that can
 * say what happened. This is main's: without it a rejected promise that
 * nothing caught is Node's `unhandledRejection` warning on stderr, which in a
 * packaged app is written to a file nobody opens, and the app goes on as
 * though the thing had been done.
 *
 * It is what keeps a `void somePromise()` in main from being a swallow: `void`
 * does not suppress a rejection, it only declines to wait for it. So those
 * need no `.catch(report)` of their own, the same sentence written at each,
 * and every one a place where somebody can write it slightly differently.
 *
 * # Only rejections
 *
 * `uncaughtException` is not handled here. A program whose assumptions have
 * failed should stop, not paint, so an exception nothing caught is shown in a
 * native box and ends the process (`diagnostics/mainErrors.ts`). A rejection
 * is different only because nothing stops for one today — reporting it adds
 * what a person can see without changing what the process does.
 *
 * # Except a cancellation
 *
 * A cancellation (`isCancellation`, `model/failure.ts`) is not a failure: it
 * was *asked for*, by the person, by DevHub, or by what was cancelled going
 * away, and the request that carried it is over because somebody ended it. A
 * notice about one means nothing, and a notice that means nothing is one
 * nobody reads. So it is dropped here, at the one boundary, rather than at
 * the several places that can produce one, and put on the log, because one
 * nobody expected is still worth being able to look up.
 */

import {
	failureText,
	NamedFailure,
	isCancellation,
} from "../../model/failure.js";
import { noteMainError } from "../diagnostics/mainErrors.js";
import type { Notices } from "./notices.js";

export interface FailureRoot {
	/** Where an unhandled failure goes: journalled, logged, and drawn once. */
	readonly raiseUnhandled: Notices["raiseUnhandled"];
}

/** `process.on` and `process.off`, of the one event heard here. */
type Hearing = (
	event: "unhandledRejection",
	listener: (reason: unknown) => void,
) => unknown;

/**
 * @returns a function that takes the listener off again, for a test.
 */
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
		// A refusal main drew when it happened and handed to the request marked
		// as drawn; nobody awaited the request. Drawing it here would be the
		// second notice for one failure.
		if (reason instanceof NamedFailure && reason.wire.reported === true) {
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
