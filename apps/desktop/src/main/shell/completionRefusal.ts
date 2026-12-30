/**
 * What becomes of a completion the coordinator refused: one decision for every
 * provider event main feeds back, so that no failure has two ways onto the
 * screen.
 */

import type { AppError } from "../../model/appError.js";
import { StaleCompletion, type ProviderEvent } from "../../model/intents.js";
import { errorWire, NamedFailure } from "../../model/failure.js";
import { isInvariantViolation } from "./invariant.js";

export type CompletionRefusal =
	| { readonly kind: "crash" }
	| {
			readonly kind: "answer";
			/** Drawn as an app notice, when nothing has drawn it yet. */
			readonly publish?: AppError;
			readonly rejection: unknown;
	  };

/**
 * - A broken invariant — a completion for an operation that was never started,
 *   a token invented or completed twice — is a bug in main and stops the
 *   process.
 * - A *stale* one is not drawn (`StaleCompletion`).
 * - `operation_failed` is only ever sent by `failOperation`, which has already
 *   drawn the failure at its subject: the Agent's pane, the machine's
 *   condition, or the app notice.
 * - A refusal the coordinator itself says is drawn (`reported`) is drawn there
 *   and nowhere else: a launch that failed on its Agent, an opening on its
 *   Workspace.
 * - A worktree that was not to be had is said by whoever asked for it
 *   (`askerSays`).
 * - Anything else has not been drawn yet, and the app notice is where it is.
 *
 * Whatever main has drawn reaches the request marked `reported`, so the page
 * that asked does not raise it a second time (the document Model's `dispatch`)
 * and `devhub` prints exactly what the person saw.
 */
export function completionRefusal(
	event: ProviderEvent,
	error: unknown,
): CompletionRefusal {
	const refusal = refusedCompletion(error, event.kind === "operation_failed");
	return refusal.kind === "answer" &&
		refusal.publish !== undefined &&
		event.kind === "workspace_path_unresolved" &&
		event.askerSays === true
		? { kind: "answer", rejection: error }
		: refusal;
}

/**
 * The same decision for a refusal of any request to the coordinator, an intent
 * refused on the spot too, given whether it was already drawn at its subject.
 */
export function refusedCompletion(
	error: unknown,
	drawnAtSubject: boolean,
): CompletionRefusal {
	if (isInvariantViolation(error)) return { kind: "crash" };
	if (error instanceof StaleCompletion) {
		return { kind: "answer", rejection: error };
	}
	const drawn = errorWire(error);
	const rejection = new NamedFailure({ ...drawn, reported: true });
	return drawnAtSubject || drawn.reported === true
		? { kind: "answer", rejection }
		: { kind: "answer", publish: drawn, rejection };
}
