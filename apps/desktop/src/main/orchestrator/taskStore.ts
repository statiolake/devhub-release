import { escalationRef, type Raised, troubleRef } from "../../model/raised.js";
import type { ReportActor } from "../../model/screening.js";
import { withOneOffs, type Row } from "../../model/row.js";
/**
 * The tasks and their escalations, and which agent is the orchestrator, on
 * disk: one file per profile, `<userData>/devhub/orchestrator-tasks.json`. Kept
 * apart from `state.json` on purpose: that file is the window's arrangement,
 * refused whole when it does not read; the person's answers are worth more than
 * that, and a DevHub that cannot read this one moves it aside (`.corrupt`) and
 * says so. A newer DevHub's stays as it is, and the board is off (`TasksOff`).
 *
 * **From an older DevHub.** `model/tasksStorage/` reads what is stored in
 * whatever form it was written; this store knows no form but today's. The file
 * as read is copied aside first (`tasksOnDisk.ts`). When that write fails, the
 * old file stays where it was, to be copied aside before the store's next write
 * or converted again at the next start.
 *
 * Every change goes through the pure operations in `model/`, and is settled
 * (`model/tasksSettled.ts`); this class numbers, keeps the rules that span
 * tasks (an agent is bound to one open task at most), writes and tells.
 */

import {
	itemNow,
	type ItemNames,
	withItemsRenamed,
} from "../../model/itemRenames.js";
import { NEWER_WROTE } from "../../model/stateReading.js";
import { sameList } from "../../model/sameList.js";
import { sameJson } from "../../model/jsonValue.js";
import {
	closedTask,
	type ClosedTask,
	type TaskClose,
	type BoardRef,
	type KeptLabel,
	type KeptRef,
	ARCHIVE_FILE,
	NOT_HELD_SHOWN,
	type Closed,
	closedEscalation,
	closedTrouble,
} from "../../model/archive.js";
import {
	TASKS_FILE,
	EMPTY_TASKS,
	type EmptiedGate,
	type NextNumbers,
	type TasksFile,
	type UnreadRecord,
} from "../../model/tasksFile.js";
import { picturesOf, SUBJECT_FOLDER } from "./personPictures.js";
import {
	type AgentId,
	type EscalationId,
	type GateId,
	mintId,
	type SessionId,
	type TaskId,
	type TroubleId,
} from "../../model/ids.js";
import type { Agent } from "../../model/agent.js";
import { type SuppressedEvent, withMute } from "../../model/escalationKinds.js";
import type { FailedAct } from "../../model/failedAct.js";
import { sameCondition, type Condition } from "../../model/condition.js";
import {
	type EscalationNumber,
	gateMark,
	type GateNumber,
	taskMark,
	type TaskNumber,
	taskTag,
	type TroubleNumber,
} from "../../model/orchestrationNumbers.js";
import {
	closedRefusal,
	GONE_REFUSAL,
	unknownRefusal,
	unrecordedRefusal,
} from "../../model/archiveForAgents.js";
import {
	type GitHubItem,
	type GitHubItemId,
	gitHubItemUrl,
} from "../../model/github.js";
import { Listeners } from "../../model/listeners.js";
import {
	bothSaid,
	type FileSaid,
	FileUnopened,
	unreadSaid,
	unwrittenFile,
	START_THE_NEWER,
} from "../storage/fileSaid.js";
import type { IssuePair } from "../../model/issueDependencies.js";
import { isTask } from "../../model/subject.js";
import type { FolderObstacle } from "../../model/resumeObstacle.js";
import { dirname, join } from "node:path";
import type {
	LessonFailure,
	MemoryGiven,
	MemoryLesson,
} from "../../model/leaderMemory.js";
import { EscalationError } from "../../model/escalationChecks.js";
import {
	type Escalation,
	type EscalationScreener,
	type ScreenerReturn,
	type EscalationAnsweredBy,
	type LeaderCopy,
	type NewEscalation,
	type ShownHeads,
	closedAt,
} from "../../model/escalations.js";
import {
	bindAgent,
	observedTask,
	withAgentsOn,
	withSessionGone,
	withFolderGone,
	unbindAgent,
	markWorked,
	withDirectTalk,
	memberAgentOf,
	ranIn,
	earlierRuns,
	sessionLeftBy,
	succeedAgent,
	type TaskAgent,
	type TaskAgentPick,
	type TaskAgentPlace,
} from "../../model/taskAgents.js";
import {
	editTask,
	linkPull,
	unlinkPull,
	syncPulls,
	setDeadline,
	trackingTitle,
	type NewTask,
	type Task,
	type TaskEdit,
	type TaskApproval,
	type CleanupHold,
	type TaskPlacement,
	type AnswerDelivery,
	type TaskWords,
	unsentRequest,
} from "../../model/tasks.js";
import { recordTakes, taskTaking } from "../../model/taskPresence.js";
import {
	type FileWithTask,
	planOf,
	withEdges,
	withTask,
	withGateMet,
	withoutEdges,
	gateIn,
} from "../../model/tasksPlan.js";
import {
	convertOldFiles,
	readTasksFile,
} from "../../model/tasksStorage/read.js";
import {
	troubleOn,
	type Trouble,
	type TroubleMove,
} from "../../model/troubles.js";
import type { ItemChange } from "../../model/gateTerms.js";
import {
	type Plan,
	isGateRef,
	PlanError,
	isTaskRef,
	taskRef,
	type Gate,
	type NodeRef,
	type PlanEdge,
	type Ownership,
} from "../../model/plan.js";
import {
	PriorityError,
	priorityOrder,
	prioritiesOf,
	resolvePriority,
	type PriorityPlace,
} from "../../model/priority.js";
import {
	type WordsChanges,
	editDraft,
	editableDraft,
	fillOwnHead,
	promoteDraft,
	raiseByDevhub,
	releaseScreened,
	reraiseRequest,
	returnsAnswered,
	answerInFile,
	raiseEscalation,
	withEscalation,
	withdrawInFile,
	standingFor,
	type DevhubRaise,
	type DevhubRaised,
	type RaiseOptions,
	escalationOf,
	type AnsweredEscalation,
} from "../../model/escalationRules.js";
import { Refusal } from "../../model/refusal.js";
import {
	goneOnUnread,
	JsonNewer,
	refuseNewer,
	whyUnread,
} from "../storage/jsonFile.js";
import { TASKS_FILE_VERSION } from "../../model/tasksStorage/current/file.js";
import { whyUnwritten } from "../../model/atomicFile.js";
import { type TaskStoreIo, DISK, TasksOnDisk } from "./tasksOnDisk.js";
import {
	separated,
	settled,
	withoutTasks,
	withTasksClosed,
	withTrouble,
} from "../../model/tasksSettled.js";
import { withAgentsNow } from "../../model/resumedAgents.js";
import {
	refuseGates,
	refuseSelfHeld,
	type NewGate,
	gateMade,
	gateEdited,
	gateFoundUnmet,
	gateComparedWith,
	withoutGate,
	type GateEdit,
} from "../../model/gateRules.js";
import { TaskArchive } from "./taskArchive.js";
import type { MachineFolder } from "../../model/machineId.js";
import type { EdgesChange } from "../cli/tell/edges.js";
import { isCardOf } from "../../model/cardTree.js";

