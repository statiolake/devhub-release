/**
 * The files DevHub keeps for itself, each read whole and replaced whole: the
 * one way they are read, set aside and written. Which file is written when,
 * and why, is `docs/state-files.md`.
 *
 * A file that is there and does not read — not JSON, or not the shape its
 * reader takes — is never quietly replaced by a default: the next save would
 * write over the only copy of what was in it. It is moved aside to
 * `<path>.corrupt` (`setAside`), and the reader is told so in words it
 * hands on (`refused`, `fileSaid.ts`). A file an empty one must never stand in for (a lock's
 * pins, what the stored secrets are for) is not moved: it stays, and reading
 * it throws (`WhenUnread`). A file that is not there is the ordinary first
 * run. One that is there and cannot be opened is thrown (`FileUnopened`): what
 * is in it is not known, so it is not this file's to go on without.
 *
 * A file of a newer DevHub is not damaged (`refuseNewer`): it stays where it
 * is, under its own name, and nothing is written over it while this DevHub
 * runs (`leaveAsItIs`), so that the newer one finds it as it was. DevHub goes
 * on without it, as it does without one that could not be opened where that
 * is no reason to stop (`goneOnWithout`), and the person is told.
 *
 * A write replaces the file whole (`model/atomicFile.ts`). Every file is the
 * person's alone: mode 0600, in a folder that is 0700 where DevHub makes it. A
 * file an older DevHub wrote more open is replaced by a private one at its next
 * write.
 *
 * `writeFileAtomic` is on disk when it returns, for a file something relies
 * on the order or the certainty of. One that may lose its last moment when
 * DevHub is killed does not hold main's thread for the disk
 * (`coalescedFile.ts`).
 */

import { detailOf, NEWER_WROTE, StateError } from "../../model/stateReading.js";
import { readFile } from "node:fs/promises";
import {
	appendFileSync,
	chmodSync,
	closeSync,
	fchmodSync,
	fstatSync,
	ftruncateSync,
	linkSync,
	mkdirSync,
	openSync,
	readFileSync,
	statSync,
	unlinkSync,
} from "node:fs";
import { dirname } from "node:path";
import {
	isLeftAsItIs,
	leaveAsItIs,
	PRIVATE_FILE,
	PRIVATE_FOLDER,
	sweepStaged,
} from "../../model/atomicFile.js";
import { isMissing, isTaken } from "../../model/isMissing.js";
import { Refusal } from "../../model/refusal.js";
import { failureText, plainReason } from "../../model/failure.js";
import {
	type FileSaid,
	FileUnopened,
	NEWER_ADVICE,
	newerFile,
	recordsUnread,
	unopenedFile,
	unreadFile,
} from "./fileSaid.js";

export interface JsonRead<T> {
	/** What the file holds; undefined when it is not there or does not read. */
	readonly value: T | undefined;
	/**
	 * Why it does not read, and where it is now: for the person to be told.
	 * With a `value`: which of its records are not in that (`LeaveOut`), and
	 * where the file is kept as it was. Whoever reads writes the value back, so
	 * that the next start has nothing of it to say again.
	 */
	readonly refused: FileSaid | undefined;
}

/**
 * One record of a file does not read, and costs only itself: the rest is gone
 * on with. `record`: as the person would know it; `why`: in the program's words.
 */
export type LeaveOut = (record: string, why: string) => void;

/** A record left out of what was read (`LeaveOut`): what a person calls it, and why it does not read. */
export interface RecordLeftOut {
	readonly record: string;
	readonly why: string;
}

/**
 * What `read` makes of each of `entries`; one it refuses (`JsonShapeRefused`, or
 * a declared shape's `StateError`) is left out, called `named`.
 */
export function eachRead<E, T>(
	entries: Iterable<E>,
	leaveOut: LeaveOut,
	named: (entry: E) => string,
	read: (entry: E) => T,
): T[] {
	const all: T[] = [];
	for (const entry of entries)
		try {
			all.push(read(entry));
		} catch (error: unknown) {
			if (!(error instanceof JsonShapeRefused || error instanceof StateError))
				throw error;
			leaveOut(named(entry), detailOf(error));
		}
	return all;
}

/** Thrown by a decoder for a document that is JSON but not its shape. */
export class JsonShapeRefused extends Refusal {
	constructor(message: string) {
		super(message);
		this.name = "JsonShapeRefused";
	}
}

/** Thrown for a document of a later version than its reader knows (`refuseNewer`). */
export class JsonNewer extends Refusal {
	constructor(version: number, known: number) {
		super(
			`it is of version ${String(version)}, a newer DevHub's: this one reads up to ${String(known)}`,
			`${NEWER_WROTE}ものです`,
		);
		this.name = "JsonNewer";
	}
}

/** Whether `version` is a newer DevHub's, to a reader that knows those up to `known`. */
export function isNewer(version: unknown, known: number): boolean {
	return typeof version === "number" && version > known;
}

