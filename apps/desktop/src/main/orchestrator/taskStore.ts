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
 * **From versions 1 and 2.** A file of the design before the plan (a
 * stored status, waits with `--until`: `migrateTasksV1`) or before the
 * ledger (a task's notices and events: `migrateTasksV2`) is converted
 * once on load to the current version. The file as read is copied aside
 * (`orchestrator-tasks.json.v1.migrated`, `.v2.migrated`) first, then the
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
import { withOneIssuePerTask } from "../../model/oneIssuePerTask.js";
import {
	numberedRows,
	withOneOffs,
	type Standing,
} from "../../model/standing.js";
import { parseSubject } from "../../model/subject.js";
import {
	existsSync,
	mkdirSync,
	readFileSync,
	renameSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { itemLinkKey } from "./invariant.js";
import {
	EscalationError,
	escalationState,
	isMemberKind,
	isPending,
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
	checkIssueUrl,
	linkPull,
	substantive,
	syncPulls,
	type LinkCheck,
	observedAgent,
	recordTakes,
	taskTaking,
	type PresenceAgent,
	DEFAULT_DEADLINE_MS,
	planOf,
	setDeadline,
	tasksFromJson,
	unreadStandings,
	unbindAgent,
	markWorked,
	withDirectTalk,
	pickTaskAgent,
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
	migrateOldFiles,
	migrateTasksV1,
	migrateTasksV2,
	migrateTasksV3,
	migrateTasksV4,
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
	releaseScreened,
	reraiseRequest,
	answerInFile,
	raiseEscalation,
	type AnswerOutcome,
	type BranchHeads,
	type RaiseOptions,
	type ReraiseChanges,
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
 * has none; `changed:` only outside its own cards. Gates already there are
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
	return `gate=${String(id)} is refused: ${why}. A gate may be added only for a task that is blocked (its Issue's Project workflow state is work = "waiting" or "deferred") or that has no card at all. It takes cmd:, external:, time: and changed: (changed: only on an Issue or pull request outside the task's own cards), and --expect. Otherwise do not wait: keep working on the task, or have the member raise an escalation saying what it needs (the leader's screening releases to the person what is theirs). Nothing was changed.`;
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
			`${link} is already %${String(existing.id)} 「${existing.title}」's: one open task per Issue. Work on %${String(existing.id)} (agent new --task ${String(existing.id)} / issue assign --task ${String(existing.id)}), or drop it first (task drop ${String(existing.id)}). Nothing was made.`,
		);
	}
}

/** The stored gates with a `lane-left:` condition (gone: deleted on load). */
function laneGates(
	parsed: unknown,
): { readonly id: number; readonly tasks: readonly number[] }[] {
	const file =
		typeof parsed === "object" && parsed !== null
			? (parsed as Record<string, unknown>)
			: {};
	const list = (value: unknown): Record<string, unknown>[] =>
		Array.isArray(value)
			? value.filter(
					(one): one is Record<string, unknown> =>
						typeof one === "object" && one !== null,
				)
			: [];
	return list(file["gates"]).flatMap((gate) => {
		const id = gate["id"];
		if (
			typeof id !== "number" ||
			!list(gate["conditions"]).some((one) => one["kind"] === "lane-left")
		)
			return [];
		const tasks = list(file["edges"]).flatMap((edge) => {
			const to = /^t(\d+)$/u.exec(String(edge["to"]));
			return edge["from"] === `g${String(id)}` && to !== null
				? [Number(to[1])]
				: [];
		});
		return [{ id, tasks }];
	});
}

/**
 * `file` without its closed escalations: the store holds the escalations
 * still pending, and the last one withdrawn on each open task that can be
 * raised again (`escalation reraise`: a member's or the leader's kind, not
 * DevHub's own), nothing else of the past ones.
 */
