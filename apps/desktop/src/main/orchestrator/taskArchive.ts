/**
 * What left the tasks file, kept apart and read only (`model/archive.ts`):
 * appended when the file is written, and read the first time a lookup asks —
 * a reference shown, a command naming it —, never by the loop.
 */

import { type GitHubItemId, itemId } from "../../model/github.js";
import {
	closedTrouble,
	closedEscalation,
	type Closed,
	type ClosedTask,
	closedRef,
	type KeptLabel,
	type KeptRef,
} from "../../model/archive.js";
import {
	type ArchiveRead,
	archiveLine,
	readArchive,
} from "../../model/tasksStorage/archive.js";
import type { TasksFile } from "../../model/tasksFile.js";
import type { TaskId } from "../../model/ids.js";
import type { TaskNumber } from "../../model/orchestrationNumbers.js";
import type { TaskAgent } from "../../model/taskAgents.js";

/** Where the archive is read and appended. */
export interface ArchiveText {
	readonly read: () => string;
	readonly append: (text: string) => void;
}

export class TaskArchive {
	/** What left the tasks file and is not in the archive yet, oldest first. */
	readonly #due: Closed[] = [];
	#read: ArchiveRead | undefined;

	constructor(private readonly kept: ArchiveText) {}

	/** What left the tasks file by a write over `before` (`leaving`), to be appended with it. */
	left(before: TasksFile, file: TasksFile, after: TasksFile): void {
		this.#due.push(...leaving(before, file, after, Date.now()));
	}

	/** Tasks closed, to be appended with the write they left by. */
	closing(tasks: readonly ClosedTask[]): void {
		this.#due.push(...tasks);
	}

	/** How many wait to be appended: what `takeBack` goes back to. */
	get waiting(): number {
		return this.#due.length;
	}

	/** What left since `waiting` was `count` did not: its write was undone. */
	takeBack(count: number): void {
		this.#due.length = count;
	}

	/** What is due appended to the archive (and to its reading, once read). */
	write(): void {
		if (this.#due.length === 0) return;
		const due = this.#due.splice(0);
		try {
			this.kept.append(due.map(archiveLine).join(""));
		} catch (error: unknown) {
			this.#due.unshift(...due);
			throw error;
		}
		for (const one of due) this.#read?.records.set(one.id, one);
	}

	/**
	 * The closed one `ref` names, as the archive keeps it, or undefined.
	 */
	closed<K extends Closed["kind"]>({
		id,
	}: Extract<KeptRef, { kind: K }>): Extract<Closed, { kind: K }> | undefined {
		const one =
			this.#due.findLast((due) => due.id === id) ?? this.#records().get(id);
		// An id is one thing's alone, so what it names is of its kind.
		return one as Extract<Closed, { kind: K }> | undefined;
	}

	/** By its number. */
	closedCalled(label: KeptLabel): Closed | undefined {
		const called = closedRef(label);
		return [...this.#records().values(), ...this.#due].findLast(
			(one) => closedRef(one) === called,
		);
	}

	/**
	 * The task closed last that tracked the Issue `item`, or undefined. A lookup, as `closed` is.
	 */
	lastClosedOn(item: GitHubItemId): Closed | undefined {
		return [...this.#records().values(), ...this.#due]
			.filter((one) => {
				const issue = one.kind === "task" ? one.was?.issue : undefined;
				return issue !== undefined && itemId(issue) === item;
			})
			.reduce<Closed | undefined>(
				(last, one) => (last === undefined || one.at >= last.at ? one : last),
				undefined,
			);
	}

	/** Every Agent of a closed task, as it left. A lookup, as `closed` is. */
	*agents(): Generator<TaskAgent> {
		for (const one of [...this.#due, ...this.#records().values()])
			if (one.kind === "task") yield* one.was?.agents ?? [];
	}

	#records(): ArchiveRead["records"] {
		this.#read ??= readArchive(this.kept.read());
		return this.#read.records;
	}

	/** The archive's lines that do not read, said where a lookup finds nothing. */
	unreadWords(): string {
		const unread = this.#read?.unread ?? 0;
		return unread === 0
			? ""
			: ` (アーカイブの ${String(unread)} 行が読めません)`;
	}
}

/**
 * What leaves the tasks file by a write (`TaskStore`'s commit) but for its
 * tasks (`TaskArchive.closing`): each escalation and trouble `before` holds
 * and `after` does not, as it stood last — in `file`, the write as made — with
 * how it closed.
 */
function leaving(
	before: TasksFile,
	file: TasksFile,
	after: TasksFile,
	now: number,
): Closed[] {
	const gone = <T extends { readonly id: Closed["id"] }>(
		was: readonly T[],
		made: readonly T[],
		kept: readonly T[],
	): T[] => {
		const held = new Set(kept.map((one) => one.id));
		return was
			.filter((one) => !held.has(one.id))
			.map((one) => made.find((each) => each.id === one.id) ?? one);
	};
	const numberOf = (id: TaskId | undefined): TaskNumber | undefined =>
		before.tasks.find((one) => one.id === id)?.number ??
		file.tasks.find((one) => one.id === id)?.number;
	return [
		...gone(before.escalations, file.escalations, after.escalations).map(
			(one) => closedEscalation(one, numberOf(one.taskId)!, now),
		),
		...gone(before.troubles, file.troubles, after.troubles).map((one) =>
			closedTrouble(one, numberOf(one.taskId), now),
		),
	];
}
