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
 * escalation-only design beside it are converted once by the loader
 * (`convertOldFiles` in `model/taskMigration.ts`, through this store's I/O),
 * the new file written, and the old ones moved aside as `<name>.migrated`.
 *
 * **From versions 1 to 7.** A file of an older version is converted once
 * on load to the current version by the loader (`readTasksFile` in
 * `model/taskMigration.ts`, which holds every version and every step);
 * this store reads what it returns and knows no other version. What the
 * loader cannot re-read without GitHub starts empty, each thing dropped a
 * line of the log of its own. The file as read is copied
 * aside (`orchestrator-tasks.json.v1.migrated`, … `.v7.migrated`) first, then the
 * converted one written; a write that fails leaves the old version where
 * it was until the store's next write (which copies it aside first), and
 * the next start converts it again if there was none.
 *
 * Every change goes through the pure operations in `model/tasks.ts`,
 * `model/plan.ts`, `model/escalations.ts` and `model/escalationRules.ts`;
 * this class numbers, keeps the rules that span tasks (an agent is bound
 * to one open task at most), writes and tells.
 */

import type { IssuePair } from "../../model/issueDependencies.js";
import { withOneOffs, type Standing } from "../../model/standing.js";
import { parseSubject } from "../../model/subject.js";
import type { FolderObstacle } from "../../model/resumeObstacle.js";
import {
	appendFileSync,
	existsSync,
	mkdirSync,
	readFileSync,
	renameSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import {
	ARCHIVE_FILE,
	archiveLine,
	closedTrouble,
	closedEscalation,
	closedKey,
	closedRefusal,
	closedTask,
	readArchive,
	type Closed,
} from "../../model/archive.js";
import { itemLinkKey } from "./invariant.js";
import type {
	LessonFailure,
	MemoryGiven,
	MemoryLesson,
} from "../../model/leaderMemory.js";
import {
	EscalationError,
	closedAt,
	isDraft,
	isPending,
	requireEscalationTask,
	standsFor,
	TASK_CLOSED_NOTE,
	withdrawEscalation,
	type EscalationCondition,
	type Escalation,
	type EscalationScreener,
	type EscalationAnsweredBy,
	type LeaderCopy,
	type NewEscalation,
} from "../../model/escalations.js";
import {
	EMPTY_TASKS,
	TASKS_FILE_VERSION,
	bindAgent,
	completeTask,
	createTask,
	editTask,
	linkPull,
	unlinkPull,
	syncPulls,
	observedAgent,
	withSessionGone,
	withFolderGone,
	recordTakes,
	taskTaking,
	type PresenceAgent,
	planOf,
	setDeadline,
	trackingTitle,
	unbindAgent,
	markWorked,
	withDirectTalk,
	primaryOf,
	choosePrimary,
	succeedAgent,
	withoutSuperseded,
	type TaskRole,
	type TaskAgent,
	type TaskAgentPick,
	withEdges,
	withGateMet,
	withoutEmptyGates,
	latestMoment,
	withoutEdges,
	type LiveTaskAgent,
	type NewTask,
	type Task,
	type TaskEdit,
	type TasksFile,
} from "../../model/tasks.js";
import {
	archiveV11,
	convertOldFiles,
	readTasksFile,
} from "../../model/taskMigration.js";
import { applyPrecedence } from "../../model/forMaster.js";
import {
	troubleOpen,
	troubleTaskTitle,
	keptTroubles,
	type Trouble,
} from "../../model/troubles.js";
import {
	GATE_CONDITIONS_MAX,
	GateConditionError,
	checkedGate,
	type GateCondition,
	type ItemChange,
	type Satisfier,
} from "../../model/gateConditions.js";
import {
	CardStateRefusal,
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
	defaultPriority,
	PriorityError,
	priorityOrder,
	resolvePriority,
	type PriorityPlace,
} from "../../model/priority.js";
import {
	CLOSED_KEPT,
	editDraft,
	editableDraft,
	promoteDraft,
	raiseByDevhub,
	releaseScreened,
	reraiseRequest,
	answerInFile,
	raiseEscalation,
	withdrawInFile,
	standingFor,
	type DevhubRaise,
	type DevhubRaised,
	type DraftChanges,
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
	 * Its priority (`--priority V`, `--priority-before T`,
	 * `--priority-after T`); absent: below the lowest open task.
	 */
	readonly priority?: PriorityPlace;
}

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
	/** `text` added at the end of the file at `path` (made when absent): the archive's. */
	readonly append: (path: string, text: string) => void;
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
	append: (path, text) => {
		mkdirSync(dirname(path), { recursive: true });
		appendFileSync(path, text, { mode: 0o600 });
	},
	moveAside: renameSync,
	later: (write) => {
		setTimeout(write, TASKS_WRITE_DELAY_MS).unref();
	},
};

export const TASKS_FILE = "orchestrator-tasks.json";

/**
 * Refused: a gate in `ids` whose satisfier is the task it holds or one
 * after it (`Plan.selfHeld`): it would hold nothing.
 */
/**
 * A gate's conditions as `task gate edit --until` gives them, whole: checked
 * as a new gate's are (one to `GATE_CONDITIONS_MAX`), each `changed:` item
 * it had already keeping what it is compared against (`since`).
 */
function conditionsEdited(
	was: readonly GateCondition[],
	until: readonly GateCondition[],
): readonly GateCondition[] {
	if (until.length === 0)
		throw new GateConditionError(
			"ゲートには待つものを付けてください: --until <条件> (cmd:、time:、external:、changed:)。",
		);
	if (until.length > GATE_CONDITIONS_MAX)
		throw new GateConditionError(
			`ゲートの --until は ${String(GATE_CONDITIONS_MAX)} 個まで (どれか 1 つで満たす) です。`,
		);
	return until.map((one) => {
		if (one.kind !== "changed") return one;
		const kept = was.find(
			(old) => old.kind === "changed" && old.item === one.item,
		);
		return kept?.kind === "changed" && kept.since !== undefined
			? { ...one, since: kept.since }
			: one;
	});
}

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
				`gate=${String(id)} は行き詰まります: ${why}。ほかに満たす者を --by で指定してください。何も変えていません。`,
			);
	}
}

/**
 * The gate rule (`Plan.gateRefusal`), for gates in `ids` being added or
 * put before more work: each task a gate holds is blocked by its cards, or
 * has none. Gates already there are
 * held to it too (`OrchestratorService.#keepGatesConsistent`).
 */
export function refuseGates(
	file: TasksFile,
	ids: readonly number[],
	ownership?: Ownership,
): void {
	const plan = planOf(file, ownership);
	for (const id of ids) {
		const why = plan.gateRefusal(id);
		if (why !== undefined) throw new CardStateRefusal(gateRuleWords(id, why));
	}
}

/** A refusal of the gate rule, in words: what failed, how to meet it, what else to do. */
export function gateRuleWords(id: number, why: string): string {
	return `gate=${String(id)} は付けられません: ${why}。ゲートを付けられるのは、止まっている (Issue の Project のワークフローの状態が work = "waiting" か "deferred") タスクか、カードのないタスクだけです。条件は cmd:、external:、time:、changed: と --expect です。そうでなければ待たずにタスクの作業を続けるか、要るものをメンバーにエスカレーションで上げさせてください (マスターのものはスクリーナーを通ってマスターに出ます)。何も変えていません。`;
}

/** A dry run reached its first write: every check passed (`TaskStore.dryRun`). */
export class DryRunPassed extends Error {
	override readonly name = "DryRunPassed";
}

