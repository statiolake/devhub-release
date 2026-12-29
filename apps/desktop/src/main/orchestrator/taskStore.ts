import type { ReportActor } from "../../model/screening.js";
import { withOneOffs } from "../../model/row.js";
/**
 * The tasks and their escalations, and which agent is the orchestrator, on
 * disk.
 *
 * One file per profile, `<userData>/devhub/orchestrator-tasks.json`,
 * written whole and atomically (`main/storage/jsonFile.ts`), never half of
 * it. A change is written `TASKS_WRITE_DELAY_MS` after the first of its
 * burst, so a crash loses what the Agents and DevHub did in that moment. What
 * the person decides on a page is written before the page is answered
 * (`writeNow`): they say it once. A write that fails is told and tried again
 * as every file's of DevHub's own is (`main/storage/unwrittenFiles.ts`).
 * Kept apart from `state.json` on purpose: that file is
 * the window's arrangement, refused whole when it does not read; the
 * person's answers are worth more than that, and a DevHub that cannot read
 * this one moves it aside (`.corrupt`) and says so. A newer DevHub's stays as
 * it is, and the board is off (`TasksOff`).
 *
 * **From an older DevHub.** What is stored is read, in whatever form it was
 * written, by `model/tasksStorage/`: this store keeps what that returns and
 * knows no form but today's. The files of the design before tasks, when
 * there is no tasks file yet, are converted once (`convertOldFiles`, through
 * this store's I/O), the new file written and the old ones moved aside as
 * `<name>.migrated`; an older tasks file is converted as it is read
 * (`readTasksFile`), each thing changed or dropped a line of the log. The
 * file as read is copied aside first (`TasksFileRead.from`), then the
 * converted one written; a write that fails leaves the old one where it was
 * until the store's next write (which copies it aside first), and the next
 * start converts it again if there was none.
 *
 * Every change goes through the pure operations in `model/tasks.ts`,
 * `model/taskAgents.ts`, `model/tasksPlan.ts`, `model/gateRules.ts` and
 * `model/escalationRules.ts`, and is settled (`model/tasksSettled.ts`);
 * this class numbers, keeps the rules that span tasks (an agent is bound
 * to one open task at most), writes and tells.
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
} from "../../model/archive.js";
import { TASKS_FILE } from "../../model/tasksFile.js";
import {
	type PictureSubject,
	picturesOf,
	SUBJECT_FOLDER,
} from "./personPictures.js";
import type { SessionId, AgentId } from "../../model/ids.js";
import type { Agent } from "../../model/agent.js";
import { type SuppressedEvent, withMute } from "../../model/escalationKinds.js";
import type { FailedAct } from "../../model/failedAct.js";
import { sameCondition, type Condition } from "../../model/condition.js";
import {
	taskMark,
	gateMark,
	type TaskIdOrNone,
	type GateId,
	type TaskId,
	type EscalationId,
	type TroubleId,
	taskId,
	troubleId,
	escalationId,
} from "../../model/orchestrationIds.js";
import {
	type Numbered,
	ARCHIVE_FILE,
	NOT_HELD_SHOWN,
	type Closed,
	closedEscalation,
	closedTrouble,
} from "../../model/archive.js";
import {
	closedRefusal,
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
import type { Row } from "../../model/row.js";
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
	EMPTY_TASKS,
	type TasksFile,
	type UnreadRecord,
} from "../../model/tasksFile.js";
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
	refWords,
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

/** The rule of an Issue's tasks, as each text that keeps to it says it. */
export const ONE_TASK_PER_ISSUE = "開いたタスクは Issue に 1 つです。";

/** A task made for an item an open task already links (`TaskStore.createTask`). */
class DuplicateTask extends Refusal {
	override readonly name = "DuplicateTask";
	constructor(
		readonly existing: Task,
		item: GitHubItem,
	) {
		const link = gitHubItemUrl(item);
		super(
			`${link} はもう ${taskMark(existing.id)} 「${existing.title}」 のものです。${ONE_TASK_PER_ISSUE}${taskMark(existing.id)} で作業するか (agent new --task ${String(existing.id)} … / issue assign <url> --task ${String(existing.id)} …)、先にそれを捨ててください (task drop ${String(existing.id)})。何も作っていません。`,
			`${link} はもう「${existing.title}」のタスクのものです。${ONE_TASK_PER_ISSUE}そのタスクで作業するか、先にそれを捨ててください。何も作っていません。`,
		);
	}
}

