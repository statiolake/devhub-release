/**
 * `run_background` for members' runs (`docs/orchestrator.md`, "Concurrency:
 * `run_background`"): the one limiter of members' turns — a start, a resume, an
 * event told. A leader turn goes through the fork pool's cap (`forks.ts`), the
 * other half of the same function.
 * - **In the plan order**: the waiting runs start by their task's place
 *   (`order`), then by when they were accepted.
 * - **Past the limit, counted once handed.** A run that starts past the limit
 *   (an instruction: it goes even while the member works) starts at once, and
 *   counts only once its words were taken.
 * - **Which words are on their way** (`fields`): a run says what it carries, so
 *   the loop never sends the same words twice meanwhile.
 * - **At most one start or resume of a task in flight**, from anyone: accepted,
 *   started, or handed over and not seen yet. `accept` is the one place that
 *   holds it.
 */

import type { TaskId, WorkspaceId } from "../../model/ids.js";
import type { MemberRunField } from "../../model/taskMoment.js";
import {
	Handovers,
	startOf,
	type HandoverPorts,
	type WriteAt,
} from "./handover.js";
import type { TaskPlan } from "./taskPlan.js";

/** A start or resume of the task's agent, or words sent into its open one. */
export type MemberRunKind = "start" | "send";

export interface MemberRunPorts extends HandoverPorts {
	/** The limit now (`runningCap`). */
	readonly limit: () => number;
	/** The open tasks an agent of which is at work now. */
	readonly busy: () => ReadonlySet<TaskId>;
	/**
	 * Whether a task waits on someone, as the agents are when a count begins
	 * (`Members.waitsOnPerson`).
	 */
	readonly waits: () => (taskId: TaskId) => boolean;
	readonly pinned: TaskPlan["pinned"];
	/** The task's place in the plan order (lower: first). */
	readonly order: (taskId: TaskId) => number;
	/** Something started or finished: the loop looks again. */
	readonly changed: () => void;
}

export interface Run {
	readonly seq: number;
	readonly taskId: TaskId;
	readonly label: string;
	readonly kind: MemberRunKind;
	/** The words it carries; absent: none of the task's fields (a start). */
	readonly field?: MemberRunField;
	readonly pastLimit: boolean;
	/** The Workspace prepared for it, by id (a start). */
	readonly workspaceId?: WorkspaceId;
	/**
	 * Resolves once the agent took the words, or as nothing went. Rejects when it
	 * failed.
	 */
	readonly start: () => Promise<Handed>;
	started: boolean;
}

/** What went of a run. */
export type Handed =
	| { readonly kind: "nothing" }
	| { readonly kind: "started" }
	| { readonly kind: "written"; readonly at: WriteAt };

export class MemberRuns {
	readonly #runs: Run[] = [];
	readonly #handed: Handovers;
	#seq = 0;

	constructor(private readonly ports: MemberRunPorts) {
		this.#handed = new Handovers(ports);
	}