/** Throw `JsonNewer` for a document whose `version` is above `known`: before anything else of it is looked at. */
export function refuseNewer(value: unknown, known: number): void {
	const version = (value as { version?: unknown } | null | undefined)?.version;
	if (isNewer(version, known)) throw new JsonNewer(Number(version), known);
}

/** Why the file at `path` does not read, for the sentence the person is told of it; what was wrong in it is on the log. */
export function whyUnread(path: string, error: unknown): string {
	console.warn(`[devhub] ${path} does not read: ${failureText(error)}`);
	return unreadWords(error);
}

function unreadWords(error: unknown): string {
	if (error instanceof SyntaxError) return "JSON として読めません";
	return error instanceof JsonNewer
		? error.shown
		: "中身が DevHub の書いた形ではありません";
}

/**
 * What becomes of a file that is there and does not read:
 *
 * - a sentence: it is set aside, and the sentence says what the reader goes
 *   on without ("the API periods start empty"). A newer DevHub's stays;
 * - `refuse`: it stays where it is and reading it throws the reader's own
 *   refusal, made from why it does not read: which file, and what does not
 *   work until then. So does one that is there and cannot be opened.
 */
export type WhenUnread =
	| string
	| { readonly refuse: (unread: UnreadFile) => Error };

/** Why a file does not read, and what to do about it: `why` and `todo` in the program's words, the others in the person's. */
export interface UnreadFile {
	/** It is a newer DevHub's, and nothing is wrong with it. */
	readonly newer: boolean;
	readonly why: string;
	readonly shown: string;
	readonly todo: string;
	/** A whole sentence. */
	readonly shownTodo: string;
}

const REPAIR = {
	newer: false,
	todo: "repair or remove it",
	shownTodo: "直すか取り除いてください。",
};
const UPDATE = {
	newer: true,
	todo: "start that newer DevHub, or move the file elsewhere to begin with none",
	shownTodo: NEWER_ADVICE,
};

/** `path`, decoded; what `unread` says when it does not read. */
export function readJsonFile<T>(
	path: string,
	decode: (value: unknown, leaveOut: LeaveOut) => T,
	unread: WhenUnread,
): JsonRead<T> {
	sweepStaged(path);
	let text: string;
	try {
		text = readFileSync(path, "utf8");
	} catch (error: unknown) {
		return unopened(path, error, unread);
	}
	return decoded(path, text, decode, unread);
}

/** `readJsonFile`, for a reader that is asynchronous. */
export async function readJsonFileAsync<T>(
	path: string,
	decode: (value: unknown, leaveOut: LeaveOut) => T,
	unread: WhenUnread,
): Promise<JsonRead<T>> {
	sweepStaged(path);
	let text: string;
	try {
		text = await readFile(path, "utf8");
	} catch (error: unknown) {
		return unopened(path, error, unread);
	}
	return decoded(path, text, decode, unread);
}

/** What reading a file that could not be opened comes to: nothing, for one that is not there. */
function unopened(
	path: string,
	error: unknown,
	unread: WhenUnread,
): JsonRead<never> {
	if (isMissing(error)) return { value: undefined, refused: undefined };
	if (typeof unread === "string") throw new FileUnopened(path, error);
	const why = failureText(error);
	throw unread.refuse({ why, shown: plainReason(why), ...REPAIR });
}

/** DevHub goes on without the file at `path`, which it could not open: it stays as it is. `lost`: what starts empty. */
export function goneOnWithout(
	path: string,
	error: unknown,
	lost: string,
): FileSaid {
	console.warn(`[devhub] ${path} was not read: ${failureText(error)}`);
	leaveAsItIs(path);
	return unopenedFile(path, error, lost);
}

/** DevHub goes on without these records of the file at `path`, which is kept as it was beside it. */
export function goneOnWithoutSome(
	path: string,
	left: readonly RecordLeftOut[],
): FileSaid {
	return saidWithoutSome(path, left, keepAside(path));
}

/** The same, of a file whose copy as it was is at `copy`. */
export function saidWithoutSome(
	path: string,
	left: readonly RecordLeftOut[],
	copy: string,
): FileSaid {
	const whys = left.map(({ record, why }) => `${record}: ${why}`);
	console.warn(`[devhub] ${path} was read without ${whys.join("; ")}`);
	return recordsUnread(
		path,
		left.map(({ record }) => record),
		copy,
		whys,
	);
}

/** What the name of a file set aside because it did not read ends with, after a dot. */
export const CORRUPT = "corrupt";

/** The name of the copy of `path` set aside after `earlier` others. */
export function asideName(path: string, as = CORRUPT, earlier = 0): string {
	return `${path}.${as}${earlier === 0 ? "" : `.${String(earlier)}`}`;
}

