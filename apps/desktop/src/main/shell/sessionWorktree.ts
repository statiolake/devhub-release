/**
 * Earlier sessions across a repository's worktrees: which checkouts a
 * listing reads, and where a session of another one is gone on with.
 *
 * A session is its checkout's work, on its branch, so the resume lists of a
 * Workspace offer the sessions of every worktree of its repository — each
 * labelled with its branch — and choosing one goes back to *that* checkout
 * rather than resuming somebody's feature branch conversation in `main`:
 *
 * - **The worktree is there.** Its folder is the place: its Workspace is
 *   opened, or focused when it is open already, and the Agent starts there.
 * - **The worktree was removed.** It is made again on the branch the session
 *   was on, at the folder it was in when that path is free (`ensureWorktree`'s
 *   `preferredDirectory`) — which is where the CLIs look for it — and at
 *   DevHub's usual name for a branch's worktree otherwise. A branch that is
 *   checked out somewhere already is gone on with in that worktree instead,
 *   because git gives a branch one folder. A session that recorded no branch,
 *   or whose branch is gone too, has nothing to make again: its row says so
 *   and is not offered, and choosing it all the same (the branch went after
 *   the list was drawn) is refused before anything is opened
 *   (`ResumeRefused`).
 *
 * Where the CLI then finds the session is the CLI's own question, answered by
 * the caller: Claude keeps a session under the directory it ran in, so one
 * whose folder moved is copied under the new one (`carryClaudeSession`);
 * Codex's `thread/resume` takes the directory it is resumed in, and its TUI
 * asks itself when that is not the one the thread ran in.
 */

import { failureText } from "../../model/wire.js";
import { worktreeSiblingPrefix } from "../../model/worktrees.js";
import type { RepositoryWorktrees } from "../agent/conversation/resume.js";
import {
	lostWorktree,
	ResumeRefused,
	worktreeLost,
} from "../../model/resumeObstacle.js";
import {
	ensureWorktree,
	visibleBranches,
	parseWorktrees,
	runGit,
	saysNoRepository,
	workspaceFailure,
	type GitCommand,
} from "./git.js";

/**
 * The checkouts of the repository `root` is in, by their real paths, or
 * nothing when git says it is in none: the listing then reads the folder's
 * own sessions. Any other failure of git is refused with git's reason, never
 * read as "no repository": that would list this folder's sessions alone, the
 * other worktrees' missing without a word.
 */
export async function repositoryWorktrees(
	command: GitCommand,
	root: string,
	/**
	 * The worktrees DevHub removed from the clone whose main worktree is
	 * given (`model/removedWorktrees.ts`); none when nobody remembers.
	 */
	removedOf: (
		mainWorktree: string,
	) => readonly {
		readonly path: string;
		readonly branch?: string;
	}[] = () => [],
): Promise<RepositoryWorktrees | undefined> {
	let output: string;
	try {
		output = await runGit(command, ["worktree", "list", "--porcelain"], {
			cwd: root,
		});
	} catch (error: unknown) {
		if (saysNoRepository(error)) return undefined;
		throw workspaceFailure(
			`${root} があるリポジトリのワークツリーを読み取れなかったため、ほかのワークツリーのセッションを一覧できません: ${failureText(error)}`,
		);
	}
	const records = parseWorktrees(output);
	const main = records[0];
	if (main === undefined) return undefined;
	const real = async (path: string) =>
		command.runtime.realpath(path).catch(() => path);
	const worktrees = await Promise.all(
		records.map(async (record) => ({
			path: await real(record.path),
			...(record.branch === undefined ? {} : { branch: record.branch }),
		})),
	);
	return {
		worktrees,
		siblingPrefix: worktreeSiblingPrefix(worktrees[0]!.path),
		// One that is a worktree again is git's to say, not the record's.
		removed: removedOf(worktrees[0]!.path).filter(
			(gone) => !worktrees.some((worktree) => worktree.path === gone.path),
		),
		branches: await visibleBranches(command, root),
	};
}

/** The worktree a listed session ran in, as `PastSession.worktree` says it. */
export interface SessionWorktreeTarget {
	readonly root: string;
	readonly branch?: string;
}

/**
 * The folder a session of another worktree is gone on with in: its own when
 * it is still there, or its worktree made again (see the top of this file).
 * `repository` is a folder of the repository git is run in — the Workspace
 * the list was asked for.
 *
 * What the making needs is asked first, of the repository as it is now (the
 * list the row came from may be old): a worktree that cannot be made again
 * is a `ResumeRefused`, and nothing has been touched.
 */
export async function resumeFolder(
	command: GitCommand,
	repository: string,
	worktree: SessionWorktreeTarget,
): Promise<string> {
	if ((await command.runtime.stat(worktree.root)) === "directory") {
		return worktree.root;
	}
	const branch = worktree.branch;
	const lost =
		branch === undefined
			? "branch_unrecorded"
			: worktreeLost(branch, await visibleBranches(command, repository));
	if (branch === undefined || lost !== undefined)
		throw new ResumeRefused(
			lostWorktree(lost ?? "branch_unrecorded", worktree),
		);
	return ensureWorktree(command, repository, { kind: "branch" }, branch, {
		preferredDirectory: worktree.root,
	});
}
