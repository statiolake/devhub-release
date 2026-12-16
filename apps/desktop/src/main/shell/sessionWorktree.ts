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
 *   because git gives a branch one folder. A branch that is gone (here and on
 *   every remote) is cut again from the default branch under its name, and a
 *   session that recorded no branch gets one named for its folder, cut the
 *   same way: the conversation goes on, and its Agent puts the work back on
 *   it. Whatever was on the old branch and nowhere else is not brought back.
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
	ensureWorktree,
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
	removedOf: (mainWorktree: string) => readonly {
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
 * the list was asked for. The branch is looked for in the repository as it
 * is now, never as the list that offered the row saw it.
 */
export async function resumeFolder(
	command: GitCommand,
	repository: string,
	worktree: SessionWorktreeTarget,
): Promise<string> {
	if ((await command.runtime.stat(worktree.root)) === "directory") {
		return worktree.root;
	}
	return ensureWorktree(
		command,
		repository,
		// Its own branch where it is, here or on a remote; else a new one
		// from the default branch.
		{ kind: "branch", create: true },
		worktree.branch ?? folderBranch(worktree.root),
		{ preferredDirectory: worktree.root },
	);
}

/**
 * The branch a removed worktree whose session recorded none is made again
 * on: its folder's name, which is DevHub's name for that work
 * (`{repo}_{label}`), every character a branch name would trip on turned
 * into `-`.
 */
export function folderBranch(root: string): string {
	const trimmed = root.replace(/\/+$/u, "");
	const name = trimmed
		.slice(trimmed.lastIndexOf("/") + 1)
		.replace(/[^A-Za-z0-9._-]+/gu, "-")
		.replace(/^[-.]+|[-.]+$/gu, "");
	return name.length > 0 ? name : "resumed";
}
