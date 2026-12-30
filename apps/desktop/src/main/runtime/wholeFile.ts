/**
 * A whole file, read or saved in one act: on this machine here, on another by
 * one script (`wholeFileScripts.ts`), and both answer in these words.
 *
 * The script would do on this machine too, and does while its disk is silent
 * (`fileThreads.ts`). The act here without a process is kept for its speed.
 * Medians of 60 in alternation on a busy 4-CPU Linux: a read 0.7 ms against
 * 14 ms (4 KiB), 2 ms against 20 ms (1 MiB); a save 94 ms against 189 ms
 * (4 KiB) and 57 ms against 163 ms (1 MiB). The rule of both is one:
 *
 * - The file is touched only once every byte is on its machine. Here they
 *   are; the script puts them aside first, which is why it alone can answer
 *   that too few came or that there is no room to put them.
 * - A file is one version only if two looks at it, before and after, saw one
 *   file unwritten: a read between them says it is `changing` otherwise, and
 *   a save `changed`.
 * - A new file is made only while its name is free, has its mode before its
 *   bytes, and is removed if they could not all be written.
 *
 * A version of a file is the sha256 of its bytes. An asker that holds one
 * names it: a read of the version it has sends nothing, and a save goes
 * through only over the version it was read at.
 *
 * A save writes into the file that is there. Its mode, owner, links and
 * attributes stay as they are, a link is written through, and a file in a
 * folder DevHub may not write to can still be saved. Replacing it by a rename
 * would lose each of those, so there is no point at which the old text and the
 * new swap at once: a disk that fills half way leaves half a file.
 */

import { isTaken } from "../../model/isMissing.js";
import { meansAbsent } from "../../model/meansAbsent.js";
import { sha256Hex } from "../../model/sha256.js";
import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { constants, type BigIntStats } from "node:fs";
import {
	lstat,
	open,
	realpath,
	rm,
	stat,
	type FileHandle,
} from "node:fs/promises";
import { failureText } from "../../model/failure.js";
import type { UnderWay } from "./fileThreads.js";
import type { FileKind } from "./runtime.js";

/**
 * Of a look at a file before its machine answers: a version is the hash of the
 * whole file. The same for every machine, this one included.
 */
export const FILE_LOOK_TIMEOUT_MS = 60_000;

/** What a small file is given, or the slowest pace a large one may come at. */
export function transferTimeoutMs(bytes: number): number {
	return Math.max(120_000, Math.ceil(bytes / (128 * 1024)) * 1000);
}

export const ANY_VERSION = "*";

export interface FileAsk {
	/** A file of more bytes is `large`, and none of it is sent. */
	readonly atMost: number;
	/**
	 * The version the asker has: the file at it is the `same`, and not sent.
	 * `ANY_VERSION`: never sent, only its version said.
	 */
	readonly unless?: string;
}

/** A device or a pipe is `special`: reading one may never end. */
type NotAFile = { readonly kind: "directory" } | { readonly kind: "special" };

/**
 * The machine cannot, and nothing was changed: why and what to do, for the
 * person.
 */
interface CannotDo {
	readonly kind: "refused";
	readonly reason: string;
	/** It cannot tell one version from another: a save over any would do. */
	readonly unversioned?: true;
}

export type FileFound =
	| { readonly kind: "absent" }
	| NotAFile
	| { readonly kind: "large"; readonly bytes: number }
	| { readonly kind: "same"; readonly version: string }
	| {
			readonly kind: "bytes";
			readonly bytes: Buffer;
			/**
			 * The file's own path, where that is not the path asked: a link was
			 * followed, or this Mac's disk has the name in another case (which only its
			 * own `realpath` tells, not another machine's shell).
			 */
			readonly real?: string;
	  }
	/** It was written while it was read: what was read is no version of it. */
	| { readonly kind: "changing" }
	| CannotDo;

export type FileSaved =
	| {
			readonly kind: "written";
			readonly version: string;
			readonly created: boolean;
	  }
	/** What is there is not the version the save was to replace: nothing was written. */
	| { readonly kind: "changed" }
	| NotAFile
	| CannotDo
	/** The file is as it was, or saved whole. The same save can be asked again. */
	| { readonly kind: "unanswered"; readonly reason: string };

export function versionOf(bytes: Uint8Array): string {
	return sha256Hex(bytes);
}

/** main's thread carries the keys. */
const HASH_CHUNK = 256 * 1024;

/** The file's position is left where it was. */
async function versionAt(file: FileHandle): Promise<string> {
	const hash = createHash("sha256");
	const chunk = Buffer.allocUnsafe(HASH_CHUNK);
	for (let at = 0; ; ) {
		const { bytesRead } = await file.read(chunk, 0, chunk.length, at);
		if (bytesRead === 0) return hash.digest("hex");
		hash.update(chunk.subarray(0, bytesRead));
		at += bytesRead;
	}
}

