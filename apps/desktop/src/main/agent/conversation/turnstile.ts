/**
 * Work done one piece at a time, in the order it was asked for: each begins
 * once the one before it is over, however that ended. How a piece ended is
 * its asker's alone.
 */
export class Turnstile {
	#last: Promise<unknown> = Promise.resolve();

	/** Runs `work` after everything already queued, and before anything queued later. */
	run<T>(work: () => Promise<T>): Promise<T> {
		const next = this.#last.then(work);
		this.#last = next.then(
			() => undefined,
			() => undefined,
		);
		return next;
	}
}
