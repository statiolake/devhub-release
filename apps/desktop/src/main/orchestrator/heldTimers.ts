/** A timer as the service is handed them: `run` after `ms`, unless it is cancelled. */
export type SetTimer = (ms: number, run: () => void) => { cancel(): void };

/**
 * Every timer of the Orchestrator's, held in one place: its parts set them
 * through `set`, and `dispose` cancels those that still run, so no part has
 * to know its own when the service ends. After it none is set: a write of
 * the store's or a run that ends late arms nothing anew.
 */
export class HeldTimers {
	readonly #running = new Set<{ cancel(): void }>();
	#over = false;

	constructor(private readonly setTimer: SetTimer) {}

	readonly set: SetTimer = (ms, run) => {
		if (this.#over) return { cancel: () => undefined };
		const held = {
			cancel: () => {
				if (this.#running.delete(held)) timer.cancel();
			},
		};
		this.#running.add(held);
		const timer = this.setTimer(ms, () => {
			if (this.#running.delete(held)) run();
		});
		return held;
	};

	dispose(): void {
		this.#over = true;
		for (const one of [...this.#running]) one.cancel();
	}
}
