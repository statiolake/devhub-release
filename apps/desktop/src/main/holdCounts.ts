/** How many hold each key now; a key nobody holds is not in it. */
export class HoldCounts<K> {
	readonly #counts = new Map<K, number>();

	hold(key: K): void {
		this.#counts.set(key, (this.#counts.get(key) ?? 0) + 1);
	}

	/** One of them lets go. Whether that was the last. */
	letGo(key: K): boolean {
		const left = (this.#counts.get(key) ?? 1) - 1;
		if (left > 0) this.#counts.set(key, left);
		else this.#counts.delete(key);
		return left <= 0;
	}

	has(key: K): boolean {
		return this.#counts.has(key);
	}

	keys(): readonly K[] {
		return [...this.#counts.keys()];
	}
}
