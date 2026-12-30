/**
 * Earlier sessions across a repository's worktrees: which checkouts a listing
 * reads, and where a session of another one is gone on with
 * (`docs/agent-gui.md`, "Resuming an earlier session").
 *
 * Where the CLI then finds the session is the CLI's own question, answered by
 * the caller: a Claude session whose folder moved is copied under the new one
 * (`carryClaudeSession`); Codex's `thread/resume` takes the directory it is
 * resumed in, and its TUI asks when that is not the one the thread ran in.
 */

import {
	worktreeSiblingPrefix,
	type WorktreeWanted,
	type WorktreeOnBranch,
	dashed,
} from "../../model/worktrees.js";
import type { RepositoryWorktrees } from "../agent/conversation/sessionReading.js";
import { listWorktrees, type ListedWorktree } from "./gitReadings.js";
import { saysNoRepository, type GitIn } from "./git.js";
import { workspaceFailure } from "../../model/failure.js";
import { failureReason } from "../failureReason.js";
import { baseName } from "../../model/pathNames.js";

/**
 * The checkouts of the repository a folder is in, by their real paths; nothing
 * when git says it is in none. Any other failure of git is refused with its
 * reason, never read as "no repository": that would leave the other worktrees'
 * sessions out without a word.
 */
export async function repositoryWorktrees(
	git: GitIn,
	removedOf: (mainWorktree: string) => readonly WorktreeOnBranch[] = () => [],
): Promise<RepositoryWorktrees | undefined> {
	let records: readonly ListedWorktree[];
	try {
		records = await listWorktrees(git);
	} catch (error: unknown) {
		if (saysNoRepository(error)) return undefined;
		throw workspaceFailure(
			`${git.folder} があるリポジトリのワークツリーを読み取れなかったため、ほかのワークツリーのセッションを一覧できません: ${failureReason(error, `the worktrees of ${git.folder} were not read`)}`,
		);
	}
	const main = records[0];
	if (main === undefined) return undefined;
	const real = async (path: string) =>
		git.runtime.realpath(path).catch(() => path);
	const worktrees = await Promise.all(
		records.map(async (record) => ({
			path: await real(record.path),
			...(record.branch === undefined ? {} : { branch: record.branch }),
		})),
	);
	return {
		worktrees,
		siblingPrefix: worktreeSiblingPrefix(worktrees[0]!.path),
		// One that is a worktree again is git's to say.
		removed: removedOf(worktrees[0]!.path).filter(
			(gone) => !worktrees.some((worktree) => worktree.path === gone.path),
		),
	};
}

/**
 * `repository` is a folder of the repository git is run in. The branch is
 * looked for in the repository as it is when the Workspace is opened, never as
 * the list that offered the row saw it.
 */
export function sessionWorktree(
	repository: string,
	worktree: WorktreeOnBranch,
): WorktreeWanted {
	return {
		clone: repository,
		work: { kind: "branch", create: true },
		branch: worktree.branch ?? folderBranch(worktree.path),
		folder: worktree.path,
	};
}

/**
 * The branch a worktree whose session recorded none is made again on: its
 * folder's name is DevHub's name for that work (`{repo}_{label}`).
 */
export function folderBranch(root: string): string {
	const name = dashed(baseName(root));
	return name.length > 0 ? name : "resumed";
}
