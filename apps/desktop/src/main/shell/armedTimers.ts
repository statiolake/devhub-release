/**
 * One timer for each thing that stands in some way: armed when it is first
 * seen to, let go of when it no longer does, and run once at the end of the
 * delay, where whoever armed it looks again.
 */
export class ArmedTimers<K> {
	readonly #pending = new Map<K, () => void>();

	constructor(
		private readonly arm: (run: () => void) => () => void,
		private readonly run: (key: K) => void,
	) {}

	/** Just these are armed: those armed already go on, and any other is let go of. */
	keep(keys: ReadonlySet<K>): void {
		for (const [key, disarm] of this.#pending)
			if (!keys.has(key)) {
				disarm();
				this.#pending.delete(key);
			}
		for (const key of keys)
			if (!this.#pending.has(key))
				this.#pending.set(
					key,
					this.arm(() => {
						this.#pending.delete(key);
						this.run(key);
					}),
				);
	}
}
