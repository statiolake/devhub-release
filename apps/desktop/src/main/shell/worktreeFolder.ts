/**
 * Whether a folder is a linked worktree, read off the folder itself.
 *
 * git's own list is not the authority, because the case
 * that matters is exactly the case where git's list is wrong: `git worktree
 * remove` can delete the administrative record and then fail to delete the
 * folder, after which git no longer lists a worktree and the folder is still
 * there for ever. The folder itself still says what it is — a linked worktree
 * has a `.git` *file* whose `gitdir:` points inside some repository's
 * `.git/worktrees/` — and that survives the record, which is why it is what
 * DevHub reads.
 */

import { readText } from "../runtime/wholeText.js";
import { join, resolve } from "node:path";
import {
	CLEAN,
	LOOSE_COMMITS,
	type ResourceInspection,
} from "../../model/closeInspection.js";
import { looseBeyondTold } from "../../model/looseCommits.js";
import type { Runtime } from "../runtime/runtime.js";
import { folderIsDirectory, unreadable } from "./folderThere.js";
import { branchCommand, commitsOnNoBranch } from "./gitReadings.js";
import {
	forgetWorktree,
	lockWorktree,
	unlockWorktree,
	removeWorktree,
} from "./gitCheckouts.js";
import { workspaceFailure } from "../../model/failure.js";
import { type GitCommand, type GitIn, gitIn } from "./git.js";
import { gitdirLink } from "../../model/gitdirLink.js";
import { commonDirOf, mainCheckout } from "../../model/worktrees.js";
import { MAX_MARKER_BYTES } from "../runtime/gitDirectory.js";

/** A folder that is a linked worktree, and the repository it belongs to. */
export interface WorktreeFolder {
	/** The worktree's own root — the folder holding the `.git` file. */
	readonly root: string;
	/** The repository whose `.git/worktrees/` holds this worktree's record. */
	readonly mainWorktree: string;
	/** The administrative record this worktree points at, there or not. */
	readonly gitdir: string;
}

/**
 * Read the folder's own claim to be a worktree, or `undefined` if it makes none.
 *
 * `undefined` covers every ordinary shape: no `.git` at all, a `.git`
 * *directory* (an ordinary repository, not a linked worktree), a `.git` file
 * pointing somewhere that is not a worktree record. Only a folder that cannot
 * be read throws — see the note at the top of this file.
 *
 * The file may name the record from the folder (`git worktree add
 * --relative-paths`, as DevHub makes them where git can): what is read here is
 * the whole path either way.
 */
export async function readWorktreeFolder(
	runtime: Runtime,
	folder: string,
): Promise<WorktreeFolder | undefined> {
	const marker = join(folder, ".git");
	let contents: string | undefined;
	try {
		const kind = await runtime.stat(marker);
		if (kind === "absent") return undefined;
		// A repository has a `.git` directory. Only a linked worktree has a file.
		if (kind === "directory") return undefined;
		contents = await readText(runtime, marker, MAX_MARKER_BYTES);
		if (contents === undefined) return undefined;
	} catch (error: unknown) {
		throw unreadable(marker, error);
	}
	const named = gitdirLink(contents);
	if (named === undefined) return undefined;
	const gitdir = resolve(folder, named);
	const common = commonDirOf(gitdir);
	const mainWorktree = common === undefined ? undefined : mainCheckout(common);
	return mainWorktree === undefined
		? undefined
		: { root: folder, mainWorktree, gitdir };
}

/** Why worktree `root` is not removed, and what to do first. */
export function looseCommitsKeepIt(root: string, commits: number): string {
	return `${root} には、${LOOSE_COMMITS}が ${String(commits)} 件あり、ワークツリーと一緒に失われるため、削除しませんでした。「${branchCommand(root)}」でブランチに残してから、もう一度行ってください。`;
}

/** What is known of a worktree git has no record of (`isRecorded`). */
export const UNRECORDED =
	"git の記録が消えていて、残っているものを確かめられない";

/** Whether git still has a record of `folder`: one it has not can be asked nothing. */
export async function isRecorded(
	command: GitCommand,
	folder: WorktreeFolder | undefined,
): Promise<boolean> {
	return (
		folder !== undefined &&
		(await folderIsDirectory(command.runtime, folder.gitdir))
	);
}

/** How many commits no branch has go with worktree `root`, read from git now. */
export async function looseCommitsIn(git: GitIn): Promise<number> {
	const folder = await readWorktreeFolder(git.runtime, git.folder);
	return (await isRecorded(git, folder)) ? commitsOnNoBranch(git) : 0;
}