/** What is asked of a board that is off: its file is a newer DevHub's, and what is in it is not this one's to add to. */
export class TasksOff extends Refusal {
	override readonly name = "TasksOff";
	constructor(path: string) {
		super(
			`${path} は${NEWER_WROTE}ものなので、この DevHub ではタスク機能を止めています。タスク、エスカレーション、困りごと、ゲート、教訓は、読むことも作ることもできません (ないという意味ではありません)。何も変えていません。待っても、もう一度試しても変わりません。使えるようにするには、使っている人がその DevHub に更新して起動します。必要なら、会話でそう伝えてください。`,
			`${NEWER_WROTE}タスクの記録があるため、タスク機能を止めています。何も変えていません。${START_THE_NEWER}`,
		);
	}
}

/** Whether `file` holds anything that is to outlive this run: what a board that is off does not take. */
const holdsWork = (file: TasksFile): boolean =>
	[file.tasks, file.escalations, file.troubles, file.gates, file.lessons].some(
		(list) => list.length > 0,
	);

/**
 * `file`, what it numbers next past every folder there is of a task or an
 * escalation: one made after a file that did not read is never given the
 * folder of one that was in it.
 */
function pastFolders(
	file: TasksFile,
	folder: string,
	io: TaskStoreIo,
): TasksFile {
	const past = (kind: PictureSubject["kind"], next: number) =>
		Math.max(
			next,
			...io
				.names(picturesOf(folder, kind))
				.filter((name) => SUBJECT_FOLDER.test(name))
				.map((name) => Number(name) + 1),
		);
	return {
		...file,
		nextTask: past("task", file.nextTask),
		nextEscalation: past("escalation", file.nextEscalation),
	};
}

export class TaskStore {
	#file: TasksFile;
	/** Which items are the person's, as GitHub was last read. */
	#assignedToMe: Ownership | undefined;

	/** Where the gate rule reads assignment, units and lanes from (`Plan.gateRefusal`). */
	setAssignment(ownership: Ownership): void {
		this.#assignedToMe = ownership;
	}
	readonly #listeners = new Listeners<() => void>();
	/** Where it is written; undefined: nowhere (`inMemory`). */
	readonly #disk: TasksOnDisk | undefined;
	/** What left it. */
	readonly #archive: TaskArchive;
	#off: TasksOff | undefined;

	/**
	 * Why it is off, if it is: its file is a newer DevHub's. It is empty then,
	 * which says nothing of what tasks there are, and nothing is made in it.
	 */
	get off(): Refusal | undefined {
		return this.#off;
	}

	/**
	 * What it holds is not all there was, so that no task holds something says
	 * nothing of whether one did: its file is a newer DevHub's, or something
	 * did not read, at this start or an earlier one, and the person has not let
	 * go of it (`letGoUnread`).
	 */
	get lost(): boolean {
		return this.off !== undefined || this.#file.unread.length > 0;
	}

	/** What did not read and is still kept. */
	unread(): readonly UnreadRecord[] {
		return this.#file.unread;
	}

	/** The person's 「残すのをやめる」: what did not read holds nothing any more. The copies stay. */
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
	 * The store in `folder`, empty when there is nothing there yet, converted
	 * once from the files before tasks when they are there and it is not. A
	 * file that does not read is moved to `<path>.corrupt` and the store
	 * starts empty; a newer DevHub's stays as it is, and the store is off; one with records whose number is none is read without them.
	 * `refused` says so, for the person; `migrated` says what
	 * was converted. One that cannot be opened is thrown (`FileUnopened`).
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
			// Every conversion is the loader's (`readTasksFile`): what it
			// said is what it changed, written once.
			const { from, archived, setAside, said, ended, ...read } = readTasksFile(
				parsed,
				now,
			);
			const copyAs =
				from === undefined ? undefined : `v${String(from)}.migrated`;
			let copy: string | undefined;
			/** The file as read, going on with what was set aside, which `copy` has whole. */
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
			const store = new TaskStore(path, io, kept(`${path}.${String(copyAs)}`));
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
			// A file of this version is as the store wrote it (`#settled`):
			// nothing to convert. Closed questions kept from before went with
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
	 * No tasks file: the files of the design before tasks converted by the
	 * loader (`convertOldFiles`), which reads and moves them aside through
	 * the store's I/O and has the converted file written by the store.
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

	// --- reading -----------------------------------------------------------------

	/** The open tasks, no other: one closed leaves as it is written (`close`). */
	tasks(): readonly Task[] {
		return this.#file.tasks;
	}

	escalations(): readonly Escalation[] {
		return this.#file.escalations;
	}

	/** Task `id`, open: the store holds no other. */
	task(id: TaskIdOrNone): Task | undefined {
		return this.#file.tasks.find((one) => one.id === id);
	}

