/**
 * Main's half of the perf record (`model/perfRecord.ts`): each request a
 * page made (`pageIpc.ts` times every `invoke` it answers) and how late
 * main's event loop ran. Always on, in fixed rings; read by
 * `devhub --tell perf`.
 */

import { monitorEventLoopDelay } from "node:perf_hooks";
import {
	Ring,
	type MainPerf,
	type PerfLag,
	type PerfRequest,
} from "../model/perfRecord.js";

/** A request slower than this is kept; quicker ones are no news. */
const KEPT_REQUEST_MS = 4;
/** How often main looks at its own clock, and how late counts. */
const LAG_TICK_MS = 100;
const KEPT_LAG_MS = 30;

/** The loop delay histogram's sampling: what it reads beyond this is lateness. */
const DELAY_RESOLUTION_MS = 20;

const requests = new Ring<PerfRequest>(400);
const lags = new Ring<PerfLag>(200);
let delay: ReturnType<typeof monitorEventLoopDelay> | undefined;
let ticking: ReturnType<typeof setInterval> | undefined;

/** Start watching main's event loop (once; it never keeps the process up). */
export function startMainPerf(): void {
	if (ticking !== undefined) return;
	delay = monitorEventLoopDelay({ resolution: DELAY_RESOLUTION_MS });
	delay.enable();
	let last = Date.now();
	ticking = setInterval(() => {
		const now = Date.now();
		const lag = now - last - LAG_TICK_MS;
		if (lag >= KEPT_LAG_MS) lags.add({ at: last + LAG_TICK_MS, lag });
		last = now;
	}, LAG_TICK_MS);
	ticking.unref?.();
}

/** A request on `channel` that came at `at` and was answered `ms` later. */
export function requestAnswered(channel: string, at: number, ms: number): void {
	if (ms >= KEPT_REQUEST_MS) requests.add({ at, channel, ms });
}

/** A sample of the histogram (ns, the sampling's own interval in it) as lateness in ms. */
function late(ns: number): number {
	return Math.max(0, ns / 1e6 - DELAY_RESOLUTION_MS);
}

/** Main's rings as they stand. */
export function mainPerf(): MainPerf {
	const loop =
		delay === undefined || delay.count === 0
			? undefined
			: {
					p50: late(delay.percentile(50)),
					p99: late(delay.percentile(99)),
					max: late(delay.max),
				};
	return {
		requests: requests.entries(),
		lags: lags.entries(),
		...(loop === undefined ? {} : { loop }),
	};
}
