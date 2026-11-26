/**
 * The tasks and their escalations, and which agent is the orchestrator, on
 * disk.
 *
 * One file per profile, `<userData>/devhub/orchestrator-tasks.json`,
 * written whole and atomically (a temporary file renamed over it) after
 * every change, so a crash leaves the last change or the one before it,
 * never half of one. Kept apart from `state.json` on purpose: that file is
 * the window's arrangement, refused whole when it does not read; the
 * person's answers are worth more than that, and a DevHub that cannot read
 * this one moves it aside (`.corrupt`) and says so.
 *
 * **From before tasks.** When there is no tasks file yet, the files of the
 * escalation-only design beside it (`escalations.json`, the work records,
 * memos and requests) are converted once (`model/taskMigration.ts`), the
 * new file written, and the old ones moved aside as `<name>.migrated` (the
 * priorities' file too, unread: tasks have no priority).
 *
 * **From version 1.** A file of the design before the plan (a stored
 * status, waits with `--until`) is converted once on load
 * (`migrateTasksV1`): written as version 2, the old one moved aside as
 * `orchestrator-tasks.json.v1.migrated`.
 *
 * Every change goes through the pure operations in `model/tasks.ts`,
 * `model/plan.ts`, `model/escalations.ts` and `model/escalationRules.ts`;
 * this class numbers, keeps the rules that span tasks (an agent is bound
 * to one open task at most), writes and tells.
 */

