/**
 * A small record of DevHub's own that memory holds and one file follows: read
 * whole where it is made, and written whole after each change
 * (`coalescedFile.ts` has when). What each is, how it is read and what its
 * text is are its owner's.
 */

import { CoalescedFile } from "./coalescedFile.js";
import type { FileSaid } from "./fileSaid.js";
import {
	goneOnWithout,
	type JsonRead,
	type LeaveOut,
	readJsonFile,
} from "./jsonFile.js";

/** What the owner of a record goes by: the record, and that it changed. */
export interface KeptValue<T> {
	value: T;
	/** Written before this returns; what could not be is told and tried again (`unwrittenFiles.ts`). */
	changedAtOnce(): void;
}

export interface KeptAs<T> {
	/** Before anything is kept, and in place of a file that does not read. */
	readonly empty: T;
	/** As `readJsonFile`'s: a record that does not read is left out, the rest gone on with. */
	readonly decode: (value: unknown, leaveOut: LeaveOut) => T;
	/** What the file is, for `value`. */
	readonly text: (value: T) => string;
	/** What goes on without a file that does not read, for the person. */
	readonly lost: string;
	/** What that means where only some of its records do not (`LeaveOut`): a whole sentence. */
	readonly lostSome?: string;
	/** As `CoalescedFile`'s. */
	readonly delayMs?: number;
	/**
	 * A file that is there and cannot be opened is gone on without too, and
	 * left as it is, for a record that is no reason for DevHub not to start.
	 */
	readonly evenUnopened?: true;
}

export class KeptFile<T> extends CoalescedFile implements KeptValue<T> {
	/** The record. Whoever changes it, in place or for another, says so (`changed`). */
	value: T;
	/** Why the file could not be read, for the person to be told. */
	readonly refused: FileSaid | undefined;

	constructor(path: string, as: KeptAs<T>) {
		super(path, () => as.text(this.value), as.delayMs);
		const { value, refused } = read(path, as);
		this.value = value ?? as.empty;
		if (value === undefined || refused === undefined) {
			this.refused = refused;
			return;
		}
		this.refused = {
			...refused,
			detail: `${refused.detail}${as.lostSome ?? ""}`,
		};
		// Written now: the next start has nothing of it to say again.
		this.changedAtOnce();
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
