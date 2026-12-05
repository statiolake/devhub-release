/**
 * Members' runs handed over and not seen yet (`docs/orchestrator.md`,
 * "Concurrency: `run_background`"), apart from the limiter that starts them
 * (`runBackground.ts`).
 *
 * **Handed over is not over.** A run whose words the agent took (a start or
 * resume came up, a send was taken) stays `working(task)` until the task's
 * agent is seen at work since (`seen`: at work now, or a turn recorded
 * since), or `HANDOVER_MS` passed — that one logged, never silently, and a
 * start or resume so released said as a failed start (`lapsed`: the
 * leader's `start_failed`). Between the handover and the agent's first
 * observed turn the task is not idle: a pass there must not nag it, nor
 * resume its stopped session a second time (the sim's F18: two agents on one
 * session, 350 ms apart, "with the instruction" then "with the nag"). A run
 * held here still counts against the limit, and a start or resume held here
 * is still in flight.
 */
import type { MemberRunKind } from "./runBackground.js";

/** How long a run handed over may go unseen before it is released anyway. */
export const HANDOVER_MS = 120_000;

export interface HandoverPorts {
	/** Whether a task is open: a run of one done or gone is released. */
	readonly open: (task: number) => boolean;
	readonly now: () => number;
	/**
	 * Whether task `task`'s agent was seen at work since `since`: at work
	 * now, or a turn of it recorded (`workedAt`) at or after it.
	 */
	readonly seen: (task: number, since: number) => boolean;
	readonly log?: (line: string) => void;
	/**
	 * A start or resume handed over whose agent was never seen at work in
	 * `HANDOVER_MS` was released: said as a failed start, not only logged,
	 * when no agent of the task is there (one bound and at rest is the
	 * loop's to nag).
	 */
	readonly lapsed?: (task: number, label: string, waited: number) => void;
}

interface Handed {
	readonly task: number;
	readonly label: string;
	readonly kind: MemberRunKind;
	/** When the agent took the words. */
	readonly at: number;
}

export class Handovers {
	readonly #held: Handed[] = [];

	constructor(private readonly ports: HandoverPorts) {}

	/** The agent took a run's words now: held until it is seen at work. */
	hold(task: number, label: string, kind: MemberRunKind): void {
		this.#held.push({ task, label, kind, at: this.ports.now() });
	}

	/** The tasks a run of which is held. */
	tasks(): readonly number[] {
		return this.#held.map((one) => one.task);
	}

	/** The start or resume of `task` held, by its label; undefined: none. */
	startOf(task: number): string | undefined {
		return this.#held.find((one) => one.task === task && one.kind === "start")
			?.label;
	}

	/**
	 * Release the runs whose agent was seen at work since (or whose task is
	 * done), and, logged, those unseen for `HANDOVER_MS`. Whether any went.
	 */
	settle(): boolean {
		const now = this.ports.now();
		let released = false;
		for (const run of [...this.#held]) {
			const open = this.ports.open(run.task);
			const seen = open && this.ports.seen(run.task, run.at);
			const late = now - run.at >= HANDOVER_MS;
			if (open && !seen && !late) continue;
			this.#held.splice(this.#held.indexOf(run), 1);
			released = true;
			if (open && !seen) {
				this.ports.log?.(
					`[run.start] %${String(run.task)}: ${run.label}: handed over ${String(Math.round((now - run.at) / 1000))}s ago and its agent never seen at work: released`,
				);
				if (run.kind === "start")
					this.ports.lapsed?.(run.task, run.label, now - run.at);
			}
		}
		return released;
	}
}