import type { TaskReview } from "../../model/reviewLoop.js";
import type { LinkPlace } from "../../model/tasks.js";
import {
	existsSync,
	mkdirSync,
	readFileSync,
	renameSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import {
	EscalationError,
	isPending,
	resolveEscalation,
	returnEscalation,
	withdrawEscalation,
	type Escalation,
	type EscalationAnsweredBy,
	type NewEscalation,
} from "../../model/escalations.js";
import {
	EMPTY_TASKS,
	TASKS_FILE_VERSION,
	bindAgent,
	completeTask,
	createTask,
	editTask,
	autoLinkTask,
	linkTask,
	observedAgent,
	DEFAULT_DEADLINE_MS,
	planOf,
	setDeadline,
	tasksFromJson,
	unbindAgent,
	markWorked,
	pickTaskAgent,
	type TaskAgent,
	type TaskAgentPick,
	unlinkTask,
	withEdges,
	withGateMet,
	withoutEmptyGates,
	latestMoment,
	withoutEdges,
	type LiveTaskAgent,
	type NewTask,
	type QueuedStart,
	type Task,
	type TaskEdit,
	type TasksFile,
} from "../../model/tasks.js";
import {
	migrateOldFiles,
	migrateTasksV1,
	type OldFiles,
} from "../../model/taskMigration.js";
import {
	GATE_CONDITIONS_MAX,
	GateConditionError,
	checkedGate,
	type GateCondition,
	type ItemChange,
	type Satisfier,
} from "../../model/gateConditions.js";
import {
	PlanError,
	gateRef,
	isTaskRef,
	refId,
	taskRef,
	type Gate,
	type NodeRef,
	type PlanEdge,
	type Ownership,
} from "../../model/plan.js";
import {
	activateWaiting,
	releaseScreened,
	answerInFile,
	raiseEscalation,
	refuseGatesOnAsked,
	withdrawMoved,
	type AnswerOutcome,
	type BranchHeads,
	type RaiseOptions,
} from "../../model/escalationRules.js";

/** A task as `task new` asks for one: with its place in the plan. */
export interface NewPlannedTask extends NewTask {
	/** It comes after these (`--after`). */
	readonly after?: readonly NodeRef[];
	/** These come after it (`--before`). */
	readonly before?: readonly NodeRef[];
	/** Its own deadline (`--deadline`), epoch ms. */
	readonly deadline?: number;
	/**
	 * Where it goes in the plan order (`--rank-at N`, `--rank-before T`,
	 * `--rank-after T`); absent: at the end.
	 */
	readonly rank?: PlanRank;
}

export type { PlanRank } from "../../model/plan.js";
import type { PlanRank } from "../../model/plan.js";

/** A gate as `task gate new` asks for one. */
export interface NewGate {
	readonly conditions: readonly GateCondition[];
	readonly by: Satisfier | undefined;
	/** The nodes it holds (at least one). */
	readonly before: readonly NodeRef[];
	readonly after?: readonly NodeRef[];
	readonly note?: string;
	readonly expectMs?: number;
	readonly expectAt?: number;
}

export interface TaskStoreIo {
	readonly exists: (path: string) => boolean;
	readonly read: (path: string) => string;
	readonly write: (path: string, text: string) => void;
	readonly moveAside: (path: string, to: string) => void;
	/**
	 * When the file is written after a change: a burst of changes (an
	 * agent's turns flipping, a projection that brings several entries up to
	 * date) is one write, `TASKS_WRITE_DELAY_MS` after the first, not one
	 * whole-file serialisation and write each on main's thread. Absent: at
	 * once (tests that read the file back).
	 */
	readonly later?: (write: () => void) => void;
}

/** A change waits at most this long to be written (`flush` writes it at once: quit). */
export const TASKS_WRITE_DELAY_MS = 500;

const DISK: TaskStoreIo = {
	exists: existsSync,
	read: (path) => readFileSync(path, "utf8"),
	write: (path, text) => {
		mkdirSync(dirname(path), { recursive: true });
		const temporary = `${path}.${String(process.pid)}.tmp`;
		writeFileSync(temporary, text, { mode: 0o600 });
		renameSync(temporary, path);
	},
	moveAside: renameSync,
	later: (write) => {
		setTimeout(write, TASKS_WRITE_DELAY_MS).unref();
	},
};

export const TASKS_FILE = "orchestrator-tasks.json";

/** The files of the design before tasks, by what `migrateOldFiles` calls them. */
export const OLD_FILES: Readonly<Record<keyof OldFiles, string>> = {
	escalations: "escalations.json",
	work: "orchestrator-work.json",
	memos: "orchestrator-memos.json",
	requests: "orchestrator-requests.json",
};

/**
 * `agent keep`'s file and the priorities': nothing reads them now; moved
 * aside with the rest.
 */
const RETIRED_FILES = [
	"orchestrator-kept.json",
	"orchestrator-priorities.json",
];

/**
 * Refused: a gate in `ids` whose satisfier is the task it holds or one
 * after it (`Plan.selfHeld`): it would hold nothing.
 */
function refuseSelfHeld(
	file: TasksFile,
	ids: readonly number[],
	ownership?: Ownership,
): void {
	const plan = planOf(file, ownership);
	for (const id of ids) {
		const why = plan.selfHeld(id);
		if (why !== undefined)
			throw new PlanError(
				`gate=${String(id)} would deadlock: ${why}. Name who else makes it true (--by). Nothing was changed.`,
			);
	}
}

/**
 * The gate rule (`Plan.gateRefusal`), for gates in `ids` being added or
 * put before more work: each task a gate holds is blocked by its cards, or
 * has none; `changed:` only outside its own cards.
 */
export function refuseGates(
	file: TasksFile,
	ids: readonly number[],
	ownership?: Ownership,
): void {
	const plan = planOf(file, ownership);
	for (const id of ids) {
		const why = plan.gateRefusal(id);
		if (why !== undefined) throw new PlanError(gateRuleWords(id, why));
	}
}

/** A refusal of the gate rule, in words: what failed, how to meet it, what else to do. */
export function gateRuleWords(id: number, why: string): string {
	return `gate=${String(id)} is refused: ${why}. A gate may be added only for a task that is blocked (every card of its lane set — its Issues and pull requests, and what they reach — in a blocked lane ([orchestrator.github] blocked_lanes) or closed, at least one blocked) or that has no card at all. It takes cmd:, external:, time: and changed: (changed: only on an Issue or pull request outside the task's own cards), and --expect. Otherwise do not wait: keep working on the task, or escalate (task.escalate) only if the next step is irreversible. Nothing was changed.`;
}

/** A dry run reached its first write: every check passed (`TaskStore.dryRun`). */
export class DryRunPassed extends Error {
	override readonly name = "DryRunPassed";
}

/** The ids of the stored gates with a `lane-left:` condition (gone: deleted on load). */
function laneGateIds(parsed: unknown): number[] {
	const gates =
		typeof parsed === "object" && parsed !== null
			? (parsed as Record<string, unknown>)["gates"]
			: undefined;
	if (!Array.isArray(gates)) return [];
	return gates.flatMap((one: unknown) => {
		if (typeof one !== "object" || one === null) return [];
		const record = one as Record<string, unknown>;
		const conditions = record["conditions"];
		return Array.isArray(conditions) &&
			conditions.some(
				(each: unknown) =>
					typeof each === "object" &&
					each !== null &&
					(each as Record<string, unknown>)["kind"] === "lane-left",
			) &&
			typeof record["id"] === "number"
			? [record["id"]]
			: [];
	});
}

/**
 * Where the store's closed escalations go (`OrchestratorService`: the
 * decision log). Once one is set, the store keeps only the pending
 * escalations: each one that closes is recorded here and removed, in the
 * same change.
 */
export interface ClosedEscalations {
	/** Each escalation that closed, as it closed; called before it leaves. */
	record(closed: readonly Escalation[]): void;
	/** Task `taskId`'s closed escalations, oldest first. */
	of(taskId: number): readonly Escalation[];
}

/**
 * `file` without its closed escalations. A waiting one's `after` loses
 * those that were answered (satisfied); a withdrawn one stays named, so
 * `activateWaiting` withdraws what rested on it, as before.
 */
export function withoutClosed(file: TasksFile): {
	readonly file: TasksFile;
	readonly closed: readonly Escalation[];
} {
	const closed = file.escalations.filter((one) => !isPending(one));
	if (closed.length === 0) return { file, closed };
	const answered = new Set(
		closed.filter((one) => one.answer !== undefined).map((one) => one.id),
	);
	return {
		closed,
		file: {
			...file,
			escalations: file.escalations
				.filter(isPending)
				.map((one) =>
					one.after === undefined || !one.after.some((id) => answered.has(id))
						? one
						: afterWithout(one, answered),
				),
		},
	};
}

function afterWithout(
	one: Escalation,
	answered: ReadonlySet<number>,
): Escalation {
	const after = one.after!.filter((id) => !answered.has(id));
	if (after.length > 0) return { ...one, after };
	const { after: _gone, ...rest } = one;
	return rest;
}

/**
 * Where the store's done tasks go (`OrchestratorService`: the decision
 * log). Once one is set, a done task nothing open still reads is recorded
 * here and removed, in the same change (`withoutDone`).
 */
export interface ClosedTasks {
	/** Each done task let go, as it was; called before it leaves. */
	record(done: readonly Task[]): void;
	/** Done task `id` from the record, once it has left. */
	of(id: number): Task | undefined;
}

/**
 * `file` without the done tasks nothing open reads any more. A done task
 * stays while an open task or a gate comes after it (its finish is what
 * frees them: `freedBy`, a gate's armed time), while a gate names it or
 * one of its agents as its satisfier, or while a question is still pending
 * on it. A task let go takes its edges and its place in the queue with it:
 * an edge from it was satisfied, one into it ends at something finished.
 */
export function withoutDone(file: TasksFile): {
	readonly file: TasksFile;
	readonly closed: readonly Task[];
} {
	const open = new Set<number>();
	for (const one of file.tasks) if (one.done === undefined) open.add(one.id);
	if (open.size === file.tasks.length) return { file, closed: [] };
	const kept = new Set<number>();
	for (const edge of file.edges)
		if (
			isTaskRef(edge.from) &&
			(!isTaskRef(edge.to) || open.has(refId(edge.to)))
		)
			kept.add(refId(edge.from));
	const satisfierAgents = new Set<string>();
	for (const gate of file.gates)
		if (gate.by.kind === "task") kept.add(gate.by.task);
		else if (gate.by.kind === "agent") satisfierAgents.add(gate.by.agentId);
	for (const one of file.escalations) if (isPending(one)) kept.add(one.taskId);
	const closed = file.tasks.filter(
		(one) =>
			one.done !== undefined &&
			!kept.has(one.id) &&
			!one.agents.some((agent) => satisfierAgents.has(agent.agentId)),
	);
	if (closed.length === 0) return { file, closed };
	const gone = new Set(closed.map((one) => one.id));
	const held = (ref: NodeRef) => !isTaskRef(ref) || !gone.has(refId(ref));
	return {
		closed,
		file: {
			...file,
			tasks: file.tasks.filter((one) => !gone.has(one.id)),
			edges: file.edges.filter((edge) => held(edge.from) && held(edge.to)),
			...(file.queue === undefined
				? {}
				: { queue: file.queue.filter((id) => !gone.has(id)) }),
		},
	};
}

export class TaskStore {
	#file: TasksFile;
	/** Where closed escalations go; unset, they stay (a store on its own: tests). */
	#closed: ClosedEscalations | undefined;

	/**
	 * Closed escalations recorded in `history` and removed from now on —
	 * those in the file already too, once, now.
	 */
	keepClosedIn(history: ClosedEscalations): void {
		this.#closed = history;
		if (this.#file.escalations.some((one) => !isPending(one)))
			this.#commit(this.#file);
	}

	/** Where done tasks go; unset, they stay (a store on its own: tests). */
	#done: ClosedTasks | undefined;

	/**
	 * Done tasks recorded in `history` and removed from now on, once
	 * nothing open reads them (`withoutDone`) — those in the file already
	 * too, once, now.
	 */
	keepDoneIn(history: ClosedTasks): void {
		this.#done = history;
		if (withoutDone(this.#file).closed.length > 0) this.#commit(this.#file);
	}
	/** Which items are the person's, as GitHub was last read. */
	#assignedToMe: Ownership | undefined;

	/** Where the gate rule reads assignment, units and lanes from (`Plan.gateRefusal`). */
	setAssignment(ownership: Ownership): void {
		this.#assignedToMe = ownership;
	}
	readonly #listeners = new Set<() => void>();
	/** A change not written yet; written by the write `later` holds, or `flush`. */
	#unwritten = false;

	private constructor(
		private readonly path: string | undefined,
		private readonly io: TaskStoreIo,
		file: TasksFile,
	) {
		this.#file = file;
	}

	/** Nothing on disk: for a DevHub that has not found its user data, and tests. */
	static inMemory(file: TasksFile = EMPTY_TASKS): TaskStore {
		return new TaskStore(undefined, DISK, file);
	}

	/**
	 * The store in `folder`, empty when there is nothing there yet, converted
	 * once from the files before tasks when they are there and it is not. A
	 * file that does not read is moved to `<path>.corrupt` and the store
	 * starts empty; `refused` says so, for the person; `migrated` says what
	 * was converted.
	 */
	static load(
		folder: string,
		io: TaskStoreIo = DISK,
		now: number = Date.now(),
	): {
		readonly store: TaskStore;
		readonly refused: string | undefined;
		readonly migrated?: string;
	} {
		const path = join(folder, TASKS_FILE);
		if (!io.exists(path)) return TaskStore.#migrate(folder, path, io, now);
		try {
			const parsed: unknown = JSON.parse(io.read(path));
			if (
				typeof parsed === "object" &&
				parsed !== null &&
				(parsed as Record<string, unknown>)["version"] === 1
			) {
				const converted = migrateTasksV1(parsed, now);
				const aside = `${path}.v1.migrated`;
				io.moveAside(path, aside);
				const store = new TaskStore(path, io, converted.file);
				store.#commit(converted.file);
				store.flush();
				return {
					store,
					refused: undefined,
					migrated: `the tasks file was converted to the plan (version 2): no stored status, ${String(converted.gates)} gates and ${String(converted.edges)} edges made from the 待機 tasks' waits; the old file was moved aside as ${aside}.`,
				};
			}
			const file = tasksFromJson(parsed);
			// Lane gates (`lane-left:`) are gone: a stored one is deleted.
			const laneGates = laneGateIds(parsed);
			if (laneGates.length > 0) {
				const store = new TaskStore(path, io, file);
				store.#commit(file);
				store.flush();
				return {
					store,
					refused: undefined,
					migrated: `lane gates are gone: ${laneGates.map((id) => `gate=${String(id)}`).join(", ")} (lane-left:) deleted on load. A task whose cards are parked in a quiet lane waits by itself now, with no gate.`,
				};
			}
			return { store: new TaskStore(path, io, file), refused: undefined };
		} catch (error: unknown) {
			if (
				!(
					error instanceof SyntaxError ||
					error instanceof EscalationError ||
					error instanceof PlanError
				)
			)
				throw error;
			const aside = `${path}.corrupt`;
			io.moveAside(path, aside);
			return {
				store: new TaskStore(path, io, EMPTY_TASKS),
				refused: `${path} could not be read (${error.message}); it was moved to ${aside}, and the board starts empty.`,
			};
		}
	}

	static #migrate(
		folder: string,
		path: string,
		io: TaskStoreIo,
		now: number,
	): {
		readonly store: TaskStore;
		readonly refused: string | undefined;
		readonly migrated?: string;
	} {
		const old: Record<string, unknown> = {};
		const found: string[] = [];
		const unread: string[] = [];
		for (const [key, name] of Object.entries(OLD_FILES)) {
			const at = join(folder, name);
			if (!io.exists(at)) continue;
			found.push(at);
			try {
				old[key] = JSON.parse(io.read(at));
			} catch {
				unread.push(name);
			}
		}
		if (found.length === 0)
			return {
				store: new TaskStore(path, io, EMPTY_TASKS),
				refused: undefined,
			};
		const file = migrateOldFiles(old as OldFiles, now);
		const store = new TaskStore(path, io, file);
		store.#commit(file);
		store.flush();
		for (const at of [
			...found,
			...RETIRED_FILES.map((name) => join(folder, name)).filter((at) =>
				io.exists(at),
			),
		])
			io.moveAside(at, `${at}.migrated`);
		const open = file.tasks.filter((one) => one.done === undefined).length;
		return {
			store,
			refused:
				unread.length === 0
					? undefined
					: `${unread.join(", ")} could not be read and was left out of the conversion to tasks (moved aside as .migrated).`,
			migrated: `the orchestrator's escalations, work records, memos and requests were converted to ${String(file.tasks.length)} tasks (${String(open)} open) and ${String(file.escalations.length)} escalations; the old files were moved aside as .migrated.`,
		};
	}

	// --- reading -----------------------------------------------------------------

	tasks(): readonly Task[] {
		return this.#file.tasks;
	}

	escalations(): readonly Escalation[] {
		return this.#file.escalations;
	}

	/**
	 * Task `id`: held, or done and let go, from its record (`keepDoneIn`).
	 * `tasks()` is the held ones alone: what every pass over the board reads.
	 */
	task(id: number): Task | undefined {
		return this.#file.tasks.find((one) => one.id === id) ?? this.closedTask(id);
	}

	/**
	 * Done task `id`, let go of: ids are given in order (`nextTask`), so one
	 * below the counter that the store no longer holds was done and removed.
	 */
	closedTask(id: number): Task | undefined {
		if (
			this.#done === undefined ||
			!Number.isInteger(id) ||
			id < 1 ||
			id >= this.#file.nextTask
		)
			return undefined;
		return this.#file.tasks.some((one) => one.id === id)
			? undefined
			: this.#done.of(id);
	}

	/** The one with `id`, or the sentence that says there is none. */
	requireTask(id: number): Task {
		const found = this.task(id);
		if (found === undefined)
			throw new EscalationError(
				`there is no task #${String(id)}. Run 'devhub --tell task list'.`,
			);
		return found;
	}

	escalation(id: number): Escalation | undefined {
		return this.#file.escalations.find((one) => one.id === id);
	}

	requireEscalation(id: number): Escalation {
		const found = this.escalation(id);
		if (found === undefined)
			throw new EscalationError(
				this.wasClosed(id)
					? `esc=${String(id)} is already closed: nothing changed (its question and answer are in the decision log: decisions search esc=${String(id)}).`
					: `there is no escalation #${String(id)}. Run 'devhub --tell escalation list'.`,
			);
		return found;
	}

	/**
	 * Whether `id` was an escalation that is closed now: ids are given in
	 * order (`nextEscalation`), so one below the counter that the store no
	 * longer holds was closed and removed.
	 */
	wasClosed(id: number): boolean {
		return (
			Number.isInteger(id) &&
			id >= 1 &&
			id < this.#file.nextEscalation &&
			!this.#file.escalations.some((one) => one.id === id && isPending(one))
		);
	}

	/** A task's escalations, oldest first. */
	escalationsOf(taskId: number): readonly Escalation[] {
		return this.#file.escalations.filter((one) => one.taskId === taskId);
	}

	/** The open task `agentId` is bound to, if any. */
	taskOfAgent(agentId: string): Task | undefined {
		return this.#file.tasks.find(
			(one) =>
				one.done === undefined &&
				one.agents.some((agent) => agent.agentId === agentId),
		);
	}

	/** The id the next task gets. */
	get nextTaskId(): number {
		return this.#file.nextTask;
	}

	get nextEscalationId(): number {
		return this.#file.nextEscalation;
	}

	get orchestratorAgentId(): string | undefined {
		return this.#file.orchestratorAgentId;
	}

	setOrchestrator(agentId: string | undefined): void {
		if (agentId === this.#file.orchestratorAgentId) return;
		const { orchestratorAgentId: _old, ...rest } = this.#file;
		this.#commit(
			agentId === undefined ? rest : { ...rest, orchestratorAgentId: agentId },
		);
	}

	/** When the last review went to the orchestrator (`TasksFile.reviewedAt`). */
	get reviewedAt(): number | undefined {
		return this.#file.reviewedAt;
	}

	setReviewedAt(at: number): void {
		if (at === this.#file.reviewedAt) return;
		this.#commit({ ...this.#file, reviewedAt: at });
	}

	/** The run queue's order as the orchestrator set it (`TasksFile.queue`). */
	get queue(): readonly number[] {
		return this.#file.queue ?? [];
	}

	/**
	 * The plan order: every open task, once — the one priority list the run
	 * queue and the graph's roots read. What
	 * `task order` and `task new --rank-…` set first, then any open task not
	 * placed yet (made before the list was kept), by id.
	 */
	get planOrder(): readonly number[] {
		const open = this.#file.tasks
			.filter((one) => one.done === undefined)
			.map((one) => one.id);
		const isOpen = new Set(open);
		const placed = new Set(
			(this.#file.queue ?? []).filter((id) => isOpen.has(id)),
		);
		return [
			...placed,
			...open.filter((id) => !placed.has(id)).sort((a, b) => a - b),
		];
	}

	/** Where `rank` puts a new task in `order`: its index; refused on a task not in it. */
	#rankIndex(order: readonly number[], rank: PlanRank | undefined): number {
		if (rank === undefined) return order.length;
		if ("at" in rank) {
			if (!Number.isInteger(rank.at) || rank.at < 1)
				throw new PlanError(`--rank-at takes a position from 1.`);
			return Math.min(order.length, rank.at - 1);
		}
		const id = "before" in rank ? rank.before : rank.after;
		const at = order.indexOf(id);
		if (at < 0)
			throw new PlanError(
				`task #${String(id)} is not an open task: there is no place next to it.`,
			);
		return "before" in rank ? at : at + 1;
	}

	/**
	 * `task order T1 T2 …`: these to the front of the run queue, in this
	 * order; the rest keep theirs after them. Refused on a task that is not
	 * open.
	 */
	orderQueue(ids: readonly number[]): readonly number[] {
		for (const id of ids) {
			const task = this.requireTask(id);
			if (task.done !== undefined)
				throw new PlanError(`task #${String(id)} is done: it is in no queue.`);
		}
		const front = [...new Set(ids)];
		const rest = this.planOrder.filter((one) => !front.includes(one));
		const queue = [...front, ...rest];
		this.#commit({ ...this.#file, queue });
		return queue;
	}

	/** Called after every change, once it is on disk. */
	onChange(listener: () => void): () => void {
		this.#listeners.add(listener);
		return () => {
			this.#listeners.delete(listener);
		};
	}

	// --- tasks -------------------------------------------------------------------

	/** The file as it stands: what the plan and the rules read. */
	get file(): TasksFile {
		return this.#file;
	}

	/**
	 * A new task, placed in the plan: after `after`, before `before` (an
	 * edge that would close a cycle refuses the whole), with its deadline,
	 * whose denominators are frozen now.
	 */
	createTask(request: NewPlannedTask, now: number): Task {
		const id = this.#file.nextTask;
		const order = [...this.planOrder];
		order.splice(this.#rankIndex(order, request.rank), 0, id);
		const made = createTask(id, request, now);
		let file: TasksFile = {
			...this.#file,
			nextTask: id + 1,
			tasks: [...this.#file.tasks, made],
			queue: order,
		};
		file = withEdges(
			file,
			[
				...(request.after ?? []).map((from) => ({ from, to: taskRef(id) })),
				...(request.before ?? []).map((to) => ({ from: taskRef(id), to })),
			],
			now,
		);
		// A gate put before the new task is checked as one added.
		refuseGates(
			file,
			(request.after ?? []).filter((one) => !isTaskRef(one)).map(refId),
			this.#assignedToMe,
		);
		if (request.deadline !== undefined)
			file = deadlineIn(file, id, request.deadline, now);
		// The one place a task is made: whatever made it (`task new`, the
		// person's request, `issue assign`), it is never unplaced.
		else if (planOf(file).unplaced().includes(id))
			file = deadlineIn(file, id, now + DEFAULT_DEADLINE_MS, now);
		this.#commit(file);
		return this.requireTask(id);
	}

	edit(id: number, edit: TaskEdit, now: number): Task {
		return this.#replace(editTask(this.requireTask(id), edit, now));
	}

	/** Its own deadline, set now (`W0`, `R0` frozen), or taken away. */
	setDeadline(id: number, at: number | undefined, now: number): Task {
		this.requireTask(id);
		this.#commit(
			at === undefined
				? {
						...this.#file,
						tasks: this.#file.tasks.map((one) =>
							one.id === id ? setDeadline(one, undefined, now) : one,
						),
					}
				: deadlineIn(this.#file, id, at, now),
		);
		return this.requireTask(id);
	}

	/** DevHub raised escalation `escalation` for task `id`'s deadline passing. */
	/**
	 * The start held for task `id` while the slots are full: set (replacing
	 * one held before), or dropped. Not a change of its substance: no rev.
	 */
	setQueuedStart(id: number, start: QueuedStart | undefined): void {
		const task = this.requireTask(id);
		if (start === undefined) {
			if (task.queuedStart === undefined) return;
			const { queuedStart: _dropped, ...rest } = task;
			this.#replace(rest);
			return;
		}
		if (task.done !== undefined)
			throw new PlanError(`task #${String(id)} is done: it starts nothing.`);
		this.#replace({ ...task, queuedStart: start });
	}

	/**
	 * The person's pin on task `id` (`Task.pinned`): set or taken off. Not
	 * a change of its substance: no rev.
	 */
	setPinned(id: number, pinned: boolean): void {
		const task = this.requireTask(id);
		if (!pinned) {
			if (task.pinned === undefined) return;
			const { pinned: _dropped, ...rest } = task;
			this.#replace(rest);
			return;
		}
		if (task.done !== undefined)
			throw new PlanError(
				`task #${String(id)} is done: there is nothing to pin.`,
			);
		if (task.pinned === true) return;
		this.#replace({ ...task, pinned: true });
	}

	/**
	 * Task `id`'s review loop (`Task.review`, `model/reviewLoop.ts`): set,
	 * or dropped. Not a change of its substance: no rev.
	 */
	setReview(id: number, review: TaskReview | undefined): Task {
		const task = this.requireTask(id);
		if (review === undefined) {
			if (task.review === undefined) return task;
			const { review: _dropped, ...rest } = task;
			return this.#replace(rest);
		}
		if (task.done !== undefined)
			throw new PlanError(
				`task #${String(id)} is done: its review loop is closed.`,
			);
		return this.#replace({ ...task, review });
	}

	/** What the bound agent `agentId` of task `id` was started for (`--purpose`). */
	setAgentPurpose(id: number, agentId: string, purpose: string): void {
		const task = this.task(id);
		if (task === undefined) return;
		const entry = task.agents.find((one) => one.agentId === agentId);
		if (entry === undefined || entry.purpose === purpose) return;
		this.#replace({
			...task,
			agents: task.agents.map((one) =>
				one.agentId === agentId ? { ...one, purpose } : one,
			),
		});
	}

	markDeadlineEscalated(id: number, escalation: number): void {
		const task = this.task(id);
		if (task?.deadline === undefined) return;
		this.#replace({
			...task,
			deadline: { ...task.deadline, escalated: escalation },
		});
	}

	/** Edges added (`to` after `from`): refused whole on a cycle. */
	addEdges(requested: readonly PlanEdge[], now: number): void {
		// After a done task let go of: satisfied already, nothing to hold.
		// Before one: refused, as before any done task.
		const letGo = (ref: NodeRef) =>
			isTaskRef(ref) && this.closedTask(refId(ref)) !== undefined;
		for (const edge of requested)
			if (letGo(edge.to))
				throw new PlanError(
					`task #${String(refId(edge.to))} is done: nothing can come before it now.`,
				);
		const edges = requested.filter((edge) => !letGo(edge.from));
		if (edges.length === 0) return;
		const file = withEdges(this.#file, edges, now);
		refuseGatesOnAsked(this.#file, file);
		// A gate put before a task (or a task after one) may not have that
		// task's own work as its satisfier.
		refuseSelfHeld(
			file,
			file.gates
				.filter((one) => this.#selfHeldNow(one.id) === undefined)
				.map((one) => one.id),
			this.#assignedToMe,
		);
		// A gate put before more work is checked as one added.
		refuseGates(
			file,
			[
				...new Set(
					edges
						.filter((one) => !isTaskRef(one.from))
						.map((one) => refId(one.from)),
				),
			],
			this.#assignedToMe,
		);
		this.#commit(file);
	}

	/** Why gate `id` holds only its own work in the file as it is. */
	#selfHeldNow(id: number): string | undefined {
		return planOf(this.#file, this.#assignedToMe).selfHeld(id);
	}

	removeEdges(edges: readonly PlanEdge[], now: number): void {
		this.#commit(withoutEdges(this.#file, edges, now));
	}

	// --- gates -------------------------------------------------------------------

	gates(): readonly Gate[] {
		return this.#file.gates;
	}

	gate(id: number): Gate | undefined {
		return this.#file.gates.find((one) => one.id === id);
	}

	requireGate(id: number): Gate {
		const found = this.gate(id);
		if (found === undefined) {
			const met = this.#file.tasks
				.flatMap((task) => task.history ?? [])
				.find((one) => one.gate === id && one.emptied !== true);
			const emptied = (this.#file.emptiedGates ?? []).find(
				(one) => one.gate === id,
			);
			throw new PlanError(
				met !== undefined
					? `gate=${String(id)} was met (${met.how}) and deleted: a met gate holds nothing. To wait again, add a new gate (task gate new).`
					: emptied !== undefined
						? `gate=${String(id)} 「${emptied.words}」 was deleted as empty: it held nothing (what it was before was done, or no longer after it). To wait again, add a new gate (task gate new).`
						: `there is no gate=${String(id)}. Run 'devhub --tell task plan'.`,
			);
		}
		return found;
	}

	/**
	 * A gate, before `before` (and after `after`): refused with no
	 * satisfier (a gate of times alone is the clock's), with nothing it
	 * holds, or on a cycle.
	 */
	createGate(request: NewGate, now: number): Gate {
		const conditions = request.conditions;
		if (conditions.length === 0)
			throw new GateConditionError(
				"a gate needs what it waits for: --until <condition> (cmd:, time:, external:, changed:).",
			);
		if (conditions.length > GATE_CONDITIONS_MAX)
			throw new GateConditionError(
				`a gate takes at most ${String(GATE_CONDITIONS_MAX)} --until (any of).`,
			);
		const timesOnly = conditions.every((one) => one.kind === "time");
		const by: Satisfier | undefined =
			request.by ?? (timesOnly ? { kind: "clock" } : undefined);
		if (by === undefined)
			throw new GateConditionError(
				"a gate names who satisfies it: --by agent=<id>, --by task=<t>, or a party outside DevHub (--by 'upstream maintainer'; never the person — ask them with an escalation). Nobody driving it is what leaves work waiting for ever.",
			);
		if (by.kind === "clock" && !timesOnly)
			throw new GateConditionError(
				"--by clock is for a gate of times alone: name who makes the rest true.",
			);
		if (by.kind === "task") this.requireTask(by.task);
		if (request.before.length === 0)
			throw new GateConditionError(
				"a gate holds something: --before <task> (the work that waits for it).",
			);
		const id = this.#file.nextGate;
		const gate: Gate = {
			id,
			conditions,
			by,
			...(request.note === undefined || request.note.trim() === ""
				? {}
				: { note: request.note.trim().slice(0, 500) }),
			...(request.expectMs === undefined ? {} : { expectMs: request.expectMs }),
			...(request.expectAt === undefined ? {} : { expectAt: request.expectAt }),
			createdAt: now,
		};
		const file = withEdges(
			{ ...this.#file, nextGate: id + 1, gates: [...this.#file.gates, gate] },
			[
				...(request.after ?? []).map((from) => ({ from, to: gateRef(id) })),
				...request.before.map((to) => ({ from: gateRef(id), to })),
			],
			now,
		);
		refuseGatesOnAsked(this.#file, file);
		refuseSelfHeld(file, [id], this.#assignedToMe);
		refuseGates(file, [id], this.#assignedToMe);
		this.#commit(file);
		return gate;
	}

	/**
	 * A gate met: deleted from the plan, its record on each task after it
	 * (`withGateMet`); a task it alone held is a root. Returned as it was
	 * met, for the reply. Unknown (met and deleted already): refused.
	 */
	/**
	 * A `changed:` condition's reading to compare against (`since`), taken
	 * when its gate is armed. Not a change of the plan: nothing moves.
	 */
	setChangedSince(id: number, item: string, since: ItemChange): void {
		const gate = this.#file.gates.find((one) => one.id === id);
		if (gate === undefined) return;
		const conditions = gate.conditions.map((one) =>
			one.kind === "changed" && one.item === item ? { ...one, since } : one,
		);
		this.#commit({
			...this.#file,
			gates: this.#file.gates.map((one) =>
				one.id === id ? { ...one, conditions } : one,
			),
		});
	}

	gateMet(id: number, how: string, now: number): Gate {
		const gate = this.requireGate(id);
		this.#commit(withGateMet(this.#file, id, how, now));
		return { ...gate, satisfied: { at: now, how } };
	}

	/** Who satisfies it, or when it is expected, changed. */
	editGate(
		id: number,
		edit: {
			readonly by?: Satisfier;
			readonly expectMs?: number;
			readonly expectAt?: number;
			readonly note?: string;
		},
	): Gate {
		const gate = this.requireGate(id);
		if (edit.by?.kind === "task") this.requireTask(edit.by.task);
		const { migrated: _migrated, expectMs: _ms, expectAt: _at, ...rest } = gate;
		const next: Gate = {
			...(edit.by === undefined ? gate : rest),
			...(edit.by === undefined ? {} : { by: edit.by }),
			...(edit.expectMs === undefined && edit.expectAt === undefined
				? {
						...(gate.expectMs === undefined ? {} : { expectMs: gate.expectMs }),
						...(gate.expectAt === undefined ? {} : { expectAt: gate.expectAt }),
					}
				: {
						...(edit.expectMs === undefined ? {} : { expectMs: edit.expectMs }),
						...(edit.expectAt === undefined ? {} : { expectAt: edit.expectAt }),
					}),
			...(edit.note === undefined ? {} : { note: edit.note }),
		};
		const file = {
			...this.#file,
			gates: this.#file.gates.map((one) => (one.id === id ? next : one)),
		};
		if (edit.by !== undefined) {
			refuseSelfHeld(file, [id], this.#assignedToMe);
			const loop = planOf(file, this.#assignedToMe).satisfierLoop(id);
			if (loop !== undefined) throw new PlanError(gateRuleWords(id, loop));
		}
		this.#commit(file);
		return next;
	}

	/**
	 * `task gate wait`: a gate DevHub cannot check was checked and is not
	 * met yet — what was checked, and when. Its next check is its interval
	 * from now (`Plan.checkDueAt`). Refused on any other gate, one met, and
	 * one not armed yet (nothing before it is satisfied: there is nothing to
	 * check).
	 */
	gateChecked(id: number, note: string, now: number): Gate {
		const gate = this.requireGate(id);
		if (gate.satisfied !== undefined)
			throw new GateConditionError(
				`gate=${String(id)} is met already (${gate.satisfied.how}).`,
			);
		if (!checkedGate(gate.conditions))
			throw new GateConditionError(
				`gate=${String(id)} is read by DevHub itself (${gate.conditions.map((one) => one.kind).join(", ")}): there is nothing to answer.`,
			);
		if (planOf(this.#file).gateState(id) !== "open")
			throw new GateConditionError(
				`gate=${String(id)} is not armed yet: what is before it is not satisfied, so it is not asked about.`,
			);
		const text = note.trim();
		if (text === "")
			throw new GateConditionError(
				'task gate wait needs --note "<what was checked>": the evidence that it is not met yet.',
			);
		const next: Gate = {
			...gate,
			checked: { at: now, note: text.slice(0, 300) },
		};
		this.#commit({
			...this.#file,
			gates: this.#file.gates.map((one) => (one.id === id ? next : one)),
		});
		return next;
	}

	/** A gate taken out of the plan, with its edges. */
	removeGate(id: number, now: number): void {
		this.requireGate(id);
		const ref = gateRef(id);
		const touched = new Set(
			this.#file.edges
				.filter((edge) => edge.from === ref || edge.to === ref)
				.flatMap((edge) => [edge.from, edge.to])
				.filter(isTaskRef)
				.map(refId),
		);
		this.#commit({
			...this.#file,
			gates: this.#file.gates.filter((one) => one.id !== id),
			edges: this.#file.edges.filter(
				(edge) => edge.from !== ref && edge.to !== ref,
			),
			tasks: this.#file.tasks.map((one) =>
				touched.has(one.id)
					? { ...one, rev: one.rev + 1, updatedAt: now }
					: one,
			),
		});
	}

	link(
		id: number,
		links: readonly string[],
		labels: Readonly<Record<string, string>> | undefined,
		now: number,
		place?: LinkPlace,
	): Task {
		return this.#replace(
			linkTask(this.requireTask(id), links, labels, now, place),
		);
	}

	/** DevHub's own link (`autoLinkTask`): no rev, nothing if nothing is new. */
	autoLink(id: number, links: readonly string[]): Task {
		const task = this.requireTask(id);
		const next = autoLinkTask(task, links);
		return next === task ? task : this.#replace(next);
	}

	unlink(id: number, links: readonly string[], now: number): Task {
		return this.#replace(unlinkTask(this.requireTask(id), links, now));
	}

	/**
	 * Bind `agents` to task `id`: each leaves the other open task it was on
	 * (an agent works on one task at a time; a done task keeps it, as the
	 * work's history).
	 */
	bind(
		id: number,
		agents: readonly { readonly agentId: string; readonly name: string }[],
		now: number,
	): Task {
		let bound = this.requireTask(id);
		for (const agent of agents) bound = bindAgent(bound, agent, now);
		const ids = new Set(agents.map((one) => one.agentId));
		const tasks = this.#file.tasks.map((one) => {
			if (one.id === id) return bound;
			if (one.done !== undefined) return one;
			if (!one.agents.some((agent) => ids.has(agent.agentId))) return one;
			return {
				...one,
				agents: one.agents.filter((agent) => !ids.has(agent.agentId)),
				updatedAt: now,
			};
		});
		this.#commit({ ...this.#file, tasks });
		return bound;
	}

	unbind(id: number, agentId: string, now: number): Task {
		return this.#replace(unbindAgent(this.requireTask(id), agentId, now));
	}

	/**
	 * `task done`: completed. A question still pending on it no longer
	 * stands: it is withdrawn with the completion, never left waiting on a
	 * task that is over.
	 */
	complete(id: number, note: string | undefined, now: number): Task {
		const done = completeTask(this.requireTask(id), note, now);
		this.#commit(
			activateWaiting(
				{
					...this.#file,
					tasks: this.#file.tasks.map((one) => (one.id === id ? done : one)),
					escalations: this.#file.escalations.map((one) =>
						one.taskId === id && isPending(one)
							? withdrawEscalation(one, "タスク完了で取り下げ", now)
							: one,
					),
				},
				now,
			),
		);
		return done;
	}

	/** The person's request was delivered to the orchestrator. */
	requestSent(id: number, now: number): void {
		const task = this.task(id);
		if (task?.request === undefined || task.request.sentAt !== undefined)
			return;
		this.#replace({ ...task, request: { ...task.request, sentAt: now } });
	}

	/**
	 * The managed agents open now: each bound agent's entry brought up to
	 * date (its sessions, folder, branch), one that continues a recorded
	 * session taking that entry's place under its new id, and every bound
	 * agent not among them marked stopped. Writes only what moved.
	 */
	observe(live: readonly LiveTaskAgent[], now: number): void {
		const byId = new Map(live.map((one) => [one.agentId, one]));
		const bySession = new Map<string, LiveTaskAgent>();
		for (const one of live)
			if (one.session !== undefined) bySession.set(one.session, one);
		let changed = false;
		const tasks = this.#file.tasks.map((task) => {
			let moved = false;
			const agents = task.agents.map((entry) => {
				const seen =
					byId.get(entry.agentId) ??
					entry.sessions.map((one) => bySession.get(one)).find(Boolean);
				// A done task's agents are history: only their stopping is kept.
				const next =
					task.done !== undefined && seen === undefined
						? entry
						: observedAgent(entry, seen, now);
				if (next !== entry) moved = true;
				return next;
			});
			if (!moved) return task;
			changed = true;
			// Resumed under a new id twice over: one entry per conversation.
			const unique = agents.filter(
				(one, index) =>
					agents.findIndex((other) => other.agentId === one.agentId) === index,
			);
			return { ...task, agents: unique };
		});
		if (changed) this.#commit({ ...this.#file, tasks });
	}

	/**
	 * `agentId` started or ended a turn of work at `now`: its entry on each
	 * open task it is bound to says so (`pickTaskAgent`). Nothing is written
	 * when it is bound to none.
	 */
	worked(agentId: string, now: number): void {
		let changed = false;
		const tasks = this.#file.tasks.map((task) => {
			if (task.done !== undefined) return task;
			const next = markWorked(task, agentId, now);
			if (next !== task) changed = true;
			return next;
		});
		if (changed) this.#commit({ ...this.#file, tasks });
	}

	/** The agent task `id` names (`pickTaskAgent`), among those `among` allows. */
	pickAgent(
		id: number,
		among?: (agent: TaskAgent) => boolean,
	): TaskAgentPick | undefined {
		const closed = this.#closed?.of(id) ?? [];
		return pickTaskAgent(
			this.requireTask(id),
			closed.length === 0
				? this.#file.escalations
				: [...closed, ...this.#file.escalations],
			among,
		);
	}

	// --- escalations ---------------------------------------------------------------

	/** Registered by the rules (`escalationRules.ts`): refused when it would break them. */
	raise(
		request: NewEscalation,
		now: number,
		options: RaiseOptions = {},
	): Escalation {
		return this.raiseReplacing(request, now, options).escalation;
	}

	/** `raise`, with those it replaced (`--replaces`, `supersede`), withdrawn. */
	raiseReplacing(
		request: NewEscalation,
		now: number,
		options: RaiseOptions = {},
	): {
		readonly escalation: Escalation;
		readonly withdrawn: readonly Escalation[];
	} {
		const { file, escalation, withdrawn } = raiseEscalation(
			this.#file,
			request,
			now,
			{ ...options, closedTask: (id) => this.closedTask(id) },
		);
		this.#commit(file);
		return { escalation, withdrawn };
	}

	/**
	 * The person's answer. Reached from the window's bridge, and nothing
	 * else. "Yes" is checked against its premise and carried out
	 * (`answerInFile`); one already closed changes nothing.
	 */
	answer(
		id: number,
		markdown: string,
		now: number,
		heads: BranchHeads = () => undefined,
		/** Answered by DevHub's handler or router for the person: recorded on it. */
		by?: EscalationAnsweredBy,
	): { readonly escalation: Escalation; readonly outcome: AnswerOutcome } {
		this.requireEscalation(id);
		const result = answerInFile(this.#file, id, markdown, now, heads);
		if (result.outcome.kind === "unchanged")
			return { escalation: result.escalation, outcome: result.outcome };
		let { file, escalation } = result;
		if (by !== undefined && escalation.answer !== undefined) {
			const marked: Escalation = {
				...escalation,
				answer: { ...escalation.answer, by },
			};
			escalation = marked;
			file = {
				...file,
				escalations: file.escalations.map((one) =>
					one.id === id ? marked : one,
				),
			};
		}
		this.#commit(file);
		return { escalation, outcome: result.outcome };
	}

	/**
	 * Every open escalation whose premise moved, withdrawn by DevHub before
	 * the person answers (`withdrawMoved`); none: nothing is written.
	 */
	withdrawMoved(heads: BranchHeads, now: number): readonly Escalation[] {
		const result = withdrawMoved(this.#file, now, heads);
		if (result.withdrawn.length > 0) this.#commit(result.file);
		return result.withdrawn;
	}

	/**
	 * Settled by the person directly (`resolveEscalation`): closed as
	 * answered, with their words to the agent. The service checks the
	 * instruction was theirs.
	 */
	resolve(
		id: number,
		direct: Parameters<typeof resolveEscalation>[1],
		now: number,
	): Escalation {
		const answered = resolveEscalation(this.requireEscalation(id), direct, now);
		this.#commit(
			activateWaiting(
				{
					...this.#file,
					escalations: this.#file.escalations.map((one) =>
						one.id === id ? answered : one,
					),
				},
				now,
			),
		);
		return answered;
	}

	/** `escalation edit --agent`: the question's contact agent, replaced. */
	/** A DevHub bug seen again while `id` is open about it: its count and last time. */
	repeated(id: number, at: number): Escalation {
		const was = this.requireEscalation(id);
		const next = {
			...was,
			repeats: { count: (was.repeats?.count ?? 1) + 1, lastAt: at },
		};
		this.#commit({
			...this.#file,
			escalations: this.#file.escalations.map((one) =>
				one.id === id ? next : one,
			),
		});
		return next;
	}

	setEscalationAgent(id: number, agentId: string): Escalation {
		const next = { ...this.requireEscalation(id), agentId };
		this.#commit({
			...this.#file,
			escalations: this.#file.escalations.map((one) =>
				one.id === id ? next : one,
			),
		});
		return next;
	}

	/** The router passes a worker's escalation to the person (`releaseScreened`). */
	release(id: number, by: string, reason: string, now: number): Escalation {
		const result = releaseScreened(this.#file, id, by, reason, now);
		this.#commit(result.file);
		return result.escalation;
	}

	/** The router sends a worker's escalation back to it (`returnEscalation`). */
	sendBack(id: number, by: string, reason: string, now: number): Escalation {
		const returned = returnEscalation(
			this.requireEscalation(id),
			by,
			reason,
			now,
		);
		this.#commit(
			activateWaiting(
				{
					...this.#file,
					escalations: this.#file.escalations.map((one) =>
						one.id === id ? returned : one,
					),
				},
				now,
			),
		);
		return returned;
	}

	withdraw(id: number, note: string | undefined, now: number): Escalation {
		const withdrawn = withdrawEscalation(this.requireEscalation(id), note, now);
		this.#commit(
			activateWaiting(
				{
					...this.#file,
					escalations: this.#file.escalations.map((one) =>
						one.id === id ? withdrawn : one,
					),
				},
				now,
			),
		);
		return withdrawn;
	}

	#replace(next: Task): Task {
		// A done task let go is its record's now: nothing is written back.
		if (!this.#file.tasks.some((one) => one.id === next.id)) return next;
		this.#commit({
			...this.#file,
			tasks: this.#file.tasks.map((one) => (one.id === next.id ? next : one)),
		});
		return next;
	}

	/** Set while `dryRun` runs: the first write stops it, writing nothing. */
	#dry = false;

	/**
	 * `fn` run as a check: every refusal it would give is thrown, and its
	 * first write is not made (`DryRunPassed` stops it there). Whether it
	 * got as far as writing. Synchronous only.
	 */
	dryRun(fn: () => void): boolean {
		this.#dry = true;
		try {
			fn();
			return false;
		} catch (error: unknown) {
			if (error instanceof DryRunPassed) return true;
			throw error;
		} finally {
			this.#dry = false;
		}
	}

	#commit(file: TasksFile): void {
		if (this.#dry) throw new DryRunPassed();
		// A gate that holds nothing goes the moment it does, whatever made it
		// so (a task done, an edge removed, a question releasing it).
		let next: TasksFile = {
			...withoutEmptyGates(file, latestMoment(file), this.#file),
			version: TASKS_FILE_VERSION,
		};
		// Closed ones go to their record and leave: the store holds the
		// questions still asked, the decision log the past ones.
		if (this.#closed !== undefined) {
			const pruned = withoutClosed(next);
			if (pruned.closed.length > 0) {
				this.#closed.record(pruned.closed);
				next = pruned.file;
			}
		}
		// Done tasks nothing open reads go to their record and leave: the
		// store holds the work still open.
		if (this.#done !== undefined) {
			const pruned = withoutDone(next);
			if (pruned.closed.length > 0) {
				this.#done.record(pruned.closed);
				next = pruned.file;
			}
		}
		this.#file = next;
		if (this.path !== undefined) {
			if (this.io.later === undefined) this.flush(true);
			else if (!this.#unwritten) {
				this.#unwritten = true;
				this.io.later(() => this.flush());
			}
		}
		for (const listener of this.#listeners) listener();
	}

	/**
	 * Write the latest file now if a change is waiting (DevHub quitting:
	 * nothing is lost). The file is the store as it stands, so a burst
	 * written once ends exactly where writing each change would have.
	 */
	flush(force = false): void {
		if (this.path === undefined || (!force && !this.#unwritten)) return;
		this.#unwritten = false;
		this.io.write(this.path, `${JSON.stringify(this.#file, null, 1)}\n`);
	}
}

/** Task `id`'s deadline set to `at` now, its `W0` the plan's weight now. */
function deadlineIn(
	file: TasksFile,
	id: number,
	at: number,
	now: number,
): TasksFile {
	if (!Number.isFinite(at)) throw new PlanError("--deadline is not a time.");
	if (at <= now)
		throw new PlanError(
			"--deadline is in the past: a deadline is for work still ahead.",
		);
	const weight0 = planOf(file).weightNow(id, now);
	return {
		...file,
		tasks: file.tasks.map((one) =>
			one.id === id ? setDeadline(one, { at, setAt: now, weight0 }, now) : one,
		),
	};
}
