/**
 * One of the person's own files DevHub runs on beside `settings.toml`
 * (`editor-settings.toml`, `commands.ts`), held as `settings.toml` is
 * (`runningSettings.ts`, `docs/decisions/settings-reload.md`): what reads
 * the file reads `text`, the text DevHub runs on, never the disk. A change
 * to the file made outside DevHub is not that text until the person says to
 * reload it; it waits (`pending`), with the diff from the text in use to
 * the file as it is now.
 *
 * - At start the file is read as it is: nothing is asked.
 * - A change with nothing to show (the same settings, a comment) is taken
 *   as it is. So is a text that cannot be diffed (not TOML): what reads it
 *   says so, as it always did, and runs on what it last could use.
 * - The first text that can be diffed in a run that started on one that
 *   could not is taken as the file is at start: read, not asked.
 * - A write of DevHub's own (`write`) is the text in use at once. It is
 *   refused while the file is not the text in use: it would carry along a
 *   change the person has not been shown. So is one over a file with bytes
 *   that are no UTF-8, which the text in use does not have.
 * - An answer (`accept`) is for the bytes whose diff was shown: a file
 *   changed since is asked about again and nothing is applied.
 * - A file that cannot be read (other than not being there) is its
 *   reader's to say, as before: `text` throws the failure while it holds,
 *   and nothing of such a file waits.
 */

import { isMissing } from "../../model/atomicFile.js";
import { isUtf8 } from "node:buffer";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { RELOAD_LABEL, type PendingChange } from "../../model/pendingChange.js";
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
	/** A change waits for the person (once per revision), or none does any more. */
	readonly pending: (change: PendingChange | undefined) => void;
}

function revisionOf(text: string | undefined): string {
	return text === undefined
		? "absent"
		: createHash("sha256").update(text).digest("hex");
}

export class HeldFile {
	readonly #options: HeldFileOptions;
	/** The text DevHub runs on; `undefined`: no file. */
	#text: string | undefined;
	/** The last text in use that could be diffed: what a diff is made from. */
	#base: string | undefined;
	/** Whether any text in use could be diffed yet. */
	#based: boolean;
	#pending:
		| { readonly text: string | undefined; readonly change: PendingChange }
		| undefined;
	/** Why the file cannot be read now, while it cannot. */
	#failure: { readonly error: unknown } | undefined;

	/** The file as it is now, read: what this run starts on. */
	constructor(options: HeldFileOptions) {
		this.#options = options;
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

	/** The change that waits for the person's answer, if one does. */
	get pending(): PendingChange | undefined {
		return this.#pending?.change;
	}

	async #disk(): Promise<Buffer | undefined> {
		try {
			return await readFile(this.#options.file);
		} catch (error) {
			if (isMissing(error)) return undefined;
			throw error;
		}
	}

	/** The file changed (its watch fired): read it, and take it or ask. */
	async check(): Promise<void> {
		const failed = this.#failure !== undefined;
		let now: string | undefined;
		try {
			now = (await this.#disk())?.toString("utf8");
		} catch (error) {
			// Its reader says it (`text` throws); nothing of it waits.
			this.#withdraw();
			this.#failure = { error };
			await this.#options.applied();
			return;
		}
		this.#failure = undefined;
		if (now === this.#text) {
			this.#withdraw();
			if (failed) await this.#options.applied();
			return;
		}
		const lines = this.#options.diff(this.#base, now);
		if (lines === undefined || lines.length === 0 || !this.#based) {
			this.#withdraw();
			this.#use(now, lines !== undefined);
			await this.#options.applied();
			return;
		}
		const revision = revisionOf(now);
		if (this.#pending?.change.revision !== revision) {
			const change: PendingChange = {
				file: this.#options.file,
				revision,
				lines,
			};
			this.#pending = { text: now, change };
			this.#options.pending(change);
		}
		// Readable again: its reader reads the text in use again.
		if (failed) await this.#options.applied();
	}

	/**
	 * The person said to reload the file as the diff of `revision` showed it.
	 * `false`: the file is not those bytes now, and nothing was applied (it
	 * is asked about again, with its own diff, or nothing waits).
	 */
	async accept(revision: string): Promise<boolean> {
		await this.check();
		const pending = this.#pending;
		if (pending === undefined || pending.change.revision !== revision)
			return false;
		this.#pending = undefined;
		this.#options.pending(undefined);
		this.#use(pending.text, true);
		await this.#options.applied();
		return true;
	}

	/**
	 * DevHub's own write of the file, the person's act in DevHub: `text` is
	 * the text in use at once. Refused while the file is not the text in
	 * use, saying what to do.
	 */
	async write(text: string): Promise<void> {
		const disk = await this.#disk();
		if (disk?.toString("utf8") !== this.#text) {
			await this.check();
			throw new Refusal(
				`${this.#options.file} が DevHub の外で変更されているため、書き込みませんでした。通知の「${RELOAD_LABEL}」でその変更を適用するか、ファイルを元に戻してから、もう一度行ってください。`,
			);
		}
		// What is written is made from the text in use, which has none of the
		// bytes that are no text.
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

	#withdraw(): void {
		if (this.#pending === undefined) return;
		this.#pending = undefined;
		this.#options.pending(undefined);
	}
}
