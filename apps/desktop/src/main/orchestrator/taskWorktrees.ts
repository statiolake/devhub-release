/**
 * What a task's worktrees hold when its close or drop's cleanup reaches
 * them (docs/orchestrator.md, "Completion": the cleanup's hold), read
 * from git, now — never off a poll that may be a minute old, since what it
 * finds decides whether anything is discarded.
 *
 * - Uncommitted and untracked files: `git status --porcelain`, as git
 *   writes them (`?? notes.md`, ` M src/a.ts`), at most `LEFTOVER_LINES`
 *   a worktree and the rest counted.
 * - Commits not pushed: how far its branch is ahead of its upstream
 *   (`readAhead`, the poll's own reading); a branch that tracks nothing,
 *   or whose upstream is gone, has none to count. They are never lost by
 *   a removal: the branch is kept (`disposeWorktreeFolder`).
 * - Commits no branch has (HEAD detached, as in the middle of a rebase):
 *   the removal would lose them (`commitsOnNoBranch`).
 *
 * Work left refuses the cleanup (`LeftoverWork`) unless the leader said
 * to discard it (`task cleanup --discard`). Commits no branch has refuse
 * that too, until a branch has them, but for those the person was told of
 * when they deleted the task with its worktrees (`TaskWorktree.looseTold`).
 */

import { LeftoverWork } from "./taskEndings.js";
import {
	commitsOnNoBranch,
	readAhead,
	readBranch,
	readChanges,
} from "../shell/gitReadings.js";
import { type GitCommand } from "../shell/git.js";
import type { Leftover } from "../../model/tasks.js";
import {
	CLEAN,
	countedWords,
	LOOSE_COMMITS,
} from "../../model/closeInspection.js";
import {
	branchCommand,
	isRecorded,
	readWorktreeFolder,
	UNRECORDED,
} from "../shell/worktreeFolder.js";
import { looseBeyondTold, type LooseTold } from "../../model/looseCommits.js";

/** How many `git status` lines of one worktree are listed; the rest are counted. */
export const LEFTOVER_LINES = 30;

/** What a worktree's files changed, added or untracked are called. */
export const CHANGES = "コミットしていない変更";
/** And its branch's commits its upstream has not. */
export const UNPUSHED = "push していないコミット";

/** One worktree as read now: whether files are left in it, and what is left. */
export interface WorktreeLeftovers {
	readonly root: string;
	/** Uncommitted or untracked files are in it: its removal must force. */
	readonly dirty: boolean;
	/** How many `git status` lines: files changed, added or untracked. */
	readonly changed: number;
	/** How many commits its branch is ahead of its upstream (0: none, or none tracked). */
	readonly ahead: number;
	/** The branch it is on; none when detached. */
	readonly branch?: string;
	/** How many commits no branch has are in it. */
	readonly loose: number;
	/**
	 * What is left, one per thing; the commits no
	 * branch has only when there are more than the person was told of
	 * (`looseBeyondTold`). Empty: nothing holds it.
	 */
	readonly left: readonly Leftover[];
}

/** A worktree to read. */
export interface WorktreeToRead {
	readonly root: string;
	readonly git: GitCommand;
	/** The commits no branch has the person was told of; absent: of none. */
	readonly told?: LooseTold;
}

/**
 * Worktree `root`, read now (`WorktreeLeftovers`). One git has no record of
 * any more (its removal took the record and left the folder) cannot be read
 * by git: that is what is left in it, never taken for nothing.
 */
export async function readLeftovers({
	git,
	root,
	told = CLEAN,
}: WorktreeToRead): Promise<WorktreeLeftovers> {
	const folder = await readWorktreeFolder(git.runtime, root);
	if (folder !== undefined && !(await isRecorded(git, folder)))
		return {
			root,
			dirty: true,
			// Not counted, so said as the one thing it is: never as nothing.
			changed: 1,
			ahead: 0,
			loose: 0,
			left: [{ root, reason: `${UNRECORDED}（フォルダだけが残っている）` }],
		};
	const dirty = await readChanges(git, root);
	const branch = await readBranch(git, root);
	const ahead = await readAhead(git, root, branch);
	const shown = dirty.slice(0, LEFTOVER_LINES);
	const left = shown.map((line) => ({ root, reason: line.trimEnd() }));
	if (dirty.length > shown.length)
		left.push({
			root,
			reason: `ほか ${String(dirty.length - shown.length)} 件（${CHANGES}）`,
		});
	if (ahead)
		left.push({
			root,
			reason: `${countedWords(UNPUSHED, ahead)}${branch === undefined ? "" : `（ブランチ ${branch}。worktree を消してもブランチとコミットは残る）`}`,
		});
	const loose = await commitsOnNoBranch(git, root);
	left.push(...looseLeft(root, loose, told));
	return {
		root,
		dirty: dirty.length > 0,
		changed: dirty.length,
		ahead: ahead ?? 0,
		...(branch === undefined ? {} : { branch }),
		loose,
		left,
	};
}

/** What is said of a worktree's commits no branch has: nothing of those told of. */
function looseLeft(
	root: string,
	loose: number,
	told: LooseTold,
): readonly Leftover[] {
	return looseBeyondTold(loose, told) === 0
		? []
		: [
				{
					root,
					reason: `${countedWords(LOOSE_COMMITS, loose)}（worktree と一緒に失われるので、捨てる指定でも削除しない。「${branchCommand(root)}」でブランチに残す）`,
				},
			];
}

/** What each of the task's worktrees holds, by root. */
export async function readTaskWorktrees(
	worktrees: readonly WorktreeToRead[],
): Promise<ReadonlyMap<string, WorktreeLeftovers>> {
	const read = new Map<string, WorktreeLeftovers>();
	for (const one of worktrees) read.set(one.root, await readLeftovers(one));
	return read;
}

/**
 * The task's worktrees checked before anything of the cleanup is done:
 * what each holds, by root. Work left in any throws `LeftoverWork` listing
 * all of it; with `discard`, listing what is not discarded, when any is.
 */
export async function checkTaskWorktrees(
	worktrees: readonly WorktreeToRead[],
	discard: boolean,
): Promise<ReadonlyMap<string, WorktreeLeftovers>> {
	const read = await readTaskWorktrees(worktrees);
	const leftovers = worktrees.flatMap(({ root, told = CLEAN }) => {
		const one = read.get(root)!;
		return discard ? looseLeft(root, one.loose, told) : one.left;
	});
	if (leftovers.length > 0) throw new LeftoverWork(leftovers);
	return read;
}
