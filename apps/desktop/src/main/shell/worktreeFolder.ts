/**
 * What a folder says about itself, before git is asked anything.
 *
 * Two facts live here, and they are here together because they are the same
 * kind of fact: read off the filesystem, about one path, with no repository
 * poll behind them.
 *
 * **Is it there.** A probe failing is not one answer. `ENOENT` and `ENOTDIR`
 * mean the folder is not there, which for a close is the state it was trying
 * to reach. Every *other* errno — `EACCES` on a parent whose permissions
 * changed, `EIO` on a failing disk, a dead network mount — means DevHub could
 * not find out, and a close that reads "could not find out" as "already gone"
 * deletes git's record of a worktree whose folder is still sitting there with
 * work in it, and reports success. So not-there is one answer and could-not-
 * look is a failure, and the errno and the path travel with it. That split is
 * the runtime's now (`Runtime.stat` answers `"absent"` or throws), which is
 * what lets the same rule hold for a folder on another machine.
 *
 * **Is it a worktree.** git's own list is not the authority, because the case
 * that matters is exactly the case where git's list is wrong: `git worktree
 * remove` can delete the administrative record and then fail to delete the
 * folder, after which git no longer lists a worktree and the folder is still
 * there for ever. The folder itself still says what it is — a linked worktree
 * has a `.git` *file* whose `gitdir:` points inside some repository's
 * `.git/worktrees/` — and that survives the record, which is why it is what
 * DevHub reads.
 */

import type { RootUnreadable } from "../../model/close.js";
import { readText } from "../runtime/wholeText.js";
import { join, resolve } from "node:path";
import {
	busy,
	CLEAN,
	LOOSE_COMMITS,
	type ResourceInspection,
} from "../../model/closeInspection.js";
import type { TaskWorktree } from "../../model/tasks.js";
import { readableShellWord } from "../../model/shellQuote.js";
import { RuntimeFileError, type Runtime } from "../runtime/runtime.js";
import { commitsOnNoBranch } from "./gitReadings.js";
import {
	pruneWorktrees,
	unlockWorktree,
	removeWorktree,
} from "./gitCheckouts.js";
import { workspaceFailure, plainReason } from "../../model/failure.js";
import { type GitCommand } from "./git.js";
import { failureReason } from "../failureReason.js";
import { gitdirLink, MAX_MARKER_BYTES } from "../runtime/gitDirectory.js";

/** The segment that makes a `gitdir:` an *administrative record for a linked worktree*. */
const WORKTREES_SEGMENT = "/.git/worktrees/";

/**
 * The errno in plain words, and as itself beside them, so a failure says what
 * the system did rather than invent.
 *
 * The runtime has already made the distinction this file is built on: not-there
 * is an answer (`"absent"`), and could-not-look is a `RuntimeFileError` with
 * the errno on it. Anything else that reaches here is not about the path.
 */
function unreadable(path: string, error: unknown): Error {
	if (error instanceof RuntimeFileError) {
		return workspaceFailure(
			`${path} を読み込めませんでした（${plainReason(error.code ?? "理由は分かりません")}）。`,
			error.code,
		);
	}
	return workspaceFailure(
		`${path} を読み込めませんでした（${failureReason(error, `${path} was not looked at`)}）。`,
	);
}

