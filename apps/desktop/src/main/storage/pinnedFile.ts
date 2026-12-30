/**
 * A lock file: what was downloaded and trusted, one entry a name, so a version
 * whose bytes changed since is refused by its owner (`extensions/lock.ts`,
 * `languageServers/lock.ts`). What an entry holds and what a moved digest means
 * to the person are the owner's: an approval of an extension, or the artifacts
 * of a language server.
 *
 * It is read once, and held: what is written into it while DevHub runs is no
 * pin of DevHub's.
 */

import { writeFileAtomic } from "../../model/atomicFile.js";
import { readJsonFile, type UnreadFile } from "./jsonFile.js";

export interface PinnedForm<Entry> {
	readonly nameOf: (entry: Entry) => string;
	/** Throws `JsonShapeRefused`. */
	readonly decode: (value: unknown) => readonly Entry[];
	readonly text: (entries: readonly Entry[]) => string;
	readonly refuse: (unread: UnreadFile) => Error;
}

export class PinnedFile<Entry> {
	#read: readonly Entry[] | undefined;

	constructor(
		readonly path: string,
		private readonly form: PinnedForm<Entry>,
	) {}

	entries(): readonly Entry[] {
		this.#read ??=
			readJsonFile(this.path, this.form.decode, { refuse: this.form.refuse })
				.value ?? [];
		return this.#read;
	}

	get(name: string): Entry | undefined {
		return this.entries().find((entry) => this.form.nameOf(entry) === name);
	}

	put(entry: Entry): void {
		this.#keep([...this.#without(this.form.nameOf(entry)), entry]);
	}

	/** Let go of `name`'s entry; false when there is none. */
	forget(name: string): boolean {
		if (this.get(name) === undefined) return false;
		this.#keep(this.#without(name));
		return true;
	}

	#without(name: string): readonly Entry[] {
		return this.entries().filter((entry) => this.form.nameOf(entry) !== name);
	}

	#keep(entries: readonly Entry[]): void {
		// Held once it is on disk: one that could not be written is no pin.
		writeFileAtomic(this.path, this.form.text(entries));
		this.#read = entries;
	}
}
