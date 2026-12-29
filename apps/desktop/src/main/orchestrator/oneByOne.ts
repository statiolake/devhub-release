/** Runs one at a time, in the order they came: each says when it is over (`next`). */
export class OneByOne {
	readonly #waiting: (() => void)[] = [];
	#running = false;

	/** `run`, started now, or when those before it are over. */
	push(run: () => void): void {
		this.#waiting.push(run);
		if (!this.#running) this.next();
	}

	/** The one that ran is over: the next waiting is started; none: none runs. */
	next(): void {
		const run = this.#waiting.shift();
		this.#running = run !== undefined;
		run?.();
	}
}
