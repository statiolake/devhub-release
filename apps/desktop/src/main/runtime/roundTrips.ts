import { median } from "../../model/median.js";
import { MINUTE_MS } from "../../model/clock.js";
import { RollingTally } from "../diagnostics/rollingTally.js";

const LATENCY_SAMPLES = 16;

export class RoundTrips {
	/** Newest last. */
	readonly #latencies: number[] = [];
	readonly #sent = new RollingTally(MINUTE_MS);

	/** The answer is called once, when the command has ended. */
	begun(): () => void {
		const startedAt = Date.now();
		this.#sent.record();
		return () => {
			this.#latencies.push(Date.now() - startedAt);
			if (this.#latencies.length > LATENCY_SAMPLES) this.#latencies.shift();
		};
	}

	lastMinute(): number {
		return this.#sent.count();
	}

	/** Zero until one has ended. */
	medianMs(): number {
		return median(this.#latencies) ?? 0;
	}
}
