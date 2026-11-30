/**
 * Which repository a folder belongs to, for trust (`folderTrust.ts`).
 *
 * One `git rev-parse` in the folder, with absolute paths, answers it:
 *
 * - `--show-prefix`: where the folder is inside its worktree; empty at the
 *   worktree's top.
 * - `--git-dir` and `--git-common-dir`: the same in the main worktree, and
 *   `<common>/worktrees/<name>` beside it in a linked one. The common
 *   directory is what every worktree of a repository shares, so it is what
 *   the repository's trust is keyed by.
 * - `--show-toplevel`: the worktree's top.
 *
 * And for a folder below a worktree's top, whether `HEAD` has it
 * (`git cat-file -t HEAD:./`, a tree): a folder nobody committed to the
 * repository (an untracked checkout of something else, inside a dotfiles
 * repository at the home directory, say) is not vouched for by trusting
 * the repository, so it is asked about as itself.
 *
 * `--path-format=absolute` needs git 2.31 or newer; an older git's answer
 * is refused with that said, rather than read wrongly.
 */

import { NamedFailure, failureText } from "../../model/wire.js";
import { runGit, type GitCommand } from "../shell/git.js";

export type FolderIdentity =
	| {
			readonly kind: "repository";
			readonly commonDir: string;
			readonly gitDir: string;
			readonly toplevel: string;
			/** The folder is a worktree's top (`--show-prefix` is empty). */
			readonly top: boolean;
			/** `HEAD` has the folder: always true at the top. */
			readonly tracked: boolean;
	  }
	| { readonly kind: "none"; readonly reason: "not-a-repository" }
	| { readonly kind: "none"; readonly reason: "git-unavailable" };

/** Git saying the folder is in no repository, in its several wordings. */
const NOT_A_REPOSITORY =
	/not a git repository|Stopping at filesystem boundary/iu;

/**
 * What git says about `folder`. `command` undefined: the machine has no git
 * DevHub can run. Every failure but "not a repository" throws.
 */
export async function readFolderIdentity(
	command: GitCommand | undefined,
	folder: string,
): Promise<FolderIdentity> {
	if (command === undefined) {
		return { kind: "none", reason: "git-unavailable" };
	}
	let output: string;
	try {
		output = await runGit(
			command,
			[
				"rev-parse",
				"--path-format=absolute",
				"--show-prefix",
				"--git-dir",
				"--git-common-dir",
				"--show-toplevel",
			],
			{ cwd: folder },
		);
	} catch (error: unknown) {
		if (
			error instanceof NamedFailure &&
			NOT_A_REPOSITORY.test(failureText(error))
		) {
			return { kind: "none", reason: "not-a-repository" };
		}
		throw error;
	}
	return identityFrom(output, folder, async () => {
		try {
			const kind = await runGit(command, ["cat-file", "-t", "HEAD:./"], {
				cwd: folder,
			});
			return kind.trim() === "tree";
		} catch (error: unknown) {
			// Not in HEAD, or no HEAD yet: both are "nobody committed it".
			if (
				error instanceof NamedFailure &&
				/exists on disk, but not in|does not exist in|invalid object name|Not a valid object name/iu.test(
					failureText(error),
				)
			) {
				return false;
			}
			throw error;
		}
	});
}

/** `rev-parse`'s four lines, read strictly. Exported for its tests. */
export async function identityFrom(
	output: string,
	folder: string,
	tracked: () => Promise<boolean>,
): Promise<FolderIdentity> {
	const lines = output.replace(/\n$/u, "").split("\n");
	const [prefix, gitDir, commonDir, toplevel] = lines;
	if (
		lines.length !== 4 ||
		prefix === undefined ||
		gitDir === undefined ||
		commonDir === undefined ||
		toplevel === undefined ||
		![gitDir, commonDir, toplevel].every((path) => path.startsWith("/"))
	) {
		throw new Error(
			`git rev-parse in ${folder} answered ${JSON.stringify(output)}, not the four absolute lines asked for; DevHub needs git 2.31 or newer to tell which repository a folder is in`,
		);
	}
	const top = prefix === "";
	return {
		kind: "repository",
		commonDir,
		gitDir,
		toplevel,
		top,
		tracked: top ? true : await tracked(),
	};
}
