import { SYSTEM_CLOCK } from "../../model/clock.js";

/** A timer as the service is handed them: `run` after `ms`, unless it is cancelled. */
export type SetTimer = (ms: number, run: () => void) => { cancel(): void };

/** This machine's (`SYSTEM_CLOCK`). */
export const systemTimer: SetTimer = (ms, run) => ({
	cancel: SYSTEM_CLOCK.after(ms, run),
});

/**
 * A part of the service that something is due in by time alone. It holds no
 * timer of its own for that: it says the moments, and the service's one timer
 * brings the pass at the earliest to come (`OrchestratorService.#schedule`).
 */
export interface DuePart {
	/** The moments it knows of; one past or undefined is none. */
	moments(now: number): readonly (number | undefined)[];
}

/**
 * Every timer the Orchestrator's service hands its parts, held in one place:
 * they set them through `set`, and `dispose` cancels those that still run, so no part has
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
