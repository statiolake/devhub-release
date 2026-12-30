/**
 * Whether a folder is there, before git is asked anything.
 *
 * `ENOENT` and `ENOTDIR` mean the folder is not there, which for a close is the
 * state it was trying to reach. Every *other* errno (`EACCES` on a parent whose
 * permissions changed, `EIO` on a failing disk, a dead network mount) means
 * DevHub could not find out, and a close that reads "could not find out" as
 * "already gone" deletes git's record of a worktree whose folder is still
 * sitting there with work in it, and reports success. So not-there is one
 * answer (`Runtime.stat`'s `"absent"`) and could-not-look is a failure, on
 * every machine.
 */

import { plainReason, workspaceFailure } from "../../model/failure.js";
import { failureReason } from "../failureReason.js";
import { RuntimeFileError, type Runtime } from "../runtime/runtime.js";

/**
 * The errno in plain words, and as itself beside them.
 *
 * Could-not-look is the runtime's `RuntimeFileError`; anything else that
 * reaches here is not about the path.
 */
export function unreadable(path: string, error: unknown): Error {
	const said = (why: string): string =>
		`${path} を読み込めませんでした（${why}）。`;
	if (error instanceof RuntimeFileError) {
		return workspaceFailure(said(plainReason(error.code)), error.code);
	}
	return workspaceFailure(
		said(failureReason(error, `${path} was not looked at`)),
	);
}

/**
 * `false` means *not there*; could-not-look throws, for the caller's next move
 * on "it is gone" is destructive or tells the person their folder has vanished.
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
