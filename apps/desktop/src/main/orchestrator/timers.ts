/**
 * The orchestrator's timers: each fires a `timer.elapsed` carrying its name.
 *
 * `[[orchestrator.timers]]` are the only timers: the orchestrator sets
 * none of its own (`orchestrator timer set` is gone — a wait is a gate).
 * Settings that change while DevHub runs move them.
 *
 * Every timer is explicit, and the dispatcher
 * sends it at once, in full and saving (`mode.ts`):
 * what it has the orchestrator do (read Slack, look at a thread) touches
 * other people. Off turns the timers off: they stay armed on their
 * schedule here, and the dispatcher drops each firing while off
 * (`eventDispatcher.ts`, reason `off`), so turning on sends nothing about the ones missed and the
 * next goes on its time.
 */

import { byName } from "../../model/nameOrder.js";
import type { OrchestratorConfig } from "../../model/configTables/orchestrator.js";
import { parseInterval } from "../../model/interval.js";
import type { OrchestratorEvent } from "./events.js";
import type { Clock } from "../../model/clock.js";

export interface TimerView {
	readonly name: string;
	readonly interval: string;
	/** Where it comes from: the settings, always. */
	readonly source: "settings";
	/** When it fires next, ms since the epoch. */
	readonly nextAt: number;
}

export interface TimerPorts {
	readonly defaults: () => OrchestratorConfig["timers"];
	readonly dispatch: (event: OrchestratorEvent) => void;
	readonly now?: () => number;
	readonly after: Clock["after"];
}

interface Running {
	readonly interval: string;
	readonly ms: number;
	readonly source: "settings";
	nextAt: number;
	stop: () => void;
}

export class OrchestratorTimers {
	readonly #running = new Map<string, Running>();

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
		const wanted = this.#wanted();
		for (const [name, running] of [...this.#running]) {
			const want = wanted.get(name);
			if (
				want === undefined ||
				want.interval !== running.interval ||
				want.source !== running.source
			) {
				running.stop();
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
				stop: () => undefined,
			};
			this.#running.set(name, running);
			this.#arm(name, running);
		}
	}

	#arm(name: string, running: Running): void {
		running.stop = this.ports.after(running.ms, () => {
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
			.sort((a, b) => byName(a.name, b.name));
	}
}
