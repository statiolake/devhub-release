/**
 * What comes in for one reader, kept until it is read: whoever sends it
 * has no say from the reader in how fast.
 */
export class KeptChunks<T> {
	readonly #chunks: T[] = [];
	#over = false;
	#wake: (() => void) | undefined;

	add(chunk: T): void {
		this.#chunks.push(chunk);
		this.#ping();
	}

	/** No more comes; what is kept is still read. */
	end(): void {
		this.#over = true;
		this.#ping();
	}

	async *read(): AsyncGenerator<T> {
		for (;;) {
			const chunk = this.#chunks.shift();
			if (chunk !== undefined) {
				yield chunk;
				continue;
			}
			if (this.#over) return;
			await new Promise<void>((resolve) => {
				this.#wake = resolve;
			});
		}
	}

	#ping(): void {
		const woken = this.#wake;
		this.#wake = undefined;
		woken?.();
	}
}