const WAIT_AGAIN = "また待つなら新しいゲートを付けてください (task gate new)。";

/** The mark of one closed that left no record: its number went with it. */
const NO_LONGER_KNOWN = "(もうないもの)";

const gateEmptied = ({ number, how, words }: EmptiedGate): PlanError =>
	new PlanError(
		how !== undefined
			? `${gateMark(number)} は満たされ (${how})、消しました。満たされたゲートは何も止めません。${WAIT_AGAIN}`
			: `${gateMark(number)} 「${words}」 は空になったので消しました。何も止めていませんでした (後のものが完了したか、もう後にありません)。${WAIT_AGAIN}`,
	);

/** With its place in the plan. */
export interface NewPlannedTask extends NewTask {
	/** `--after`: it comes after these. */
	readonly after?: readonly NodeRef[];
	/** `--before`: these come after it. */
	readonly before?: readonly NodeRef[];
	/** Its own, epoch ms. */
	readonly deadline?: number;
	/** Absent: below the lowest open task. */
	readonly priority?: PriorityPlace;
}

/** As each text that keeps to it says it. */
export const ONE_TASK_PER_ISSUE = "開いたタスクは Issue に 1 つです。";

/** Its item is an open task's already. */
class DuplicateTask extends Refusal {
	override readonly name = "DuplicateTask";
	constructor(
		readonly existing: Task,
		item: GitHubItem,
	) {
		const link = gitHubItemUrl(item);
		const refused = (whose: string, work: string, dropped: string) =>
			`${link} はもう${whose}のものです。${ONE_TASK_PER_ISSUE}${work}、先にそれを捨ててください${dropped}。何も作っていません。`;
		super(
			refused(
				` ${taskTag(existing)} `,
				`${taskMark(existing.number)} で作業するか (agent new --task ${String(existing.number)} … / issue assign <url> --task ${String(existing.number)} …)`,
				` (task drop ${String(existing.number)})`,
			),
			refused(`「${existing.title}」のタスク`, "そのタスクで作業するか", ""),
		);
	}
}

/**
 * The board is off: its file is a newer DevHub's, and what is in it is not this
 * one's to add to.
 */
export class TasksOff extends Refusal {
	override readonly name = "TasksOff";
	constructor(path: string) {
		super(
			`${path} は${NEWER_WROTE}ものなので、この DevHub ではタスク機能を止めています。タスク、エスカレーション、困りごと、ゲート、教訓は、読むことも作ることもできません (ないという意味ではありません)。何も変えていません。待っても、もう一度試しても変わりません。${START_THE_NEWER}更新するのは使っている人です。必要なら、会話でそう伝えてください。`,
			`${NEWER_WROTE}タスクの記録があるため、タスク機能を止めています。何も変えていません。${START_THE_NEWER}`,
		);
	}
}

/** Anything that is to outlive this run: what a board that is off does not take. */
const holdsWork = (file: TasksFile): boolean =>
	[file.tasks, file.escalations, file.troubles, file.gates, file.lessons].some(
		(list) => list.length > 0,
	);

/** Numbers next past every folder there is, those of records that did not read too. */
function pastFolders(
	file: TasksFile,
	folder: string,
	io: TaskStoreIo,
): TasksFile {
	const past = (kind: BoardRef["kind"], next: number) =>
		Math.max(
			next,
			...io
				.names(picturesOf(folder, kind))
				.filter((name) => SUBJECT_FOLDER.test(name))
				.map((name) => Number(name) + 1),
		);
	return {
		...file,
		nextNumbers: {
			...file.nextNumbers,
			task: past("task", file.nextNumbers.task),
			escalation: past("escalation", file.nextNumbers.escalation),
		},
	};
}

/** What the things of the board are called where a person or an Agent reads. */
export type Marks = Pick<
	TaskStore,
	| "taskNumber"
	| "escalationNumber"
	| "gateNumber"
	| "taskMark"
	| "escalationMark"
	| "troubleMark"
	| "gateMark"
>;

export class TaskStore {
	#file: TasksFile;
	/** As GitHub was last read. */
	#assignedToMe: Ownership | undefined;

	/** Where the gate rule reads assignment, units and lanes from. */
	setAssignment(ownership: Ownership): void {
		this.#assignedToMe = ownership;
	}
	readonly #listeners = new Listeners<() => void>();
	/** Undefined: nowhere (`inMemory`). */
	readonly #disk: TasksOnDisk | undefined;
	/** What left it. */
	readonly #archive: TaskArchive;
	#off: TasksOff | undefined;

	/**
	 * Undefined: it is not off. Off, it is empty, which says nothing of what tasks
	 * there are, and nothing is made in it.
	 */
	get off(): Refusal | undefined {
		return this.#off;
	}

	/**
	 * What it holds is not all there was, so that no task holds something says
	 * nothing of whether one did: it is off, or something did not read, at this
	 * start or an earlier one, and the person has not let go of it
	 * (`letGoUnread`).
	 */
	get lost(): boolean {
		return this.off !== undefined || this.#file.unread.length > 0;
	}

	unread(): readonly UnreadRecord[] {
		return this.#file.unread;
	}

