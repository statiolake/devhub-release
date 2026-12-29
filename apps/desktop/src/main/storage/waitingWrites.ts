/**
 * What is added to a file of DevHub's own as it comes, tried at once and kept
 * in memory when it could not be written: every later one waits behind it, so
 * that the file has them all in order, and the person is told meanwhile what
 * is missing from it (`unwrittenFiles.ts`). Who adds never fails by it: what
 * it is about has happened either way.
 */

import { recordedTime } from "../../model/clockTime.js";
import {
	couldNotWrite,
	isBehind,
	isWritten,
	type FileBehind,
} from "./unwrittenFiles.js";

export interface WaitingWritesOptions<T> {
	readonly path: string;
	/** What the file lacks since `since`, for the person. */
	readonly missing: (since: string) => string;
	/** Every one that waits, written; throws when it could not be. */
	readonly write: (waiting: readonly T[]) => void;
}

export class WaitingWrites<T> implements FileBehind {
	readonly #o: WaitingWritesOptions<T>;
	#waiting: T[] = [];
	/** When the first of `#waiting` could not be written. */
	#since = "";

	constructor(options: WaitingWritesOptions<T>) {
		this.#o = options;
	}

	get path(): string {
		return this.#o.path;
	}

	/** Those not on disk, oldest first. */
	get waiting(): readonly T[] {
		return this.#waiting;
	}

	add(some: readonly T[]): void {
		if (some.length === 0) return;
		const behind = this.#waiting.length > 0;
		this.#waiting.push(...some);
		// With one waiting already, the next try is of them all.
		if (behind) return;
		this.#since = recordedTime(Date.now());
		isBehind(this);
		this.again();
	}

	flush(): void {
		if (this.#waiting.length === 0) return;
		try {
			this.#o.write(this.#waiting);
		} catch (error: unknown) {
			couldNotWrite(this, error, this.#o.missing(this.#since));
			throw error;
		}
		this.#waiting = [];
		isWritten(this, true);
	}

	again(): void {
		try {
			this.flush();
		} catch {
			// Told as every file's is (`couldNotWrite`).
		}
	}
}
