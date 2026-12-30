/** Runs one at a time, in the order they came: each says when it is over (`next`). */
export class OneByOne {
	readonly #waiting: (() => void)[] = [];
	#running = false;

	push(run: () => void): void {
		this.#waiting.push(run);
		if (!this.#running) this.next();
	}

	next(): void {
		const run = this.#waiting.shift();
		this.#running = run !== undefined;
		run?.();
	}
}
