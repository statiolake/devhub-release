/**
 * A small JSON file of DevHub's own, read whole and replaced whole.
 *
 * A file that is there and does not read — not JSON, or not the shape its
 * reader takes — is never quietly replaced by a default: the next save would
 * write over the only copy of what was in it. It is moved aside to
 * `<path>.corrupt` (`setAside`), as the Agent records, the session metadata
 * and folder trust are, and the reader is told so in a sentence it hands on
 * (`refused`), the same sentence those say. A file that is not there is the
 * ordinary first run, and anything else — a folder that cannot be read — is
 * thrown: it is not this file's to guess at.
 *
 * A write goes to a temporary file beside it and is renamed over it, so a
 * crash mid-write leaves the old file or the new one, never half of one.
 */

import { readFile } from "node:fs/promises";
import {
	linkSync,
	mkdirSync,
	readFileSync,
	renameSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { dirname } from "node:path";

export interface JsonRead<T> {
	/** What the file holds; undefined when it is not there or was set aside. */
	readonly value: T | undefined;
	/** Why it was set aside, and where it went: for the person to be told. */
	readonly refused: string | undefined;
}

/** Thrown by a decoder for a document that is JSON but not its shape. */
export class JsonShapeRefused extends Error {
	constructor(message: string) {
		super(message);
		this.name = "JsonShapeRefused";
	}
}

/**
 * `path`, decoded; set aside when it does not read. `lost` says what the
 * reader goes on without ("the API periods start empty").
 */
export function readJsonFile<T>(
	path: string,
	decode: (value: unknown) => T,
	lost: string,
): JsonRead<T> {
	let text: string;
	try {
		text = readFileSync(path, "utf8");
	} catch (error: unknown) {
		if (isMissing(error)) return { value: undefined, refused: undefined };
		throw error;
	}
	return decoded(path, text, decode, lost);
}

/** `readJsonFile`, for a reader that is asynchronous. */
export async function readJsonFileAsync<T>(
	path: string,
	decode: (value: unknown) => T,
	lost: string,
): Promise<JsonRead<T>> {
	let text: string;
	try {
		text = await readFile(path, "utf8");
	} catch (error: unknown) {
		if (isMissing(error)) return { value: undefined, refused: undefined };
		throw error;
	}
	return decoded(path, text, decode, lost);
}

function decoded<T>(
	path: string,
	text: string,
	decode: (value: unknown) => T,
	lost: string,
): JsonRead<T> {
	try {
		return { value: decode(JSON.parse(text)), refused: undefined };
	} catch (error: unknown) {
		if (!(error instanceof SyntaxError || error instanceof JsonShapeRefused))
			throw error;
		const aside = setAside(path);
		return {
			value: undefined,
			refused: `${path} could not be read (${error.message}); it was moved to ${aside}, and ${lost}.`,
		};
	}
}

/**
 * Move a file DevHub would not read out of the way, to the first of
 * `<path>.corrupt`, `<path>.corrupt.1`, … that is free, and say where. Linked
 * there and then unlinked here, never renamed: a rename replaces what is at
 * the name, which is a file an earlier start set aside, the only copy of what
 * was in it then.
 */
export function setAside(path: string): string {
	for (let suffix = 0; suffix < 1000; suffix += 1) {
		const aside =
			suffix === 0 ? `${path}.corrupt` : `${path}.corrupt.${String(suffix)}`;
		try {
			linkSync(path, aside);
		} catch (error: unknown) {
			if ((error as NodeJS.ErrnoException | undefined)?.code === "EEXIST")
				continue;
			throw error;
		}
		unlinkSync(path);
		return aside;
	}
	throw new Error(
		`${path} could not be set aside: ${path}.corrupt to .corrupt.999 are all taken`,
	);
}

/**
 * Replace `path` with `text`: written beside it under a name of this process's
 * own, then renamed over it.
 */
export function writeFileAtomic(
	path: string,
	text: string,
	mode = 0o600,
): void {
	mkdirSync(dirname(path), { recursive: true });
	const temporary = `${path}.${String(process.pid)}.tmp`;
	writeFileSync(temporary, text, { mode });
	renameSync(temporary, path);
}

function isMissing(error: unknown): boolean {
	return (error as NodeJS.ErrnoException | undefined)?.code === "ENOENT";
}