/**
 * Refuse to remove worktree `root` with more commits no branch has than
 * whoever asked was told (`told`) go with it. Nobody but the person is told
 * of any, closing it in the window (`WorkspaceClosing.inspection`) or deleting
 * its task with it (`TaskWorktree.looseTold`); told that they could not be
 * read, they are not read again to refuse.
 */
export async function refuseUntoldCommits(
	git: GitIn,
	told: ResourceInspection,
): Promise<void> {
	if (told.kind === "unknown") return;
	const commits = looseBeyondTold(await looseCommitsIn(git), told);
	if (commits > 0)
		throw workspaceFailure(looseCommitsKeepIt(git.folder, commits));
}

/**
 * Whether this folder is a worktree of *this* repository.
 *
 * The question asked before DevHub ever deletes a folder itself. `git worktree
 * remove` refuses to touch anything that is not git's own; the fallback path
 * has no such protection, so it gets the same guarantee from here: the folder
 * has to name the repository DevHub thinks it is closing, and an arbitrary
 * directory somebody pointed a workspace at names nobody.
 */
export function isWorktreeOf(
	folder: WorktreeFolder | undefined,
	mainWorktree: string,
): folder is WorktreeFolder {
	return folder !== undefined && folder.mainWorktree === mainWorktree;
}

/**
 * Get rid of a worktree folder and git's record of it, in that order of care.
 *
 * The whole disposal, in one place, because its three cases are one rule and
 * splitting them is how they drift:
 *
 *   - **The folder is gone.** The state this was trying to reach. There is
 *     nothing to remove and everything still to tidy, because git keeps a
 *     record per worktree and leaving it behind is what makes the *next*
 *     `worktree add` on that path refuse. So: forget it.
 *   - **The folder is there.** `git worktree remove`, forcing only if the
 *     person was asked about what would be destroyed. git is the authority on
 *     whether there is work in it; DevHub's idea of "clean" is a poll up to a
 *     minute old.
 *   - **git removed its record and then failed.** Now nothing in `git worktree
 *     list` remembers this folder was a worktree, so no retry would ever touch
 *     it and it stays for ever. The folder still says what it is, so DevHub
 *     finishes what git started — delete the folder — but
 *     only for a folder whose `.git` file names *this* repository, and only
 *     because the answer was to delete: the forced one, where the record was
 *     gone before, since nothing can say then what is left in the folder.
 *
 * Commits no branch has go only where the person was told of them (`told`,
 * `refuseUntoldCommits`): everybody else is told that branches and their
 * commits stay, and a name for them is one command.
 *
 * One that stays is locked as it was: what the lock is for, and who it says the
 * worktree was made for, hold as before.
 *
 * A folder that cannot be *read* is none of these. It throws, with the errno,
 * so the close stops at this step and says so.
 */
export async function disposeWorktreeFolder(
	git: GitIn,
	root: string,
	force: boolean,
	told: ResourceInspection = CLEAN,
): Promise<void> {
	// Read first, and from the folder: this is the claim that survives a
	// half-finished `git worktree remove`, and it is the only thing that
	// authorises the fallback to delete anything.
	const folder = await readWorktreeFolder(git.runtime, root);
	const recorded = await isRecorded(git, folder);
	await refuseUntoldCommits(gitIn(git, root), told);
	const there = await folderIsDirectory(git.runtime, root);
	// DevHub locks the worktrees it creates; a lock stops the removing.
	const lock = await unlockWorktree(git, root);
	if (!there) {
		await forgetWorktree(git, root);
		return;
	}
	try {
		await removeWorktree(git, root, force);
		return;
	} catch (error: unknown) {
		// Only one refusal is DevHub's to overrule, and it is the one that is
		// not about the work: git has no record left to remove. Every other
		// refusal — "contains modified or untracked files" above all — is git
		// standing between somebody and work they cannot get back, and taking
		// the folder anyway would make `--force` mean nothing.
		if (!isWorktreeOf(folder, git.folder) || (await isRecorded(git, folder))) {
			if (lock !== undefined) await lockWorktree(git, root, lock);
			throw error;
		}
		// The record this call began with: git had read the folder as clean
		// before it took that. One gone before it says nothing of what is left.
		if (!recorded && !force)
			throw workspaceFailure(
				`${root} は ${UNRECORDED}ため、削除しませんでした。中を確かめて、要らなければフォルダを手で削除してください。`,
			);
		await git.runtime.removeTree(root);
	}
}
