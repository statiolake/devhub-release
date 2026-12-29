/**
 * Whether a folder is there, before git is asked anything.
 *
 * A probe failing is not one answer. `ENOENT` and `ENOTDIR` mean the folder is
 * not there, which for a close is the state it was trying to reach. Every
 * *other* errno — `EACCES` on a parent whose permissions changed, `EIO` on a
 * failing disk, a dead network mount — means DevHub could not find out, and a
 * close that reads "could not find out" as "already gone" deletes git's record
 * of a worktree whose folder is still sitting there with work in it, and
 * reports success. So not-there is one answer (`Runtime.stat`'s `"absent"`)
 * and could-not-look is a failure, on every machine, and the errno and the
 * path travel with it.
 */

import { plainReason, workspaceFailure } from "../../model/failure.js";
import { failureReason } from "../failureReason.js";
import { RuntimeFileError, type Runtime } from "../runtime/runtime.js";

/**
 * The errno in plain words, and as itself beside them, so a failure says what
 * the system did rather than invent.
 *
 * The runtime has already made the distinction this file is built on: not-there
 * is an answer (`"absent"`), and could-not-look is a `RuntimeFileError` with
 * the errno on it. Anything else that reaches here is not about the path.
 */
export function unreadable(path: string, error: unknown): Error {
	if (error instanceof RuntimeFileError) {
		return workspaceFailure(
			`${path} を読み込めませんでした（${plainReason(error.code)}）。`,
			error.code,
		);
	}
	return workspaceFailure(
		`${path} を読み込めませんでした（${failureReason(error, `${path} was not looked at`)}）。`,
	);
}

/**
 * Whether `folder` is there to be opened: it exists, and is a folder.
 *
 * `false` means *not there*. Anything else throws, because the caller's next
 * move for "it is gone" is destructive or tells the person their folder has
 * vanished, and neither is the right answer to a permission bit.
 */
export async function folderIsDirectory(
	runtime: Runtime,
	folder: string,
): Promise<boolean> {
	try {
		return (await runtime.stat(folder)) === "directory";
	} catch (error: unknown) {
		throw unreadable(folder, error);
	}
}
