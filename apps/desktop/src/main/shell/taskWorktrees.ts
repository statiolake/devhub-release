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
 *
 * Work left refuses the cleanup (`LeftoverWork`) unless the leader said
 * to discard it (`task cleanup --discard`).
 */

import { LeftoverWork } from "../orchestrator/orchestratorService.js";
import { readAhead, runGit, type GitCommand } from "./git.js";

/** How many `git status` lines of one worktree are listed; the rest are counted. */
export const LEFTOVER_LINES = 30;

/** One worktree as read now: whether files are left in it, and what is left. */
export interface WorktreeLeftovers {
	/** Uncommitted or untracked files are in it: its removal must force. */
	readonly dirty: boolean;
	/** How many `git status` lines: files changed, added or untracked. */
	readonly changed: number;
	/** How many commits its branch is ahead of its upstream (0: none, or none tracked). */
	readonly ahead: number;
	/** The branch it is on; none when detached. */
	readonly branch?: string;
	/** What is left, a line per thing, the worktree's root first. */
	readonly lines: readonly string[];
}

/** Worktree `root`, read now (`WorktreeLeftovers`). */
export async function readLeftovers(
	git: GitCommand,
	root: string,
): Promise<WorktreeLeftovers> {
	const dirty = (await runGit(git, ["status", "--porcelain"], { cwd: root }))
		.split("\n")
		.filter((line) => line.trim().length > 0);
	const branch =
		(await runGit(git, ["branch", "--show-current"], { cwd: root })).trim() ||
		undefined;
	const ahead = await readAhead(git, root, branch);
	const shown = dirty.slice(0, LEFTOVER_LINES);
	const lines = shown.map((line) => `${root}: ${line.trimEnd()}`);
	if (dirty.length > shown.length)
		lines.push(
			`${root}: ほか ${String(dirty.length - shown.length)} 件 (コミットしていない変更)`,
		);
	if (ahead !== undefined && ahead > 0)
		lines.push(
			`${root}: push していないコミット ${String(ahead)} 件${branch === undefined ? "" : ` (ブランチ ${branch}。worktree を消してもブランチとコミットは残る)`}`,
		);
	return {
		dirty: dirty.length > 0,
		changed: dirty.length,
		ahead: ahead ?? 0,
		...(branch === undefined ? {} : { branch }),
		lines,
	};
}

/**
 * The task's worktrees checked before anything of the cleanup is done:
 * what each holds, by root. Work left in any throws `LeftoverWork` listing
 * all of it, unless `discard`.
 */
export async function checkTaskWorktrees(
	worktrees: readonly { readonly root: string; readonly git: GitCommand }[],
	discard: boolean,
): Promise<ReadonlyMap<string, WorktreeLeftovers>> {
	const read = new Map<string, WorktreeLeftovers>();
	for (const { root, git } of worktrees)
		read.set(root, await readLeftovers(git, root));
	const leftovers = [...read.values()].flatMap((one) => one.lines);
	if (leftovers.length > 0 && !discard) throw new LeftoverWork(leftovers);
	return read;
}
