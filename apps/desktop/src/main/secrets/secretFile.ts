/**
 * The one rule for a file DevHub reads a secret from — its store's files
 * (`secretStore.ts`), a profile's secret on another machine
 * (`secretLaunch.ts`), Claude's API key for the SDK backend
 * (`apiKeySource.ts`, `sdkBridgeMain.ts`): a regular file, not a symlink, of
 * this login's own, that no one else can read or write (0600 or 0400). The
 * shell reader on any machine checks the same with `find`
 * (`secretReaderLines`).
 */

import { constants, promises as fs } from "node:fs";

/** What of a `stat` (of an open file, or an `lstat`) the rule reads. */
export interface SecretFileStat {
	readonly mode: number;
	readonly uid: number;
	isFile(): boolean;
	isSymbolicLink(): boolean;
}

/**
 * Why `path` is not a file DevHub reads a secret from, by `stat` (of the
 * open file, `readSecretFile`; or an `lstat`, so a symlink is seen as one);
 * none: it is. `uid` is this login's;
 * a platform with none (Windows) is not asked about the owner.
 */
export function secretFileRefusal(
	path: string,
	stat: SecretFileStat,
	uid: number | undefined = process.getuid?.(),
): string | undefined {
	if (stat.isSymbolicLink())
		return `${path} is a symlink; DevHub reads a secret only from a file of its own`;
	if (!stat.isFile())
		return `${path} is not a file; DevHub reads a secret only from a file`;
	if (uid !== undefined && stat.uid !== uid)
		return `${path} belongs to another login (uid ${String(stat.uid)}); DevHub reads a secret only from a file of this login's own`;
	const mode = stat.mode & 0o7777;
	if (mode !== 0o600 && mode !== 0o400)
		return `${path} can be read or written by others (mode ${mode.toString(8).padStart(4, "0")}); DevHub reads a secret only from a 0600 file`;
	return undefined;
}

/**
 * The most a secret file may hold. A key is a few hundred bytes; a file
 * larger than this is not one, and is not read into DevHub whole.
 */
export const SECRET_FILE_BYTES = 64 * 1024;

/** What reading a secret file came to (`readSecretFile`). */
export type SecretFileRead =
	| { readonly kind: "absent" }
	| { readonly kind: "refused"; readonly why: string }
	| { readonly kind: "read"; readonly text: string };

/**
 * Read the secret at `path` by the rule, judged on the very file read: it is
 * opened first — not following a symlink, and not waiting on a pipe — and
 * that open file's own `stat` is what `secretFileRefusal` is asked, so
 * nothing put in its place between a check and a read is what is read.
 * Not there is `absent`; anything else that stops it (a symlink, a file
 * this login may not open) is `refused`, saying why.
 */
export async function readSecretFile(
	path: string,
	uid: number | undefined = process.getuid?.(),
): Promise<SecretFileRead> {
	let handle: fs.FileHandle;
	try {
		handle = await fs.open(
			path,
			constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
		);
	} catch (failure: unknown) {
		const code = (failure as NodeJS.ErrnoException).code;
		if (code === "ENOENT") return { kind: "absent" };
		if (code === "ELOOP")
			return {
				kind: "refused",
				why: `${path} is a symlink; DevHub reads a secret only from a file of its own`,
			};
		return {
			kind: "refused",
			why: `${path} could not be opened (${failure instanceof Error ? failure.message : String(failure)})`,
		};
	}
	try {
		const why = secretFileRefusal(path, await handle.stat(), uid);
		if (why !== undefined) return { kind: "refused", why };
		// Read to one byte past the limit, and no more: that byte is what
		// says a file is over it.
		const buffer = Buffer.alloc(SECRET_FILE_BYTES + 1);
		let length = 0;
		for (;;) {
			const { bytesRead } = await handle.read(
				buffer,
				length,
				buffer.length - length,
				null,
			);
			if (bytesRead === 0) break;
			length += bytesRead;
			if (length === buffer.length) break;
		}
		if (length > SECRET_FILE_BYTES)
			return {
				kind: "refused",
				why: `${path} is over the ${String(SECRET_FILE_BYTES)} bytes DevHub reads a secret from`,
			};
		return { kind: "read", text: buffer.toString("utf8", 0, length) };
	} catch (failure: unknown) {
		return {
			kind: "refused",
			why: `${path} could not be read (${failure instanceof Error ? failure.message : String(failure)})`,
		};
	} finally {
		await handle.close();
	}
}