	/** What the store holds of `kind`, and the number the next one gets. */
	#row(kind: Closed["kind"]): {
		readonly held: readonly { readonly id: number }[];
		readonly next: number;
	} {
		switch (kind) {
			case "task":
				return { held: this.#file.tasks, next: this.#file.nextTask };
			case "escalation":
				return {
					held: this.#file.escalations,
					next: this.#file.nextEscalation,
				};
			case "trouble":
				return { held: this.troubles(), next: this.#file.nextTrouble };
		}
	}

	/**
	 * Whether `one` was one of its kind that closed and is gone now: numbers are
	 * given in order and never again, so one below the counter that the store
	 * no longer holds.
	 */
	wasClosed({ kind, id }: Numbered): boolean {
		const { held, next } = this.#row(kind);
		return id < next && !held.some((one) => one.id === id);
	}

	/**
	 * Why `one`, which the store does not hold, is none to act on: closed,
	 * what it was from the archive (`closedRefusal`: read only); or never one.
	 */
	#notHeld(one: Numbered): EscalationError {
		const closed = this.closed(one);
		return new EscalationError(
			closed !== undefined
				? closedRefusal(closed)
				: this.wasClosed(one)
					? unrecordedRefusal(one, this.#archive.unreadWords())
					: unknownRefusal(one),
			NOT_HELD_SHOWN[one.kind],
		);
	}

	/** The one with `id`, or the refusal that says there is none (`#notHeld`). */
	requireTask(id: TaskId): Task {
		const found = this.task(id);
		if (found === undefined) throw this.#notHeld({ kind: "task", id });
		return found;
	}

	/**
	 * Task `id` closed, done or dropped (`close`), and gone: with its edges
	 * and its queue place, what was open on it settled (`withTasksClosed`). It,
	 * as the archive keeps it.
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
		if (found === undefined) throw this.#notHeld({ kind: "escalation", id });
		return found;
	}

	/** A task's escalations, oldest first. */
	escalationsOf(taskId: TaskId): readonly Escalation[] {
		return this.#file.escalations.filter((one) => one.taskId === taskId);
	}

	/**
	 * The open task whose record takes `agentId` now (`taskTaking`, over the
	 * open agents `roster`): one naming it, or one it goes on with the
	 * session of.
	 */
	taskOfAgent(agentId: AgentId, roster: readonly Agent[]): Task | undefined {
		return taskTaking(this.#file.tasks, agentId, roster);
	}

	/** The id the next task gets. */
	get nextTaskId(): TaskId {
		return taskId(this.#file.nextTask);
	}

	get nextEscalationId(): EscalationId {
		return escalationId(this.#file.nextEscalation);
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

	/** What `model/priority.ts` gives, its refusal the plan's. */
	#prioritized<T>(read: () => T): T {
		try {
			return read();
		} catch (error) {
			if (error instanceof PriorityError) throw new PlanError(error.message);
			throw error;
		}
	}

	/** Called after every change, once it is on disk. */
	onChange(listener: () => void): () => void {
		return this.#listeners.add(listener);
	}

	// --- tasks -------------------------------------------------------------------

	/** The file as it stands: what a store is made of again (`inMemory`). */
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
	): FileWithTask {
		const issue =
			request.issue === undefined ? undefined : this.presentItem(request.issue);
		// Refuse an Issue an open task already has, at the store boundary.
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

	// --- troubles (`model/troubles.ts`) ----------------------------------

	/** Every trouble kept: the open ones, and the last handled. */
	troubles(): readonly Trouble[] {
		return this.#file.troubles;
	}

	trouble(id: TroubleId): Trouble | undefined {
		return this.troubles().find((one) => one.id === id);
	}

	/** Task `taskId`'s troubles, open or handled. */
	troublesOf(taskId: TaskId): readonly Trouble[] {
		return this.troubles().filter((one) => troubleOn(one, taskId));
	}

	get nextTroubleId(): TroubleId {
		return troubleId(this.#file.nextTrouble);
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
		const id = this.nextTroubleId;
		const report: Trouble = { ...request, id, at: now };
		const { file, trouble } = request.blocking
			? { file: this.#file, trouble: report }
			: separated(this.#file, report, now);
		this.#commit({
			...file,
			nextTrouble: id + 1,
			troubles: [...file.troubles, trouble],
		});
		return this.requireTrouble(id);
	}

	requireTrouble(id: TroubleId): Trouble {
		const found = this.trouble(id);
		if (found === undefined) throw this.#notHeld({ kind: "trouble", id });
		return found;
	}

	/** Trouble `id`, replaced by what `change` makes of it. */
	setTrouble(id: TroubleId, change: (was: Trouble) => Trouble): Trouble {
		this.#commit(withTrouble(this.#file, change(this.requireTrouble(id))));
		return this.requireTrouble(id);
	}

	/**
	 * Blocking trouble `id` moved to a task of its own (`trouble separate`):
	 * its task's error state ends, the report stands there.
	 */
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

	/** The open task that links one of `items`, and which. */
	openTaskLinking(
		items: readonly GitHubItem[],
		except?: number,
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

	/** Its own deadline, set now (`W0`, `R0` frozen), or taken away. */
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
	 * Open task `id` as `change` makes it of what the loop keeps on it
	 * (`docs/orchestrator.md`, "What is on the task"). A task done or gone
	 * changes nothing: what was kept went with it. Not a change of its
	 * substance: no rev, and nothing written when nothing changed.
	 */
	#kept(id: TaskId, change: (task: Task) => Task): void {
		const task = this.task(id);
		if (task === undefined) return;
		const next = change(task);
		if (!sameJson(next, task)) this.#replace(next);
	}

	/** Words for task `id`'s member, after those that wait (`Task.instruction`). */
	giveWords(id: TaskId, words: TaskWords): void {
		this.#kept(id, (task) => ({
			...task,
			instruction: [...(task.instruction ?? []), words],
		}));
	}

	/** Those of task `id`'s words that `taken` picks, taken: words given meanwhile stay. */
	wordsTaken(id: TaskId, taken: (words: TaskWords) => boolean): void {
		this.#kept(id, ({ instruction, ...task }) =>
			some(task, "instruction", instruction, (one) => !taken(one)),
		);
	}

	/** The person's answer on task `id` owed to the leader, after those before it still on their way. */
	oweAnswer(id: TaskId, answer: AnswerDelivery): void {
		this.#kept(id, (task) => ({
			...task,
			escalationAnswers: [...(task.escalationAnswers ?? []), answer],
		}));
	}

	/** The answer to escalation `escalation` on task `id` is a leader's to read. */
	answerSifted(id: TaskId, escalation: EscalationId): void {
		this.#kept(id, (task) => ({
			...task,
			escalationAnswers: (task.escalationAnswers ?? []).map((one) => {
				if (one.escalation !== escalation) return one;
				const { sifting: _sifting, ...rest } = one;
				void _sifting;
				return rest;
			}),
		}));
	}

	/** The answer to escalation `escalation` on task `id`, taken by a leader turn or given to its member: the first of it alone. */
	answerTaken(id: TaskId, escalation: EscalationId): void {
		this.#kept(id, ({ escalationAnswers, ...task }) => {
			const at = escalationAnswers?.findIndex(
				(one) => one.escalation === escalation,
			);
			return some(
				task,
				"escalationAnswers",
				escalationAnswers,
				(_, index) => index !== at,
			);
		});
	}

	/** What DevHub failed to do for task `id`, as `change` makes it (`failedAct.ts`). */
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

	/** The person let task `id` proceed to `step` (`Task.approvals`). */
	approve(id: TaskId, step: string, approval: TaskApproval): void {
		this.#kept(id, (task) => ({
			...task,
			approvals: { ...task.approvals, [step]: approval },
		}));
	}

	/** Task `id`'s approvals as its reading leaves them (`approvalsAfterReading`). */
	setApprovals(id: TaskId, approvals: Task["approvals"]): void {
		this.#kept(id, ({ approvals: _was, ...task }) => {
			void _was;
			return approvals === undefined ? task : { ...task, approvals };
		});
	}

	/** Where task `id` was read legitimately (`Task.placed`). */
	place(id: TaskId, placed: TaskPlacement): void {
		this.#kept(id, (task) => ({ ...task, placed }));
	}

	/** An event muted on task `id`, in place of an earlier mute of the same (`Task.suppressed`). */
	mute(id: TaskId, mute: SuppressedEvent): void {
		this.#kept(id, (task) => ({
			...task,
			suppressed: withMute(task.suppressed ?? [], mute),
		}));
	}

	/** Those of task `id`'s mutes that `over` picks, ended. */
	unmute(id: TaskId, over: (mute: SuppressedEvent) => boolean): void {
		this.#kept(id, ({ suppressed, ...task }) =>
			some(task, "suppressed", suppressed, (one) => !over(one)),
		);
	}

	/** Task `id`'s close or drop, decided or held, as `change` makes it (`Task.cleanupHold`). */
	setEnding(
		id: TaskId,
		change: (was: CleanupHold | undefined) => CleanupHold,
	): void {
		this.#kept(id, (task) => ({
			...task,
			cleanupHold: change(task.cleanupHold),
		}));
	}

	/** The open task `condition` is about; undefined: it is about none, or about one closed. */
	openTaskOf(condition: Condition): Task | undefined {
		const about = condition.subject;
		return about.kind === "task" ? this.task(about.id) : undefined;
	}

	/** The ledger (`TasksFile.rows`, `model/row.ts`). */
	rows(): readonly Row[] {
		return this.#file.rows;
	}

	/** The ledger's row of `condition`, while it holds. */
	rowOf(condition: Condition): Row | undefined {
		return this.rows().find((one) => sameCondition(one, condition));
	}

	/** Whether the ledger still holds a row of `condition`. */
	rowStands(condition: Condition): boolean {
		return this.rowOf(condition) !== undefined;
	}

	/**
	 * The ledger's rows `select` picks, replaced by what `change` makes of
	 * them; the others as they were. A row about a task not open is never
	 * written.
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

	/** `settled`, what the precedence said kept for the log. */
	#settled(file: TasksFile, closed: readonly ClosedTask[] = []): TasksFile {
		const next = settled(
			file,
			this.#file,
			Math.max(0, ...closed.map((one) => one.at)),
		);
		this.#precedenceSaid.push(...next.said);
		return next.file;
	}

	/**
	 * The person's pin on task `id` (`Task.pinned`): set or taken off. Not
	 * a change of its substance: no rev.
	 */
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
		const letGo = (ref: NodeRef) =>
			isTaskRef(ref) && this.wasClosed({ kind: "task", id: ref.id });
		for (const edge of requested)
			if (letGo(edge.to))
				throw new PlanError(
					`${refWords(edge.to)} は完了しています。もうその前には何も置けません。`,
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

	// --- gates -------------------------------------------------------------------

	/** The plan of the open work as it stands (`model/plan.ts`). */
	plan(): Plan {
		return planOf(this.#file, this.#assignedToMe);
	}

	/** What comes before what in the plan. */
	edges(): readonly PlanEdge[] {
		return this.#file.edges;
	}

	/** The gates last taken off the plan, those met among them (`TasksFile.emptiedGates`). */
	emptiedGates(): TasksFile["emptiedGates"] {
		return this.#file.emptiedGates;
	}

	gates(): readonly Gate[] {
		return this.#file.gates;
	}

	gate(id: GateId): Gate | undefined {
		return gateIn(this.#file, id);
	}

	requireGate(id: GateId): Gate {
		const found = this.gate(id);
		if (found === undefined) {
			const emptied = this.#file.emptiedGates.findLast(
				(one) => one.gate === id,
			);
			throw new PlanError(
				emptied?.how !== undefined
					? `${gateMark(id)} は満たされ (${emptied.how})、消しました。満たされたゲートは何も止めません。${WAIT_AGAIN}`
					: emptied !== undefined
						? `${gateMark(id)} 「${emptied.words}」 は空になったので消しました。何も止めていませんでした (後のものが完了したか、もう後にありません)。${WAIT_AGAIN}`
						: `${gateMark(id)} はありません。'devhub --tell task plan' で確かめてください。`,
			);
		}
		return found;
	}

	/** A gate made, before what it holds (`gateMade`). */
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

	/** What a `changed:` condition is compared against (`gateComparedWith`). */
	setChangedSince(id: GateId, item: GitHubItem, since: ItemChange): void {
		if (this.gate(id) === undefined) return;
		this.#commit(gateComparedWith(this.#file, id, item, since));
	}

	/**
	 * A gate met: deleted from the plan, its record on the file
	 * (`withGateMet`); a task it alone held is a root. Returned as it
	 * stood, for the reply. Unknown (met and deleted already): refused.
	 */
	gateMet(id: GateId, how: string, now: number): Gate {
		const gate = this.requireGate(id);
		this.#commit(withGateMet(this.#file, id, how, now));
		return gate;
	}

	/** A gate edited (`gateEdited`). */
	editGate(id: GateId, edit: GateEdit, now: number): Gate {
		const { file, gate } = gateEdited(
			this.#file,
			this.requireGate(id),
			edit,
			now,
			this.#assignedToMe,
			(task) => this.requireTask(task),
		);
		this.#commit(file);
		return gate;
	}

	/** `task gate wait`: a gate checked and not met yet (`gateFoundUnmet`). */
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

	/** The blocked-by pairs the plan and GitHub last agreed on (`TasksFile.issueDependencies`). */
	issueDependencies(): readonly IssuePair[] {
		return this.#file.issueDependencies;
	}

	/** Those pairs, as they are now. */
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

	/** The names GitHub answered with another this launch (`itemsRenamed`). */
	#renamed: ItemNames = new Map();

	/** `item`, by the name GitHub gives it now, where it said one. */
	presentItem(item: GitHubItem): GitHubItem {
		return itemNow(this.#renamed, item);
	}

	/**
	 * GitHub answers for the items of `names` under another name: what the
	 * file keeps of them is written anew under that (`withItemsRenamed`), the
	 * main leader told of each link changed; and a link given by the old name
	 * from now on is the item's all the same.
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

	/** Task `id`'s pull requests set to `pulls` (DevHub's reading of its Issue). */
	syncPulls(id: TaskId, pulls: readonly GitHubItem[], now: number): Task {
		const task = this.requireTask(id);
		const next = syncPulls(
			task,
			pulls.map((one) => this.presentItem(one)),
			now,
		);
		return next === task ? task : this.#replace(next);
	}

	removeGate(id: GateId, now: number): void {
		this.requireGate(id);
		this.#commit(withoutGate(this.#file, id, now));
	}

	/**
	 * `task link T <pr>`: a pull request of T's work, on its record
	 * (`linkPull`) — the one fact for "this pull request is this task's".
	 * Whether GitHub relates it to T's Issue is not asked: GitHub has no API
	 * to make that relation.
	 */
	linkPull(id: TaskId, pull: GitHubItem, now: number): Task {
		const task = this.requireTask(id);
		const next = linkPull(task, this.presentItem(pull), now);
		return next === task ? task : this.#replace(next);
	}

	/** `task unlink T <pr>`: taken off its record (`unlinkPull`). */
	unlinkPull(id: TaskId, pull: GitHubItem, now: number): Task {
		return this.#replace(
			unlinkPull(this.requireTask(id), this.presentItem(pull), now),
		);
	}

	/**
	 * Bind `agents` to task `id`: each leaves the other open task it was on
	 * (an agent works on one task at a time).
	 */
	bind(
		id: TaskId,
		agent: Pick<TaskAgent, "agentId" | "name">,
		now: number,
	): Task {
		const bound = bindAgent(this.requireTask(id), agent, now);
		return this.#onTask(bound, new Set([agent.agentId]), now);
	}

	/**
	 * `agentId` goes on with the conversation of task `id`'s agent `was`
	 * (`succeedAgent`): the entry takes the new id in its place, its role
	 * kept. It leaves the other open task it was on.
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
	 * `bound` written, and each of `ids` taken off the other open task it
	 * was on (an agent works on one task at a time) — its member there with it (`unbindAgent`).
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

	/** The person's request was delivered to the orchestrator. */
	requestSent(id: TaskId, now: number): void {
		const task = this.task(id);
		const request = task && unsentRequest(task);
		if (task === undefined || request === undefined) return;
		this.#replace({ ...task, request: { ...request, sentAt: now } });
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
		live: readonly Agent[],
		place: (agent: Agent) => TaskAgentPlace,
		now: number,
		/** Every Agent open now, followed or not (`recordTakes`'s `isOpen`). */
		open: ReadonlySet<AgentId>,
	): readonly TaskAgent[] {
		const stopped: TaskAgent[] = [];
		const byId = new Map<AgentId, Agent>(live.map((one) => [one.id, one]));
		const isOpen = (id: AgentId) => open.has(id);
		this.#eachTask((task) => {
			const next = observedTask(
				task,
				// Who the record is now (`recordTakes`).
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

	/** Each task as `next` makes it, written only when one is another than it was. */
	#eachTask(next: (task: Task) => Task): void {
		let changed = false;
		const tasks = this.#file.tasks.map((task) => {
			const made = next(task);
			if (made !== task) changed = true;
			return made;
		});
		if (changed) this.#commit({ ...this.#file, tasks });
	}

	/**
	 * The stopped agent `agentId` ran `session`, which its CLI no longer
	 * keeps: recorded on each entry of it (`withSessionGone`), so the board
	 * says so without asking the CLI again. Writes only what moved.
	 */
	sessionGone(agentId: AgentId, session: SessionId): void {
		this.#eachTask((task) => withSessionGone(task, agentId, session));
	}

	/**
	 * The stopped agent `agentId`'s folder `folder` was asked, when it
	 * stopped or when its resume was: `gone`, a file or of no one clone, or
	 * undefined, a folder that serves. Recorded on each entry of it that ran
	 * there (`withFolderGone`), so the board says so without asking the
	 * filesystem. Writes only what moved.
	 */
	folderGone(
		agentId: AgentId,
		folder: string,
		gone: FolderObstacle | undefined,
	): void {
		this.#eachTask((task) => withFolderGone(task, agentId, folder, gone));
	}

	/**
	 * `agentId` started or ended a turn of work at `now`: its entry on each
	 * open task it is bound to says so (`TaskAgent.workedAt`). Nothing is written
	 * when it is bound to none.
	 */
	worked(agentId: AgentId, now: number): void {
		this.#eachTask((task) => markWorked(task, agentId, now));
	}

	/**
	 * The person's direct talk with `agentId` started at `since`, or ended
	 * (undefined), on the open task it is bound to (`TaskAgent.directTalk`).
	 * The task it was on, or undefined when nothing changed.
	 */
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

	/** Task `id`'s member (`memberAgentOf`), when `among` allows it. */
	pickAgent(
		id: TaskId,
		among?: (agent: TaskAgent) => boolean,
	): TaskAgentPick | undefined {
		return memberAgentOf(this.requireTask(id), among);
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
			finished: (id) => this.wasClosed({ kind: "task", id: id }),
		});
		this.#commit(file);
		return escalation;
	}

	/** Draft `id` amended by its raiser `by` (`escalation edit`). */
	editDraft(
		id: EscalationId,
		by: AgentId | undefined,
		changes: WordsChanges,
	): Escalation {
		const { file, escalation } = editDraft(this.#file, id, by, changes);
		this.#commit(file);
		return escalation;
	}

	/** Draft `id`, when `by` may amend its words now (`editableDraft`); refused otherwise. */
	requireEditableDraft(id: EscalationId, by: AgentId | undefined): Escalation {
		return editableDraft(this.#file, id, by);
	}

	/** Draft `id` shown (`promoteDraft`), its pull request at `heads`: its hour starts now. */
	promote(id: EscalationId, now: number, heads?: ShownHeads): Escalation {
		const { file, escalation } = promoteDraft(this.#file, id, now, heads);
		this.#commit(file);
		return escalation;
	}

	/** Task `taskId`'s member's worktree is at `own` (`fillOwnHead`). */
	fillOwnHead(taskId: TaskId, own: string): void {
		const file = fillOwnHead(this.#file, taskId, own);
		if (file !== this.#file) this.#commit(file);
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
			if (task === undefined)
				throw new EscalationError(
					`${taskMark(raise.taskId)} は開いていません。DevHub が上げるのは開いている作業についてだけです。`,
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
	 * The person's answer. Reached from the window's bridge, and nothing
	 * else (`answerInFile`); one already closed changes nothing.
	 */
	answer(
		id: EscalationId,
		markdown: string,
		now: number,
		choice?: string,
		/** Answered by DevHub's handler or router for the person: recorded on it. */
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

	/** The leader's memory (`TasksFile.lessons`, `model/leaderMemory.ts`). */
	lessons(): readonly MemoryLesson[] {
		return this.#file.lessons;
	}

	/** The leader's memory replaced by `lessons` (the light step's change, the person's edit). */
	setLessons(lessons: readonly MemoryLesson[]): void {
		this.#commit({ ...this.#file, lessons });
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
		if (sameJson(given, this.#file.memoryGiven)) return;
		const { memoryGiven: _was, ...rest } = this.#file;
		this.#commit(given === undefined ? rest : { ...rest, memoryGiven: given });
	}

	/**
	 * The screener's verdict on escalation `id`, recorded
	 * (`Escalation.screener`), with its summary of it when it gave one
	 * (`Escalation.summary`).
	 */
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

	/**
	 * The copy of the master's answer owed to the main leader on escalation
	 * `id` (`Escalation.leaderCopy`): recorded, kept in the file, so a
	 * restart still owes it. Cleared by `setLeaderTold`.
	 */
	setLeaderCopy(id: EscalationId, copy: LeaderCopy): void {
		const found = this.requireEscalation(id);
		const next: Escalation = { ...found, leaderCopy: copy };
		this.#replaceEscalation(next);
	}

	/**
	 * The main leader got the master's answer to escalation `id` at `at`
	 * (`Escalation.leaderTold`) — its copy, or the delivery itself: no copy
	 * is owed any more, and none goes again. The first time stands.
	 */
	setLeaderTold(id: EscalationId, at: number): void {
		const found = this.requireEscalation(id);
		if (found.leaderTold !== undefined && found.leaderCopy === undefined)
			return;
		const { leaderCopy: _was, ...rest } = found;
		const next: Escalation = { ...rest, leaderTold: found.leaderTold ?? at };
		this.#replaceEscalation(next);
	}

	setEscalationAgent(id: EscalationId, agentId: AgentId): Escalation {
		const next = { ...this.requireEscalation(id), agentId };
		return this.#replaceEscalation(next);
	}

	/**
	 * The leader's screening turn releases a member's escalation to the
	 * person (`releaseScreened`).
	 */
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

	/** What a new escalation on `taskId` that answers the screener's return of `id` carries (`returnsAnswered`). */
	returnsAnswered(
		id: EscalationId,
		reply: string,
		taskId: TaskId,
	): readonly ScreenerReturn[] {
		this.requireEscalation(id);
		return returnsAnswered(this.#file, id, reply, taskId);
	}

	/**
	 * Withdrawn escalation `id` raised again (`escalation reraise`): the
	 * task's draft, as it was — its kind, step, title, body, links and
	 * contact (`reraiseRequest`) — raised like any agent's, by who raises it now (`extra`).
	 */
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
		// A closed task is its record's now: nothing is written back.
		if (!this.#file.tasks.some((one) => one.id === next.id)) return next;
		this.#commit({
			...this.#file,
			tasks: this.#file.tasks.map((one) => (one.id === next.id ? next : one)),
		});
		return next;
	}

	/** `file` kept; `closed`: the tasks it is without, closed by it. */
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

	/** Set while `transaction` runs: the file before it, and whether it moved. */
	#transaction:
		| {
				readonly before: TasksFile;
				/** How many records were due to the archive (`TaskArchive.waiting`). */
				readonly archived: number;
				/** What the precedence had said (`#precedenceSaid`). */
				readonly said: readonly string[];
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

	/** The file as it is now: written (or held to be) and told. */
	#published(): void {
		// Nothing on disk: what left is in the archive at once.
		if (this.#disk === undefined) this.#archive.write();
		else this.#disk.changed();
		this.#listeners.tell();
	}

	/** Written now if a change is waiting; throws when it could not be (`TasksOnDisk.flush`). */
	flush(): void {
		this.#disk?.flush();
	}

	/** `flush`, for who has nobody to fail (`TasksOnDisk.writeNow`). */
	writeNow(): void {
		this.#disk?.writeNow();
	}

	/** DevHub quitting: every change is written as it is made (`TasksOnDisk.writeThrough`). */
	writeThrough(): void {
		this.#disk?.writeThrough();
	}

	/**
	 * The closed one `ref` names (`model/archive.ts`): one still
	 * held for a while (`CLOSED_KEPT`) as it is, one no longer held as the
	 * archive keeps it (`TaskArchive.closed`). Read only. Undefined: none
	 * (open, or never one). Never the loop's.
	 */
	closed(ref: Numbered): Closed | undefined {
		const escalation =
			ref.kind === "escalation" ? this.escalation(ref.id) : undefined;
		if (escalation !== undefined) {
			const at = closedAt(escalation);
			return at === undefined ? undefined : closedEscalation(escalation, at);
		}
		const trouble = ref.kind === "trouble" ? this.trouble(ref.id) : undefined;
		if (trouble !== undefined)
			return trouble.handled && closedTrouble(trouble, trouble.handled.at);
		if (ref.kind === "task" && this.task(ref.id) !== undefined)
			return undefined;
		return this.#archive.closed(ref);
	}

	/**
	 * Whether the folder of a task or an escalation is still held
	 * (`releaseFolders`): let go of only once the archive says that it is over.
	 * One it does not know (a record that did not read, now or in an earlier
	 * run) is held for good: whose it was is not known. `key` is another once
	 * what is held is.
	 */
	foldersHeld(): {
		readonly key: string;
		readonly holds: (subject: PictureSubject) => boolean;
	} {
		if (this.lost) return { key: "lost", holds: () => true };
		const { nextTaskId, nextEscalationId } = this;
		const tasks = new Set<TaskId>(this.tasks().map((one) => one.id));
		const escalations = new Set<EscalationId>(
			this.escalations().map((one) => one.id),
		);
		return {
			key: `${[...tasks].join(",")}|${[...escalations].join(",")}|${String(nextTaskId)}|${String(nextEscalationId)}`,
			holds: (subject) =>
				(subject.kind === "task"
					? subject.id >= nextTaskId || tasks.has(subject.id)
					: subject.id >= nextEscalationId || escalations.has(subject.id)) ||
				this.#archive.closed(subject) === undefined,
		};
	}

	/** The task closed last that tracked the Issue `item` (`TaskArchive.lastClosedOn`). */
	lastClosedOn(item: GitHubItemId): Closed | undefined {
		return this.#archive.lastClosedOn(item);
	}

	/**
	 * Every Agent of a task, open or closed. A lookup, as
	 * `closed` is: the loop never asks.
	 */
	*#agentsEver(): Generator<TaskAgent> {
		for (const task of this.#file.tasks) yield* task.agents;
		yield* this.#archive.agents();
	}

	/** Whether an Agent of a task, open or closed, ran in `folder`. */
	agentRanIn(folder: MachineFolder): boolean {
		for (const one of this.#agentsEver()) if (ranIn(one, folder)) return true;
		return false;
	}

	/**
	 * The other ids the Agent `agentId`, going on with `session`, ran under
	 * before, as the tasks have it, open and closed (`earlierRuns`).
	 */
	earlierRuns(agentId: AgentId, session: SessionId): readonly AgentId[] {
		return earlierRuns([...this.#agentsEver()], agentId, session);
	}
}

/** Task `id`'s deadline set to `at` now, its `W0` the plan's weight now. */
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

/** `task` with those of `list` that `stays` keeps as its `key`; none left: without it. */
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
