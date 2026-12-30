/**
 * A small record of DevHub's own that memory holds and one file follows
 * (`coalescedFile.ts`), read where it is made.
 */

import { CoalescedFile } from "./coalescedFile.js";
import type { FileSaid } from "./fileSaid.js";
import {
	goneOnWithout,
	type JsonRead,
	type LeaveOut,
	readJsonFile,
	readInPart,
} from "./jsonFile.js";

/** What the owner of a record goes by. */
export type KeptValue<T> = Pick<KeptFile<T>, "value" | "changedAtOnce">;

export interface KeptAs<T> {
	/** Before anything is kept, and in place of a file that does not read. */
	readonly empty: T;
	readonly decode: (value: unknown, leaveOut: LeaveOut) => T;
	readonly text: (value: T) => string;
	/** The sentence `WhenUnread` has. */
	readonly lost: string;
	/** What that means where only some of its records do not (`LeaveOut`): a whole sentence. */
	readonly lostSome?: string;
	/** As `CoalescedFile`'s. */
	readonly delayMs?: number;
	/**
	 * One that cannot be opened is gone on without too: the record is no reason
	 * for DevHub not to start.
	 */
	readonly evenUnopened?: true;
}

export class KeptFile<T> extends CoalescedFile {
	/** The record. Whoever changes it, in place or for another, says so (`changed`). */
	value: T;
	readonly refused: FileSaid | undefined;

	constructor(path: string, as: KeptAs<T>) {
		super(path, () => as.text(this.value), as.delayMs);
		const kept = read(path, as);
		this.value = kept.value ?? as.empty;
		const inPart = readInPart(kept);
		this.refused = kept.refused && {
			...kept.refused,
			detail: `${kept.refused.detail}${inPart ? (as.lostSome ?? "") : ""}`,
		};
		if (inPart) this.changedAtOnce();
	}
}

function read<T>(path: string, as: KeptAs<T>): JsonRead<T> {
	try {
		return readJsonFile(path, as.decode, as.lost);
	} catch (error: unknown) {
		if (as.evenUnopened !== true) throw error;
		return { value: undefined, refused: goneOnWithout(path, error, as.lost) };
	}
}
