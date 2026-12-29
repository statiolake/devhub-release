/**
 * What a question of the picker waits for: a search for a repository's
 * clones, the branch an Issue has, the folders a clone could go into.
 */

import { limitLength } from "../../model/amounts.js";
import {
	cancelledFailure,
	namedFailure,
	workspaceFailure,
} from "../../model/failure.js";
import { REPOSITORY_LOOKUP_DEADLINE_MS } from "../runtime/cadence.js";
import { CancellationToken } from "../terminal/ports.js";

/** The lookups the picker's questions wait for: one at a time, bounded and abandonable. */
export class PickerLookups {
	/**
	 * The lookup a question on screen is waiting for, if there is one.
	 *
	 * One, not a map, and that is a fact about the picker rather than a
	 * simplification: a lookup is started by a question on screen, and there is
	 * one question on screen. So "the lookup" always names exactly one thing,
	 * a second one beginning means the first is not wanted, and there is no
	 * identifier for the page to keep and get wrong.
	 */
	#current: CancellationToken | undefined;

	/**
	 * Run something a question is waiting for, bounded and abandonable.
	 *
	 * Every lookup the picker starts goes through here, and that is the point:
	 * the rule is one deadline, one token, one sentence when it expires, and a
	 * rule stated once cannot be applied differently by the next handler that
	 * needs it. Each of these has parts with timeouts of their own — a source
	 * walk, a `git`, a `gh` — and none of those say anything about the sum,
	 * which is the number the person is actually waiting out.
	 *
	 * Starting one ends the one before it. There is one question on screen, so a
	 * second lookup means the answer to the first is not wanted: that is what
	 * makes typing a new query cancel the old search without the page having to
	 * say so.
	 *
	 * `what` is the subject of the sentence a person reads when it expires, so
	 * it is written as a noun phrase — "example/widget", "the folders a clone
	 * could go into" — and never as a verb or a channel name.
	 */
	bounded<T>(
		what: string,
		run: (cancel: CancellationToken) => Promise<T>,
	): Promise<T> {
		return this.run((cancel) => deadlinedLookup(what, run, cancel));
	}

	/** The same, but under no deadline: what a question waits for that has to finish. */
	async run<T>(run: (cancel: CancellationToken) => Promise<T>): Promise<T> {
		this.#current?.cancel();
		const cancel = new CancellationToken();
		this.#current = cancel;
		try {
			return await run(cancel);
		} finally {
			if (this.#current === cancel) this.#current = undefined;
		}
	}

	/** The question went away: what it waited for is not wanted. */
	cancel(): void {
		this.#current?.cancel();
		this.#current = undefined;
	}
}

/**
 * A lookup with the deadline `PickerLookups.bounded` puts on the sheet's, without
 * taking the sheet's place: the command line's own lookup must not cancel
 * a person's open Assign Issue sheet, nor wait on an SSH host forever.
 */
export async function deadlinedLookup<T>(
	what: string,
	run: (cancel: CancellationToken) => Promise<T>,
	cancel: CancellationToken = new CancellationToken(),
): Promise<T> {
	// Which of the two ways this could end, because they are not the same
	// thing to say. A deadline is DevHub giving up and owes the person a
	// sentence; a person pressing Escape is not a failure and owes them
	// nothing, least of all a refusal for a question they withdrew.
	let expired = false;
	const timer = setTimeout(() => {
		// Withdrawn already, and what it runs has not stopped yet.
		if (cancel.isCancelled) return;
		expired = true;
		cancel.cancel();
	}, REPOSITORY_LOOKUP_DEADLINE_MS);
	try {
		return await run(cancel);
	} catch (error: unknown) {
		if (expired) {
			throw workspaceFailure(
				`${what} が ${limitLength(REPOSITORY_LOOKUP_DEADLINE_MS)}以内に見つかりませんでした。DevHub の問い合わせ先（ワークスペースのソースか git）が応答しませんでした。`,
			);
		}
		if (cancel.isCancelled) {
			// Nobody is reading this: the page stopped waiting, which is why
			// the lookup stopped. It is thrown rather than answered with an
			// empty list so that a caller who somehow is still listening
			// cannot mistake "withdrawn" for "there is nothing".
			throw cancelledFailure("検索はキャンセルされました。");
		}
		throw namedFailure(error);
	} finally {
		clearTimeout(timer);
	}
}
