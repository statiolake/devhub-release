/**
 * `run_background` for members' runs (`docs/orchestrator.md`,
 * "Concurrency: `run_background`"): the one limiter of members' turns — a
 * start, a resume, a delivery, a nag. It accepts a run at once and starts it
 * when its limit allows; a leader turn goes through the fork pool's cap
 * (`forks.ts`), the other half of the same function.
 *
 * - **Nothing outside can observe it.** A run accepted and not started is
 *   `working(task)` exactly as a started one is, so a task reads and behaves
 *   the same whether its run waited for a slot or not. Nothing here is kept:
 *   a restart forgets the accepted runs, and the loop's next pass does again
 *   what is missing.
 * - **The limit counts tasks**: those with an agent at work (`busy`), plus
 *   those with a run started and not finished. A task already counted
 *   starts its next run at once; a pinned task starts past the limit, and
 *   counts.
 * - **In the plan order**: the waiting runs start by their task's place
 *   (`order`), then by when they were accepted. A run of a task done or
 *   gone meanwhile never starts.
 * - **Handed over is not over.** A run whose words the agent took (a start
 *   or resume came up, a send was taken) stays `working(task)` until the
 *   task's agent is seen at work since (`seen`: at work now, or a turn
 *   recorded since), or `HANDOVER_MS` passed — that one logged, never
 *   silently. Between the handover and the agent's first observed turn the
 *   task is not idle: a pass there must not nag it, nor resume its stopped
 *   session a second time (the sim's F18: two agents on one session, 350 ms
 *   apart, "with the instruction" then "with the nag").
 * - **At most one start or resume of a task in flight**, from anyone:
 *   accepted, started, or handed over and not seen yet. A second is refused
 *   here (`accept` returns false), the one place that holds it.
 */

/** How long a run handed over may go unseen before it is released anyway. */
export const HANDOVER_MS = 120_000;

/** A start or resume of the task's agent, or words sent into its open one. */
export type MemberRunKind = "start" | "send";

export interface MemberRunPorts {
	/** Whether a task is open: a run of one done or gone never starts. */
	readonly open: (task: number) => boolean;
	/** The limit now (`max_running`, at most 2 unless full). */
	readonly limit: () => number;
	/** The open tasks an agent of which is at work now. */
	readonly busy: () => ReadonlySet<number>;
	/** Whether a task is pinned: its runs start past the limit. */
	readonly pinned: (task: number) => boolean;
	/** The task's place in the plan order (lower: first). */
	readonly order: (task: number) => number;
	readonly log?: (line: string) => void;
	/** Something started or finished: the loop looks again. */
	readonly changed?: () => void;
	readonly now: () => number;
	/**
	 * Whether task `task`'s agent was seen at work since `since`: at work
	 * now, or a turn of it recorded (`workedAt`) at or after it.
	 */
	readonly seen: (task: number, since: number) => boolean;
}

interface Run {
	readonly seq: number;
	readonly task: number;
	readonly label: string;
	readonly kind: MemberRunKind;
	/** Resolves true once the agent took the words; false: nothing went. */
	readonly start: () => Promise<boolean>;
	started: boolean;
	/** When the agent took the words: held until it is seen at work. */
	handedAt?: number;
}

export class MemberRuns {
	readonly #runs: Run[] = [];
	#seq = 0;

	constructor(private readonly ports: MemberRunPorts) {}