/**
 * Whether a workbench could be opened in `folder`: it exists, and is a folder.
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
	const cut = gitdir.indexOf(WORKTREES_SEGMENT);
	if (cut <= 0) return undefined;
	return { root: folder, mainWorktree: gitdir.slice(0, cut), gitdir };
}

/** The command that gives the commits no branch has in `root` one. */
export function branchCommand(root: string): string {
	return `git -C ${readableShellWord(root)} branch <ブランチ名>`;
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
export async function looseCommitsIn(
	command: GitCommand,
	root: string,
): Promise<number> {
	const folder = await readWorktreeFolder(command.runtime, root);
	return (await isRecorded(command, folder))
		? commitsOnNoBranch(command, root)
		: 0;
}

/** The commits no branch has that somebody was told go with a worktree. */
export type LooseTold = Exclude<ResourceInspection, { kind: "unknown" }>;

/** What the person deleting a task was told of worktree `one`'s. */
export function looseTold({
	looseTold = 0,
}: Pick<TaskWorktree, "looseTold">): LooseTold {
	return looseTold === 0 ? CLEAN : busy(looseTold);
}

/**
 * Of a worktree's `commits` no branch has, as counted now, those that keep
 * it: all of them where there are more than whoever asked was `told` of, for
 * nothing says which are the new ones; else none.
 *
 * It judges a count. Where there is none, each asker answers for itself, and
 * they differ: a reading that failed keeps the worktree, but whoever was told
 * that it failed and went on is not refused for it (`refuseUntoldCommits`).
 */
export function looseBeyondTold(commits: number, told: LooseTold): number {
	return commits > (told.kind === "busy" ? told.count : 0) ? commits : 0;
}

/**
 * Refuse to remove worktree `root` with more commits no branch has than
 * whoever asked was told (`told`) go with it. Nobody but the person is told
 * of any, closing it in the window (`WorkspaceClosing.inspection`) or deleting
 * its task with it (`TaskWorktree.looseTold`); told that they could not be
 * read, they are not read again to refuse.
 */
export async function refuseUntoldCommits(
	command: GitCommand,
	root: string,
	told: ResourceInspection,
): Promise<void> {
	if (told.kind === "unknown") return;
	const commits = looseBeyondTold(await looseCommitsIn(command, root), told);
	if (commits > 0) throw workspaceFailure(looseCommitsKeepIt(root, commits));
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
 * Why a workbench cannot be opened in `folder`, or `undefined` if it can.
 *
 * The same errno rule as `folderIsDirectory`, answering in the vocabulary the
 * workspace's `unavailable` state uses, because the caller's job is to put the
 * reason into the model rather than to fail. `root_missing` offers Locate…;
 * `root_inaccessible` does not, because the folder is exactly where it was.
 */
export async function folderUnreadableReason(
	runtime: Runtime,
	folder: string,
): Promise<RootUnreadable | undefined> {
	try {
		return (await runtime.stat(folder)) === "directory"
			? undefined
			: "root_missing";
	} catch {
		// Not a swallow: every failure the runtime raises for a path is
		// "DevHub could not look", and that is one of the two answers this
		// function exists to give. Which errno it was does not change the
		// offer — `root_inaccessible` deliberately does not offer Locate…,
		// because the folder is exactly where it was.
		return "root_inaccessible";
	}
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
 *     `worktree add` on that path refuse. So: prune.
 *   - **The folder is there.** `git worktree remove`, forcing only if the
 *     person was asked about what would be destroyed. git is the authority on
 *     whether there is work in it; DevHub's idea of "clean" is a poll up to a
 *     minute old.
 *   - **git removed its record and then failed.** Now nothing in `git worktree
 *     list` remembers this folder was a worktree, so no retry would ever touch
 *     it and it stays for ever. The folder still says what it is, so DevHub
 *     finishes what git started — prune the record, delete the folder — but
 *     only for a folder whose `.git` file names *this* repository, and only
 *     because the answer was to delete: the forced one, where the record was
 *     gone before, since nothing can say then what is left in the folder.
 *
 * Commits no branch has go only where the person was told of them (`told`,
 * `refuseUntoldCommits`): everybody else is told that branches and their
 * commits stay, and a name for them is one command.
 *
 * A folder that cannot be *read* is none of these. It throws, with the errno,
 * so the close stops at this step and says so.
 */
export async function disposeWorktreeFolder(
	command: GitCommand,
	mainWorktree: string,
	root: string,
	force: boolean,
	told: ResourceInspection = CLEAN,
): Promise<void> {
	// Read first, and from the folder: this is the claim that survives a
	// half-finished `git worktree remove`, and it is the only thing that
	// authorises the fallback to delete anything.
	const folder = await readWorktreeFolder(command.runtime, root);
	const recorded = await isRecorded(command, folder);
	await refuseUntoldCommits(command, root, told);
	// DevHub locks the worktrees it creates; a lock stops both remove and prune.
	await unlockWorktree(command, mainWorktree, root);
	if (!(await folderIsDirectory(command.runtime, root))) {
		await pruneWorktrees(command, mainWorktree);
		return;
	}
	try {
		await removeWorktree(command, mainWorktree, root, force);
		return;
	} catch (error: unknown) {
		// Only one refusal is DevHub's to overrule, and it is the one that is
		// not about the work: git has no record left to remove. Every other
		// refusal — "contains modified or untracked files" above all — is git
		// standing between somebody and work they cannot get back, and taking
		// the folder anyway would make `--force` mean nothing.
		if (!isWorktreeOf(folder, mainWorktree)) throw error;
		if (await folderIsDirectory(command.runtime, folder.gitdir)) throw error;
		// The record this call began with: git had read the folder as clean
		// before it took that. One gone before it says nothing of what is left.
		if (!recorded && !force)
			throw workspaceFailure(
				`${root} は ${UNRECORDED}ため、削除しませんでした。中を確かめて、要らなければフォルダを手で削除してください。`,
			);
		await pruneWorktrees(command, mainWorktree);
		await command.runtime.removeTree(root);
	}
}
