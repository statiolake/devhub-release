/**
 * What becomes of a completion the coordinator refused.
 *
 * One decision, made in one place for every provider event main feeds back, so
 * that no failure has two ways onto the screen.
 */

import type { AppErrorWire } from "../../ipc/failure.js";
import { StaleCompletion, type ProviderEvent } from "../../model/intents.js";
import { errorWire, NamedFailure } from "../../model/failure.js";
import { isInvariantViolation } from "./invariant.js";

export type CompletionRefusal =
	/** A bug in main's own flow: nobody is waiting and nothing can answer it. */
	| { readonly kind: "crash" }
	| {
			readonly kind: "answer";
			/** Drawn as an app notice, when nothing has drawn it yet. */
			readonly publish?: AppErrorWire;
			/** What the request waiting on the operation is refused with. */
			readonly rejection: unknown;
	  };

/**
 * - A broken invariant — a completion for an operation that was never
 *   started, a token invented or completed twice — is a bug in main and
 *   stops the process.
 * - A *stale* one answers an operation something newer already settled on
 *   purpose (the reconciler supersedes its own rounds), and a person told so
 *   every time learns nothing and stops reading the error area. Nothing is
 *   drawn.
 * - `operation_failed` is only ever sent by `failOperation`, which has already
 *   drawn the failure at its subject — the Agent's pane, the machine's
 *   condition, or the app notice. Drawing it again was a second route to the
 *   screen: for a machine it put an app notice back on every round the
 *   machine condition exists to say once.
 * - A refusal the coordinator itself says is drawn (`reported`: a launch that
 *   failed is said on its Agent, an opening on its Workspace) is drawn there
 *   and nowhere else.
 * - A worktree that was not to be had is the answer of whoever asked for it (a
 *   command, a sheet's question), who says it: nothing is drawn beside it
 *   (`askerSays`).
 * - Anything else has not been drawn yet, and the app notice is where it is.
 *
 * Whatever main has drawn, by either route, reaches the request in the same
 * words and marked `reported`, so the page that asked does not raise it a
 * second time (the document Model's `dispatch`) and `devhub` prints exactly what the
 * person saw.
 */
export function completionRefusal(
	event: ProviderEvent,
	error: unknown,
): CompletionRefusal {
	const refusal = refusedCompletion(error, event.type === "operation_failed");
	return refusal.kind === "answer" &&
		refusal.publish !== undefined &&
		event.type === "workspace_path_unresolved" &&
		event.askerSays === true
		? { kind: "answer", rejection: error }
		: refusal;
}

/**
 * The same decision for a refusal of any request to the coordinator — a
 * completion, or an intent the coordinator refused on the spot — given
 * whether it was already drawn at its subject.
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