	/**
	 * Accept a run for `task`: it starts now when the limit allows, else when it
	 * does. False, and nothing accepted: a start while another start or resume of
	 * the task is in flight.
	 */
	accept(
		taskId: TaskId,
		label: string,
		start: Run["start"],
		kind: MemberRunKind = "send",
		carries: Partial<Pick<Run, "field" | "pastLimit" | "workspaceId">> = {},
	): boolean {
		if (kind === "start") {
			const other = this.inFlightStart(taskId);
			if (other !== undefined) {
				this.ports.log(
					`[run.start] ${this.ports.markOf(taskId)}: ${label} refused: ${other} is in flight`,
				);
				return false;
			}
		}
		this.#seq += 1;
		this.#runs.push({
			seq: this.#seq,
			taskId,
			label,
			kind,
			...(carries.field === undefined ? {} : { field: carries.field }),
			pastLimit: carries.pastLimit === true,
			...(carries.workspaceId === undefined
				? {}
				: { workspaceId: carries.workspaceId }),
			start,
			started: false,
		});
		this.pump();
		return true;
	}

	/** The task's words on their way to its member now: accepted, or running. */
	fields(taskId: TaskId): ReadonlySet<MemberRunField> {
		const fields = new Set<MemberRunField>();
		for (const one of this.#runs)
			if (one.taskId === taskId && one.field !== undefined)
				fields.add(one.field);
		return fields;
	}

	/** Whether words of `task` were taken and its agent's facts do not read them yet. */
	handedOver(taskId: TaskId): boolean {
		return this.#handed.tasks().includes(taskId);
	}

	inFlightStart(taskId: TaskId): string | undefined {
		return startOf(this.#runs, taskId) ?? this.#handed.startOf(taskId);
	}

	/**
	 * The Workspaces prepared for a start that has not come up yet, each with the
	 * task it is for.
	 */
	startsIn(): ReadonlyMap<WorkspaceId, TaskId> {
		return new Map(
			this.#runs.flatMap((one) =>
				one.workspaceId !== undefined && this.ports.open(one.taskId)
					? [[one.workspaceId, one.taskId] as const]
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
	coming(taskId: TaskId): boolean {
		return (
			this.#runs.some(
				(one) =>
					one.taskId === taskId && (one.field !== "event" || one.started),
			) || this.handedOver(taskId)
		);
	}

	/** Whether a run of `task` is accepted, running, or handed over and not seen yet. */
	working(taskId: TaskId): boolean {
		return (
			this.#runs.some((one) => one.taskId === taskId) || this.handedOver(taskId)
		);
	}

	/** Whether `task` is held for a slot now (`TaskWire.queued`). */
	queued(taskId: TaskId): boolean {
		if (!this.#runs.some((one) => one.taskId === taskId && !one.started))
			return false;
		if (this.#runs.some((one) => one.taskId === taskId && one.started))
			return false;
		return !this.handedOver(taskId) && !this.ports.busy().has(taskId);
	}

	#counted(): Set<TaskId> {
		const counted = new Set(this.ports.busy());
		for (const one of this.#runs)
			if (one.started && !one.pastLimit) counted.add(one.taskId);
		for (const taskId of this.#handed.tasks()) counted.add(taskId);
		const waits = this.ports.waits();
		for (const taskId of counted) if (waits(taskId)) counted.delete(taskId);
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
				...this.#runs.filter((one) => !one.pastLimit).map((one) => one.taskId),
				...this.#handed.tasks(),
			]).size,
		};
	}

	/** The runs waiting for a slot, in the order they start: for the logs. */
	waiting(): readonly Pick<Run, "taskId" | "label">[] {
		return this.#waiting();
	}

	#waiting(): Run[] {
		return this.#runs
			.filter((one) => !one.started)
			.sort(
				(a, b) =>
					this.ports.order(a.taskId) - this.ports.order(b.taskId) ||
					a.seq - b.seq,
			);
	}

	settle(): boolean {
		return this.#handed.settle();
	}

	/** Start every waiting run the limit allows now; a done task's go. */
	pump(): void {
		if (this.settle()) this.ports.changed();
		for (const run of this.#waiting()) {
			if (!this.ports.open(run.taskId)) {
				this.#runs.splice(this.#runs.indexOf(run), 1);
				this.ports.log(
					`[run.start] ${this.ports.markOf(run.taskId)}: ${run.label} dropped: the task is done or being closed`,
				);
				continue;
			}
			const counted = this.#counted();
			if (
				!run.pastLimit &&
				!counted.has(run.taskId) &&
				!this.ports.pinned(run.taskId) &&
				counted.size >= this.ports.limit()
			)
				continue;
			this.#start(run);
		}
	}

	#start(run: Run): void {
		run.started = true;
		this.ports.log(
			`[run.start] ${this.ports.markOf(run.taskId)}: ${run.label}`,
		);
		const finish = (handed: Handed): void => {
			const at = this.#runs.indexOf(run);
			if (at >= 0) this.#runs.splice(at, 1);
			if (handed.kind !== "nothing")
				this.#handed.hold(
					run,
					handed.kind === "written" ? handed.at : undefined,
				);
			this.pump();
			this.ports.changed();
		};
		let begun: Promise<Handed>;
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
				finish({ kind: "nothing" });
			},
		);
	}
}