	/**
	 * Accept a run for `task`: it starts now when the limit allows, else
	 * when it does. `start` resolves true when the run has been handed over
	 * (the agent took the words, the start came up), false when nothing
	 * went, and rejects when it failed. False, and nothing accepted: a start
	 * while another start or resume of the task is in flight.
	 */
	accept(
		task: number,
		label: string,
		start: () => Promise<boolean>,
		kind: MemberRunKind = "send",
	): boolean {
		if (kind === "start") {
			const other = this.inFlightStart(task);
			if (other !== undefined) {
				this.ports.log?.(
					`[run.start] %${String(task)}: ${label} refused: ${other} is in flight`,
				);
				return false;
			}
		}
		this.#seq += 1;
		this.#runs.push({
			seq: this.#seq,
			task,
			label,
			kind,
			start,
			started: false,
		});
		this.pump();
		return true;
	}

	/**
	 * Words sent into `task`'s open agent outside the limiter (an
	 * instruction goes even while it works) and taken: held as a run handed
	 * over, until its agent is seen at work.
	 */
	handed(task: number, label: string): void {
		this.#seq += 1;
		this.#runs.push({
			seq: this.#seq,
			task,
			label,
			kind: "send",
			start: () => Promise.resolve(true),
			started: true,
			handedAt: this.ports.now(),
		});
	}

	/** The start or resume of `task` in flight, by its label; undefined: none. */
	inFlightStart(task: number): string | undefined {
		return this.#runs.find((one) => one.task === task && one.kind === "start")
			?.label;
	}

	/** Whether a run of `task` is accepted or running. */
	working(task: number): boolean {
		return this.#runs.some((one) => one.task === task);
	}

	/** The tasks counted against the limit now. */
	#counted(): Set<number> {
		const counted = new Set(this.ports.busy());
		for (const one of this.#runs) if (one.started) counted.add(one.task);
		return counted;
	}

	/** The counts the header shows: running of the limit, and all accepted. */
	counts(): {
		readonly running: number;
		readonly limit: number;
		readonly accepted: number;
	} {
		return {
			running: this.#counted().size,
			limit: this.ports.limit(),
			accepted: new Set(this.#runs.map((one) => one.task)).size,
		};
	}

	/** The runs waiting for a slot, in the order they start: for the logs. */
	waiting(): readonly { readonly task: number; readonly label: string }[] {
		return this.#waiting().map((one) => ({ task: one.task, label: one.label }));
	}

	#waiting(): Run[] {
		return this.#runs
			.filter((one) => !one.started)
			.sort(
				(a, b) =>
					this.ports.order(a.task) - this.ports.order(b.task) || a.seq - b.seq,
			);
	}

	/**
	 * Release the runs handed over whose agent was seen at work since (or
	 * whose task is done), and, logged, those unseen for `HANDOVER_MS`.
	 * Whether any went.
	 */
	settle(): boolean {
		const now = this.ports.now();
		let released = false;
		for (const run of [...this.#runs]) {
			if (run.handedAt === undefined) continue;
			const open = this.ports.open(run.task);
			const seen = open && this.ports.seen(run.task, run.handedAt);
			const late = now - run.handedAt >= HANDOVER_MS;
			if (open && !seen && !late) continue;
			if (open && !seen)
				this.ports.log?.(
					`[run.start] %${String(run.task)}: ${run.label}: handed over ${String(Math.round((now - run.handedAt) / 1000))}s ago and its agent never seen at work: released`,
				);
			this.#runs.splice(this.#runs.indexOf(run), 1);
			released = true;
		}
		return released;
	}

	/** Start every waiting run the limit allows now; a done task's go. */
	pump(): void {
		if (this.settle()) this.ports.changed?.();
		for (const run of this.#waiting()) {
			if (!this.ports.open(run.task)) {
				this.#runs.splice(this.#runs.indexOf(run), 1);
				this.ports.log?.(
					`[run.start] %${String(run.task)}: ${run.label} dropped: the task is done`,
				);
				continue;
			}
			const counted = this.#counted();
			if (
				!counted.has(run.task) &&
				!this.ports.pinned(run.task) &&
				counted.size >= this.ports.limit()
			)
				continue;
			this.#start(run);
		}
	}

	#start(run: Run): void {
		run.started = true;
		this.ports.log?.(`[run.start] %${String(run.task)}: ${run.label}`);
		const finish = (handed: boolean): void => {
			// Taken: held until its agent is seen at work (`settle`).
			if (handed) run.handedAt = this.ports.now();
			else {
				const at = this.#runs.indexOf(run);
				if (at >= 0) this.#runs.splice(at, 1);
			}
			this.pump();
			this.ports.changed?.();
		};
		let begun: Promise<boolean>;
		try {
			begun = run.start();
		} catch (error: unknown) {
			begun = Promise.reject(error);
		}
		void begun.then(
			(handed) => {
				finish(handed);
			},
			() => {
				finish(false);
			},
		);
	}
}
