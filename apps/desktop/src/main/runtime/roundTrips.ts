/**
 * What the commands of one machine cost: how many went in the last minute,
 * and how long the last few took (`Runtime.reading`, and a host's cadence).
 */

import { MINUTE_MS } from "../../model/clock.js";
import { RollingTally } from "../diagnostics/rollingTally.js";

/** How many recent round trips a median is taken over. */
const LATENCY_SAMPLES = 16;

export class RoundTrips {
	/** The last few, newest last. */
	readonly #latencies: number[] = [];
	/** Counted rather than listed: a rate is a count. */
	readonly #sent = new RollingTally(MINUTE_MS);

	/** A command goes now; the answer is called once, when it has ended. */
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
		const sorted = [...this.#latencies].sort((left, right) => left - right);
		return sorted[Math.floor(sorted.length / 2)] ?? 0;
	}
}