/** A task made for an item an open task already links (`TaskStore.createTask`). */
export class DuplicateTask extends Error {
	override readonly name = "DuplicateTask";
	constructor(
		readonly existing: Task,
		readonly link: string,
	) {
		super(
			`${link} はもう %${String(existing.id)} 「${existing.title}」 のものです。開いたタスクは Issue に 1 つです。%${String(existing.id)} で作業するか (agent new --task ${String(existing.id)} / issue assign --task ${String(existing.id)})、先にそれを捨ててください (task drop ${String(existing.id)})。何も作っていません。`,
		);
	}
}

/**
 * `file` without the closed escalations past the last `CLOSED_KEPT`: the
 * store holds every pending one and draft — each on its open task — and
 * the most recently closed, for the board's past, `escalation show` and
 * `escalation reraise`; and every one whose answer the main leader is
 * still owed (`Escalation.leaderCopy`), until it is delivered.
 */
export function withoutClosed(file: TasksFile): {
	readonly file: TasksFile;
	readonly closed: readonly Escalation[];
} {
	const closedOnes = file.escalations
		.filter((one) => closedAt(one) !== undefined)
		.sort((a, b) => closedAt(b)! - closedAt(a)! || b.id - a.id);
	const kept = new Set(closedOnes.slice(0, CLOSED_KEPT).map((one) => one.id));
	const closed = closedOnes.filter(
		(one) => !kept.has(one.id) && one.leaderCopy === undefined,
	);
	if (closed.length === 0) return { file, closed };
	const gone = new Set(closed.map((one) => one.id));
	return {
		closed,
		file: {
			...file,
			escalations: file.escalations.filter((one) => !gone.has(one.id)),
		},
	};
}

/**
 * `file` without the tasks `gone`: each takes its edges and its place in
 * the queue with it — an edge from it is satisfied, one into it ends at
 * something no longer held.
 */
export function withoutTasks(
	file: TasksFile,
	gone: ReadonlySet<number>,
): TasksFile {
	if (gone.size === 0) return file;
	const held = (ref: NodeRef) => !isTaskRef(ref) || !gone.has(refId(ref));
	return {
		...file,
		tasks: file.tasks.filter((one) => !gone.has(one.id)),
		edges: file.edges.filter((edge) => held(edge.from) && held(edge.to)),
	};
}

/**
 * `file` with the open escalations and drafts on tasks `ids` withdrawn: a
 * task done or dropped takes them with it (docs/orchestrator.md, "Tracking
 * tasks"), so no escalation is ever left open on a task that is not.
 */
function withTasksClosed(
	file: TasksFile,
	ids: ReadonlySet<number>,
	now: number,
): TasksFile {
	return {
		...file,
		escalations: file.escalations.map((one) =>
			ids.has(one.taskId) && (isPending(one) || isDraft(one))
				? withdrawEscalation(one, TASK_CLOSED_NOTE, now)
				: one,
		),
	};
}

/**
 * `file` with the rows of the ledger about a task that is not open in it
 * left out: a task done or dropped takes its rows with it. The one place
 * they go (`#commit`).
 */
function withoutClosedRows(file: TasksFile): TasksFile {
	if (file.standings === undefined) return file;
	const open = new Set(
		file.tasks.filter((one) => one.done === undefined).map((one) => one.id),
	);
	const standings = file.standings.filter((one) => {
		const subject = parseSubject(one.subject);
		return subject?.kind !== "task" || open.has(subject.id);
	});
	if (standings.length === file.standings.length) return file;
	const { standings: _all, ...rest } = file;
	return standings.length === 0 ? rest : { ...rest, standings };
}

/**
 * `file` without its done tasks, at once: the store holds exactly the
 * open work, what the board shows. A done predecessor is satisfied, so
 * its edges go with it.
 */
export function withoutDone(file: TasksFile): TasksFile {
	return withoutTasks(
		file,
		new Set(
			file.tasks.filter((one) => one.done !== undefined).map((one) => one.id),
		),
	);
}

/**
 * When a write held what it outranked (`applyPrecedence`): the latest
 * moment the file records, an escalation's raise or show and a trouble
 * report's included — the write's own, for a hold names no time of its own.
 */
function precedenceMoment(file: TasksFile): number {
	return Math.max(
		latestMoment(file),
		...file.escalations.map((one) => one.createdAt),
		...(file.troubles ?? []).map((one) => one.at),
	);
}

/** The loop's fields of a task (`TaskStore.setLoopFields`). */
export type LoopField =
	| "instruction"
	| "escalationAnswers"
	| "startFailure"
	| "usageWait"
	| "cleanupHold"
	| "waitVerdict"
	| "approvals"
	| "placed"
	| "suppressed";

export class TaskStore {
	#file: TasksFile;
	/** Which items are the person's, as GitHub was last read. */
	#assignedToMe: Ownership | undefined;

	/** Where the gate rule reads assignment, units and lanes from (`Plan.gateRefusal`). */
	setAssignment(ownership: Ownership): void {
		this.#assignedToMe = ownership;
	}
	readonly #listeners = new Set<() => void>();
	/** A change not written yet; written by the write `later` holds, or `flush`. */
	#unwritten = false;
	/**
	 * The file as read at a version conversion whose write failed: copied
	 * aside before the store's next write, so the old version is never
	 * overwritten without its copy.
	 */
	#aside: { readonly path: string; readonly text: string } | undefined;

	private constructor(
		private readonly path: string | undefined,
		private readonly io: TaskStoreIo,
		file: TasksFile,
		archive?: string[],
	) {
		this.#file = file;
		this.#archiveFile =
			path === undefined
				? {
						read: () => (archive ?? []).join(""),
						append: (text) => {
							(archive ?? []).push(text);
						},
					}
				: {
						read: () => {
							const at = join(dirname(path), ARCHIVE_FILE);
							return io.exists(at) ? io.read(at) : "";
						},
						append: (text) => {
							io.append(join(dirname(path), ARCHIVE_FILE), text);
						},
					};
	}

	/**
	 * Nothing on disk: for a DevHub that has not found its user data, and
	 * tests. Its archive is `archive`'s lines (`model/archive.ts`): a test
	 * restarting DevHub hands the next store the same.
	 */
	static inMemory(
		file: TasksFile = EMPTY_TASKS,
		archive: string[] = [],
	): TaskStore {
		return new TaskStore(undefined, DISK, file, archive);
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
		/** A line for the log per thing converted or dropped. */
		readonly migrated?: readonly string[];
	} {
		const path = join(folder, TASKS_FILE);
		if (!io.exists(path)) return TaskStore.#fromOldFiles(folder, path, io, now);
		try {
			const text = io.read(path);
			const parsed: unknown = JSON.parse(text);
			// Every conversion is the loader's (`readTasksFile`): what it
			// said is what it changed, written once.
			const { file, aside, said } = readTasksFile(parsed, path, now);
			const changed = said.length > 0;
			const store = new TaskStore(path, io, file);
			if (changed) {
				try {
					if (aside !== undefined) io.write(aside, text);
					// A file of version 10 or older: its archive's closed bug
					// reports are named 困りごと (troubles) with it, once.
					const version = (parsed as { version?: unknown }).version;
					const archive = join(folder, ARCHIVE_FILE);
					if (
						typeof version === "number" &&
						version <= 10 &&
						io.exists(archive)
					) {
						const before = io.read(archive);
						const after = archiveV11(before);
						if (after !== before) io.write(archive, after);
					}
					store.#commit(file);
					store.flush();
				} catch (error: unknown) {
					if (
						error instanceof SyntaxError ||
						error instanceof EscalationError ||
						error instanceof PlanError
					)
						throw error;
					// Not written: the file on disk is as it was. The store runs
					// on what was read; its next change writes it, the copy
					// aside first. With no change, nothing is written and the
					// next start converts the old file again.
					store.#file = store.#settled(store.#file);
					if (aside !== undefined) store.#aside = { path: aside, text };
					return {
						store,
						refused: `${path} を読んで変換しましたが、変換したものを書けませんでした (${error instanceof Error ? error.message : String(error)})。次の変更を書くまでファイルはそのままで (古いファイルは先に脇に写します)、変更がなければ次の起動でまた変換します。`,
						migrated: said,
					};
				}
				return { store, refused: undefined, migrated: said };
			}
			// A file of this version is as the store wrote it (`#settled`):
			// nothing to convert. Done tasks and closed questions kept from
			// before went with the conversion (its commit settles the file).
			return { store, refused: undefined };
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
			// Read whole, never moved before: it is there to move aside.
			io.moveAside(path, aside);
			return {
				store: new TaskStore(path, io, EMPTY_TASKS),
				refused: `${path} を読めませんでした (${error.message})。${aside} に移し、ボードは空から始めます。`,
			};
		}
	}

