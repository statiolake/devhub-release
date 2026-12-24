/**
 * `run_background` for members' runs (`docs/orchestrator.md`,
 * "Concurrency: `run_background`"): the one limiter of members' turns — a
 * start, a resume, an event told. It accepts a run at once and starts it
 * when its limit allows; a leader turn goes through the fork pool's cap
 * (`forks.ts`), the other half of the same function.
 *
 * - **Nothing outside can observe it.** A run accepted and not started is
 *   `working(task)` exactly as a started one is, so a task reads and behaves
 *   the same whether its run waited for a slot or not — but for the
 *   screen's Queued mark beside its state (`queued`), on the Workspace its
 *   start was prepared in too (`startsIn`). Nothing here is kept:
 *   a restart forgets the accepted runs, and the loop's next pass does again
 *   what is missing.
 * - **The limit counts tasks**: those with an agent at work (`busy`), plus
 *   those with a run started and not finished — never one that waits on
 *   someone: a usage limit's reset, a member stopped by a failure
 *   (`waits`). A task already counted starts its next run at once; a pinned
 *   task starts past the limit, and counts.
 * - **In the plan order**: the waiting runs start by their task's place
 *   (`order`), then by when they were accepted. A run of a task done or
 *   gone meanwhile never starts.
 * - **Handed over is not over.** A run whose words the agent took is held
 *   until the agent's facts read them (`handover.ts`), and counts here as
 *   it did started.
 * - **Past the limit, counted once handed.** A run that starts past the
 *   limit (an instruction: it goes even while the member works) starts at
 *   once, and counts only once its words were taken.
 * - **Which words are on their way** (`fields`): a run says what it
 *   carries, so the loop never sends the same words twice meanwhile.
 * - **At most one start or resume of a task in flight**, from anyone:
 *   accepted, started, or handed over and not seen yet. A second is refused
 *   here (`accept` returns false), the one place that holds it.
 */

import { type WorkspaceId } from "../../model/ids.js";
import type { MemberRunField } from "../../model/taskMoment.js";
import { taskMark, type TaskId } from "../../model/orchestrationIds.js";
import { Handovers, type HandoverPorts, type WriteAt } from "./handover.js";

/** A start or resume of the task's agent, or words sent into its open one. */
export type MemberRunKind = "start" | "send";

/** The task's words a run carries to its member (`resume`: after a usage limit reset). */

export interface MemberRunPorts extends HandoverPorts {
	/** Whether a task is open: a run of one done, gone or being closed never starts. */
	readonly open: (task: TaskId) => boolean;
	/** The limit now (`max_running`, at most 2 unless full). */
	readonly limit: () => number;
	/** The open tasks an agent of which is at work now. */
	readonly busy: () => ReadonlySet<TaskId>;
	/**
	 * Whether a task waits on someone, as the agents are when a count begins
	 * — a usage limit's reset
	 * (`usage_limit`), or a member stopped by a failure
	 * (docs/orchestrator.md, "Stopped members"): it holds no slot, whatever
	 * of it is busy, started or handed over.
	 */
	readonly waits: () => (task: TaskId) => boolean;
	/** Whether a task is pinned: its runs start past the limit. */
	readonly pinned: (task: TaskId) => boolean;
	/** The task's place in the plan order (lower: first). */
	readonly order: (task: TaskId) => number;
	/** Something started or finished: the loop looks again. */
	readonly changed: () => void;
}

interface Run {
	readonly seq: number;
	readonly task: TaskId;
	readonly label: string;
	readonly kind: MemberRunKind;
	/** The words it carries; absent: none of the task's fields (a start). */
	readonly field?: MemberRunField;
	/** It starts past the limit, and counts only once handed over. */
	readonly pastLimit: boolean;
	/** The Workspace prepared for it, by id (a start). */
	readonly workspace?: WorkspaceId;
	/**
	 * Resolves once the agent took the words — where they were written, or
	 * true (a start came up) — or false: nothing went.
	 */
	readonly start: () => Promise<boolean | WriteAt>;
	started: boolean;
}

export class MemberRuns {
	readonly #runs: Run[] = [];
	/** The runs whose words the agent took, until it is seen at work. */
	readonly #handed: Handovers;
	#seq = 0;

	constructor(private readonly ports: MemberRunPorts) {
		this.#handed = new Handovers(ports);
	}

