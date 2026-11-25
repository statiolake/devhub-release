/**
 * A dev-only probe of what the orchestrator costs the main process
 * (`DEVHUB_ORCH_PERF=1`): the event loop's lag — how long IPC and window
 * input wait behind main's work — and the time each projection
 * (`observe`) and each board (`wire`) takes, summed up every 10 s on the
 * log. Off (the default): `timed` runs its work and nothing else.
 */
import { monitorEventLoopDelay, type IntervalHistogram } from "node:perf_hooks";

const ON = process.env["DEVHUB_ORCH_PERF"] === "1";
const EVERY_MS = 10_000;

interface Tally {
	count: number;
	total: number;
	max: number;
}

const tallies = new Map<string, Tally>();
let lag: IntervalHistogram | undefined;
let timer: ReturnType<typeof setInterval> | undefined;

/** Run `work`, timed under `name` while the probe is on. */
export function timed<T>(name: string, work: () => T): T {
	if (!ON) return work();
	const started = performance.now();
	try {
		return work();
	} finally {
		const ms = performance.now() - started;
		const one = tallies.get(name) ?? { count: 0, total: 0, max: 0 };
		one.count += 1;
		one.total += ms;
		one.max = Math.max(one.max, ms);
		tallies.set(name, one);
	}
}

/** Start the probe's summaries on `log` (once; nothing while it is off). */
export function startPerfProbe(log: (line: string) => void): void {
	if (!ON || timer !== undefined) return;
	lag = monitorEventLoopDelay({ resolution: 10 });
	lag.enable();
	timer = setInterval(() => {
		const ms = (ns: number) => (ns / 1e6).toFixed(1);
		const parts = [...tallies].map(
			([name, one]) =>
				`${name} ×${String(one.count)} avg ${(one.total / one.count).toFixed(2)} max ${one.max.toFixed(2)} ms`,
		);
		log(
			`[perf] event-loop lag p50 ${ms(lag!.percentile(50))} p99 ${ms(lag!.percentile(99))} max ${ms(lag!.max)} ms; ${parts.join("; ") || "no projections"}`,
		);
		lag!.reset();
		tallies.clear();
	}, EVERY_MS);
	timer.unref();
}
