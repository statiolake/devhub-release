/**
 * One of the person's own files DevHub runs on beside `settings.toml`
 * (`editor-settings.toml`, `commands.ts`), held as that one is
 * (`docs/secrets.md`, "What the settings permit", has what is asked and what is
 * not): what reads the file reads `text`, never the disk.
 *
 * The first text that can be diffed, in a run that started on one that could
 * not, is taken as the file is at start: read, not asked.
 *
 * A write of DevHub's own over a file with bytes that are no UTF-8 is refused
 * too: the text in use does not have them.
 */

import { sha256Hex } from "../../model/sha256.js";
import { isMissing } from "../../model/isMissing.js";
import { isUtf8 } from "node:buffer";
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import {
	WaitingChange,
	changedOutsideWords,
	type PendingChange,
} from "../../model/pendingChange.js";
import { writePersonFile } from "../../model/personFile.js";
import { Refusal } from "../../model/refusal.js";
import { notUtf8 } from "../runtime/wholeText.js";

export interface HeldFileOptions {
	readonly file: string;
	/**
	 * The diff from `before` to `after`, in lines as they are shown; a text
	 * not there is `undefined`. `undefined`: `after` cannot be diffed.
	 */
	readonly diff: (
		before: string | undefined,
		after: string | undefined,
	) => readonly string[] | undefined;
	/** The text in use changed other than by `write`: what reads it reads again. */
	readonly applied: () => unknown;
	readonly pending: (change: PendingChange | undefined) => void;
}

function revisionOf(text: string | undefined): string {
	return text === undefined ? "absent" : sha256Hex(text);
}

export class HeldFile {
	readonly #options: HeldFileOptions;
	/** `undefined`: no file. */
	#text: string | undefined;
	/** The last text in use that could be diffed: what a diff is made from. */
	#base: string | undefined;
	#based: boolean;
	/** With the file's text as it was then. */
	readonly #waiting: WaitingChange<string | undefined>;
	#failure: { readonly error: unknown } | undefined;

	constructor(options: HeldFileOptions) {
		this.#options = options;
		this.#waiting = new WaitingChange(options.pending);
		try {
			this.#text = readFileSync(options.file, "utf8");
		} catch (error) {
			if (!isMissing(error)) this.#failure = { error };
			this.#text = undefined;
		}
		this.#based =
			this.#failure === undefined &&
			options.diff(this.#text, this.#text) !== undefined;
		this.#base = this.#based ? this.#text : undefined;
	}

	get file(): string {
		return this.#options.file;
	}

	/**
	 * The text DevHub runs on; `undefined`: no file. Throws why the file
	 * cannot be read, while it cannot: its reader says it.
	 */
	text(): string | undefined {
		if (this.#failure !== undefined) throw this.#failure.error;
		return this.#text;
	}

	get pending(): PendingChange | undefined {
		return this.#waiting.change;
	}

	async #disk(): Promise<Buffer | undefined> {
		try {
			return await readFile(this.#options.file);
		} catch (error) {
			if (isMissing(error)) return undefined;
			throw error;
		}
	}

	async check(): Promise<void> {
		const failed = this.#failure !== undefined;
		let now: string | undefined;
		try {
			now = (await this.#disk())?.toString("utf8");
		} catch (error) {
			// Its reader says it (`text` throws); nothing of it waits.
			this.#waiting.withdraw();
			this.#failure = { error };
			await this.#options.applied();
			return;
		}
		this.#failure = undefined;
		if (now === this.#text) {
			this.#waiting.withdraw();
			if (failed) await this.#options.applied();
			return;
		}
		const lines = this.#options.diff(this.#base, now);
		if (lines === undefined || lines.length === 0 || !this.#based) {
			this.#waiting.withdraw();
			this.#use(now, lines !== undefined);
			await this.#options.applied();
			return;
		}
		this.#waiting.ask(
			{ file: this.#options.file, revision: revisionOf(now), lines },
			now,
		);
		if (failed) await this.#options.applied();
	}

	/**
	 * `false`: the file is not the bytes of `revision` now, and nothing was
	 * applied (it is asked about again, with its own diff, or nothing waits).
	 */
	async accept(revision: string): Promise<boolean> {
		await this.check();
		if (!this.#waiting.accept(revision, (text) => this.#use(text, true)))
			return false;
		await this.#options.applied();
		return true;
	}

	/** DevHub's own write of the file, the person's act in DevHub. */
	async write(text: string): Promise<void> {
		const disk = await this.#disk();
		if (disk?.toString("utf8") !== this.#text) {
			await this.check();
			throw new Refusal(changedOutsideWords(this.#options.file));
		}
		if (disk !== undefined && !isUtf8(disk)) throw notUtf8(this.#options.file);
		await writePersonFile(this.#options.file, text);
		this.#use(text, this.#options.diff(text, text) !== undefined);
	}

	#use(text: string | undefined, diffed: boolean): void {
		this.#text = text;
		if (!diffed) return;
		this.#base = text;
		this.#based = true;
	}
}
