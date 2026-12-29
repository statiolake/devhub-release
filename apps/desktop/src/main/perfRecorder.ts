/**
 * Main's half of the perf record (`model/perfRecord.ts`): each request a
 * page made (`pageIpc.ts` times every `invoke` it answers) and how late
 * main's event loop ran. Always on, in fixed rings; read by
 * `devhub --tell perf`.
 */

import { LoopDelay } from "./loopDelay.js";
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

const requests = new Ring<PerfRequest>(400);
const lags = new Ring<PerfLag>(200);
let delay: LoopDelay | undefined;
let ticking: ReturnType<typeof setInterval> | undefined;

/** Start watching main's event loop (once; it never keeps the process up). */
export function startMainPerf(): void {
	if (ticking !== undefined) return;
	delay = new LoopDelay();
	let last = Date.now();
	ticking = setInterval(() => {
		const now = Date.now();
		const lag = now - last - LAG_TICK_MS;
		if (lag >= KEPT_LAG_MS) lags.add({ at: last + LAG_TICK_MS, lagMs: lag });
		last = now;
	}, LAG_TICK_MS);
	ticking.unref?.();
}

/** A request on `channel` that came at `at` and was answered `ms` later. */
export function requestAnswered(channel: string, at: number, ms: number): void {
	if (ms >= KEPT_REQUEST_MS) requests.add({ at, channel, ms });
}

/** Main's rings as they stand. */
export function mainPerf(): MainPerf {
	const loop = delay?.read();
	return {
		requests: requests.entries(),
		lags: lags.entries(),
		...(loop === undefined ? {} : { loop }),
	};
}
