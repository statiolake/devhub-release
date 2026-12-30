/**
 * What a task's worktrees hold when its close or drop's cleanup reaches them
 * (docs/orchestrator.md, "Completion": the cleanup's hold), read from git, now
 * — never off a poll that may be a minute old, since what it finds decides
 * whether anything is discarded.
 * - Uncommitted and untracked files, as git writes them (`?? notes.md`, ` M
 *   src/a.ts`).
 * - Commits not pushed: a branch that tracks nothing, or whose upstream is
 *   gone, has none to count.
 * - Commits no branch has (HEAD detached, as in the middle of a rebase): the
 *   removal would lose them (`commitsOnNoBranch`).
 */

import { BRANCH_STAYS } from "../../model/verbCards.js";
import { othersWords } from "../../model/cutText.js";
import { branchCommand } from "../shell/gitReadings.js";
import { LeftoverWork } from "./taskEndings.js";
import {
	commitsOnNoBranch,
	readAhead,
	readBranch,
	readChanges,
} from "../shell/gitReadings.js";
import { type GitCommand, gitIn } from "../shell/git.js";
import type { Leftover } from "../../model/tasks.js";
import { CLEAN } from "../../model/closeInspection.js";
import {
	LOOSE_COMMITS,
	LOST_WITH_WORKTREE,
	UNCOMMITTED,
	UNPUSHED,
} from "../../model/workAtRisk.js";
import {
	isRecorded,
	readWorktreeFolder,
	UNRECORDED,
} from "../shell/worktreeFolder.js";
import { looseBeyondTold, type LooseTold } from "../../model/looseCommits.js";
import { countedWords } from "../../model/amounts.js";

export const LEFTOVER_LINES = 30;

/** As read now. */
export interface WorktreeLeftovers {
	readonly root: string;
	/**
	 * `git status` lines: files changed, added or untracked. Any, and its removal
	 * must force.
	 */
	readonly changed: number;
	/** Commits its branch is ahead of its upstream (0: none, or none tracked). */
	readonly ahead: number;
	/** None when detached. */
	readonly branch?: string;
	/** Commits no branch has. */
	readonly loose: number;
	/**
	 * One per thing; the commits no branch has only when there are more than the
	 * person was told of. Empty: nothing holds it.
	 */
	readonly left: readonly Leftover[];
}

/** Undefined: it was not read. */
export const filesLeft = (
	read: WorktreeLeftovers | undefined,
): boolean | undefined => read && read.changed > 0;

export interface WorktreeToRead {
	readonly root: string;
	readonly git: GitCommand;
	/** Absent: they were told of none. */
	readonly told?: LooseTold;
}

/**
 * One git has no record of any more (its removal took the record and left the
 * folder) cannot be read by git: that is what is left in it, never taken for
 * nothing.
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
			// Not counted, so said as the one thing it is: never as nothing.
			changed: 1,
			ahead: 0,
			loose: 0,
			left: [{ root, reason: `${UNRECORDED}（フォルダだけが残っている）` }],
		};
	const here = gitIn(git, root);
	const dirty = await readChanges(here);
	const branch = await readBranch(git, root);
	const ahead = await readAhead(git, root, branch);
	const shown = dirty.slice(0, LEFTOVER_LINES);
	const left = shown.map(({ said }) => ({ root, reason: said }));
	if (dirty.length > shown.length)
		left.push({
			root,
			reason: `${othersWords(dirty.length - shown.length)}（${UNCOMMITTED}）`,
		});
	if (ahead)
		left.push({
			root,
			reason: `${countedWords(UNPUSHED, ahead)}${branch === undefined ? "" : `（ブランチ ${branch}。worktree を消しても、${BRANCH_STAYS}）`}`,
		});
	const loose = await commitsOnNoBranch(here);
	left.push(...looseLeft(root, loose, told));
	return {
		root,
		changed: dirty.length,
		ahead: ahead ?? 0,
		...(branch === undefined ? {} : { branch }),
		loose,
		left,
	};
}

/** Nothing of those told of. */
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
					reason: `${countedWords(LOOSE_COMMITS, loose)}（${LOST_WITH_WORKTREE}ので、捨てる指定でも削除しない。「${branchCommand(root)}」でブランチに残す）`,
				},
			];
}

/** By root. */
export async function readTaskWorktrees(
	worktrees: readonly WorktreeToRead[],
): Promise<ReadonlyMap<string, WorktreeLeftovers>> {
	const read = new Map<string, WorktreeLeftovers>();
	for (const one of worktrees) read.set(one.root, await readLeftovers(one));
	return read;
}

/**
 * Checked before anything of the cleanup is done: what each holds, by root.
 * Work left in any throws `LeftoverWork` listing all of it; with `discard`,
 * listing what is not discarded, when any is.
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
