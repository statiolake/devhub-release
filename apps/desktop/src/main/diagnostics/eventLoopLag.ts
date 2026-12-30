/**
 * Whether main's event loop was blocked, and while doing what.
 *
 * "Typing is sluggish while a terminal starts" has two causes that look the
 * same from the outside: main busy on its own thread (a synchronous save, a
 * menu rebuild, a big JSON round trip), when every page waits, since every
 * keystroke to a terminal is an IPC to main, or a renderer busy drawing. The
 * log tells them apart: a timer that fired late was held up by whatever ran on
 * main in between.
 */

export const EVENT_LOOP_LAG_THRESHOLD_MS = 150;
export const EVENT_LOOP_PROBE_INTERVAL_MS = 250;
/** The most recent are kept. */
const MAX_LABELS = 6;

/**
 * Noted since the previous tick, oldest first: what ran in the window the loop
 * was blocked in, the blocking task itself or the ones queued with it.
 */
const recent: string[] = [];
let lastLabel: string | undefined;

/**
 * Say what main is about to do, for the next blocked-loop line. Cheap enough
 * for any call site that is not per byte.
 */
export function noteMainActivity(label: string): void {
	lastLabel = label;
	if (recent[recent.length - 1] === label) return;
	const index = recent.indexOf(label);
	if (index !== -1) recent.splice(index, 1);
	recent.push(label);
	if (recent.length > MAX_LABELS) recent.shift();
}

/**
 * The line for one tick, or nothing when the loop kept up. `lagMs` is how much
 * later than due the tick ran; `before` is the last label from before the
 * window.
 */
export function eventLoopLagLine(
	lagMs: number,
	thresholdMs: number,
	during: readonly string[],
	before: string | undefined,
): string | undefined {
	if (!(lagMs > thresholdMs)) return undefined;
	const activity =
		during.length > 0
			? during.join(", ")
			: before === undefined
				? "unknown"
				: `nothing noted; last: ${before}`;
	return `[devhub] main event loop blocked for ${String(Math.round(lagMs))} ms (during: ${activity})`;
}

export interface EventLoopLagMonitorOptions {
	readonly intervalMs?: number;
	readonly thresholdMs?: number;
	readonly now?: () => number;
	readonly log?: (line: string) => void;
}

/**
 * Start probing. Answers the function that stops it. One per process: what
 * notes a label has no handle to pass around, so the labels are the module's.
 */
export function startEventLoopLagMonitor(
	options: EventLoopLagMonitorOptions = {},
): () => void {
	const intervalMs = options.intervalMs ?? EVENT_LOOP_PROBE_INTERVAL_MS;
	const thresholdMs = options.thresholdMs ?? EVENT_LOOP_LAG_THRESHOLD_MS;
	const now = options.now ?? (() => performance.now());
	const log = options.log ?? ((line: string) => console.warn(line));
	let due = now() + intervalMs;
	let before: string | undefined = lastLabel;
	const timer = setInterval(() => {
		const at = now();
		const line = eventLoopLagLine(at - due, thresholdMs, recent, before);
		if (line !== undefined) log(line);
		recent.length = 0;
		before = lastLabel;
		due = at + intervalMs;
	}, intervalMs);
	// Never the reason main stays up.
	(timer as { unref?: () => void }).unref?.();
	return () => clearInterval(timer);
}
