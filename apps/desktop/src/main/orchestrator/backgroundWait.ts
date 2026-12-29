/**
 * The orchestrator's side runs nothing long (`docs/orchestrator.md`,
 * "Waiting on background work").
 *
 * The router, a delivery's leader turn (a fork) and the reviewer each run one
 * pass and end it: while one runs a long command, or sits waiting for what it
 * started in the background, its slot stays taken and the events behind it are
 * not handled. The rule is in the charter (`NO_BACKGROUND_WAIT`); this is
 * DevHub holding it.
 *
 * **What counts**: one piece of the session's own work (`RunningWork`) — a
 * call its turn runs in the foreground, or a task its CLI lists in the
 * background (a shell, a subagent, a watcher) — still running
 * `BACKGROUND_WAIT_MS` after DevHub first saw it. Any CLI's adapter reports
 * both the same way. A turn that waits on the person runs nothing.
 *
 * **What is done**: DevHub stops it — the turn interrupted, or the task
 * stopped, through the CLI — and tells the session what was stopped, why, and
 * to make it a task of its own (`stoppedMessage`). Still running
 * `BACKGROUND_WAIT_MS` after that (the CLI has no way to stop it, or did
 * not), it is a 困りごと, once.
 *
 * A constant, not a setting: like the other timings of the orchestrator's
 * mechanism (`FAILED_HOLD_MS`, `ACTIVITY_EVERY_MS`), it is DevHub's, not
 * the person's.
 */

import { timeLength } from "../../model/amounts.js";
import {
	injected,
	LONG_WORK_IS_A_TASK,
	TURN_TAKEN,
} from "../../model/injectedTexts.js";
import type { RunningWork } from "../../model/runningWork.js";

/** How long a leader's one piece of work may run before DevHub acts, each step. */
export const BACKGROUND_WAIT_MS = 60_000;

/** The rule, as the charter carries it. */
export const NO_BACKGROUND_WAIT = `**長い処理をしない・待たない**: ${timeLength(BACKGROUND_WAIT_MS)}以上かかるコマンド、sleep やポーリング、バックグラウンドの Bash・Monitor・サブエージェントの完了待ちをしない。${TURN_TAKEN}ため。${LONG_WORK_IS_A_TASK}エージェントに渡し (agent send)、番を終える。変化は DevHub が知らせる。${timeLength(BACKGROUND_WAIT_MS)}以上続いたものは、前面でもバックグラウンドでも DevHub が停止して伝える。`;

/** What a session is told of the work DevHub stops. */
export function stoppedMessage(works: readonly RunningWork[]): string {
	return injected("leader_work_stopped", {
		LENGTH: timeLength(BACKGROUND_WAIT_MS),
		WORKS: works.map(workWords).join("、"),
	});
}

/** One piece of work in words: 「バックグラウンドの処理「npm test」」. */
export function workWords({ where, title }: RunningWork): string {
	return `${where === "background" ? "バックグラウンド" : "フォアグラウンド"}の処理「${title}」`;
}

/** One piece of work as the watch knows it. */
interface Watched {
	/** When DevHub first saw it running. */
	readonly since: number;
	/** When DevHub stopped it. */
	readonly stoppedAt?: number;
	readonly reported?: true;
}

/** What DevHub does now about one session's work. */
export interface WorkFound {
	/** Run its time: to be stopped. */
	readonly stop: readonly RunningWork[];
	/** Stopped, and running still: the person's to know. */
	readonly report: readonly RunningWork[];
}

/** One leader's session: the work it runs, and how long each has. */
export class SessionWork {
	#works: ReadonlyMap<string, Watched> = new Map();

	/** What runs, as read at `now`: what to do about it. */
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

	/** Whether something DevHub stopped runs still. */
	get stands(): boolean {
		return [...this.#works.values()].some((one) => one.stoppedAt !== undefined);
	}
}
