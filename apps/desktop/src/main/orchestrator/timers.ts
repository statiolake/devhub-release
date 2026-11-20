/**
 * The orchestrator's timers: each fires a `timer.elapsed` carrying its name.
 *
 * `[[orchestrator.timers]]` are the only timers: the orchestrator sets
 * none of its own (`orchestrator timer set` is gone — a wait is a gate).
 * Settings that change while DevHub runs move them.
 *
 * Every timer is explicit, and the dispatcher
 * sends it on time, in full and saving (`mode.ts`, `DELIVERY_CLASSES`):
 * what it has the orchestrator do (read Slack, look at a thread) touches
 * other people. Off turns the timers off: they stay armed on their
 * schedule here, and the dispatcher drops each firing while off (`events.ts`,
 * `offDrops`), so turning on sends nothing about the ones missed and the
 * next goes on its time.
 */

import {
	parseInterval,
	type OrchestratorTimerConfig,
} from "../../model/orchestratorSettings.js";
import type { OrchestratorEvent } from "./events.js";

export interface TimerView {
	readonly name: string;
	readonly interval: string;
	/** Where it comes from: the settings, always. */
	readonly source: "settings";
	/** When it fires next, ms since the epoch. */
	readonly nextAt: number;
}

export interface TimerPorts {
	readonly defaults: () => readonly OrchestratorTimerConfig[];
	readonly dispatch: (event: OrchestratorEvent) => void;
	readonly now?: () => number;
	readonly setTimer: (ms: number, run: () => void) => { cancel(): void };
}

interface Running {
	readonly interval: string;
	readonly ms: number;
	readonly source: "settings";
	nextAt: number;
	handle: { cancel(): void };
}

export class OrchestratorTimers {
	readonly #running = new Map<string, Running>();
	#stopped = false;

	constructor(private readonly ports: TimerPorts) {}

	#now(): number {
		return (this.ports.now ?? Date.now)();
	}

	/** What should run: the settings' timers. */
	#wanted(): Map<string, { interval: string; source: Running["source"] }> {
		const wanted = new Map<
			string,
			{ interval: string; source: Running["source"] }
		>();
		for (const timer of this.ports.defaults())
			wanted.set(timer.name, { interval: timer.interval, source: "settings" });
		return wanted;
	}

	/** Start, stop and re-arm timers to match. Idempotent; call on settings changes. */
	sync(): void {
		if (this.#stopped) return;
		const wanted = this.#wanted();
		for (const [name, running] of [...this.#running]) {
			const want = wanted.get(name);
			if (
				want === undefined ||
				want.interval !== running.interval ||
				want.source !== running.source
			) {
				running.handle.cancel();
				this.#running.delete(name);
			}
		}
		for (const [name, want] of wanted) {
			if (this.#running.has(name)) continue;
			const ms = parseInterval(want.interval);
			if (ms === undefined) continue;
			const running: Running = {
				interval: want.interval,
				ms,
				source: want.source,
				nextAt: this.#now() + ms,
				handle: { cancel: () => undefined },
			};
			this.#running.set(name, running);
			this.#arm(name, running);
		}
	}

	#arm(name: string, running: Running): void {
		running.handle = this.ports.setTimer(running.ms, () => {
			if (this.#running.get(name) !== running) return;
			running.nextAt = this.#now() + running.ms;
			this.#arm(name, running);
			this.ports.dispatch({
				type: "timer.elapsed",
				name,
				interval: running.interval,
				source: running.source,
			});
		});
	}

	list(): readonly TimerView[] {
		return [...this.#running]
			.map(([name, running]) => ({
				name,
				interval: running.interval,
				source: running.source,
				nextAt: running.nextAt,
			}))
			.sort((a, b) => a.name.localeCompare(b.name));
	}

	stop(): void {
		this.#stopped = true;
		for (const running of this.#running.values()) running.handle.cancel();
		this.#running.clear();
	}
}
