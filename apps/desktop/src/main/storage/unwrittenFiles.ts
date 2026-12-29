/**
 * The files of DevHub's own that memory is ahead of, in one place, whatever
 * way each is written (`CoalescedFile`, `AppendedFile`): what is not on disk
 * yet, what could not be written and why, and the last write before the
 * process ends.
 *
 * A file that could not be written is told to `onUnwrittenFiles` for as long
 * as it is so, and is tried again every `REWRITE_MS`: a disk with space again,
 * or a folder that may be written to again, needs nobody to change anything
 * for what was waiting to be on it.
 */

import { whyUnwritten } from "../../model/atomicFile.js";
import { failureText } from "../../model/failure.js";

/** How long a file that could not be written waits to be tried again. */
export const REWRITE_MS = 30_000;

/** A file that can have more in memory than on disk. */
export interface FileBehind {
	readonly path: string;
	/** All that memory has is on disk when this returns; throws when it could not be written. */
	flush(): void;
	/** Try again: how it goes is told here, never to the caller. */
	again(): void;
}

/** A file whose last write failed. */
export interface Unwritten {
	readonly reason: string;
	/**
	 * What is in memory alone meanwhile, in words for the person; undefined
	 * for a file that is written whole, which lacks only its latest changes.
	 */
	readonly missing: string | undefined;
}

export type UnwrittenListener = (files: ReadonlyMap<string, Unwritten>) => void;

const behind = new Set<FileBehind>();
const unwritten = new Map<string, Unwritten>();
let retry: ReturnType<typeof setTimeout> | undefined;

const logUnwritten = (path: string, why: string): void => {
	console.error(`[devhub] could not write ${path}: ${why}`);
};

const onTheLog: UnwrittenListener = (files) => {
	for (const [path, { reason: why }] of files) logUnwritten(path, why);
};

let tell: UnwrittenListener = onTheLog;

/**
 * Who says that files are not being written: told each time which are, or why,
 * changes, and with none once every one is written again. One listener, the
 * window's; the log, until there is one.
 */
export function onUnwrittenFiles(listener: UnwrittenListener): void {
	tell = listener;
	if (unwritten.size > 0) tell(unwritten);
}

/** Memory is ahead of `file`. */
export function isBehind(file: FileBehind): void {
	behind.add(file);
}

/** `file` was written; `whole`: it has all that memory does. */
export function isWritten(file: FileBehind, whole: boolean): void {
	if (whole) behind.delete(file);
	if (unwritten.delete(file.path)) tell(unwritten);
}

/** `file` could not be written. Said once for as long as the reason is the same. */
export function couldNotWrite(
	file: FileBehind,
	error: unknown,
	missing?: string,
): void {
	retry ??= setTimeout(() => {
		retry = undefined;
		for (const each of [...behind]) if (unwritten.has(each.path)) each.again();
	}, REWRITE_MS);
	const why = whyUnwritten(error);
	const said = unwritten.get(file.path);
	if (said?.reason === why && said.missing === missing) return;
	unwritten.set(file.path, { reason: why, missing });
	tell(unwritten);
}

/**
 * Write every file memory is ahead of, now, before this returns: the last
 * thing DevHub does before its process ends. One that cannot be written is
 * told to `failed`, and the others are written all the same.
 */
export function flushUnwrittenFiles(
	failed: (path: string, error: unknown) => void = (path, error) => {
		logUnwritten(path, failureText(error));
	},
): void {
	for (const file of [...behind]) {
		try {
			file.flush();
		} catch (error: unknown) {
			failed(file.path, error);
		}
	}
	// The process ends here: what could not be written has been said, and
	// there is no later write to say it is over.
	clearTimeout(retry);
	retry = undefined;
	behind.clear();
	unwritten.clear();
}
