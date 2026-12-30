/**
 * What a leader's session runs too long (`docs/orchestrator.md`, "Waiting on
 * background work").
 */

import { timeLength } from "../../model/amounts.js";
import { injected } from "../../model/injectedTexts.js";
import type { RunningWork } from "../../model/runningWork.js";

/** Each step's: stopped after one, reported after two. */
export const BACKGROUND_WAIT_MS = 60_000;

export function stoppedMessage(works: readonly RunningWork[]): string {
	return injected("leader_work_stopped", {
		LENGTH: timeLength(BACKGROUND_WAIT_MS),
		WORKS: works.map(workWords).join("、"),
	});
}

export function workWords({ where, title }: RunningWork): string {
	return `${where === "background" ? "バックグラウンド" : "フォアグラウンド"}の処理「${title}」`;
}

interface Watched {
	readonly since: number;
	readonly stoppedAt?: number;
	readonly reported?: true;
}

export interface WorkFound {
	readonly stop: readonly RunningWork[];
	readonly report: readonly RunningWork[];
}

export class SessionWork {
	#works: ReadonlyMap<string, Watched> = new Map();

	observe(running: readonly RunningWork[], now: number): WorkFound {
		const next = new Map<string, Watched>();
		const stop: RunningWork[] = [];
		const report: RunningWork[] = [];
		for (const work of running) {
			const was = this.#works.get(work.id) ?? { since: now };
			const due = now - (was.stoppedAt ?? was.since) >= BACKGROUND_WAIT_MS;
			if (!due || was.reported === true) next.set(work.id, was);
			else if (was.stoppedAt === undefined) {
				stop.push(work);
				next.set(work.id, { ...was, stoppedAt: now });
			} else {
				report.push(work);
				next.set(work.id, { ...was, reported: true });
			}
		}
		this.#works = next;
		return { stop, report };
	}

	get stands(): boolean {
		return [...this.#works.values()].some((one) => one.stoppedAt !== undefined);
	}
}