	/**
	 * No tasks file: the files of the design before tasks converted by the
	 * loader (`convertOldFiles`), which reads and moves them aside through
	 * the store's I/O and has the converted file written by the store.
	 */
	static #fromOldFiles(
		folder: string,
		path: string,
		io: TaskStoreIo,
		now: number,
	): {
		readonly store: TaskStore;
		readonly refused: string | undefined;
		/** A line for the log per thing converted or dropped. */
		readonly migrated?: readonly string[];
	} {
		const store = new TaskStore(path, io, EMPTY_TASKS);
		const converted = convertOldFiles(folder, io, now, (file) => {
			store.#commit(file);
			store.flush();
		});
		return converted === undefined
			? { store, refused: undefined }
			: { store, refused: converted.refused, migrated: converted.said };
	}

	// --- reading -----------------------------------------------------------------

	tasks(): readonly Task[] {
		return this.#file.tasks;
	}

	escalations(): readonly Escalation[] {
		return this.#file.escalations;
	}

	/** Task `id`, open: the store holds no other. */
	task(id: number): Task | undefined {
		return this.#file.tasks.find((one) => one.id === id);
	}

	/**
	 * Whether `id` was a task that is gone now (done, or dropped): ids are
	 * given in order (`nextTask`), so one below the counter that the store
	 * no longer holds is finished.
	 */
	wasFinished(id: number): boolean {
		return (
			Number.isInteger(id) &&
			id >= 1 &&
			id < this.#file.nextTask &&
			!this.#file.tasks.some((one) => one.id === id)
		);
	}

	/**
	 * The one with `id`, or the sentence that says there is none: one
	 * closed, what it was from the archive (`closedRefusal`: read only).
	 */
	requireTask(id: number): Task {
		const found = this.task(id);
		if (found === undefined) {
			const closed = this.wasFinished(id) ? this.closed("task", id) : undefined;
			throw new EscalationError(
				closed !== undefined
					? closedRefusal(closed)
					: this.wasFinished(id)
						? `%${String(id)} は終わっていて (完了か破棄)、アーカイブにありません${this.#archiveUnreadWords()}。DevHub がアーカイブを持つ前に閉じました。'devhub --tell task list' で確かめてください。`
						: `%${String(id)} はありません。'devhub --tell task list' で確かめてください。`,
			);
		}
		return found;
	}

	/**
	 * Tasks `ids` dropped (not done): gone with their edges and their queue
	 * place, their open escalations and drafts withdrawn (`withTasksClosed`).
	 */
	drop(ids: readonly number[], now: number): void {
		const gone = new Set(ids.filter((id) => this.task(id) !== undefined));
		if (gone.size === 0) return;
		this.#commit(
			withoutTasks(
				this.#troublesKept(withTasksClosed(this.#file, gone, now), gone, now),
				gone,
			),
		);
	}

	/**
	 * `file` with each open trouble on tasks `ids` (about to close) moved
	 * to a task of its own, as `trouble separate` does: a report of what
	 * happened is never withdrawn by its task closing (docs/orchestrator.md,
	 * "困りごと"), it stays until the master handles it. One that stands
	 * for a condition of a closing task (`Trouble.condition`: a member's
	 * stop, a cleanup's hold) reads false with it, and is closed as `over`
	 * in the same write (principle 1), not moved.
	 */
	#troublesKept(
		file: TasksFile,
		ids: ReadonlySet<number>,
		now: number,
	): TasksFile {
		let out = file;
		for (const was of file.troubles ?? []) {
			if (!troubleOpen(was)) continue;
			const about =
				was.condition === undefined
					? undefined
					: parseSubject(was.condition.subject);
			if (about?.kind === "task" && ids.has(about.id)) {
				out = {
					...out,
					troubles: (out.troubles ?? []).map((one) =>
						one.id === was.id
							? { ...one, handled: { at: now, how: "over" as const } }
							: one,
					),
				};
				continue;
			}
			if (!ids.has(was.taskId)) continue;
			const made = this.#madeTask(
				out,
				{ title: troubleTaskTitle(was), tracking: true },
				now,
			);
			const next: Trouble = {
				...was,
				blocking: false,
				taskId: made.id,
				about: was.about ?? was.taskId,
				moved: { at: now, by: "devhub", reason: "タスクが閉じた" },
			};
			out = {
				...made.file,
				troubles: (made.file.troubles ?? []).map((one) =>
					one.id === was.id ? next : one,
				),
			};
		}
		return out;
	}

	escalation(id: number): Escalation | undefined {
		return this.#file.escalations.find((one) => one.id === id);
	}

	requireEscalation(id: number): Escalation {
		const found = this.escalation(id);
		if (found === undefined) {
			const closed = this.wasClosed(id)
				? this.closed("escalation", id)
				: undefined;
			throw new EscalationError(
				closed !== undefined
					? closedRefusal(closed)
					: this.wasClosed(id)
						? `!${String(id)} は閉じていて、アーカイブにありません${this.#archiveUnreadWords()}。何も変えていません (DevHub がアーカイブを持つ前に閉じました)。`
						: `!${String(id)} はありません。devhub --tell escalation list で番号を確かめてください。`,
			);
		}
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
			this.escalation(id) === undefined
		);
	}

	/** A task's escalations, oldest first. */
	escalationsOf(taskId: number): readonly Escalation[] {
		return this.#file.escalations.filter((one) => one.taskId === taskId);
	}

	/**
	 * The open task whose record takes `agentId` now (`taskTaking`, over the
	 * open agents `roster`): one naming it, or one it goes on with the
	 * session of.
	 */
	taskOfAgent(
		agentId: string,
		roster: readonly PresenceAgent[],
	): Task | undefined {
		return taskTaking(this.#file.tasks, agentId, roster);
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

	/** The DevHub version the leader last started on (`TasksFile.devhubVersion`). */
	get devhubVersion(): string | undefined {
		return this.#file.devhubVersion;
	}

	setDevhubVersion(version: string): void {
		if (version === this.#file.devhubVersion) return;
		this.#commit({ ...this.#file, devhubVersion: version });
	}

	/** When the last review went to the orchestrator (`TasksFile.reviewedAt`). */
	get reviewedAt(): number | undefined {
		return this.#file.reviewedAt;
	}

	setReviewedAt(at: number): void {
		if (at === this.#file.reviewedAt) return;
		this.#commit({ ...this.#file, reviewedAt: at });
	}

	/**
	 * The plan order: every open task once, highest priority first
	 * (`model/priority.ts`) — the one order the run queue, the checks, the
	 * lists and the graph's roots read.
	 */
	get planOrder(): readonly number[] {
		return priorityOrder(this.#file.tasks);
	}

	setPriorityOrder(order: readonly number[]): void {
		const open = this.planOrder;
		const priorities = new Map(
			order.map((id, index) => [id, order.length - index]),
		);
		if (
			priorities.size !== order.length ||
			open.length !== order.length ||
			open.some((id) => !priorities.has(id))
		)
			throw new PlanError(
				"開いているタスクをすべて 1 回ずつ渡してください。task plan で読んでからやり直してください。",
			);
		if (open.every((id, index) => id === order[index])) return;
		this.#commit({
			...this.#file,
			tasks: this.#file.tasks.map((task) => {
				const priority = priorities.get(task.id);
				return priority === undefined ? task : { ...task, priority };
			}),
		});
	}

	#priority(id: number | undefined, place: PriorityPlace): number {
		try {
			return resolvePriority(this.#file.tasks, id, place);
		} catch (error) {
			if (error instanceof PriorityError) throw new PlanError(error.message);
			throw error;
		}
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
		const { file, id } = this.#madeTask(this.#file, request, now);
		this.#commit(file);
		return this.requireTask(id);
	}

	/** `file` with the task `request` made in it, placed (`createTask`), and its id. */
	#madeTask(
		given: TasksFile,
		request: NewPlannedTask,
		now: number,
	): { readonly file: TasksFile; readonly id: number } {
		// Refuse an Issue an open task already has, at the store boundary.
		const taken = this.openTaskLinking(
			request.issue === undefined ? [] : [request.issue],
		);
		if (taken !== undefined) throw new DuplicateTask(taken.task, taken.link);
		const id = given.nextTask;
		const priority =
			request.priority === undefined
				? defaultPriority(given.tasks)
				: this.#priority(undefined, request.priority);
		const made = { ...createTask(id, request, now), priority };
		let file: TasksFile = {
			...given,
			nextTask: id + 1,
			tasks: [...given.tasks, made],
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
		return { file, id };
	}

	/**
	 * `file` with a tracking task made for escalation `title` (`Task.tracking`,
	 * docs/orchestrator.md "Tracking tasks"), and its id.
	 */
	#tracking(
		file: TasksFile,
		title: string,
		now: number,
	): { readonly file: TasksFile; readonly id: number } {
		return this.#madeTask(
			file,
			{ title: trackingTitle(title), tracking: true },
			now,
		);
	}

	// --- troubles (`model/troubles.ts`) ----------------------------------

	/** Every trouble kept: the open ones, and the last handled. */
	troubles(): readonly Trouble[] {
		return this.#file.troubles ?? [];
	}

	trouble(id: number): Trouble | undefined {
		return this.troubles().find((one) => one.id === id);
	}

	/** Task `taskId`'s troubles, open or handled. */
	troublesOf(taskId: number): readonly Trouble[] {
		return this.troubles().filter((one) => one.taskId === taskId);
	}

	get nextTroubleId(): number {
		return this.#file.nextTrouble ?? 1;
	}

	/**
	 * A trouble raised (`model/troubles.ts`): blocking, on task
	 * `taskId`; separate, on a task of its own made for it (`Task.tracking`,
	 * 「困りごと: …」), naming the task it came from (none: taskId 0).
	 * Returned as stored.
	 */
	raiseTrouble(
		request: Omit<
			Trouble,
			"id" | "at" | "about" | "handled" | "moved" | "answer"
		>,
		now: number,
	): Trouble {
		let file = this.#file;
		const id = this.nextTroubleId;
		let taskId = request.taskId;
		let about: number | undefined;
		if (!request.blocking) {
			const made = this.#madeTask(
				file,
				{ title: troubleTaskTitle(request), tracking: true },
				now,
			);
			file = made.file;
			// DevHub's own failure about no task names none (taskId 0).
			about = request.taskId > 0 ? request.taskId : undefined;
			taskId = made.id;
		}
		const report: Trouble = {
			...request,
			id,
			taskId,
			...(about === undefined ? {} : { about }),
			at: now,
		};
		this.#commit({
			...file,
			nextTrouble: id + 1,
			troubles: [...(file.troubles ?? []), report],
		});
		return this.requireTrouble(id);
	}

	requireTrouble(id: number): Trouble {
		const one = this.trouble(id);
		if (one !== undefined) return one;
		const closed =
			id >= 1 && id < (this.#file.nextTrouble ?? 1)
				? this.closed("trouble", id)
				: undefined;
		throw new Error(
			closed !== undefined
				? closedRefusal(closed)
				: `trouble ${String(id)} はありません。trouble list で番号を確かめてください。`,
		);
	}

	/** Trouble `id`, replaced by what `change` makes of it. */
	setTrouble(id: number, change: (was: Trouble) => Trouble): Trouble {
		const was = this.requireTrouble(id);
		const next = change(was);
		this.#commit({
			...this.#file,
			troubles: keptTroubles(
				this.troubles().map((one) => (one.id === id ? next : one)),
			),
		});
		return this.requireTrouble(id);
	}

	/**
	 * Blocking trouble `id` moved to a task of its own (`trouble separate`):
	 * its task's error state ends, the report stands there.
	 */
	separateTrouble(
		id: number,
		moved: { readonly by: string; readonly reason?: string },
		now: number,
	): Trouble {
		const was = this.requireTrouble(id);
		const made = this.#madeTask(
			this.#file,
			{ title: troubleTaskTitle(was), tracking: true },
			now,
		);
		const next: Trouble = {
			...was,
			blocking: false,
			taskId: made.id,
			about: was.taskId,
			moved: { at: now, ...moved },
		};
		this.#commit({
			...made.file,
			troubles: (made.file.troubles ?? []).map((one) =>
				one.id === id ? next : one,
			),
		});
		return this.requireTrouble(id);
	}

	/** The open task that links one of `links` (as an item), and which. */
	openTaskLinking(
		links: readonly string[],
		except?: number,
	): { readonly task: Task; readonly link: string } | undefined {
		for (const link of links) {
			const key = itemLinkKey(link);
			if (key === undefined) continue;
			const task = this.#file.tasks.find(
				(one) =>
					one.id !== except &&
					one.done === undefined &&
					[...(one.issue === undefined ? [] : [one.issue]), ...one.pulls].some(
						(each) => itemLinkKey(each) === key,
					),
			);
			if (task !== undefined) return { task, link };
		}
		return undefined;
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
	 * The loop's own fields of open task `id` (`docs/orchestrator.md`, "What
	 * is on the task"), changed by `change` from the task as it stands: a key
	 * given as `undefined` is cleared. A task done or gone changes nothing:
	 * its fields went with it. Not a change of its substance: no rev.
	 */
	setLoopFields(
		id: number,
		change: (task: Task) => {
			readonly [K in LoopField]?: Task[K] | undefined;
		},
	): void {
		const task = this.task(id);
		if (task === undefined || task.done !== undefined) return;
		const next: Record<string, unknown> = { ...task };
		for (const [key, value] of Object.entries(change(task)))
			if (value === undefined) delete next[key];
			else next[key] = value;
		if (JSON.stringify(next) === JSON.stringify(task)) return;
		this.#replace(next as unknown as Task);
	}

	/** The ledger (`TasksFile.standings`, `model/standing.ts`). */
	standings(): readonly Standing[] {
		return this.#file.standings ?? [];
	}

	/**
	 * The ledger's rows `select` picks, replaced by what `change` makes of
	 * them; the others as they were. A row about a task not open is never
	 * written.
	 */
	setStandings(
		select: (one: Standing) => boolean,
		change: (rows: readonly Standing[]) => readonly Standing[],
	): void {
		const all = this.standings();
		const picked = all.filter(select);
		const next = change(picked);
		if (JSON.stringify(next) === JSON.stringify(picked)) return;
		const standings = [...all.filter((one) => !select(one)), ...next];
		const { standings: _before, ...rest } = this.#file;
		this.#commit(standings.length === 0 ? rest : { ...rest, standings });
	}

	/**
	 * `file` as the store holds it: a gate that holds nothing goes the
	 * moment it does, whatever made it so (a task done, an edge removed, a
	 * question releasing it); closed questions and done tasks leave at once,
	 * with their rows of the ledger — the store holds the questions still
	 * asked and the work still open, what the board shows.
	 */
	#settled(file: TasksFile): TasksFile {
		// Every escalation is on a task: one on none is DevHub's bug, thrown.
		for (const one of file.escalations)
			requireEscalationTask(one.taskId, `!${String(one.id)}`);
		// One thing stands on a task, the strongest (`model/forMaster.ts`):
		// what a write left outranked goes back to the task's draft, here,
		// so no reader ever sees two.
		const ordered = applyPrecedence(file, precedenceMoment(file));
		this.#precedenceSaid.push(...ordered.said);
		file = ordered.file;
		const next: TasksFile = {
			...withoutEmptyGates(file, latestMoment(file), this.#file),
			version: TASKS_FILE_VERSION,
		};
		return withoutClosedRows(withoutDone(withoutClosed(next).file));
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
				`%${String(id)} は完了しています。固定するものはありません。`,
			);
		if (task.pinned === true) return;
		this.#replace({ ...task, pinned: true });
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
		this.editEdges({ add: requested, remove: [] }, now);
	}

	/**
	 * The graph edited as one change (`task deps set`, an import of
	 * GitHub's blocked-by): `remove` taken out, then `add` put in, checked
	 * as a whole on the result — a cycle, a node not there, a task done, the
	 * gate rule — and written in one commit, so what reads the plan sees
	 * only before and after, never a step between. Refused whole.
	 */
	editEdges(
		change: {
			readonly add: readonly PlanEdge[];
			readonly remove: readonly PlanEdge[];
		},
		now: number,
	): void {
		const base =
			change.remove.length === 0
				? this.#file
				: withoutEdges(this.#file, change.remove, now);
		const file = this.#withAdded(base, change.add, now);
		if (file === this.#file) return;
		this.#commit(file);
	}

	#withAdded(
		base: TasksFile,
		requested: readonly PlanEdge[],
		now: number,
	): TasksFile {
		// After a finished task: satisfied already, nothing to hold.
		// Before one: refused, as before any done task.
		const letGo = (ref: NodeRef) =>
			isTaskRef(ref) && this.wasFinished(refId(ref));
		for (const edge of requested)
			if (letGo(edge.to))
				throw new PlanError(
					`%${String(refId(edge.to))} は完了しています。もうその前には何も置けません。`,
				);
		const edges = requested.filter((edge) => !letGo(edge.from));
		if (edges.length === 0) return base;
		const file = withEdges(base, edges, now);
		// A gate put before a task (or a task after one) may not have that
		// task's own work as its satisfier.
		const before = planOf(base, this.#assignedToMe);
		refuseSelfHeld(
			file,
			file.gates
				.filter((one) => before.selfHeld(one.id) === undefined)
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
		return file;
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
			const emptied = (this.#file.emptiedGates ?? []).findLast(
				(one) => one.gate === id,
			);
			throw new PlanError(
				emptied?.how !== undefined
					? `gate=${String(id)} は満たされ (${emptied.how})、消しました。満たされたゲートは何も止めません。また待つなら新しいゲートを付けてください (task gate new)。`
					: emptied !== undefined
						? `gate=${String(id)} 「${emptied.words}」 は空になったので消しました。何も止めていませんでした (後のものが完了したか、もう後にありません)。また待つなら新しいゲートを付けてください (task gate new)。`
						: `gate=${String(id)} はありません。'devhub --tell task plan' で確かめてください。`,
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
				"ゲートには待つものを付けてください: --until <条件> (cmd:、time:、external:、changed:)。",
			);
		if (conditions.length > GATE_CONDITIONS_MAX)
			throw new GateConditionError(
				`ゲートの --until は ${String(GATE_CONDITIONS_MAX)} 個まで (どれか 1 つで満たす) です。`,
			);
		const timesOnly = conditions.every((one) => one.kind === "time");
		const by: Satisfier | undefined =
			request.by ?? (timesOnly ? { kind: "clock" } : undefined);
		if (by === undefined)
			throw new GateConditionError(
				"ゲートには満たす者を付けてください: --by agent=<id>、--by %<t>、DevHub の外の誰か (--by 'upstream maintainer'。マスターではありません。マスターにはエスカレーションで聞きます)。動かす者がいないと、作業はいつまでも待ちます。",
			);
		if (by.kind === "clock" && !timesOnly)
			throw new GateConditionError(
				"--by clock は時刻だけのゲート用です。ほかの条件を満たす者を指定してください。",
			);
		if (by.kind === "task") this.requireTask(by.task);
		if (request.before.length === 0)
			throw new GateConditionError(
				"ゲートには止めるものを付けてください: --before <task> (それを待つ作業)。",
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
		refuseSelfHeld(file, [id], this.#assignedToMe);
		refuseGates(file, [id], this.#assignedToMe);
		this.#commit(file);
		return gate;
	}

	/**
	 * A gate met: deleted from the plan, its record on the file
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

	/**
	 * Who satisfies it, when it is expected, its note, or its conditions
	 * (`--until`, given whole: statiolake/project-items#340) changed. New
	 * conditions are checked as `createGate` checks them, and counted from
	 * the edit: the gate is armed again at `now` at the earliest
	 * (`Gate.conditionsAt`: an `--expect` duration, the default expectation
	 * and the external check's slot count from it), its last "still not" is
	 * dropped (it was about the old ones), and a `changed:` item it had
	 * before keeps what it is compared against while a new one is read from
	 * the next pass. A clock's gate given more than times needs its `--by`
	 * in the same edit: DevHub names no satisfier.
	 */
	editGate(
		id: number,
		edit: {
			readonly by?: Satisfier;
			readonly expectMs?: number;
			readonly expectAt?: number;
			readonly note?: string;
			readonly until?: readonly GateCondition[];
		},
		now: number,
	): Gate {
		const gate = this.requireGate(id);
		if (edit.by?.kind === "task") this.requireTask(edit.by.task);
		const by = edit.by ?? gate.by;
		const conditions =
			edit.until === undefined
				? gate.conditions
				: conditionsEdited(gate.conditions, edit.until);
		if (edit.until !== undefined) {
			const timesOnly = conditions.every((one) => one.kind === "time");
			if (by.kind === "clock" && !timesOnly)
				throw new GateConditionError(
					`--by clock は時刻だけのゲート用です。gate=${String(id)} は時計のゲート (時刻だけ) なので、ほかの条件にするなら満たす者を同じ task gate edit の --by で指定してください (agent=<id>、%<t>、DevHub の外の誰か)。何も変えていません。`,
				);
		}
		const { expectMs: _ms, expectAt: _at, checked: _checked, ...rest } = gate;
		const next: Gate = {
			...rest,
			...(edit.until === undefined && gate.checked !== undefined
				? { checked: gate.checked }
				: {}),
			by,
			conditions,
			...(edit.until === undefined ? {} : { conditionsAt: now }),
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
				`gate=${String(id)} は DevHub が自分で読みます (${gate.conditions.map((one) => one.kind).join(", ")})。答えることはありません。`,
			);
		if (planOf(this.#file).gateState(id) !== "open")
			throw new GateConditionError(
				`gate=${String(id)} はまだ有効ではありません。その前のものが満たされていないので、聞かれません。`,
			);
		const text = note.trim();
		if (text === "")
			throw new GateConditionError(
				'task gate wait には --note "<確かめたこと>" を付けてください: まだ満たされていない根拠です。',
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

	/**
	 * A one-off for the main leader about no task (`withOneOffs`): kept, a
	 * row of the ledger, until it is said.
	 */
	addOneOff(
		kind: "gate_removed" | "links_changed" | "workflow_reset" | "emitted",
		words: readonly string[],
		now: number,
	): void {
		this.setStandings(
			(one) => one.kind === kind,
			(rows) => withOneOffs(rows, kind, words, now),
		);
	}

	/** The blocked-by sync's provenance (`TasksFile.issueDependencies`). */
	setIssueDependencies(pairs: readonly IssuePair[]): void {
		const { issueDependencies: was, ...rest } = this.#file;
		const same =
			(was ?? []).length === pairs.length &&
			(was ?? []).every(
				(one, at) =>
					one.blocked === pairs[at]!.blocked &&
					one.blocker === pairs[at]!.blocker &&
					one.left === pairs[at]!.left,
			);
		if (same) return;
		this.#commit(
			pairs.length === 0 ? rest : { ...rest, issueDependencies: pairs },
		);
	}

	/** Task `id`'s pull requests set to `pulls` (DevHub's reading of its Issue). */
	syncPulls(id: number, pulls: readonly string[], now: number): Task {
		const task = this.requireTask(id);
		const next = syncPulls(task, pulls, now);
		return next === task ? task : this.#replace(next);
	}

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

	/** `task link T <pr>`: a pull request of T's work, on its record (`linkPull`). */
	linkPull(id: number, pull: string, now: number): Task {
		const task = this.requireTask(id);
		const next = linkPull(task, pull, now);
		return next === task ? task : this.#replace(next);
	}

	/** `task unlink T <pr>`: taken off its record (`unlinkPull`). */
	unlinkPull(id: number, pull: string, now: number): Task {
		return this.#replace(unlinkPull(this.requireTask(id), pull, now));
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
		/** `primary` takes one agent alone (`Task.primary`). */
		role: TaskRole,
	): Task {
		if (role === "primary" && agents.length !== 1)
			throw new Error(
				`タスクの主担当は 1 体です。--primary で付けるのは 1 体にし (${String(agents.length)} 体渡されました)、ほかは --secondary で付けてください。`,
			);
		let bound = this.requireTask(id);
		for (const agent of agents) bound = bindAgent(bound, agent, now, role);
		return this.#placed(bound, new Set(agents.map((one) => one.agentId)), now);
	}

	/**
	 * `agentId` goes on with the conversation of task `id`'s agent `was`
	 * (`succeedAgent`): the entry takes the new id in its place, its role
	 * kept. It leaves the other open task it was on.
	 */
	succeed(
		id: number,
		was: string,
		agent: { readonly agentId: string; readonly name: string },
		now: number,
	): Task {
		const bound = succeedAgent(this.requireTask(id), was, agent, now);
		return this.#placed(bound, new Set([agent.agentId]), now);
	}

	/** `task primary T <agent>` (`choosePrimary`). */
	choosePrimary(id: number, agentId: string, now: number): Task {
		const task = this.requireTask(id);
		const next = choosePrimary(task, agentId, now);
		return next === task ? task : this.#replace(next);
	}

	/**
	 * `bound` written, and each of `ids` taken off the other open task it
	 * was on (an agent works on one task at a time; a done task keeps it, as
	 * the work's history) — its primary there with it (`unbindAgent`).
	 */
	#placed(bound: Task, ids: ReadonlySet<string>, now: number): Task {
		const tasks = this.#file.tasks.map((one) => {
			if (one.id === bound.id) return bound;
			if (one.done !== undefined) return one;
			let next = one;
			for (const agent of one.agents)
				if (ids.has(agent.agentId))
					next = unbindAgent(next, agent.agentId, now);
			return next;
		});
		this.#commit({ ...this.#file, tasks });
		return bound;
	}

	unbind(id: number, agentId: string, now: number): Task {
		return this.#replace(unbindAgent(this.requireTask(id), agentId, now));
	}

	/**
	 * `task done`: completed. An escalation or draft still open on it is
	 * withdrawn with it (`withTasksClosed`).
	 */
	complete(id: number, note: string | undefined, now: number): Task {
		const done = completeTask(this.requireTask(id), note, now);
		const file = this.#troublesKept(
			withTasksClosed(this.#file, new Set([id]), now),
			new Set([id]),
			now,
		);
		this.#commit({
			...file,
			tasks: file.tasks.map((one) => (one.id === id ? done : one)),
		});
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
	 * agent not among them marked stopped. Writes only what moved. The
	 * entries stopped by this observation, with a session, are answered: what
	 * their CLI keeps and what their folder is are asked once now
	 * (`TaskAgent.sessionGone`, `TaskAgent.folderGone`).
	 */
	observe(
		live: readonly LiveTaskAgent[],
		now: number,
		/** Every Agent open now, followed or not (`recordTakes`'s `isOpen`). */
		open: ReadonlySet<string>,
	): readonly TaskAgent[] {
		const stopped: TaskAgent[] = [];
		const byId = new Map(live.map((one) => [one.agentId, one]));
		const isOpen = (id: string) => open.has(id);
		let changed = false;
		const tasks = this.#file.tasks.map((task) => {
			let moved = false;
			const agents = task.agents.map((entry) => {
				// Who the record is now (`recordTakes`).
				const seen =
					byId.get(entry.agentId) ??
					live.find(
						(one) =>
							recordTakes(
								entry,
								{ id: one.agentId, session: one.session },
								isOpen,
							) !== undefined,
					);
				// A done task's agents are history: only their stopping is kept.
				const next =
					task.done !== undefined && seen === undefined
						? entry
						: observedAgent(entry, seen, now);
				if (next !== entry) moved = true;
				if (
					entry.stoppedAt === undefined &&
					next.stoppedAt !== undefined &&
					next.sessions.length > 0
				)
					stopped.push(next);
				return next;
			});
			if (!moved) return task;
			changed = true;
			// The primary follows its record to the agent going on with it.
			const at = task.agents.findIndex((one) => one.agentId === task.primary);
			const primary = at < 0 ? undefined : agents[at]!.agentId;
			// Resumed under a new id twice over: one entry per conversation.
			const unique = agents.filter(
				(one, index) =>
					agents.findIndex((other) => other.agentId === one.agentId) === index,
			);
			const { primary: _was, ...rest } = task;
			return withoutSuperseded({
				...rest,
				agents: unique,
				...(primary === undefined ? {} : { primary }),
			});
		});
		if (changed) this.#commit({ ...this.#file, tasks });
		return stopped;
	}

	/**
	 * The stopped agent `agentId` ran `session`, which its CLI no longer
	 * keeps: recorded on each entry of it (`withSessionGone`), so the board
	 * says so without asking the CLI again. Writes only what moved.
	 */
	sessionGone(agentId: string, session: string): void {
		let changed = false;
		const tasks = this.#file.tasks.map((task) => {
			const next = withSessionGone(task, agentId, session);
			if (next !== task) changed = true;
			return next;
		});
		if (changed) this.#commit({ ...this.#file, tasks });
	}

	/**
	 * The stopped agent `agentId`'s folder `folder` was asked, when it
	 * stopped or when its resume was: `gone`, a file or of no one clone, or
	 * undefined, a folder that serves. Recorded on each entry of it that ran
	 * there (`withFolderGone`), so the board says so without asking the
	 * filesystem. Writes only what moved.
	 */
	folderGone(
		agentId: string,
		folder: string,
		gone: FolderObstacle | undefined,
	): void {
		let changed = false;
		const tasks = this.#file.tasks.map((task) => {
			const next = withFolderGone(task, agentId, folder, gone);
			if (next !== task) changed = true;
			return next;
		});
		if (changed) this.#commit({ ...this.#file, tasks });
	}

	/**
	 * `agentId` started or ended a turn of work at `now`: its entry on each
	 * open task it is bound to says so (`TaskAgent.workedAt`). Nothing is written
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

	/**
	 * The person's direct talk with `agentId` started at `since`, or ended
	 * (undefined), on the open task it is bound to (`TaskAgent.directTalk`).
	 * The task it was on, or undefined when nothing changed.
	 */
	setDirectTalk(agentId: string, since: number | undefined): Task | undefined {
		let changed: Task | undefined;
		const tasks = this.#file.tasks.map((task) => {
			if (task.done !== undefined) return task;
			const next = withDirectTalk(task, agentId, since);
			if (next !== task) changed = next;
			return next;
		});
		if (changed !== undefined) this.#commit({ ...this.#file, tasks });
		return changed;
	}

	/** Task `id`'s primary (`primaryOf`), when `among` allows it. */
	pickAgent(
		id: number,
		among?: (agent: TaskAgent) => boolean,
	): TaskAgentPick | undefined {
		return primaryOf(this.requireTask(id), among);
	}

	// --- escalations ---------------------------------------------------------------

	/**
	 * An agent's raise (`escalation new`, `task done`, `escalation reraise`):
	 * the task's draft (`raiseEscalation`), beside any other. `by`:
	 * the raising agent, the only one that may amend it (`editDraft`).
	 */
	raise(
		request: NewEscalation,
		now: number,
		options: RaiseOptions = {},
	): Escalation {
		const { file, escalation } = raiseEscalation(this.#file, request, now, {
			...options,
			finished: (id) => this.wasFinished(id),
		});
		this.#commit(file);
		return escalation;
	}

	/** Draft `id` amended by its raiser `by` (`escalation edit`). */
	editDraft(
		id: number,
		by: string | undefined,
		changes: DraftChanges,
	): Escalation {
		const { file, escalation } = editDraft(this.#file, id, by, changes);
		this.#commit(file);
		return escalation;
	}

	/** Draft `id`, when `by` may amend its words now (`editableDraft`); refused otherwise. */
	requireEditableDraft(id: number, by: string | undefined): Escalation {
		return editableDraft(this.#file, id, by);
	}

	/** Draft `id` shown (`promoteDraft`): its hour starts now. */
	promote(id: number, now: number): Escalation {
		const { file, escalation } = promoteDraft(this.#file, id, now);
		this.#commit(file);
		return escalation;
	}

	/**
	 * DevHub's raise, shown at once (`raiseByDevhub`): on `raise.taskId`,
	 * held at once if a stronger one stands there, and what it outranks
	 * there put back to the draft (`applyPrecedence`, `#settled`); about no
	 * task, on a tracking task made for it in the same write. Nothing while
	 * one stands for its condition.
	 */
	raiseByDevhub(raise: DevhubRaise, now: number): DevhubRaised {
		if (raise.taskId !== undefined) {
			const task = this.task(raise.taskId);
			if (task === undefined || task.done !== undefined)
				throw new EscalationError(
					`%${String(raise.taskId)} は開いていません。DevHub が上げるのは開いている作業についてだけです。`,
				);
		}
		const standing = standingFor(this.#file, raise.condition);
		if (standing !== undefined) return { kind: "stands", escalation: standing };
		const on =
			raise.taskId !== undefined
				? { file: this.#file, id: raise.taskId }
				: this.#tracking(this.#file, raise.title, now);
		const { file, raised } = raiseByDevhub(on.file, raise, on.id, now);
		this.#commit(file);
		// As the precedence left it: held at once where a stronger one stands.
		return raised.kind === "raised"
			? {
					kind: "raised",
					escalation: this.requireEscalation(raised.escalation.id),
				}
			: raised;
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
		choice?: string,
	): {
		readonly escalation: Escalation;
		readonly outcome: AnswerOutcome;
	} {
		this.requireEscalation(id);
		const result = answerInFile(this.#file, id, markdown, now, heads, choice);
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

	/** The leader's memory (`TasksFile.lessons`, `model/leaderMemory.ts`). */
	lessons(): readonly MemoryLesson[] {
		return this.#file.lessons ?? [];
	}

	/** The leader's memory replaced by `lessons` (the light step's change, the person's edit). */
	setLessons(lessons: readonly MemoryLesson[]): void {
		const { lessons: _was, ...rest } = this.#file;
		this.#commit(lessons.length === 0 ? rest : { ...rest, lessons });
	}

	/** The last lesson reading for the memory that failed (`LessonFailure`). */
	lessonFailure(): LessonFailure | undefined {
		return this.#file.lessonFailure;
	}

	/** The last failed lesson reading recorded; undefined: a reading succeeded since. */
	setLessonFailure(failure: LessonFailure | undefined): void {
		if (failure === undefined && this.#file.lessonFailure === undefined) return;
		const { lessonFailure: _was, ...rest } = this.#file;
		this.#commit(
			failure === undefined ? rest : { ...rest, lessonFailure: failure },
		);
	}

	/** The main leader's context the memory was last given in (`memoryCheck`). */
	memoryGiven(): MemoryGiven | undefined {
		return this.#file.memoryGiven;
	}

	setMemoryGiven(given: MemoryGiven | undefined): void {
		if (JSON.stringify(given) === JSON.stringify(this.#file.memoryGiven))
			return;
		const { memoryGiven: _was, ...rest } = this.#file;
		this.#commit(given === undefined ? rest : { ...rest, memoryGiven: given });
	}

	/**
	 * The screener's verdict on escalation `id`, recorded
	 * (`Escalation.screener`), with its summary of it when it gave one
	 * (`Escalation.summary`).
	 */
	setScreener(
		id: number,
		screener: EscalationScreener,
		summary?: string,
	): Escalation {
		const next = {
			...this.requireEscalation(id),
			screener,
			...(summary === undefined ? {} : { summary }),
		};
		this.#commit({
			...this.#file,
			escalations: this.#file.escalations.map((one) =>
				one.id === id ? next : one,
			),
		});
		return next;
	}

	/**
	 * The copy of the master's answer owed to the main leader on escalation
	 * `id` (`Escalation.leaderCopy`): recorded, kept in the file, so a
	 * restart still owes it. Cleared by `setLeaderTold`.
	 */
	setLeaderCopy(id: number, copy: LeaderCopy): void {
		const found = this.requireEscalation(id);
		const next: Escalation = { ...found, leaderCopy: copy };
		this.#commit({
			...this.#file,
			escalations: this.#file.escalations.map((one) =>
				one.id === id ? next : one,
			),
		});
	}

	/**
	 * The main leader got the master's answer to escalation `id` at `at`
	 * (`Escalation.leaderTold`) — its copy, or the delivery itself: no copy
	 * is owed any more, and none goes again. The first time stands.
	 */
	setLeaderTold(id: number, at: number): void {
		const found = this.requireEscalation(id);
		if (found.leaderTold !== undefined && found.leaderCopy === undefined)
			return;
		const { leaderCopy: _was, ...rest } = found;
		const next: Escalation = { ...rest, leaderTold: found.leaderTold ?? at };
		this.#commit({
			...this.#file,
			escalations: this.#file.escalations.map((one) =>
				one.id === id ? next : one,
			),
		});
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

	/**
	 * The leader's screening turn releases a member's escalation to the
	 * person (`releaseScreened`).
	 */
	release(id: number, by: string, reason: string, now: number): Escalation {
		const result = releaseScreened(this.#file, id, by, reason, now);
		this.#commit(result.file);
		return result.escalation;
	}

	/**
	 * Withdrawn escalation `id` raised again (`escalation reraise`): the
	 * task's draft, as it was — its kind, step, title, body, links and
	 * contact (`reraiseRequest`) — raised by `by` like any agent's.
	 */
	reraise(
		id: number,
		now: number,
		by: string | undefined,
		extra: Partial<NewEscalation> = {},
	): Escalation {
		const request = reraiseRequest(this.#file, id);
		return this.raise({ ...request, ...extra }, now, {
			...(by === undefined ? {} : { by }),
		});
	}

	/**
	 * The lines the precedence said since the last call (`applyPrecedence`,
	 * applied on every write): one per escalation put back to its task's
	 * draft. For the log.
	 */
	takePrecedenceSaid(): readonly string[] {
		const said = this.#precedenceSaid;
		this.#precedenceSaid = [];
		return said;
	}

	#precedenceSaid: string[] = [];

	/** Escalation `id` withdrawn into the past (`withdrawInFile`). */
	withdraw(
		id: number,
		note: string | undefined,
		now: number,
	): { readonly escalation: Escalation } {
		this.requireEscalation(id);
		const { file, escalation } = withdrawInFile(this.#file, id, note, now);
		this.#commit(file);
		return { escalation };
	}

	/**
	 * The text of what stands for DevHub's `condition` with `text`
	 * appended: a transcript read after the raise.
	 */
	appendToDevhub(condition: EscalationCondition, text: string): void {
		const one = this.#file.escalations.find((each) =>
			standsFor(each, condition),
		);
		if (one === undefined) return;
		const next: Escalation = {
			...one,
			question: { ...one.question, markdown: one.question.markdown + text },
		};
		this.#commit({
			...this.#file,
			escalations: this.#file.escalations.map((each) =>
				each.id === one.id ? next : each,
			),
		});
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
		const before = this.#file;
		this.#file = this.#settled(file);
		this.#archiveDue.push(...leaving(before, file, this.#file, Date.now()));
		if (this.#transaction !== undefined) {
			this.#transaction.changed = true;
			return;
		}
		this.#published();
	}

	/** Set while `transaction` runs: the file before it, and whether it moved. */
	#transaction:
		| {
				readonly before: TasksFile;
				/** How many records were due to the archive (`#archiveDue`). */
				readonly archived: number;
				changed: boolean;
		  }
		| undefined;

	/**
	 * `fn`'s changes as one: each still checked and applied as it is made,
	 * but written and told to the listeners (the invariant, the plan's
	 * schedule, the board) once, at the end — what reads the store sees the
	 * state before and the state after, never one between. A throw puts the
	 * file back as it was, and nothing is told. Synchronous only; one inside
	 * another is part of the outer one.
	 */
	transaction<T>(fn: () => T): T {
		if (this.#transaction !== undefined) return fn();
		const open = {
			before: this.#file,
			archived: this.#archiveDue.length,
			changed: false,
		};
		this.#transaction = open;
		let result: T;
		try {
			result = fn();
		} catch (error: unknown) {
			this.#file = open.before;
			this.#archiveDue.length = open.archived;
			this.#transaction = undefined;
			throw error;
		}
		this.#transaction = undefined;
		if (open.changed) this.#published();
		return result;
	}

	/** Set by `writeThrough`: every change is written as it is made. */
	#writeThrough = false;

	/**
	 * DevHub quitting: the change waiting is written now, and every change
	 * from here on is written as it is made, not `TASKS_WRITE_DELAY_MS` later
	 * — the exit may come before then, and a change answered must be kept.
	 * Changes are still accepted: what may change them while DevHub goes (a
	 * page still served, an Agent's turn ending) is refused or stopped where
	 * it comes in, not dropped here.
	 */
	writeThrough(): void {
		this.#writeThrough = true;
		this.flush();
	}

	/** The file as it is now: written (or held to be) and told. */
	#published(): void {
		// Nothing on disk: what left is in the archive at once.
		if (this.path === undefined) this.#archiveWrite();
		if (this.path !== undefined) {
			if (this.io.later === undefined || this.#writeThrough) this.flush(true);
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
		if (this.#aside !== undefined) {
			this.io.write(this.#aside.path, this.#aside.text);
			this.#aside = undefined;
		}
		// The archive first: what leaves the tasks file is never written
		// out of it before it is in the archive (a failure between the two
		// leaves it in both, never in neither).
		this.#archiveWrite();
		this.io.write(this.path, `${JSON.stringify(this.#file, null, 1)}\n`);
	}

	// --- the archive (`model/archive.ts`, statiolake/project-items#207) ------

	/** Where the archive is read and appended. */
	readonly #archiveFile: {
		readonly read: () => string;
		readonly append: (text: string) => void;
	};

	/** What left the tasks file and is not in the archive yet, oldest first. */
	readonly #archiveDue: Closed[] = [];

	/** The archive as read the first time a lookup asked (never by the loop). */
	#archiveRead:
		| { readonly records: Map<string, Closed>; readonly unread: number }
		| undefined;

	/** What is due appended to the archive (and to its reading, once read). */
	#archiveWrite(): void {
		if (this.#archiveDue.length === 0) return;
		const due = this.#archiveDue.splice(0);
		try {
			this.#archiveFile.append(due.map(archiveLine).join(""));
		} catch (error: unknown) {
			this.#archiveDue.unshift(...due);
			throw error;
		}
		for (const one of due)
			this.#archiveRead?.records.set(closedKey(one.kind, one.id), one);
	}

	/**
	 * The closed one of `kind` numbered `id`, as the archive keeps it, or
	 * undefined: read off the archive the first time a lookup asks — a
	 * reference shown, a command naming it —, never by the loop.
	 */
	closed(kind: Closed["kind"], id: number): Closed | undefined {
		const key = closedKey(kind, id);
		const due = this.#archiveDue.findLast(
			(one) => closedKey(one.kind, one.id) === key,
		);
		if (due !== undefined) return due;
		if (this.#archiveRead === undefined) {
			const read = readArchive(this.#archiveFile.read());
			this.#archiveRead = {
				records: new Map(read.records),
				unread: read.unread,
			};
		}
		return this.#archiveRead.records.get(key);
	}

	/** The archive's lines that do not read, said where a lookup finds nothing. */
	#archiveUnreadWords(): string {
		const unread = this.#archiveRead?.unread ?? 0;
		return unread === 0
			? ""
			: ` (アーカイブの ${String(unread)} 行が読めません)`;
	}
}

