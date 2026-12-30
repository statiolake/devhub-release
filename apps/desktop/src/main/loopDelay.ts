import { monitorEventLoopDelay } from "node:perf_hooks";
import type { LoopLateness } from "../model/perfRecord.js";

/** What a sample reads beyond it is lateness. */
const RESOLUTION_MS = 20;

/** In ms, sampled off the loop itself. */
export class LoopDelay {
	readonly #histogram = monitorEventLoopDelay({ resolution: RESOLUTION_MS });

	constructor() {
		this.#histogram.enable();
	}

	/** Since it began or was last reset; undefined with no sample yet. */
	read(): LoopLateness | undefined {
		if (this.#histogram.count === 0) return undefined;
		const late = (ns: number) => Math.max(0, ns / 1e6 - RESOLUTION_MS);
		return {
			p50: late(this.#histogram.percentile(50)),
			p99: late(this.#histogram.percentile(99)),
			max: late(this.#histogram.max),
		};
	}

	reset(): void {
		this.#histogram.reset();
	}
}
