/**
 * A file of DevHub's own that is written without holding main's thread: every
 * key the person presses passes through that thread, so a write that waits for
 * the disk there is a key that lands late (`docs/state-files.md`, "Writing").
 */

import { rmSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { SaveCoalescer } from "./saveCoalescer.js";
import {
	PRIVATE_FILE,
	replaceFile,
	writeFileAtomic,
} from "../../model/atomicFile.js";
import {
	couldNotWrite,
	isBehind,
	isWritten,
	type FileBehind,
} from "./unwrittenFiles.js";

export class CoalescedFile implements FileBehind {
	readonly path: string;
	readonly #text: () => string;
	readonly #delayMs: number;
	readonly #saves = new SaveCoalescer(() => this.#write());
	/** The changes told so far, and how many of them the file on disk has. */
	#changes = 0;
	#onDisk = 0;
	#timer: ReturnType<typeof setTimeout> | undefined;
	/** Where the write under way is staged. */
	#staged: string | undefined;

	/**
	 * `text`: the whole file as memory has it now, asked for as each write
	 * starts. `delayMs`: how long a change waits for others to join it, from
	 * the first not yet written; 0 writes at once.
	 */
	constructor(path: string, text: () => string, delayMs = 0) {
		this.path = path;
		this.#text = text;
		this.#delayMs = delayMs;
	}

	changed(): void {
		this.#changes += 1;
		isBehind(this);
		if (this.#delayMs === 0) {
			this.again();
			return;
		}
		this.#timer ??= setTimeout(() => {
			this.again();
		}, this.#delayMs);
	}

	/**
	 * `changed`, for one whose last moment counts and who has no one to fail: the
	 * file has it when this returns, or that it does not is told and tried again
	 * (`unwrittenFiles.ts`). It holds the thread for the disk.
	 */
	changedAtOnce(): void {
		this.#changes += 1;
		isBehind(this);
		try {
			this.flush();
		} catch {
			// Told (`couldNotWrite`).
		}
	}

	/**
	 * Settles once every change told so far is on disk, without waiting for
	 * `delayMs`; rejects when they could not be written.
	 */
	written(): Promise<void> {
		this.#disarm();
		return this.#saves.request();
	}

	/** For the end of the process: it holds the thread. */
	flush(): void {
		this.#disarm();
		if (this.#hasAll) return;
		// A write under way is of an older text. Without its staged file it
		// cannot be renamed over this one; one that has not staged it yet sees
		// that it was overtaken (`#write`).
		try {
			if (this.#staged !== undefined) rmSync(this.#staged, { force: true });
			writeFileAtomic(this.path, this.#text());
		} catch (error: unknown) {
			couldNotWrite(this, error);
			throw error;
		}
		this.#wrote(this.#changes);
	}

	again(): void {
		this.written().catch(() => undefined);
	}

	get #hasAll(): boolean {
		return this.#onDisk === this.#changes;
	}

	#disarm(): void {
		clearTimeout(this.#timer);
		this.#timer = undefined;
	}

	async #write(): Promise<void> {
		if (this.#hasAll) return;
		const changes = this.#changes;
		/** `flush` has put a text at least as new on disk meanwhile. */
		const overtaken = () => this.#onDisk >= changes;
		try {
			const text = this.#text();
			await replaceFile(
				this.path,
				(staged) => {
					this.#staged = staged;
					return writeFile(staged, text, { mode: PRIVATE_FILE, flag: "wx" });
				},
				() => !overtaken(),
			);
			if (overtaken()) return;
		} catch (error: unknown) {
			if (overtaken()) return;
			couldNotWrite(this, error);
			throw error;
		} finally {
			this.#staged = undefined;
		}
		this.#wrote(changes);
	}

	#wrote(changes: number): void {
		this.#onDisk = Math.max(this.#onDisk, changes);
		isWritten(this, this.#hasAll);
	}
}