async function kindHere(path: string): Promise<FileKind | NotAFile["kind"]> {
	try {
		const found = await stat(path);
		if (found.isDirectory()) return "directory";
		return found.isFile() ? "file" : "special";
	} catch (error: unknown) {
		if (meansAbsent(error)) return "absent";
		throw error;
	}
}

/** Between two looks at one file. */
function untouched(before: BigIntStats, after: BigIntStats): boolean {
	return (
		before.dev === after.dev &&
		before.ino === after.ino &&
		before.size === after.size &&
		before.mtimeNs === after.mtimeNs
	);
}

export async function readHere(
	path: string,
	ask: FileAsk,
	{ allow, letGo }: UnderWay,
): Promise<FileFound> {
	const kind = await kindHere(path);
	if (kind !== "file") return { kind };
	letGo.throwIfAborted();
	const file = await open(path, "r");
	try {
		const before = await file.stat({ bigint: true });
		if (before.size > ask.atMost)
			return { kind: "large", bytes: Number(before.size) };
		if (ask.unless !== undefined) {
			const version = await versionAt(file);
			if (ask.unless === ANY_VERSION || ask.unless === version)
				return { kind: "same", version };
		}
		// To its end, not to its size: a file under /proc says 0.
		allow(transferTimeoutMs(Number(before.size)));
		const bytes = await file.readFile({ signal: letGo });
		if (bytes.length > ask.atMost)
			return { kind: "large", bytes: bytes.length };
		if (!untouched(before, await file.stat({ bigint: true })))
			return { kind: "changing" };
		const real = await realpath(path).catch(() => path);
		return { kind: "bytes", bytes, ...(real === path ? {} : { real }) };
	} finally {
		await file.close();
	}
}

/**
 * Checked and written through one descriptor, so the file written is the file
 * that was checked. Let go before it has begun to write, it writes nothing;
 * after that it goes on to its end, since half a file is worse than a late one.
 */
export async function saveHere(
	path: string,
	bytes: Uint8Array,
	over: string | null,
	mode: number | undefined,
	{ letGo }: UnderWay,
): Promise<FileSaved> {
	const version = versionOf(bytes);
	const kind = await kindHere(path);
	letGo.throwIfAborted();
	if (kind === "directory" || kind === "special") return { kind };
	if (kind === "absent") {
		if (over !== null && over !== ANY_VERSION) return { kind: "changed" };
		return createHere(path, bytes, version, over, mode);
	}
	const file = await open(
		path,
		// A file that may be written and not read is still saved unchecked.
		over === ANY_VERSION ? constants.O_WRONLY : constants.O_RDWR,
	);
	try {
		if (over !== ANY_VERSION) {
			const before = await file.stat({ bigint: true });
			const now = await versionAt(file);
			// What is saved is there already: a save whose answer was lost.
			if (now !== over && now !== version) return { kind: "changed" };
			const named = await stat(path, { bigint: true }).catch(
				(error: unknown) => {
					if (meansAbsent(error)) return undefined;
					throw error;
				},
			);
			if (named === undefined || !untouched(before, named))
				return { kind: "changed" };
		}
		letGo.throwIfAborted();
		await file.truncate(0);
		await file.writeFile(bytes);
	} finally {
		await file.close();
	}
	return { kind: "written", version, created: false };
}

/** Only while the name is still free, unless `over` is any version. */
async function createHere(
	path: string,
	bytes: Uint8Array,
	version: string,
	over: string | null,
	mode: number | undefined,
): Promise<FileSaved> {
	let file: FileHandle;
	let made = true;
	let link = false;
	try {
		file = await open(path, "wx", mode);
	} catch (error: unknown) {
		if (!isTaken(error)) throw error;
		// A link to nothing is taken, and is written through to the file it
		// names; anything else came in the meantime.
		link = (await lstat(path)).isSymbolicLink();
		if (over !== ANY_VERSION && !link) return { kind: "changed" };
		made = false;
		file = await open(path, "w", mode);
	}
	try {
		// Whatever the umask takes from it.
		if (mode !== undefined && (made || link)) await file.chmod(mode);
		await file.writeFile(bytes);
	} catch (error: unknown) {
		// Half of a file made here is nobody's file.
		if (made)
			await rm(path, { force: true }).catch((left: unknown) => {
				throw new AggregateError(
					[error, left],
					`${failureText(error)}; and the partly written file could not be removed: ${failureText(left)}`,
				);
			});
		throw error;
	} finally {
		await file.close();
	}
	return { kind: "written", version, created: true };
}
