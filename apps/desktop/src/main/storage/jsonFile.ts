/**
 * The files DevHub keeps for itself, each read whole and replaced whole: the
 * one way they are read, set aside and written (`docs/state-files.md`,
 * "Reading" and "Writing").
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
	readonly value: T | undefined;
	/**
	 * Why it does not read, or, with a `value`, which of its records do not
	 * (`LeaveOut`); and where the file is now.
	 */
	readonly refused: FileSaid | undefined;
}

/**
 * Whether some of its records were left out of what was read (`LeaveOut`):
 * it is written back now, for the next start has nothing of it to say again.
 */
export function readInPart({ value, refused }: JsonRead<unknown>): boolean {
	return value !== undefined && refused !== undefined;
}

/**
 * Leaves a record that does not read out of its file. `record`: as the person
 * would know it; `why`: in the program's words.
 */
export type LeaveOut = (record: string, why: string) => void;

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
			if (!refusesShape(error)) throw error;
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

const refusesShape = (error: unknown): error is JsonShapeRefused | StateError =>
	error instanceof JsonShapeRefused || error instanceof StateError;

export class JsonNewer extends Refusal {
	constructor(version: number, known: number) {
		super(
			`it is of version ${String(version)}, a newer DevHub's: this one reads up to ${String(known)}`,
			`${NEWER_WROTE}ものです`,
		);
		this.name = "JsonNewer";
	}
}

export function isNewer(version: unknown, known: number): boolean {
	return typeof version === "number" && version > known;
}

/** Called before anything else of the document is looked at. */
export function refuseNewer(value: unknown, known: number): void {
	const version = (value as { version?: unknown } | null | undefined)?.version;
	if (isNewer(version, known)) throw new JsonNewer(Number(version), known);
}

/**
 * The sentence the person is told; what was wrong in the file is on the log.
 */
export function whyUnread(path: string, error: unknown): string {
	console.warn(`[devhub] ${path} does not read: ${detailOf(error)}`);
	return unreadWords(error);
}

function unreadWords(error: unknown): string {
	if (error instanceof SyntaxError) return "JSON として読めません";
	return error instanceof JsonNewer
		? error.shown
		: "中身が DevHub の書いた形ではありません";
}

/**
 * For a file that is there and does not read:
 *
 * - a sentence: it is set aside, a newer DevHub's left where it is, and the
 *   sentence says what goes on without it ("the API periods start empty");
 * - `refuse`: it stays where it is and reading it throws the reader's own
 *   refusal. So does one that cannot be opened.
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

/** For a file that could not be opened. */
export function goneOnWithout(
	path: string,
	error: unknown,
	lost: string,
): FileSaid {
	console.warn(`[devhub] ${path} was not read: ${failureText(error)}`);
	leaveAsItIs(path);
	return unopenedFile(path, error, lost);
}

export function goneOnWithoutSome(
	path: string,
	left: readonly RecordLeftOut[],
): FileSaid {
	return saidWithoutSome(path, left, keepAside(path));
}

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
		if (!(newer || error instanceof SyntaxError || refusesShape(error)))
			throw error;
		if (typeof unread !== "string")
			throw unread.refuse({
				why: detailOf(error),
				shown: unreadWords(error),
				...(newer ? UPDATE : REPAIR),
			});
		return { value: undefined, refused: goneOnUnread(path, error, unread) };
	}
}

/** Moves the file away (`keepAside`), and says where. */
export function setAside(path: string, as?: string): string {
	const aside = keepAside(path, as);
	unlinkSync(path);
	return aside;
}

/**
 * Keeps the file at `path` as it is now under the first free of
 * `<path>.corrupt` (`as`: another end than that), `<path>.corrupt.1`, …, and
 * says where. Linked there, never renamed: a rename replaces what is at the
 * name, an earlier start's only copy. The next write puts a new file at `path`.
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
	/**
	 * Refuses what is not this form, or another version of it: a newer one as
	 * such (`refuseNewer`).
	 */
	readonly body: (value: unknown) => unknown;
	readonly text: (body: unknown) => string;
}

/**
 * `docs/state-files.md`, "The form of a record file". `version` goes up when
 * what is under the name changes its shape.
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
 * Adds `text` at the end of `path`, and makes the file private. Thrown when it
 * could not be, with none of `text` in the file: a full disk can take the first
 * half of it.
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