	/**
	 * Accept a run for `task`: it starts now when the limit allows, else
	 * when it does. `start` resolves when the run has been handed over —
	 * where the agent's conversation took the words (`WriteAt`), or true
	 * (the start came up) — false when nothing went, and rejects when it
	 * failed. False, and nothing accepted: a start while another start or
	 * resume of the task is in flight.
	 */
	accept(
		task: TaskId,
		label: string,
		start: () => Promise<boolean | WriteAt>,
		kind: MemberRunKind = "send",
		carries: {
			readonly field?: MemberRunField;
			readonly pastLimit?: boolean;
			readonly workspace?: WorkspaceId;
		} = {},
	): boolean {
		if (kind === "start") {
			const other = this.inFlightStart(task);
			if (other !== undefined) {
				this.ports.log(
					`[run.start] ${taskMark(task)}: ${label} refused: ${other} is in flight`,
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
			...(carries.field === undefined ? {} : { field: carries.field }),
			pastLimit: carries.pastLimit === true,
			...(carries.workspace === undefined
				? {}
				: { workspace: carries.workspace }),
			start,
			started: false,
		});
		this.pump();
		return true;
	}

	/** The task's words on their way to its member now: accepted, or running. */
	fields(task: TaskId): ReadonlySet<MemberRunField> {
		const fields = new Set<MemberRunField>();
		for (const one of this.#runs)
			if (one.task === task && one.field !== undefined) fields.add(one.field);
		return fields;
	}

	/** Whether words of `task` were taken and its agent's facts do not read them yet. */
	handedOver(task: TaskId): boolean {
		return this.#handed.tasks().includes(task);
	}

	/** The start or resume of `task` in flight, by its label; undefined: none. */
	inFlightStart(task: TaskId): string | undefined {
		return (
			this.#runs.find((one) => one.task === task && one.kind === "start")
				?.label ?? this.#handed.startOf(task)
		);
	}

	/**
	 * The Workspaces prepared for a start that has not come up yet, waiting or
	 * running, each with the task it is for. The start holds its Workspace
	 * open: no sweep closes it meanwhile. A task done or being closed starts
	 * nothing, and holds none.
	 */
	startsIn(): ReadonlyMap<WorkspaceId, TaskId> {
		return new Map(
			this.#runs.flatMap((one) =>
				one.workspace !== undefined && this.ports.open(one.task)
					? [[one.workspace, one.task] as const]
					: [],
			),
		);
	}

	/**
	 * Whether `task`'s member is about to run by DevHub: a run accepted or
	 * running, or words handed over and not seen yet — but an event not
	 * started, which is dropped when its turn comes if the task is no longer
	 * quiescent then (its member reported meanwhile, a draft written).
	 */
	coming(task: TaskId): boolean {
		return (
			this.#runs.some(
				(one) => one.task === task && (one.field !== "event" || one.started),
			) || this.handedOver(task)
		);
	}

	/** Whether a run of `task` is accepted, running, or handed over and not seen yet. */
	working(task: TaskId): boolean {
		return this.#runs.some((one) => one.task === task) || this.handedOver(task);
	}

	/**
	 * Whether `task` is held for a slot now: a run of it accepted and not
	 * started, and nothing of it running — no agent of it at work, no run
	 * started, no words handed over. Read off the same facts as the count
	 * (`#counted`), for the screen alone (`TaskWire.queued`): the task is
	 * 処理中 all the same, and is handled as one.
	 */
	queued(task: TaskId): boolean {
		if (!this.#runs.some((one) => one.task === task && !one.started))
			return false;
		if (this.#runs.some((one) => one.task === task && one.started))
			return false;
		return !this.handedOver(task) && !this.ports.busy().has(task);
	}

	/**
	 * The tasks counted against the limit now. A task that waits on someone
	 * (`waits`: a usage limit's reset, a member stopped by a failure) is
	 * never one: its member stopped and holds no slot (the one rule,
	 * docs/orchestrator.md "Usage limits", "Stopped members").
	 */
	#counted(): Set<TaskId> {
		const counted = new Set(this.ports.busy());
		for (const one of this.#runs)
			if (one.started && !one.pastLimit) counted.add(one.task);
		for (const task of this.#handed.tasks()) counted.add(task);
		const waits = this.ports.waits();
		for (const task of counted) if (waits(task)) counted.delete(task);
		return counted;
	}

	/**
	 * The counts the header shows: running of the limit, and all accepted. A
	 * run past the limit shows in neither until it is handed over.
	 */
	counts(): {
		readonly running: number;
		readonly limit: number;
		readonly accepted: number;
	} {
		return {
			running: this.#counted().size,
			limit: this.ports.limit(),
			accepted: new Set([
				...this.#runs.filter((one) => !one.pastLimit).map((one) => one.task),
				...this.#handed.tasks(),
			]).size,
		};
	}

	/** The runs waiting for a slot, in the order they start: for the logs. */
	waiting(): readonly { readonly task: TaskId; readonly label: string }[] {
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

	/** Release the runs handed over that are over (`Handovers.settle`). Whether any went. */
	settle(): boolean {
		return this.#handed.settle();
	}

	/** Start every waiting run the limit allows now; a done task's go. */
	pump(): void {
		if (this.settle()) this.ports.changed();
		for (const run of this.#waiting()) {
			if (!this.ports.open(run.task)) {
				this.#runs.splice(this.#runs.indexOf(run), 1);
				this.ports.log(
					`[run.start] ${taskMark(run.task)}: ${run.label} dropped: the task is done or being closed`,
				);
				continue;
			}
			const counted = this.#counted();
			if (
				!run.pastLimit &&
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
		this.ports.log(`[run.start] ${taskMark(run.task)}: ${run.label}`);
		const finish = (handed: boolean | WriteAt): void => {
			const at = this.#runs.indexOf(run);
			if (at >= 0) this.#runs.splice(at, 1);
			// Taken: held until its agent's facts read it (`handover.ts`).
			if (handed !== false)
				this.#handed.hold(
					run.task,
					run.label,
					run.kind,
					handed === true ? undefined : handed,
				);
			this.pump();
			this.ports.changed();
		};
		let begun: Promise<boolean | WriteAt>;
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