/**
 * What leaves the tasks file by a write (`#commit`): each task, escalation
 * and trouble `before` holds and `after` does not, as it stood last —
 * in `file`, the write as made, when it is there (a task done), else in
 * `before` (one dropped) — with how it closed.
 */
function leaving(
	before: TasksFile,
	file: TasksFile,
	after: TasksFile,
	now: number,
): Closed[] {
	const gone = <T extends { readonly id: number }>(
		was: readonly T[],
		made: readonly T[],
		kept: readonly T[],
	): T[] => {
		const held = new Set(kept.map((one) => one.id));
		return was
			.filter((one) => !held.has(one.id))
			.map((one) => made.find((each) => each.id === one.id) ?? one);
	};
	// Its close as decided, as it stood before the close took it off.
	const decided = (id: number) =>
		before.tasks.find((one) => one.id === id)?.cleanupHold;
	return [
		...gone(before.tasks, file.tasks, after.tasks).map((one) =>
			closedTask(one, now, one.cleanupHold ?? decided(one.id)),
		),
		...gone(before.escalations, file.escalations, after.escalations).map(
			(one) => closedEscalation(one, now),
		),
		...gone(
			before.troubles ?? [],
			file.troubles ?? [],
			after.troubles ?? [],
		).map((one) => closedTrouble(one, now)),
	];
}

/** Task `id`'s deadline set to `at` now, its `W0` the plan's weight now. */
function deadlineIn(
	file: TasksFile,
	id: number,
	at: number,
	now: number,
): TasksFile {
	if (!Number.isFinite(at))
		throw new PlanError("--deadline は時刻ではありません。");
	if (at <= now)
		throw new PlanError(
			"--deadline が過去です。期限はこれからの作業に付けてください。",
		);
	const weight0 = planOf(file).weightNow(id, now);
	return {
		...file,
		tasks: file.tasks.map((one) =>
			one.id === id ? setDeadline(one, { at, setAt: now, weight0 }, now) : one,
		),
	};
}
