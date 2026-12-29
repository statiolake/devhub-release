/**
 * The one rule for a file DevHub reads a secret from — its store's files
 * (`secretStore.ts`), a profile's secret on another machine
 * (`secretLaunch.ts`), Claude's API key (`apiKeyStart.ts`): a regular file, not a symlink, of
 * this login's own, that no one else can read or write (0600 or 0400). The
 * shell reader on any machine checks the same with `find`
 * (`secretReaderLines`).
 */

import { isOpenToOthers, PRIVATE_FILE } from "../../model/atomicFile.js";
import { meansAbsent } from "../../model/meansAbsent.js";
import { constants, promises as fs } from "node:fs";
import { failureText } from "../../model/failure.js";
import { failureReason } from "../failureReason.js";

/** What the mode of such a file is: this login's to read, and to write. */
export const SECRET_FILE_MODES: readonly number[] = [PRIVATE_FILE, 0o400];

/** A file's mode as a sentence writes it: `0600`. */
export const modeSaid = (mode: number): string =>
	mode.toString(8).padStart(4, "0");

/** `SECRET_FILE_MODES`, as a sentence names them. */
export const SECRET_FILE_MODES_SAID =
	SECRET_FILE_MODES.map(modeSaid).join(" か ");

/** What of a `stat` (of an open file, or an `lstat`) the rule reads. */
export interface SecretFileStat {
	readonly mode: number;
	readonly uid: number;
	isFile(): boolean;
	isSymbolicLink(): boolean;
}

function symlinkRefusal(path: string): string {
	return `${path} はシンボリックリンクです。DevHub はシークレットを専用のファイルからだけ読みます`;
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
	if (stat.isSymbolicLink()) return symlinkRefusal(path);
	if (!stat.isFile())
		return `${path} はファイルではありません。DevHub はシークレットをファイルからだけ読みます`;
	if (uid !== undefined && stat.uid !== uid)
		return `${path} は別のログイン（uid ${String(stat.uid)}）のものです。DevHub はシークレットをこのログインのファイルからだけ読みます`;
	const mode = stat.mode & 0o7777;
	if (!SECRET_FILE_MODES.includes(mode))
		return `${path} の mode が ${modeSaid(mode)} です${isOpenToOthers(mode) ? "（ほかのログインにも開かれています）" : ""}。DevHub はシークレットを、mode が ${SECRET_FILE_MODES_SAID} のファイルからだけ読みます`;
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
	| { readonly kind: "refused"; readonly reason: string }
	| { readonly kind: "read"; readonly text: string };

/**
 * Read the secret at `path` by the rule, judged on the very file read: it is
 * opened first — not following a symlink, and not waiting on a pipe — and
 * that open file's own `stat` is what `secretFileRefusal` is asked, so
 * nothing put in its place between a check and a read is what is read.
 * Not there, or not even the folder it would be in, is `absent`; anything
 * else that stops it (a symlink, a file this login may not open) is
 * `refused`, saying why.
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
		if (meansAbsent(failure)) return { kind: "absent" };
		if ((failure as NodeJS.ErrnoException).code === "ELOOP")
			return { kind: "refused", reason: symlinkRefusal(path) };
		return {
			kind: "refused",
			reason: `${path} を開けませんでした（${failureReason(failure, `${path} was not opened`)}）`,
		};
	}
	try {
		const why = secretFileRefusal(path, await handle.stat(), uid);
		if (why !== undefined) return { kind: "refused", reason: why };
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
				reason: `${path} は DevHub がシークレットを読む上限 ${String(SECRET_FILE_BYTES)} バイトを超えています`,
			};
		return { kind: "read", text: buffer.toString("utf8", 0, length) };
	} catch (failure: unknown) {
		return {
			kind: "refused",
			reason: `${path} を読めませんでした（${failureText(failure)}）`,
		};
	} finally {
		await handle.close();
	}
}
