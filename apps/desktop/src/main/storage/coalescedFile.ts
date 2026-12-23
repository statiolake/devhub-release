/**
 * A file of DevHub's own that is written without holding main's thread: every
 * key the person presses passes through that thread, so a write that waits
 * for the disk there is a key that lands late.
 *
 * Memory is the fact and the file follows it. `changed` says the file no
 * longer holds what memory does; it is then written whole
 * (`jsonFile.ts` has how: beside itself, renamed over, private), one write at
 * a time, each of what memory holds when the write starts — so a burst of
 * changes is one write or two, never one each, and an older text is never put
 * over a newer (`SaveCoalescer`).
 *
 * What it costs: a DevHub killed outright (SIGKILL, a crash of the process
 * itself, power) loses the changes of the last moment — `delayMs`, and the
 * time a write takes. An ordinary quit and an exit for an error nothing caught
 * lose nothing: both write what is still waiting before the process ends
 * (`flushUnwrittenFiles`). A file that cannot afford that moment is written
 * with `writeFileAtomic`; `docs/state-files.md` says which is which.
 *
 * A write that fails is never silent: `written` rejects for whoever waits, and
 * the person is told for as long as the file is not written
 * (`unwrittenFiles.ts`). It is tried again at the next change, every while
 * without one, and at the quit.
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

	/** Memory has changed: the file is to follow. */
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
	 * `changed`, for one whose last moment counts and who has no one to fail:
	 * the file has it when this returns, or that it does not is told and tried
	 * again as for every file here. It holds the thread for the disk.
	 */
	changedAtOnce(): void {
		this.#changes += 1;
		isBehind(this);
		try {
			this.flush();
		} catch {
			// Told as every file's is (`couldNotWrite`).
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

	/**
	 * Every change told so far is on disk when this returns; throws when they
	 * could not be written. For the end of the process: it holds the thread.
	 */
	flush(): void {
		this.#disarm();
		if (this.#onDisk === this.#changes) return;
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
		// Its failure is told as every file's is (`couldNotWrite`).
		this.written().catch(() => undefined);
	}

	#disarm(): void {
		clearTimeout(this.#timer);
		this.#timer = undefined;
	}

	async #write(): Promise<void> {
		if (this.#onDisk === this.#changes) return;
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
		isWritten(this, this.#onDisk === this.#changes);
	}
}
