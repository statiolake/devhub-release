/**
 * Whether a folder is a linked worktree, read off the folder itself: its `.git`
 * file, whose `gitdir:` points inside some repository's `.git/worktrees/`.
 *
 * git's own list is not the authority, because the case that matters is the one
 * where it is wrong: `git worktree remove` can delete the administrative record
 * and then fail to delete the folder, after which git no longer lists a
 * worktree and the folder is still there.
 */

import { readText } from "../runtime/wholeText.js";
import { join, resolve } from "node:path";
import { CLEAN, type ResourceInspection } from "../../model/closeInspection.js";
import { LOOSE_COMMITS, LOST_WITH_WORKTREE } from "../../model/workAtRisk.js";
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

export interface WorktreeFolder {
	/** The folder holding the `.git` file. */
	readonly root: string;
	readonly mainWorktree: string;
	/** The administrative record this worktree points at, there or not. */
	readonly gitdir: string;
}

/**
 * `undefined`: it makes no such claim. Only a folder that cannot be read
 * throws.
 *
 * The file may name the record from the folder (`git worktree add
 * --relative-paths`): the answer is the whole path either way.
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

export function looseCommitsKeepIt(root: string, commits: number): string {
	return `${root} には、${LOOSE_COMMITS}が ${String(commits)} 件あり、${LOST_WITH_WORKTREE}ため、削除しませんでした。「${branchCommand(root)}」でブランチに残してから、もう一度行ってください。`;
}

/** Of a worktree git has no record of (`isRecorded`). */
export const UNRECORDED =
	"git の記録が消えていて、残っているものを確かめられない";

export async function isRecorded(
	command: GitCommand,
	folder: WorktreeFolder | undefined,
): Promise<boolean> {
	return (
		folder !== undefined &&
		(await folderIsDirectory(command.runtime, folder.gitdir))
	);
}

export async function looseCommitsIn(git: GitIn): Promise<number> {
	const folder = await readWorktreeFolder(git.runtime, git.folder);
	return (await isRecorded(git, folder)) ? commitsOnNoBranch(git) : 0;
}

/**
 * Nobody but the person is told of any, closing the Workspace in the window
 * (`WorkspaceClosing.inspection`) or deleting its task
 * (`TaskWorktree.looseTold`). Told of a reading that failed: `looseBeyondTold`.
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
 * Asked before DevHub ever deletes a folder itself. `git worktree remove`
 * refuses to touch anything that is not git's own; `removeTree` has no such
 * protection, so it gets it here: the folder has to name the repository DevHub
 * thinks it is closing.
 */
export function isWorktreeOf(
	folder: WorktreeFolder | undefined,
	mainWorktree: string,
): folder is WorktreeFolder {
	return folder !== undefined && folder.mainWorktree === mainWorktree;
}

/**
 * Get rid of a worktree folder and git's record of it.
 *
 * git is the authority on whether there is work in it, and `force` is only for
 * a person who was asked about what would be destroyed. Commits no branch has
 * go only where the person was told of them (`told`).
 *
 * One that stays is locked as it was: what the lock is for, and who it says the
 * worktree was made for, hold as before.
 */
export async function disposeWorktreeFolder(
	git: GitIn,
	root: string,
	force: boolean,
	told: ResourceInspection = CLEAN,
): Promise<void> {
	// Read first: this is the claim that survives a half-finished `git worktree
	// remove`, and the only thing that authorises DevHub to delete the folder
	// itself.
	const folder = await readWorktreeFolder(git.runtime, root);
	const recorded = await isRecorded(git, folder);
	await refuseUntoldCommits(gitIn(git, root), told);
	const there = await folderIsDirectory(git.runtime, root);
	// A lock stops the removing.
	const lock = await unlockWorktree(git, root);
	if (!there) {
		await forgetWorktree(git, root);
		return;
	}
	try {
		await removeWorktree(git, root, force);
		return;
	} catch (error: unknown) {
		// Only one refusal is DevHub's to overrule, the one that is not about the
		// work: git has no record left to remove, and no retry would touch the
		// folder. Every other ("contains modified or untracked files" above all) is
		// git standing between somebody and work they cannot get back.
		if (!isWorktreeOf(folder, git.folder) || (await isRecorded(git, folder))) {
			if (lock !== undefined) await lockWorktree(git, root, lock);
			throw error;
		}
		// The record this call began with: git had read the folder as clean before it
		// took that. One gone before it says nothing of what is left.
		if (!recorded && !force)
			throw workspaceFailure(
				`${root} は ${UNRECORDED}ため、削除しませんでした。中を確かめて、要らなければフォルダを手で削除してください。`,
			);
		await git.runtime.removeTree(root);
	}
}
