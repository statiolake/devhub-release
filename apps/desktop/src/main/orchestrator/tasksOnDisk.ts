/**
 * The tasks file on disk: when what the store holds is written — a burst of
 * changes once, `TASKS_WRITE_DELAY_MS` after the first, or at once — and
 * what a write that fails leaves behind (`main/storage/unwrittenFiles.ts`).
 * What the file says is the store's (`taskStore.ts`).
 */

import { tasksJson } from "../../model/tasksStorage/current/file.js";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { appendPrivate, keepAside, setAside } from "../storage/jsonFile.js";
import { writeFileAtomic } from "../../model/atomicFile.js";
import {
	couldNotWrite,
	isBehind,
	isWritten,
	type FileBehind,
} from "../storage/unwrittenFiles.js";
import type { TasksFile } from "../../model/tasksFile.js";
import type { TaskArchive } from "./taskArchive.js";

export interface TaskStoreIo {
	readonly exists: (path: string) => boolean;
	readonly read: (path: string) => string;
	/** The names in the folder at `path`; none when it is not there. */
	readonly names: (path: string) => readonly string[];
	readonly write: (path: string, text: string) => void;
	/** `text` added at the end of the file at `path` (made when absent): the archive's. */
	readonly append: (path: string, text: string) => void;
	/**
	 * The file at `path` is kept as it is now under the first name of
	 * `<path>.<as>` that is free, which is returned: never over a copy kept
	 * before.
	 */
	readonly keepAside: (path: string, as: string) => string;
	/** The same, and it is gone from `path`; for one that does not read, `<path>.corrupt`. */
	readonly setAside: (path: string, as?: string) => string;
	/**
	 * When the file is written after a change: a burst of changes (an
	 * agent's turns flipping, a projection that brings several entries up to
	 * date) is one write, `TASKS_WRITE_DELAY_MS` after the first, not one
	 * whole-file serialisation and write each on main's thread. Absent: at
	 * once (tests that read the file back).
	 */
	readonly later?: (write: () => void) => void;
}

/** A change waits at most this long to be written (`writeNow`: not at all). */
export const TASKS_WRITE_DELAY_MS = 500;

export const DISK: TaskStoreIo = {
	exists: existsSync,
	read: (path) => readFileSync(path, "utf8"),
	names: (path) => (existsSync(path) ? readdirSync(path) : []),
	write: writeFileAtomic,
	append: appendPrivate,
	keepAside,
	setAside,
	later: (write) => {
		setTimeout(write, TASKS_WRITE_DELAY_MS).unref();
	},
};

export class TasksOnDisk {
	/** The file as those that are not on disk are told of (`unwrittenFiles.ts`). */
	readonly #behind: FileBehind;
	/** A change not on disk yet. */
	#unwritten = false;
	/** The write `later` holds is still to come. */
	#armed = false;
	/**
	 * What the copy of the file on disk is named (`keepAside`), whose version
	 * conversion was not written and which has none yet: made before the
	 * store's next write, so the old version is never overwritten without it.
	 */
	#copyAs: string | undefined;
	/** Set by `writeThrough`: every change is written as it is made. */
	#through = false;

	constructor(
		path: string,
		private readonly io: TaskStoreIo,
		/** The file as the store holds it now. */
		private readonly file: () => TasksFile,
		/** Written before the file: what left it is there first. */
		private readonly archive: TaskArchive,
	) {
		this.#behind = {
			path,
			flush: () => {
				this.flush();
			},
			again: () => {
				this.writeNow();
			},
		};
	}

	/** What the store holds has changed: written, or held to be. */
	changed(): void {
		this.#unwritten = true;
		isBehind(this.#behind);
		if (this.io.later === undefined || this.#through) this.flush();
		else if (!this.#armed) {
			this.#armed = true;
			this.io.later(() => {
				this.#armed = false;
				this.writeNow();
			});
		}
	}

	/**
	 * A conversion could not be written: the file on disk is as it was, and
	 * a copy of it named `copyAs` goes before the next write, if one is owed.
	 */
	leftAsItWas(copyAs: string | undefined): void {
		this.#unwritten = false;
		isWritten(this.#behind, true);
		this.#copyAs = copyAs;
	}

	/**
	 * DevHub quitting: the change waiting is written now, and every change
	 * from here on is written as it is made, not `TASKS_WRITE_DELAY_MS` later
	 * — the exit may come before then, and a change answered must be kept.
	 * Changes are still accepted: what may change them while DevHub goes (a
	 * page still served, an Agent's turn ending) is refused or stopped where
	 * it comes in, not dropped here.
	 */
	writeThrough(): void {
		this.#through = true;
		this.flush();
	}

	/**
	 * Write the latest file now if a change is waiting; throws when it could
	 * not be written, and the change waits on (`unwrittenFiles.ts`). The file
	 * is the store as it stands, so a burst written once ends exactly where
	 * writing each change would have.
	 */
	flush(): void {
		if (!this.#unwritten) return;
		try {
			if (this.#copyAs !== undefined) {
				this.io.keepAside(this.#behind.path, this.#copyAs);
				this.#copyAs = undefined;
			}
			// The archive first: what leaves the tasks file is never written
			// out of it before it is in the archive (a failure between the two
			// leaves it in both, never in neither).
			this.archive.write();
			this.io.write(
				this.#behind.path,
				`${JSON.stringify(tasksJson(this.file()), null, 1)}\n`,
			);
		} catch (error: unknown) {
			couldNotWrite(this.#behind, error);
			throw error;
		}
		this.#unwritten = false;
		isWritten(this.#behind, true);
	}

	/**
	 * `flush`, for who has nobody to fail: the change is made and stands, and
	 * that it is not on disk is told and tried again as for every file.
	 */
	writeNow(): void {
		try {
			this.flush();
		} catch {
			// Told as every file's is (`couldNotWrite`).
		}
	}
}