/** An empty private file at the first name `keepAside` has free, for a copy that cannot be a link. */
export function freeAside(path: string): string {
	for (let suffix = 0; ; suffix += 1) {
		const aside = asideName(path, CORRUPT, suffix);
		try {
			closeSync(openSync(aside, "wx", PRIVATE_FILE));
			return aside;
		} catch (error: unknown) {
			if (!isTaken(error)) throw error;
		}
	}
}

/** DevHub goes on without the file at `path`, for `error`: a newer DevHub's stays as it is, any other is set aside. */
export function goneOnUnread(
	path: string,
	error: unknown,
	lost: string,
): FileSaid {
	const why = whyUnread(path, error);
	if (!(error instanceof JsonNewer))
		return unreadFile(path, why, setAside(path), lost);
	leaveAsItIs(path);
	return newerFile(path, error.message, lost);
}

function decoded<T>(
	path: string,
	text: string,
	decode: (value: unknown, leaveOut: LeaveOut) => T,
	unread: WhenUnread,
): JsonRead<T> {
	try {
		const left: RecordLeftOut[] = [];
		const value = decode(JSON.parse(text), (record, why) => {
			left.push({ record, why });
		});
		return {
			value,
			refused: left.length === 0 ? undefined : goneOnWithoutSome(path, left),
		};
	} catch (error: unknown) {
		const newer = error instanceof JsonNewer;
		if (
			!(
				newer ||
				error instanceof SyntaxError ||
				error instanceof JsonShapeRefused
			)
		)
			throw error;
		if (typeof unread !== "string")
			throw unread.refuse({
				why: error.message,
				shown: unreadWords(error),
				...(newer ? UPDATE : REPAIR),
			});
		return { value: undefined, refused: goneOnUnread(path, error, unread) };
	}
}

/** Move a file DevHub would not read, or reads no more, out of the way (`keepAside`), and say where. */
export function setAside(path: string, as?: string): string {
	const aside = keepAside(path, as);
	unlinkSync(path);
	return aside;
}

/**
 * Keep the file at `path` as it is now as the first of `<path>.corrupt` (`as`
 * for another end of its name), `<path>.corrupt.1`, … that is free, and say
 * where. Linked there, never
 * renamed: a rename replaces what is at the name, which is a file an earlier
 * start set aside, the only copy of what was in it then. The next write puts a
 * new file at `path`. It is made private, as the file written in its place is.
 */
export function keepAside(path: string, as = CORRUPT): string {
	for (let suffix = 0; suffix < 1000; suffix += 1) {
		const aside = asideName(path, as, suffix);
		try {
			linkSync(path, aside);
		} catch (error: unknown) {
			if (!isTaken(error)) throw error;
			// Kept there already, and nothing written at `path` since.
			if (statSync(aside).ino === statSync(path).ino) return aside;
			continue;
		}
		chmodSync(aside, PRIVATE_FILE);
		return aside;
	}
	throw new Error(
		`${path} could not be set aside: ${path}.${as} to .${as}.999 are all taken`,
	);
}

/** The form of a record file: `{ version, <name>: body }`. */
export interface RecordForm {
	/** The body of what a file holds; refused when it is not this form, or another version of it: a newer one as such (`refuseNewer`). */
	readonly body: (value: unknown) => unknown;
	/** The whole file with `body` in it. */
	readonly text: (body: unknown) => string;
}

/**
 * The form of a file that is one record under a name. The version is that
 * file's own: it goes up when what is under the name changes its shape. A
 * file with more than one thing in it, or one that reads its earlier versions
 * too, says its own shape.
 */
export function recordForm(version: number, name: string): RecordForm {
	return {
		body: (value) => {
			refuseNewer(value, version);
			const file = value as Record<string, unknown> | null;
			const body = file?.[name];
			if (
				file?.["version"] !== version ||
				typeof body !== "object" ||
				body === null
			)
				throw new JsonShapeRefused(
					`{ version: ${String(version)}, ${name}: … } ではありません`,
				);
			return body;
		},
		text: (body) =>
			`${JSON.stringify({ version, [name]: body }, null, "\t")}\n`,
	};
}

/**
 * Add `text` at the end of `path`, for a log kept a line at a time: made
 * private when it is not there, and when an older DevHub made it more open.
 * Thrown when it could not be, with none of `text` in the file: a full disk
 * can take the first half of it.
 */
export function appendPrivate(path: string, text: string): void {
	if (isLeftAsItIs(path)) return;
	mkdirSync(dirname(path), { recursive: true, mode: PRIVATE_FOLDER });
	const file = openSync(path, "a", PRIVATE_FILE);
	try {
		fchmodSync(file, PRIVATE_FILE);
		const { size } = fstatSync(file);
		try {
			appendFileSync(file, text);
		} catch (error: unknown) {
			ftruncateSync(file, size);
			throw error;
		}
	} finally {
		closeSync(file);
	}
}
