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

export class PickerLookups {
	/**
	 * The lookup the question on screen is waiting for. One, not a map: there is
	 * one question on screen, so a second lookup means the first is not wanted,
	 * without the page saying so.
	 */
	#current: CancellationToken | undefined;

	/**
	 * One deadline and one sentence for every lookup: its parts have timeouts of
	 * their own (a source walk, a `git`, a `gh`), and none of those says anything
	 * about the sum, which is what the person waits out.
	 *
	 * `what` is the subject of that sentence: a noun phrase, never a verb or a
	 * channel name.
	 */
	bounded<T>(
		what: string,
		run: (cancel: CancellationToken) => Promise<T>,
	): Promise<T> {
		return this.run((cancel) => deadlinedLookup(what, run, cancel));
	}

	/** Under no deadline: for what has to finish. */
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

	cancel(): void {
		this.#current?.cancel();
		this.#current = undefined;
	}
}

/**
 * For the command line's own lookup, which must neither cancel a person's open
 * Assign Issue sheet nor wait on an SSH host forever.
 */
export async function deadlinedLookup<T>(
	what: string,
	run: (cancel: CancellationToken) => Promise<T>,
	cancel: CancellationToken = new CancellationToken(),
): Promise<T> {
	// A deadline is DevHub giving up and owes the person a sentence; a person
	// pressing Escape is no failure and is owed nothing.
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
			// Thrown rather than answered with an empty list, so that a caller still
			// listening cannot mistake "withdrawn" for "there is nothing".
			throw cancelledFailure("検索はキャンセルされました。");
		}
		throw namedFailure(error);
	} finally {
		clearTimeout(timer);
	}
}
