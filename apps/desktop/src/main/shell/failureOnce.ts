/** What a loop says of a failure: once per reason, not once per round. */
export class FailureOnce {
	readonly #last = new Map<string, string>();

	/** Whether this reason is new for `what` failed (and so worth saying). */
	failed(what: string, reason: string): boolean {
		if (this.#last.get(what) === reason) return false;
		this.#last.set(what, reason);
		return true;
	}

	succeeded(what: string): void {
		this.#last.delete(what);
	}
}
