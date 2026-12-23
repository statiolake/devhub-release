/**
 * A log of DevHub's own, kept a line at a time (`appendPrivate`): a line is on
 * disk when `append` returns.
 *
 * One that could not be written does not fail who wrote it: what the log is
 * about has happened either way. It waits in memory, every later line behind
 * it, so that the file has them all in order once it can be written; until
 * then the person is told which are missing from it (`unwrittenFiles.ts`).
 */

import { appendPrivate } from "./jsonFile.js";
import {
	couldNotWrite,
	isBehind,
	isWritten,
	type FileBehind,
} from "./unwrittenFiles.js";

export class AppendedFile implements FileBehind {
	readonly path: string;
	readonly #what: string;
	#waiting: string[] = [];
	/** When the first of `#waiting` could not be written. */
	#since = "";

	/** `what`: what its lines are a record of, for the person: 「エージェントがしたこと」. */
	constructor(path: string, what: string) {
		this.path = path;
		this.#what = what;
	}

	/** The lines not on disk, oldest first. */
	get waiting(): readonly string[] {
		return this.#waiting;
	}

	/** `line`, without its end, is the last of the log. */
	append(line: string): void {
		this.#waiting.push(line);
		// With one waiting already, the next try is of them all.
		if (this.#waiting.length > 1) return;
		this.#since = new Date().toLocaleString();
		isBehind(this);
		this.again();
	}

	flush(): void {
		if (this.#waiting.length === 0) return;
		try {
			appendPrivate(
				this.path,
				this.#waiting.map((line) => `${line}\n`).join(""),
			);
		} catch (error: unknown) {
			couldNotWrite(this, error, `${this.#since} 以後の、${this.#what}`);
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
