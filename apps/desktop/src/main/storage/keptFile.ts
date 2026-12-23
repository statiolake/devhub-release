/**
 * A small record of DevHub's own that memory holds and one file follows: read
 * whole where it is made, and written whole after each change
 * (`coalescedFile.ts` has when). What each is, how it is read and what its
 * text is are its owner's.
 */

import { CoalescedFile } from "./coalescedFile.js";
import type { FileSaid } from "./fileSaid.js";
import { goneOnWithout, type JsonRead, readJsonFile } from "./jsonFile.js";

/** What the owner of a record goes by: the record, and that it changed. */
export interface KeptValue<T> {
	value: T;
	/** Written before this returns; what could not be is told and tried again (`unwrittenFiles.ts`). */
	changedAtOnce(): void;
}

export interface KeptAs<T> {
	/** Before anything is kept, and in place of a file that does not read. */
	readonly empty: T;
	readonly decode: (value: unknown) => T;
	/** What the file is, for `value`. */
	readonly text: (value: T) => string;
	/** What goes on without a file that does not read, for the person. */
	readonly lost: string;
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
		this.refused = refused;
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