	/** The copies stay. */
	letGoUnread(): void {
		if (this.#file.unread.length > 0)
			this.#commit({ ...this.#file, unread: [] });
	}

	private constructor(
		path: string | undefined,
		io: TaskStoreIo,
		file: TasksFile,
		archive?: string[],
	) {
		this.#file = file;
		this.#archive = new TaskArchive(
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
					},
		);
		this.#disk =
			path === undefined
				? undefined
				: new TasksOnDisk(path, io, () => this.#file, this.#archive);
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
	 * The store in `folder`, empty when there is nothing there yet. A file that
	 * does not read is moved to `<path>.corrupt` and the store starts empty; one
	 * with records whose number is none is read without them. `refused` says so,
	 * for the person. One that cannot be opened is thrown (`FileUnopened`).
	 */
	static load(
		folder: string,
		io: TaskStoreIo = DISK,
		now: number = Date.now(),
	): {
		readonly store: TaskStore;
		readonly refused: FileSaid | undefined;
		/** A line for the log per thing converted or dropped. */
		readonly migrated?: readonly string[];
	} {
		const path = join(folder, TASKS_FILE);
		if (!io.exists(path)) return TaskStore.#fromOldFiles(folder, path, io, now);
		let text: string;
		try {
			text = io.read(path);
		} catch (error: unknown) {
			throw new FileUnopened(path, error);
		}
		try {
			const parsed: unknown = JSON.parse(text);
			refuseNewer(parsed, TASKS_FILE_VERSION);
			// What the loader said is what it changed, written once.
			const { from, archived, setAside, said, ended, ...read } = readTasksFile(
				parsed,
				now,
			);
			const copyAs =
				from === undefined ? undefined : `v${String(from)}.migrated`;
			let copy: string | undefined;
			/** Going on with what was set aside, which `copy` has whole. */
			const kept = (copy: string): TasksFile =>
				setAside.length === 0
					? read.file
					: {
							...pastFolders(read.file, folder, io),
							unread: [
								...read.file.unread,
								...setAside.map(({ shown, record }) => ({
									shown,
									file: TASKS_FILE,
									copy,
									record,
								})),
							],
						};
			const unread = () => unreadSaid(folder, store.unread());
			const changed = said.length > 0;
			const store = new TaskStore(
				path,
				io,
				withAgentsNow(kept(`${path}.${String(copyAs)}`)),
			);
			if (changed) {
				try {
					if (copyAs !== undefined) copy = io.keepAside(path, copyAs);
					// The archive beside it, turned into today's form with it.
					const archive = join(folder, ARCHIVE_FILE);
					if (archived !== undefined && io.exists(archive)) {
						const before = io.read(archive);
						const after = archived(before);
						if (after !== before) io.write(archive, after);
					}
					store.#commit(copy === undefined ? store.#file : kept(copy), ended);
					store.flush();
				} catch (error: unknown) {
					// Not written: the file on disk is as it was. The store runs
					// on what was read; its next change writes it, the copy
					// aside first. With no change, nothing is written and the
					// next start converts the old file again. What does not
					// settle is no file of DevHub's, and throws here again.
					// Stopped before the commit had what was closed for the archive.
					if (store.#archive.waiting === 0) store.#archive.closing(ended);
					store.#file = store.#settled(store.#file, ended);
					store.#disk?.leftAsItWas(copy === undefined ? copyAs : undefined);
					return {
						store,
						refused: bothSaid(
							unread(),
							unwrittenFile(
								path,
								whyUnwritten(error),
								"タスクは読めていて、このまま使えます。次に内容が変わったときか、次の起動で、もう一度書き込みます。",
							),
						),
						migrated: said,
					};
				}
				return {
					store,
					refused: unread(),
					migrated:
						copy === undefined
							? said
							: [...said, `the tasks file as it was is kept as ${copy}.`],
				};
			}
			// A file of this version is as a store wrote it (`#settled`), its
			// Agents by the ids they go by now: nothing to convert. Closed questions kept from before went with
			// the conversion (its commit settles the file).
			return { store, refused: unread() };
		} catch (error: unknown) {
			if (error instanceof JsonNewer) {
				const store = new TaskStore(undefined, io, EMPTY_TASKS);
				store.#off = new TasksOff(path);
				return {
					store,
					refused: goneOnUnread(
						path,
						error,
						"タスク機能は止めています。タスクやエスカレーションは表示されず、新しく作ることもできません",
					),
				};
			}
			// Whatever reading it threw, it does not read. Never moved
			// before: it is there to move aside.
			const aside = io.setAside(path);
			const store = new TaskStore(path, io, EMPTY_TASKS);
			store.#commit({
				...pastFolders(EMPTY_TASKS, folder, io),
				unread: [
					{ shown: whyUnread(path, error), file: TASKS_FILE, copy: aside },
				],
			});
			store.writeNow();
			return { store, refused: unreadSaid(folder, store.unread()) };
		}
	}