export function withoutClosed(file: TasksFile): {
	readonly file: TasksFile;
	readonly closed: readonly Escalation[];
} {
	const openTasks = new Set(
		file.tasks.filter((task) => task.done === undefined).map((task) => task.id),
	);
	const lastWithdrawn = new Map<number, number>();
	for (const one of file.escalations)
		if (
			escalationState(one) === "withdrawn" &&
			openTasks.has(one.taskId) &&
			(isMemberKind(one.kind) || one.kind === "done")
		)
			lastWithdrawn.set(
				one.taskId,
				Math.max(lastWithdrawn.get(one.taskId) ?? 0, one.id),
			);
	const kept = (one: Escalation) =>
		isPending(one) || lastWithdrawn.get(one.taskId) === one.id;
	const closed = file.escalations.filter((one) => !kept(one));
	if (closed.length === 0) return { file, closed };
	return {
		closed,
		file: { ...file, escalations: file.escalations.filter(kept) },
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

/** The loop's fields of a task (`TaskStore.setLoopFields`). */
export type LoopField =
	| "instruction"
	| "escalationAnswers"
	| "nag"
	| "startFailure"
	| "waitVerdict"
	| "approvals";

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
			const text = io.read(path);
			const parsed: unknown = JSON.parse(text);
			// Each conversion in turn, on what the one before made; written
			// once, when one changed anything.
			const said: string[] = [];
			let file: TasksFile;
			let changed = false;
			// Where the file as read is copied, when a version conversion ran:
			// written before the converted file, and never moved: a write that
			// fails leaves the old version in place, converted again next time.
			let aside: string | undefined;
			if (
				typeof parsed === "object" &&
				parsed !== null &&
				(parsed as Record<string, unknown>)["version"] === 1
			) {
				const converted = migrateTasksV1(parsed, now);
				aside = `${path}.v1.migrated`;
				file = converted.file;
				changed = true;
				said.push(
					`the tasks file was converted to the plan and the ledger (version 5): no stored status, ${String(converted.gates)} gates and ${String(converted.edges)} edges made from the 待機 tasks' waits, the tasks' notices and events rows of its standings; the old file is copied aside as ${aside} before the converted one is written.`,
					...converted.unread,
				);
			} else {
				// Version 2: the tasks' notices become the ledger's rows
				// (`migrateTasksV2`); version 3: DevHub's own escalations
				// become its rows to the person (`migrateTasksV3`); version 4:
				// what was kept for the main leader becomes one-off rows
				// (`migrateTasksV4`). The file as read is copied aside first.
				const version =
					typeof parsed === "object" && parsed !== null
						? (parsed as Record<string, unknown>)["version"]
						: undefined;
				const record = parsed as Record<string, unknown>;
				const raw: unknown =
					version === 2
						? migrateTasksV4(migrateTasksV3(migrateTasksV2(record)), now)
						: version === 3
							? migrateTasksV4(migrateTasksV3(record), now)
							: version === 4
								? migrateTasksV4(record, now)
								: parsed;
				file = tasksFromJson(raw);
				if (version === 2 || version === 3 || version === 4) {
					aside = `${path}.v${String(version)}.migrated`;
					changed = true;
					said.push(
						version === 2
							? `the tasks file was converted to the ledger (version 5): the tasks' notices and events are rows of its standings, DevHub's own escalations its rows to the person, and what was kept for the main leader its one-off rows; the old file is copied aside as ${aside} before the converted one is written.`
							: version === 3
								? `the tasks file was converted to version 5: DevHub's own escalations are its rows to the person, on the board with their numbers, and what was kept for the main leader its one-off rows; the old file is copied aside as ${aside} before the converted one is written.`
								: `the tasks file was converted to version 5: the gates DevHub took off and the links it changed, kept for the main leader, are one-off rows of the ledger; the old file is copied aside as ${aside} before the converted one is written.`,
					);
				}
				// A stored row that does not read is left out: said, and the
				// file written without it.
				const unread = unreadStandings(raw);
				if (unread.length > 0) {
					changed = true;
					said.push(...unread);
				}
				// One controlling Issue per task: links kept the old way are
				// converted, once (`model/oneIssuePerTask.ts`).
				const links = withOneIssuePerTask(raw, file, now);
				if (links.said !== undefined) {
					file = links.file;
					changed = true;
					said.push(links.said);
				}
				// Lane gates (`lane-left:`) are gone: a stored one is deleted.
				const removed = laneGates(raw);
				if (removed.length > 0) {
					file = {
						...file,
						standings: withOneOffs(
							file.standings ?? [],
							"gate_removed",
							removed.map(
								(one) =>
									`gate=${String(one.id)} を ${one.tasks.map((task) => `%${String(task)}`).join(", ") || "計画"} から外した: lane-left: は廃止された種類のゲート`,
							),
							now,
						),
					};
					changed = true;
					said.push(
						`lane gates are gone: ${removed.map((one) => `gate=${String(one.id)}`).join(", ")} (lane-left:) deleted on load. A task whose Issue's workflow state is paused waits by itself now, with no gate.`,
					);
				}
			}
			const store = new TaskStore(path, io, file);
			if (changed) {
				try {
					if (aside !== undefined) io.write(aside, text);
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
						refused: `${path} was read and converted, but the conversion could not be written (${error instanceof Error ? error.message : String(error)}); the file is left as it was until the next change is written (the old file copied aside first), and converted again at the next start if none is.`,
						migrated: said.join(" "),
					};
				}
				return { store, refused: undefined, migrated: said.join(" ") };
			}
			// Done tasks and closed questions kept from before leave now.
			if (
				file.tasks.some((one) => one.done !== undefined) ||
				withoutClosed(file).closed.length > 0
			)
				store.#commit(file);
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

	/** The one with `id`, or the sentence that says there is none. */
	requireTask(id: number): Task {
		const found = this.task(id);
		if (found === undefined)
			throw new EscalationError(
				this.wasFinished(id)
					? `%${String(id)} is finished (done, or dropped): DevHub keeps only open tasks. Run 'devhub --tell task list'.`
					: `there is no %${String(id)}. Run 'devhub --tell task list'.`,
			);
		return found;
	}

	/**
	 * Tasks `ids` dropped (not done): gone with their edges, their queue
	 * place and their pending questions withdrawn first, so nothing is left
	 * resting on them.
	 */
	drop(ids: readonly number[], why: string, now: number): void {
		const gone = new Set(ids.filter((id) => this.task(id) !== undefined));
		if (gone.size === 0) return;
		this.#commit(
			withoutTasks(
				{
					...this.#file,
					escalations: this.#file.escalations.map((one) =>
						gone.has(one.taskId) && isPending(one)
							? withdrawEscalation(one, why, now)
							: one,
					),
				},
				gone,
			),
		);
	}

	escalation(id: number): Escalation | undefined {
		return this.#file.escalations.find((one) => one.id === id);
	}

	requireEscalation(id: number): Escalation {
		const found = this.escalation(id);
		if (found === undefined)
			throw new EscalationError(
				this.wasClosed(id)
					? `!${String(id)} is already closed: nothing changed (DevHub keeps only open escalations).`
					: `there is no escalation !${String(id)}. Run 'devhub --tell escalation list'.`,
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
				"Give every open task exactly once. Read task plan and try again.",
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
		// Refuse an Issue an open task already has, at the store boundary.
		const taken = this.openTaskLinking(
			request.issue === undefined ? [] : [request.issue],
		);
		if (taken !== undefined) throw new DuplicateTask(taken.task, taken.link);
		const id = this.#file.nextTask;
		const priority =
			request.priority === undefined
				? defaultPriority(this.#file.tasks)
				: this.#priority(undefined, request.priority);
		const made = { ...createTask(id, request, now), priority };
		let file: TasksFile = {
			...this.#file,
			nextTask: id + 1,
			tasks: [...this.#file.tasks, made],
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
		// person's request), it is never unplaced.
		else if (planOf(file).unplaced().includes(id))
			file = deadlineIn(file, id, now + DEFAULT_DEADLINE_MS, now);
		this.#commit(file);
		return this.requireTask(id);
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
	 * The rows `select` picks put on the person's board, each numbered from
	 * the board's count (`Standing.board`): a row its sayings did not
	 * settle, or a member's question the leader forwarded, turned to the
	 * person (`KindRule.then`), with why when said (`note`). One already
	 * there keeps its number.
	 */
	toBoard(select: (one: Standing) => boolean, note?: string): void {
		let next = this.#file.nextEscalation;
		const standings = this.standings().map((one) => {
			if (!select(one) || one.board !== undefined) return one;
			next += 1;
			return {
				...one,
				board: next - 1,
				...(note === undefined ? {} : { note }),
			};
		});
		if (next === this.#file.nextEscalation) return;
		this.#commit({ ...this.#file, standings, nextEscalation: next });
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
		const next: TasksFile = {
			...withoutEmptyGates(file, latestMoment(file), this.#file),
			version: TASKS_FILE_VERSION,
		};
		const settled = withoutClosedRows(withoutDone(withoutClosed(next).file));
		// A row to the person is on the board with its number from the
		// escalations' own count: one `!N` for everything on the board.
		const { rows, next: after } = numberedRows(
			settled.standings ?? [],
			settled.nextEscalation,
		);
		return after === settled.nextEscalation
			? settled
			: { ...settled, standings: rows, nextEscalation: after };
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
			throw new PlanError(`%${String(id)} is done: there is nothing to pin.`);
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
					`%${String(refId(edge.to))} is done: nothing can come before it now.`,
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
					? `gate=${String(id)} was met (${emptied.how}) and deleted: a met gate holds nothing. To wait again, add a new gate (task gate new).`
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
				"a gate names who satisfies it: --by agent=<id>, --by %<t>, or a party outside DevHub (--by 'upstream maintainer'; never the person — ask them with an escalation). Nobody driving it is what leaves work waiting for ever.",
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

	/**
	 * A one-off for the main leader about no task (`withOneOffs`): kept, a
	 * row of the ledger, until it is said.
	 */
	addOneOff(
		kind: "gate_removed" | "links_changed" | "workflow_reset",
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

	/** The link checks waiting for GitHub (`TasksFile.linkChecks`). */
	linkChecks(): readonly LinkCheck[] {
		return this.#file.linkChecks ?? [];
	}

	/**
	 * Link check `check` carried out: its task's Issue given (a task with
	 * none, migrated: the one time an Issue is set after creation) and its
	 * pull requests set to `pulls`; the check dropped, `line` kept for the
	 * main leader.
	 */
	settleLinkCheck(
		check: LinkCheck,
		change: { readonly issue?: string; readonly pulls: readonly string[] },
		line: string | undefined,
		now: number,
	): void {
		const { linkChecks, ...rest } = this.#file;
		const left = (linkChecks ?? []).filter((one) => one !== check);
		const file: TasksFile = {
			...rest,
			...(left.length === 0 ? {} : { linkChecks: left }),
			...(line === undefined
				? {}
				: {
						standings: withOneOffs(
							rest.standings ?? [],
							"links_changed",
							[line],
							now,
						),
					}),
		};
		const task = file.tasks.find((one) => one.id === check.task);
		this.#commit(
			task === undefined || task.done !== undefined
				? file
				: {
						...file,
						tasks: file.tasks.map((one) =>
							one.id === check.task
								? syncPulls(
										change.issue === undefined
											? one
											: substantive(
													{ ...one, issue: checkIssueUrl(change.issue) },
													now,
												),
										change.pulls,
										now,
									)
								: one,
						),
					},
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

	/** `task link T <pr>`: a pull request related to T's Issue (`linkPull`). */
	linkPull(id: number, pull: string, now: number): Task {
		const task = this.requireTask(id);
		const next = linkPull(task, pull, now);
		return next === task ? task : this.#replace(next);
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
		this.#commit({
			...this.#file,
			tasks: this.#file.tasks.map((one) => (one.id === id ? done : one)),
			escalations: this.#file.escalations.map((one) =>
				one.taskId === id && isPending(one)
					? withdrawEscalation(one, "タスク完了で取り下げ", now)
					: one,
			),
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
	 * agent not among them marked stopped. Writes only what moved.
	 */
	observe(
		live: readonly LiveTaskAgent[],
		now: number,
		/** Every Agent open now, followed or not (`recordTakes`'s `isOpen`). */
		open: ReadonlySet<string>,
	): void {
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

	/** The agent task `id` names (`pickTaskAgent`), among those `among` allows. */
	pickAgent(
		id: number,
		among?: (agent: TaskAgent) => boolean,
	): TaskAgentPick | undefined {
		return pickTaskAgent(this.requireTask(id), this.#file.escalations, among);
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

	/** `raise`, with the one it replaced (`--replaces`), withdrawn. */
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
			{ ...options, finished: (id) => this.wasFinished(id) },
		);
		// An escalation raised: the task's nag was for the condition before
		// it (`Task.nag`), in the same write.
		this.#commit({
			...file,
			tasks: file.tasks.map((one) => {
				if (one.id !== escalation.taskId || one.nag === undefined) return one;
				const { nag: _nag, ...rest } = one;
				return rest;
			}),
		});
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
		choice?: string,
	): { readonly escalation: Escalation; readonly outcome: AnswerOutcome } {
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
	 * person (`releaseScreened`); `branches`: a `proceed`'s pull request
	 * head DevHub read now.
	 */
	release(
		id: number,
		by: string,
		reason: string,
		now: number,
		branches: Readonly<Record<string, string>> = {},
	): Escalation {
		const result = releaseScreened(this.#file, id, by, reason, now, branches);
		this.#commit(result.file);
		return result.escalation;
	}

	/**
	 * Withdrawn escalation `id` raised again (`escalation reraise`): a new
	 * one with its kind, step, title, body, links and contact, `changes`
	 * applied, by the rules of its kind (`raiseEscalation`). `screeningBy`:
	 * held for the leader's screening (a member's); absent: on the board.
	 */
	reraise(
		id: number,
		changes: ReraiseChanges,
		now: number,
		extra: Partial<NewEscalation> = {},
	): Escalation {
		const request = reraiseRequest(this.#file, id, changes);
		return this.raiseReplacing({ ...request, ...extra }, now).escalation;
	}

	withdraw(id: number, note: string | undefined, now: number): Escalation {
		const withdrawn = withdrawEscalation(this.requireEscalation(id), note, now);
		this.#commit({
			...this.#file,
			escalations: this.#file.escalations.map((one) =>
				one.id === id ? withdrawn : one,
			),
		});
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
		this.#file = this.#settled(file);
		if (this.#transaction !== undefined) {
			this.#transaction.changed = true;
			return;
		}
		this.#published();
	}

	/** Set while `transaction` runs: the file before it, and whether it moved. */
	#transaction: { readonly before: TasksFile; changed: boolean } | undefined;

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
		const open = { before: this.#file, changed: false };
		this.#transaction = open;
		let result: T;
		try {
			result = fn();
		} catch (error: unknown) {
			this.#file = open.before;
			this.#transaction = undefined;
			throw error;
		}
		this.#transaction = undefined;
		if (open.changed) this.#published();
		return result;
	}

	/** The file as it is now: written (or held to be) and told. */
	#published(): void {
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
		if (this.#aside !== undefined) {
			this.io.write(this.#aside.path, this.#aside.text);
			this.#aside = undefined;
		}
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
