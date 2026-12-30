import type { Clock } from "../../model/clock.js";

/** A part something is due in by time alone: it holds no timer for that (`OrchestratorService.#schedule`). */
export interface DuePart {
	/** The moments it knows of; one past or undefined is none. */
	moments(now: number): readonly (number | undefined)[];
}

/**
 * Every timer the Orchestrator's service hands its parts, held in one place:
 * `dispose` cancels those that still run, so no part has to know its own when
 * the service ends. After it none is set: a write of the store's or a run that
 * ends late arms nothing anew.
 */
export class HeldTimers implements Pick<Clock, "after"> {
	readonly #running = new Set<() => void>();
	#over = false;

	constructor(private readonly clock: Pick<Clock, "after">) {}

	readonly after: Clock["after"] = (ms, run) => {
		if (this.#over) return () => undefined;
		const callOff = () => {
			if (this.#running.delete(callOff)) stop();
		};
		this.#running.add(callOff);
		const stop = this.clock.after(ms, () => {
			if (this.#running.delete(callOff)) run();
		});
		return callOff;
	};

	dispose(): void {
		this.#over = true;
		for (const callOff of [...this.#running]) callOff();
	}
}
