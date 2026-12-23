/**
 * What left the tasks file, kept apart and read only (`model/archive.ts`):
 * appended when the file is written, and read the first time a lookup asks —
 * a reference shown, a command naming it —, never by the loop.
 */

import { type Numbered } from "../../model/archive.js";
import { type TaskId } from "../../model/orchestrationIds.js";
import { gitHubUrlKey } from "../../model/github.js";
import {
	closedTrouble,
	closedEscalation,
	closedTask,
	type Closed,
	closedKey,
} from "../../model/archive.js";
import { archiveLine, readArchive } from "../../model/tasksStorage/archive.js";
import type { TasksFile } from "../../model/tasksFile.js";
import type { TaskAgent } from "../../model/taskAgents.js";

/** Where the archive is read and appended. */
export interface ArchiveText {
	readonly read: () => string;
	readonly append: (text: string) => void;
}

export class TaskArchive {
	/** What left the tasks file and is not in the archive yet, oldest first. */
	readonly #due: Closed[] = [];
	/** The archive as read the first time a lookup asked (never by the loop). */
	#read:
		| { readonly records: Map<string, Closed>; readonly unread: number }
		| undefined;

	constructor(private readonly kept: ArchiveText) {}

	/** What left the tasks file by a write over `before` (`leaving`), to be appended with it. */
	left(before: TasksFile, file: TasksFile, after: TasksFile): void {
		this.#due.push(...leaving(before, file, after, Date.now()));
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
		for (const one of due) this.#read?.records.set(closedKey(one), one);
	}

	/**
	 * The closed one `ref` names, as the archive keeps it, or
	 * undefined: read off the archive the first time a lookup asks — a
	 * reference shown, a command naming it —, never by the loop.
	 */
	closed(ref: Numbered): Closed | undefined {
		const key = closedKey(ref);
		const due = this.#due.findLast((one) => closedKey(one) === key);
		return due ?? this.#records().get(key);
	}

	/**
	 * The task closed last that tracked the Issue of key `item`
	 * (`gitHubUrlKey`), or undefined. A lookup, as `closed` is.
	 */
	lastClosedOn(item: string): Closed | undefined {
		return [...this.#records().values(), ...this.#due]
			.filter((one) => {
				const issue = one.kind === "task" ? one.was?.issue : undefined;
				return issue !== undefined && gitHubUrlKey(issue) === item;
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

	/** The archive's records, read the first time they are asked for. */
	#records(): ReadonlyMap<string, Closed> {
		if (this.#read === undefined) {
			const read = readArchive(this.kept.read());
			this.#read = {
				records: new Map(read.records),
				unread: read.unread,
			};
		}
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
 * What leaves the tasks file by a write (`TaskStore`'s commit): each task, escalation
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
	const decided = (id: TaskId) =>
		before.tasks.find((one) => one.id === id)?.cleanupHold;
	return [
		...gone(before.tasks, file.tasks, after.tasks).map((one) =>
			closedTask(one, now, one.cleanupHold ?? decided(one.id)),
		),
		...gone(before.escalations, file.escalations, after.escalations).map(
			(one) => closedEscalation(one, now),
		),
		...gone(before.troubles, file.troubles, after.troubles).map((one) =>
			closedTrouble(one, now),
		),
	];
}