	/**
	 * The files of the design before tasks: the loader (`convertOldFiles`) reads
	 * and moves them aside through the store's I/O.
	 */
	static #fromOldFiles(
		folder: string,
		path: string,
		io: TaskStoreIo,
		now: number,
	): ReturnType<typeof TaskStore.load> {
		const store = new TaskStore(path, io, EMPTY_TASKS);
		const converted = convertOldFiles(
			folder,
			io,
			now,
			(file, ended) => {
				store.#commit(pastFolders(file, folder, io), ended);
				store.flush();
			},
			whyUnread,
		);
		return converted === undefined
			? { store, refused: undefined }
			: {
					store,
					refused: unreadSaid(folder, store.unread()),
					migrated: converted.said,
				};
	}

	/** One closed leaves as it is written (`close`). */
	tasks(): readonly Task[] {
		return this.#file.tasks;
	}

	escalations(): readonly Escalation[] {
		return this.#file.escalations;
	}

	task(id: TaskId | undefined): Task | undefined {
		return this.#file.tasks.find((one) => one.id === id);
	}

	/** Open or closed; undefined: it closed and left no record. So the other `…Number`s. */
	taskNumber(id: TaskId): TaskNumber | undefined {
		return (this.task(id) ?? this.#archive.closed<"task">({ kind: "task", id }))
			?.number;
	}

	escalationNumber(id: EscalationId): EscalationNumber | undefined {
		return (
			this.escalation(id) ??
			this.#archive.closed<"escalation">({ kind: "escalation", id })
		)?.number;
	}

	troubleNumber(id: TroubleId): TroubleNumber | undefined {
		return (
			this.trouble(id) ??
			this.#archive.closed<"trouble">({ kind: "trouble", id })
		)?.number;
	}

	gateNumber(id: GateId): GateNumber | undefined {
		return (
			this.gate(id)?.number ??
			this.#file.emptiedGates.findLast((one) => one.gateId === id)?.number
		);
	}

	/** `%12`, open or closed; the other `…Mark` the same. */
	taskMark(id: TaskId): string {
		const number = this.taskNumber(id);
		return number === undefined ? NO_LONGER_KNOWN : taskMark(number);
	}

	escalationMark(id: EscalationId): string {
		const number = this.escalationNumber(id);
		return number === undefined ? NO_LONGER_KNOWN : escalationRef(number);
	}

	troubleMark(id: TroubleId): string {
		const number = this.troubleNumber(id);
		return number === undefined ? NO_LONGER_KNOWN : troubleRef(number);
	}

	gateMark(id: GateId): string {
		const number = this.gateNumber(id);
		return number === undefined ? NO_LONGER_KNOWN : gateMark(number);
	}

	raisedMark(by: Raised): string {
		return by.kind === "escalation"
			? this.escalationMark(by.id)
			: this.troubleMark(by.id);
	}

	/** Closed since it was held by its id. */
	#gone(ref: KeptRef): EscalationError {
		const closed = this.closed(ref);
		return new EscalationError(
			closed === undefined ? GONE_REFUSAL : closedRefusal(closed),
			NOT_HELD_SHOWN[ref.kind],
		);
	}

	/**
	 * Of a number no open one has: what it was, from the archive; or never one.
	 * Numbers are given in order and never again, so one below the next was given.
	 */
	#noneCalled(label: KeptLabel): EscalationError {
		const closed = this.closedCalled(label);
		return new EscalationError(
			closed !== undefined
				? closedRefusal(closed)
				: label.number < this.#file.nextNumbers[label.kind]
					? unrecordedRefusal(label, this.#archive.unreadWords())
					: unknownRefusal(label),
			NOT_HELD_SHOWN[label.kind],
		);
	}

	/** By the number a person or an Agent typed, as the other `…Called`. */
	taskCalled(number: TaskNumber): Task {
		const found = this.#file.tasks.find((one) => one.number === number);
		if (found === undefined) throw this.#noneCalled({ kind: "task", number });
		return found;
	}

	escalationCalled(number: EscalationNumber): Escalation {
		const found = this.#file.escalations.find((one) => one.number === number);
		if (found === undefined)
			throw this.#noneCalled({ kind: "escalation", number });
		return found;
	}

	troubleCalled(number: TroubleNumber): Trouble {
		const found = this.#file.troubles.find((one) => one.number === number);
		if (found === undefined)
			throw this.#noneCalled({ kind: "trouble", number });
		return found;
	}

	gateCalled(number: GateNumber): Gate {
		const found = this.#file.gates.find((one) => one.number === number);
		if (found !== undefined) return found;
		const emptied = this.#file.emptiedGates.findLast(
			(one) => one.number === number,
		);
		throw emptied === undefined
			? new PlanError(
					`${gateMark(number)} はありません。'devhub --tell task plan' で確かめてください。`,
				)
			: gateEmptied(emptied);
	}

	requireTask(id: TaskId): Task {
		const found = this.task(id);
		if (found === undefined) throw this.#gone({ kind: "task", id });
		return found;
	}

	/**
	 * Done or dropped, and gone: with its edges and its queue place, what was open
	 * on it settled (`withTasksClosed`). It, as the archive keeps it.
	 */
	close(id: TaskId, close: TaskClose, now: number): ClosedTask {
		const closed = closedTask(this.requireTask(id), close, now);
		const gone = new Set([id]);
		this.#commit(withoutTasks(withTasksClosed(this.#file, gone, now), gone), [
			closed,
		]);
		return closed;
	}

	escalation(id: EscalationId): Escalation | undefined {
		return escalationOf(this.#file, id);
	}

	requireEscalation(id: EscalationId): Escalation {
		const found = this.escalation(id);
		if (found === undefined) throw this.#gone({ kind: "escalation", id });
		return found;
	}

	/** Oldest first. */
	escalationsOf(taskId: TaskId): readonly Escalation[] {
		return this.#file.escalations.filter((one) => one.taskId === taskId);
	}

	taskOfAgent(agentId: AgentId, roster: readonly Agent[]): Task | undefined {
		return taskTaking(this.#file.tasks, agentId, roster);
	}

	get nextNumbers(): NextNumbers {
		return this.#file.nextNumbers;
	}

	get orchestratorAgentId(): AgentId | undefined {
		return this.#file.orchestratorAgentId;
	}

	setOrchestrator(agentId: AgentId | undefined): void {
		if (agentId === this.#file.orchestratorAgentId) return;
		const { orchestratorAgentId: _old, ...rest } = this.#file;
		this.#commit(
			agentId === undefined ? rest : { ...rest, orchestratorAgentId: agentId },
		);
	}

	get devhubVersion(): string | undefined {
		return this.#file.devhubVersion;
	}

	setDevhubVersion(version: string): void {
		if (version === this.#file.devhubVersion) return;
		this.#commit({ ...this.#file, devhubVersion: version });
	}

	get reviewedAt(): number | undefined {
		return this.#file.reviewedAt;
	}

	setReviewedAt(at: number): void {
		if (at === this.#file.reviewedAt) return;
		this.#commit({ ...this.#file, reviewedAt: at });
	}

	/**
	 * Highest priority first: the one order the run queue, the checks, the lists
	 * and the graph's roots read.
	 */
	get planOrder(): readonly TaskId[] {
		return priorityOrder(this.#file.tasks);
	}

	setPriorityOrder(order: readonly TaskId[]): void {
		const open = this.planOrder;
		const priorities = this.#prioritized(() =>
			prioritiesOf(this.#file.tasks, order),
		);
		if (sameList(open, order)) return;
		this.#commit({
			...this.#file,
			tasks: this.#file.tasks.map((task) => {
				const priority = priorities.get(task.id);
				return priority === undefined ? task : { ...task, priority };
			}),
		});
	}

	#priority(id: TaskId | undefined, place: PriorityPlace): number {
		return this.#prioritized(() =>
			resolvePriority(this.#file.tasks, id, place),
		);
	}

	/** Its refusal is the plan's. */
	#prioritized<T>(read: () => T): T {
		try {
			return read();
		} catch (error) {
			if (error instanceof PriorityError) throw new PlanError(error.message);
			throw error;
		}
	}

	/** After every change, once it is on disk. */
	onChange(listener: () => void): () => void {
		return this.#listeners.add(listener);
	}

	/** What a store is made of again (`inMemory`). */
	get file(): TasksFile {
		return this.#file;
	}

	/** An edge that would close a cycle refuses the whole. */
	createTask(request: NewPlannedTask, now: number): Task {
		const { file, id } = this.#madeTask(this.#file, request, now);
		this.#commit(file);
		return this.requireTask(id);
	}

	/** And its id. */
	#madeTask(
		given: TasksFile,
		request: NewPlannedTask,
		now: number,
	): FileWithTask {
		const issue =
			request.issue === undefined ? undefined : this.presentItem(request.issue);
		// Refused at the store boundary.
		const taken = this.openTaskLinking(issue === undefined ? [] : [issue]);
		if (taken !== undefined) throw new DuplicateTask(taken.task, taken.item);
		const made = withTask(
			given,
			issue === undefined ? request : { ...request, issue },
			now,
			request.priority === undefined
				? undefined
				: this.#priority(undefined, request.priority),
		);
		const { id } = made;
		let file = this.#withAdded(
			made.file,
			[
				...(request.after ?? []).map((from) => ({ from, to: taskRef(id) })),
				...(request.before ?? []).map((to) => ({ from: taskRef(id), to })),
			],
			now,
		);
		if (request.deadline !== undefined)
			file = deadlineIn(file, id, request.deadline, now);
		return { file, id };
	}

	/** The open ones, and the last handled. */
	troubles(): readonly Trouble[] {
		return this.#file.troubles;
	}

	trouble(id: TroubleId): Trouble | undefined {
		return this.troubles().find((one) => one.id === id);
	}

	/** Open or handled. */
	troublesOf(taskId: TaskId): readonly Trouble[] {
		return this.troubles().filter((one) => troubleOn(one, taskId));
	}

	/**
	 * Blocking, on task `taskId`; separate, on a task of its own made for it,
	 * naming the task it came from, if any. Returned as stored.
	 */
	raiseTrouble(
		request: Omit<
			Trouble,
			"id" | "number" | "at" | "aboutId" | "handled" | "moved" | "answer"
		>,
		now: number,
	): Trouble {
		const id = mintId<TroubleId>();
		const number = this.nextNumbers.trouble;
		const report: Trouble = {
			...request,
			id,
			number: number as TroubleNumber,
			at: now,
		};
		const { file, trouble } = request.blocking
			? { file: this.#file, trouble: report }
			: separated(this.#file, report, now);
		this.#commit({
			...file,
			nextNumbers: { ...file.nextNumbers, trouble: number + 1 },
			troubles: [...file.troubles, trouble],
		});
		return this.requireTrouble(id);
	}

	requireTrouble(id: TroubleId): Trouble {
		const found = this.trouble(id);
		if (found === undefined) throw this.#gone({ kind: "trouble", id });
		return found;
	}

	setTrouble(id: TroubleId, change: (was: Trouble) => Trouble): Trouble {
		this.#commit(withTrouble(this.#file, change(this.requireTrouble(id))));
		return this.requireTrouble(id);
	}

	/** `trouble separate`. */
	separateTrouble(
		id: TroubleId,
		moved: Omit<TroubleMove, "at">,
		now: number,
	): Trouble {
		const apart = separated(this.#file, this.requireTrouble(id), now);
		this.#commit(
			withTrouble(apart.file, {
				...apart.trouble,
				moved: { at: now, ...moved },
			}),
		);
		return this.requireTrouble(id);
	}

	/** And which. */
	openTaskLinking(
		items: readonly GitHubItem[],
		except?: TaskId,
	): { readonly task: Task; readonly item: GitHubItem } | undefined {
		for (const item of items) {
			const task = this.#file.tasks.find(
				(one) => one.id !== except && isCardOf(one, this.presentItem(item)),
			);
			if (task !== undefined) return { task, item };
		}
		return undefined;
	}

	edit(id: TaskId, edit: TaskEdit, now: number): Task {
		return this.#replace(editTask(this.requireTask(id), edit, now));
	}

	/** Undefined: taken away. */
	setDeadline(id: TaskId, at: number | undefined, now: number): Task {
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

	/**
	 * What the loop keeps on open task `id` (`docs/orchestrator.md`, "What is on
	 * the task"). A task done or gone changes nothing: what was kept went with it.
	 * Not a change of its substance: no rev, and nothing written when nothing
	 * changed.
	 */
	#kept(id: TaskId, change: (task: Task) => Task): void {
		const task = this.task(id);
		if (task === undefined) return;
		const next = change(task);
		if (!sameJson(next, task)) this.#replace(next);
	}

	/** After those that wait. */
	giveWords(id: TaskId, words: TaskWords): void {
		this.#kept(id, (task) => ({
			...task,
			instruction: [...(task.instruction ?? []), words],
		}));
	}

	/** Words given meanwhile stay. */
	wordsTaken(id: TaskId, taken: (words: TaskWords) => boolean): void {
		this.#kept(id, ({ instruction, ...task }) =>
			some(task, "instruction", instruction, (one) => !taken(one)),
		);
	}

	/** After those before it still on their way. */
	oweAnswer(id: TaskId, answer: AnswerDelivery): void {
		this.#kept(id, (task) => ({
			...task,
			escalationAnswers: [...(task.escalationAnswers ?? []), answer],
		}));
	}

	/** It is a leader's to read. */
	answerSifted(id: TaskId, escalationId: EscalationId): void {
		this.#kept(id, (task) => ({
			...task,
			escalationAnswers: (task.escalationAnswers ?? []).map((one) => {
				if (one.escalationId !== escalationId) return one;
				const { sifting: _sifting, ...rest } = one;
				void _sifting;
				return rest;
			}),
		}));
	}

	/** By a leader turn, or given to its member: the first of it alone. */
	answerTaken(id: TaskId, escalationId: EscalationId): void {
		this.#kept(id, ({ escalationAnswers, ...task }) => {
			const at = escalationAnswers?.findIndex(
				(one) => one.escalationId === escalationId,
			);
			return some(
				task,
				"escalationAnswers",
				escalationAnswers,
				(_, index) => index !== at,
			);
		});
	}

	setFailures(
		id: TaskId,
		change: (
			failed: readonly FailedAct[] | undefined,
		) => readonly FailedAct[] | undefined,
	): void {
		this.#kept(id, ({ failedActs, ...task }) =>
			some(task, "failedActs", change(failedActs)),
		);
	}

	approve(id: TaskId, step: string, approval: TaskApproval): void {
		this.#kept(id, (task) => ({
			...task,
			approvals: { ...task.approvals, [step]: approval },
		}));
	}

	setApprovals(id: TaskId, approvals: Task["approvals"]): void {
		this.#kept(id, ({ approvals: _was, ...task }) => {
			void _was;
			return approvals === undefined ? task : { ...task, approvals };
		});
	}

	place(id: TaskId, placed: TaskPlacement): void {
		this.#kept(id, (task) => ({ ...task, placed }));
	}

	/** In place of an earlier mute of the same. */
	mute(id: TaskId, mute: SuppressedEvent): void {
		this.#kept(id, (task) => ({
			...task,
			suppressed: withMute(task.suppressed ?? [], mute),
		}));
	}

	unmute(id: TaskId, over: (mute: SuppressedEvent) => boolean): void {
		this.#kept(id, ({ suppressed, ...task }) =>
			some(task, "suppressed", suppressed, (one) => !over(one)),
		);
	}

	setEnding(
		id: TaskId,
		change: (was: CleanupHold | undefined) => CleanupHold,
	): void {
		this.#kept(id, (task) => ({
			...task,
			cleanupHold: change(task.cleanupHold),
		}));
	}

	/** Undefined: it is about none, or about one closed. */
	openTaskOf(condition: Condition): Task | undefined {
		const about = condition.subject;
		return about.kind === "task" ? this.task(about.id) : undefined;
	}

	rows(): readonly Row[] {
		return this.#file.rows;
	}

	rowOf(condition: Condition): Row | undefined {
		return this.rows().find((one) => sameCondition(one, condition));
	}

	rowStands(condition: Condition): boolean {
		return this.rowOf(condition) !== undefined;
	}

	/**
	 * The rows `select` picks; the others as they were. A row about a task not
	 * open is never written.
	 */
	setRows(
		select: (one: Row) => boolean,
		change: (rows: readonly Row[]) => readonly Row[],
	): void {
		const all = this.rows();
		const picked = all.filter(select);
		const next = change(picked);
		if (sameJson(next, picked)) return;
		this.#commit({
			...this.#file,
			rows: [...all.filter((one) => !select(one)), ...next],
		});
	}

	/** What the precedence said is kept for the log. */
	#settled(file: TasksFile, closed: readonly ClosedTask[] = []): TasksFile {
		const next = settled(
			file,
			this.#file,
			Math.max(0, ...closed.map((one) => one.at)),
		);
		this.#precedenceSaid.push(...next.said);
		return next.file;
	}

	/** Not a change of its substance: no rev. */
	setPinned(id: TaskId, pinned: boolean): void {
		const task = this.requireTask(id);
		if (!pinned) {
			if (task.pinned === undefined) return;
			const { pinned: _dropped, ...rest } = task;
			this.#replace(rest);
			return;
		}
		if (task.pinned === true) return;
		this.#replace({ ...task, pinned: true });
	}

	/** Refused whole on a cycle. */
	addEdges(requested: readonly PlanEdge[], now: number): void {
		this.editEdges({ add: requested, remove: [] }, now);
	}

	/** One change, `remove` before `add` (`docs/orchestrator.md`, `task deps set`). Refused whole. */
	editEdges(change: EdgesChange, now: number): void {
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
		const letGo = (ref: NodeRef) => {
			if (!isTaskRef(ref) || base.tasks.some((one) => one.id === ref.id))
				return false;
			if (this.closed(ref) === undefined) throw this.#gone(ref);
			return true;
		};
		for (const edge of requested)
			if (letGo(edge.to))
				throw new PlanError(
					"その前に置こうとしたタスクは完了しています。もうその前には何も置けません。",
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
						.map((one) => one.from)
						.filter(isGateRef)
						.map((ref) => ref.id),
				),
			],
			this.#assignedToMe,
		);
		return file;
	}

	removeEdges(edges: readonly PlanEdge[], now: number): void {
		this.#commit(withoutEdges(this.#file, edges, now));
	}

	/** Of the open work, as it stands. */
	plan(): Plan {
		return planOf(this.#file, this.#assignedToMe);
	}

	edges(): readonly PlanEdge[] {
		return this.#file.edges;
	}

	/** Those met among them. */
	emptiedGates(): TasksFile["emptiedGates"] {
		return this.#file.emptiedGates;
	}

	gates(): readonly Gate[] {
		return this.#file.gates;
	}

	/** When it was taken off the plan. */
	emptiedGate(id: GateId): TasksFile["emptiedGates"][number] | undefined {
		return this.#file.emptiedGates.findLast((one) => one.gateId === id);
	}

	gate(id: GateId): Gate | undefined {
		return gateIn(this.#file, id);
	}

	requireGate(id: GateId): Gate {
		const found = this.gate(id);
		if (found === undefined) {
			const emptied = this.emptiedGate(id);
			throw emptied === undefined
				? new PlanError(
						"そのゲートはもうありません。'devhub --tell task plan' で確かめてください。",
					)
				: gateEmptied(emptied);
		}
		return found;
	}

	createGate(request: NewGate, now: number): Gate {
		const { file, gate } = gateMade(
			this.#file,
			request,
			now,
			this.#assignedToMe,
			(id) => this.requireTask(id),
		);
		this.#commit(file);
		return gate;
	}

	setChangedSince(id: GateId, item: GitHubItem, since: ItemChange): void {
		if (this.gate(id) === undefined) return;
		this.#commit(gateComparedWith(this.#file, id, item, since));
	}

	/**
	 * Returned as it stood, for the reply. Unknown (met and deleted already):
	 * refused.
	 */
	gateMet(id: GateId, how: string, now: number): Gate {
		const gate = this.requireGate(id);
		this.#commit(withGateMet(this.#file, id, how, now));
		return gate;
	}

	editGate(id: GateId, edit: GateEdit, now: number): Gate {
		const { file, gate } = gateEdited(
			this.#file,
			this.requireGate(id),
			edit,
			now,
			this.#assignedToMe,
			(taskId) => this.requireTask(taskId),
		);
		this.#commit(file);
		return gate;
	}

	gateChecked(id: GateId, note: string, now: number): Gate {
		const { file, gate } = gateFoundUnmet(
			this.#file,
			this.requireGate(id),
			note,
			now,
		);
		this.#commit(file);
		return gate;
	}

	issueDependencies(): readonly IssuePair[] {
		return this.#file.issueDependencies;
	}

	setIssueDependencies(pairs: readonly IssuePair[]): void {
		const was = this.#file.issueDependencies;
		const same = sameList(
			was,
			pairs,
			(one, other) =>
				one.blocked === other.blocked &&
				one.blocker === other.blocker &&
				one.left === other.left,
		);
		if (same) return;
		this.#commit({ ...this.#file, issueDependencies: pairs });
	}

	/** This launch's. */
	#renamed: ItemNames = new Map();

	presentItem(item: GitHubItem): GitHubItem {
		return itemNow(this.#renamed, item);
	}

	/**
	 * GitHub answers for the items of `names` under another name
	 * (docs/orchestrator.md, "One item, one id").
	 */
	itemsRenamed(names: ItemNames, now: number): void {
		this.#renamed = names;
		const { file, said } = withItemsRenamed(this.#file, names);
		if (file === this.#file) return;
		this.#commit({
			...file,
			rows: withOneOffs(file.rows, "links_changed", said, now),
		});
	}

	/** DevHub's reading of its Issue. */
	syncPulls(id: TaskId, pulls: readonly GitHubItem[], now: number): Task {
		const task = this.requireTask(id);
		const next = syncPulls(
			task,
			pulls.map((one) => this.presentItem(one)),
			now,
		);
		return this.#replace(next);
	}

	removeGate(id: GateId, now: number): void {
		this.requireGate(id);
		this.#commit(withoutGate(this.#file, id, now));
	}

	linkPull(id: TaskId, pull: GitHubItem, now: number): Task {
		const task = this.requireTask(id);
		const next = linkPull(task, this.presentItem(pull), now);
		return this.#replace(next);
	}

	unlinkPull(id: TaskId, pull: GitHubItem, now: number): Task {
		return this.#replace(
			unlinkPull(this.requireTask(id), this.presentItem(pull), now),
		);
	}

	/** Each leaves the other open task it was on. */
	bind(
		id: TaskId,
		agent: Pick<TaskAgent, "agentId" | "name">,
		now: number,
	): Task {
		const bound = bindAgent(this.requireTask(id), agent, now);
		return this.#onTask(bound, new Set([agent.agentId]), now);
	}

	/**
	 * The entry of `was` takes the new id in its place, its role kept
	 * (`succeedAgent`). It leaves the other open task it was on.
	 */
	succeed(
		id: TaskId,
		was: AgentId,
		agent: Pick<TaskAgent, "agentId" | "name">,
		now: number,
	): Task {
		const bound = succeedAgent(this.requireTask(id), was, agent, now);
		return this.#onTask(bound, new Set([agent.agentId]), now);
	}

	/**
	 * Written, and each of `ids` taken off the other open task it was on, its
	 * member there with it.
	 */
	#onTask(bound: Task, ids: ReadonlySet<AgentId>, now: number): Task {
		const tasks = withAgentsOn(this.#file.tasks, bound, ids, now);
		// An agent on it: the start that failed is answered.
		const rows = this.rows().filter(
			(row) => row.kind !== "start_failed" || !isTask(row.subject, bound.id),
		);
		this.#commit({
			...this.#file,
			tasks,
			rows,
		});
		return bound;
	}

	unbind(id: TaskId, agentId: AgentId, now: number): Task {
		return this.#replace(unbindAgent(this.requireTask(id), agentId, now));
	}

	requestSent(id: TaskId, now: number): void {
		const task = this.task(id);
		const request = task && unsentRequest(task);
		if (task === undefined || request === undefined) return;
		this.#replace({ ...task, request: { ...request, sentAt: now } });
	}

	/**
	 * Each bound agent's entry brought up to date from the managed agents open
	 * now, one that continues a recorded session taking that entry's place under
	 * its new id, and every bound agent not among them marked stopped. Writes only
	 * what moved. The entries stopped by this observation, with a session, are
	 * answered: what their CLI keeps and what their folder is are asked once now.
	 */
	observe(
		live: readonly Agent[],
		place: (agent: Agent) => TaskAgentPlace,
		now: number,
		/** Followed or not (`recordTakes`). */
		open: ReadonlySet<AgentId>,
	): readonly TaskAgent[] {
		const stopped: TaskAgent[] = [];
		const byId = new Map<AgentId, Agent>(live.map((one) => [one.id, one]));
		const isOpen = (id: AgentId) => open.has(id);
		this.#eachTask((task) => {
			const next = observedTask(
				task,
				(entry) =>
					byId.get(entry.agentId) ??
					live.find((one) => recordTakes(entry, one, isOpen) !== undefined),
				place,
				now,
			);
			stopped.push(...next.stopped);
			return next.task;
		});
		return stopped;
	}

	/** Written only when one is another than it was. */
	#eachTask(next: (task: Task) => Task): void {
		let changed = false;
		const tasks = this.#file.tasks.map((task) => {
			const made = next(task);
			if (made !== task) changed = true;
			return made;
		});
		if (changed) this.#commit({ ...this.#file, tasks });
	}

	/** Writes only what moved. */
	sessionGone(agentId: AgentId, sessionId: SessionId): void {
		this.#eachTask((task) => withSessionGone(task, agentId, sessionId));
	}

	/**
	 * Asked when the agent stopped, or when its resume was. Writes only what
	 * moved.
	 */
	folderGone(
		agentId: AgentId,
		folder: string,
		gone: FolderObstacle | undefined,
	): void {
		this.#eachTask((task) => withFolderGone(task, agentId, folder, gone));
	}

	/**
	 * A turn of work of `agentId`'s started or ended at `now`, on each open task
	 * it is bound to. Nothing is written when it is bound to none.
	 */
	worked(agentId: AgentId, now: number): void {
		this.#eachTask((task) => markWorked(task, agentId, now));
	}

	/** Undefined: it ended. The task it was on, or undefined when nothing changed. */
	setDirectTalk(agentId: AgentId, since: number | undefined): Task | undefined {
		let changed: Task | undefined;
		const tasks = this.#file.tasks.map((task) => {
			const next = withDirectTalk(task, agentId, since);
			if (next !== task) changed = next;
			return next;
		});
		if (changed !== undefined) this.#commit({ ...this.#file, tasks });
		return changed;
	}

	/** `among`: those allowed. */
	pickAgent(
		id: TaskId,
		among?: (agent: TaskAgent) => boolean,
	): TaskAgentPick | undefined {
		return memberAgentOf(this.requireTask(id), among);
	}

	/**
	 * The task's draft, beside any other. `by`: the raising agent, the only one
	 * that may amend it.
	 */
	raise(
		request: NewEscalation,
		now: number,
		options: RaiseOptions = {},
	): Escalation {
		const { file, escalation } = raiseEscalation(this.#file, request, now, {
			...options,
			finished: (id) => this.task(id) === undefined,
		});
		this.#commit(file);
		return escalation;
	}

	editDraft(
		id: EscalationId,
		by: AgentId | undefined,
		changes: WordsChanges,
	): Escalation {
		const { file, escalation } = editDraft(this.#file, id, by, changes);
		this.#commit(file);
		return escalation;
	}

	requireEditableDraft(id: EscalationId, by: AgentId | undefined): Escalation {
		return editableDraft(this.#file, id, by);
	}

	/** Its pull request at `heads`: its hour starts now. */
	promote(id: EscalationId, now: number, heads?: ShownHeads): Escalation {
		const { file, escalation } = promoteDraft(this.#file, id, now, heads);
		this.#commit(file);
		return escalation;
	}

	fillOwnHead(taskId: TaskId, own: string): void {
		const file = fillOwnHead(this.#file, taskId, own);
		if (file !== this.#file) this.#commit(file);
	}

	/**
	 * On `raise.taskId`, its precedence applied (`#settled`); about no task, on a
	 * tracking task made for it in the same write.
	 */
	raiseByDevhub(raise: DevhubRaise, now: number): DevhubRaised {
		if (raise.taskId !== undefined) {
			const task = this.task(raise.taskId);
			if (task === undefined)
				throw new EscalationError(
					"タスクが開いていません。DevHub が上げるのは開いている作業についてだけです。",
				);
		}
		const standing = standingFor(this.#file, raise.condition);
		if (standing !== undefined) return { kind: "stands", escalation: standing };
		const on =
			raise.taskId !== undefined
				? { file: this.#file, id: raise.taskId }
				: withTask(
						this.#file,
						{ title: trackingTitle(raise.title), tracking: true },
						now,
					);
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
	 * Reached from the window's bridge, and nothing else; one already closed
	 * changes nothing.
	 */
	answer(
		id: EscalationId,
		markdown: string,
		now: number,
		choice?: string,
		by?: EscalationAnsweredBy,
	): AnsweredEscalation {
		this.requireEscalation(id);
		const { file, escalation, outcome } = answerInFile(
			this.#file,
			id,
			markdown,
			now,
			choice,
			by,
		);
		if (outcome.kind !== "unchanged") this.#commit(file);
		return { escalation, outcome };
	}

	lessons(): readonly MemoryLesson[] {
		return this.#file.lessons;
	}

	/** The light step's change, or the person's edit. */
	setLessons(lessons: readonly MemoryLesson[]): void {
		this.#commit({ ...this.#file, lessons });
	}

	lessonFailure(): LessonFailure | undefined {
		return this.#file.lessonFailure;
	}

	/** Undefined: a reading succeeded since. */
	setLessonFailure(failure: LessonFailure | undefined): void {
		if (failure === undefined && this.#file.lessonFailure === undefined) return;
		const { lessonFailure: _was, ...rest } = this.#file;
		this.#commit(
			failure === undefined ? rest : { ...rest, lessonFailure: failure },
		);
	}

	memoryGiven(): MemoryGiven | undefined {
		return this.#file.memoryGiven;
	}

	setMemoryGiven(given: MemoryGiven | undefined): void {
		if (sameJson(given, this.#file.memoryGiven)) return;
		const { memoryGiven: _was, ...rest } = this.#file;
		this.#commit(given === undefined ? rest : { ...rest, memoryGiven: given });
	}

	/** With its summary of it when it gave one. */
	setScreener(
		id: EscalationId,
		screener: EscalationScreener,
		summary?: string,
	): Escalation {
		const next = {
			...this.requireEscalation(id),
			screener,
			...(summary === undefined ? {} : { summary }),
		};
		return this.#replaceEscalation(next);
	}

	/** Kept in the file, so a restart still owes it. Cleared by `setLeaderTold`. */
	setLeaderCopy(id: EscalationId, copy: LeaderCopy): void {
		const found = this.requireEscalation(id);
		const next: Escalation = { ...found, leaderCopy: copy };
		this.#replaceEscalation(next);
	}

	/**
	 * The main leader got the answer at `at` — its copy, or the delivery itself:
	 * no copy is owed any more, and none goes again. The first time stands. False:
	 * it was recorded already, with no copy owed.
	 */
	setLeaderTold(id: EscalationId, at: number): boolean {
		const found = this.requireEscalation(id);
		if (found.leaderTold !== undefined && found.leaderCopy === undefined)
			return false;
		const { leaderCopy: _was, ...rest } = found;
		const next: Escalation = { ...rest, leaderTold: found.leaderTold ?? at };
		this.#replaceEscalation(next);
		return true;
	}

	setEscalationAgent(id: EscalationId, agentId: AgentId): Escalation {
		const next = { ...this.requireEscalation(id), agentId };
		return this.#replaceEscalation(next);
	}

	release(
		id: EscalationId,
		by: ReportActor,
		reason: string,
		now: number,
	): Escalation {
		const result = releaseScreened(this.#file, id, by, reason, now);
		this.#commit(result.file);
		return result.escalation;
	}

	returnsAnswered(
		id: EscalationId,
		reply: string,
		taskId: TaskId,
	): readonly ScreenerReturn[] {
		this.requireEscalation(id);
		return returnsAnswered(this.#file, id, reply, taskId);
	}

	/** Raised like any agent's, by who raises it now (`extra`). */
	reraise(
		id: EscalationId,
		now: number,
		extra: Partial<NewEscalation> = {},
		reply?: string,
	): Escalation {
		const request = reraiseRequest(this.#file, id, reply);
		return this.raise({ ...request, ...extra }, now);
	}

	/**
	 * Since the last call: one per escalation put back to its task's draft. For
	 * the log.
	 */
	takePrecedenceSaid(): readonly string[] {
		const said = this.#precedenceSaid;
		this.#precedenceSaid = [];
		return said;
	}

	#precedenceSaid: string[] = [];

	withdraw(
		id: EscalationId,
		note: string | undefined,
		now: number,
	): { readonly escalation: Escalation } {
		this.requireEscalation(id);
		const { file, escalation } = withdrawInFile(this.#file, id, note, now);
		this.#commit(file);
		return { escalation };
	}

	#replaceEscalation(next: Escalation): Escalation {
		this.#commit(withEscalation(this.#file, next));
		return next;
	}

	#replace(next: Task): Task {
		if (next === this.task(next.id)) return next;
		// A closed task is its record's now: nothing is written back.
		if (!this.#file.tasks.some((one) => one.id === next.id)) return next;
		this.#commit({
			...this.#file,
			tasks: this.#file.tasks.map((one) => (one.id === next.id ? next : one)),
		});
		return next;
	}

	/** `closed`: the tasks `file` is without, closed by it. */
	#commit(file: TasksFile, closed: readonly ClosedTask[] = []): void {
		if (this.#off !== undefined && holdsWork(file)) throw this.#off;
		const before = this.#file;
		this.#file = this.#settled(file, closed);
		this.#archive.closing(closed);
		this.#archive.left(before, file, this.#file);
		if (this.#transaction !== undefined) {
			this.#transaction.changed = true;
			return;
		}
		this.#published();
	}

	/** Set while `transaction` runs: the file before it. */
	#transaction:
		| {
				readonly before: TasksFile;
				readonly archived: number;
				readonly said: readonly string[];
				changed: boolean;
		  }
		| undefined;

	/**
	 * `fn`'s changes as one: each still checked and applied as it is made, but
	 * written and told to the listeners once, at the end — what reads the store
	 * sees the state before and the state after, never one between. A throw puts
	 * the file back as it was, and nothing is told. Synchronous only; one inside
	 * another is part of the outer one.
	 */
	transaction<T>(fn: () => T): T {
		if (this.#transaction !== undefined) return fn();
		const open = {
			before: this.#file,
			archived: this.#archive.waiting,
			said: [...this.#precedenceSaid],
			changed: false,
		};
		this.#transaction = open;
		let result: T;
		try {
			result = fn();
		} catch (error: unknown) {
			this.#file = open.before;
			this.#archive.takeBack(open.archived);
			this.#precedenceSaid = [...open.said];
			this.#transaction = undefined;
			throw error;
		}
		this.#transaction = undefined;
		if (open.changed) this.#published();
		return result;
	}

	/** Written (or held to be) and told. */
	#published(): void {
		// Nothing on disk: what left is in the archive at once.
		if (this.#disk === undefined) this.#archive.write();
		else this.#disk.changed();
		this.#listeners.tell();
	}

	flush(): void {
		this.#disk?.flush();
	}

	writeNow(): void {
		this.#disk?.writeNow();
	}

	writeThrough(): void {
		this.#disk?.writeThrough();
	}

	/**
	 * The closed one `ref` names: one still held for a while (`CLOSED_KEPT`) as it
	 * is, one no longer held as the archive keeps it. Read only. Undefined: none
	 * (open, or never one). Never the loop's.
	 */
	closed<K extends Closed["kind"]>(
		ref: Extract<KeptRef, { kind: K }>,
	): Extract<Closed, { kind: K }> | undefined;
	closed(ref: KeptRef): Closed | undefined {
		const escalation =
			ref.kind === "escalation" ? this.escalation(ref.id) : undefined;
		if (escalation !== undefined) {
			const at = closedAt(escalation);
			return at === undefined
				? undefined
				: closedEscalation(
						escalation,
						this.requireTask(escalation.taskId).number,
						at,
					);
		}
		const trouble = ref.kind === "trouble" ? this.trouble(ref.id) : undefined;
		if (trouble !== undefined)
			return (
				trouble.handled &&
				closedTrouble(
					trouble,
					this.task(trouble.taskId)?.number,
					trouble.handled.at,
				)
			);
		if (ref.kind === "task" && this.task(ref.id) !== undefined)
			return undefined;
		return this.#archive.closed(ref);
	}

	/** As `closed`, by its number. */
	closedCalled(label: KeptLabel): Closed | undefined {
		const held = (
			{
				task: this.#file.tasks,
				escalation: this.#file.escalations,
				trouble: this.#file.troubles,
			} as const
		)[label.kind].find((one) => one.number === label.number);
		return held === undefined
			? this.#archive.closedCalled(label)
			: this.closed({ kind: label.kind, id: held.id } as KeptRef);
	}

	/**
	 * All but those the archive says are over (`docs/orchestrator.md`,
	 * "Completion"). `key` is another once what is held is.
	 */
	foldersHeld(): {
		readonly key: string;
		readonly holds: (subject: BoardRef) => boolean;
	} {
		if (this.lost) return { key: "lost", holds: () => true };
		const { nextNumbers } = this;
		const tasks = new Set(this.tasks().map((one) => one.number));
		const escalations = new Set(this.escalations().map((one) => one.number));
		return {
			key: `${[...tasks].join(",")}|${[...escalations].join(",")}|${String(nextNumbers.task)}|${String(nextNumbers.escalation)}`,
			holds: (subject) =>
				subject.number >= nextNumbers[subject.kind] ||
				(subject.kind === "task"
					? tasks.has(subject.number)
					: escalations.has(subject.number)) ||
				this.#archive.closedCalled(subject) === undefined,
		};
	}

	lastClosedOn(item: GitHubItemId): Closed | undefined {
		return this.#archive.lastClosedOn(item);
	}

	/** Open or closed. A lookup, as `closed` is: the loop never asks. */
	*#agentsEver(): Generator<TaskAgent> {
		for (const task of this.#file.tasks) yield* task.agents;
		yield* this.#archive.agents();
	}

	/**
	 * The gates that wait on an agent known by another id since wait on it under
	 * that one: a closed task's agent resumed, whose ids no task of the file has.
	 * `now`: undefined where by none. Writes only what moved.
	 */
	followAgents(now: (agentId: AgentId) => AgentId | undefined): void {
		const names = new Map<AgentId, AgentId>();
		for (const { by } of this.gates()) {
			const since = by.kind === "agent" ? now(by.agentId) : undefined;
			if (by.kind === "agent" && since !== undefined)
				names.set(by.agentId, since);
		}
		const next = withAgentsNow(this.#file, names);
		if (next !== this.#file) this.#commit(next);
	}

	/** Of a closed task's Agent. A lookup, as `closed` is. */
	sessionLeftBy(typed: string): SessionId | undefined {
		return sessionLeftBy(this.#archive.agents(), typed);
	}

	/** An Agent of a task, open or closed. */
	agentRanIn(folder: MachineFolder): boolean {
		for (const one of this.#agentsEver()) if (ranIn(one, folder)) return true;
		return false;
	}

	/** As the tasks have it, open and closed. */
	earlierRuns(agentId: AgentId, sessionId: SessionId): readonly AgentId[] {
		return earlierRuns([...this.#agentsEver()], agentId, sessionId);
	}
}

function deadlineIn(
	file: TasksFile,
	id: TaskId,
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

/** Those of `list` that `stays` keeps, as `task`'s `key`; none left: without it. */
function some<
	K extends "instruction" | "escalationAnswers" | "failedActs" | "suppressed",
>(
	task: Omit<Task, K>,
	key: K,
	list: Task[K],
	stays: (one: NonNullable<Task[K]>[number], index: number) => boolean = () =>
		true,
): Task {
	const kept = (list ?? []).filter(stays);
	return (kept.length === 0 ? task : { ...task, [key]: kept }) as Task;
}
