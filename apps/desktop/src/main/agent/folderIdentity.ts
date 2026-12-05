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
import {
	GIT_LIMITS,
	gitEnvironment,
	LOCAL_TIMEOUT_MS,
	runGit,
	type GitCommand,
} from "../shell/git.js";
import { OperationDeadline } from "../terminal/command.js";
import { CancellationToken } from "../terminal/ports.js";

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

/**
 * Git saying the folder is in no repository: its search went up to `/`
 * (`fatal: not a git repository (or any of the parent directories): .git`).
 * Every other failure (a `.git` that does not read, a repository not
 * safe to read, a git DevHub cannot run) is not "none" but cannot be told,
 * and throws; asked with `C` messages, so this wording is git's.
 */
const NOT_A_REPOSITORY = /\(or any of the parent directories\)/u;

/**
 * Git as trust asks it: messages in `C` (matched above), and a search that
 * crosses file systems, so a folder on a mount under a repository is in it,
 * as its git sees it when a person runs it there.
 */
function trustGit(command: GitCommand): GitCommand {
	return {
		...command,
		addedEnvironment: {
			...command.addedEnvironment,
			LC_ALL: "C",
			GIT_DISCOVERY_ACROSS_FILESYSTEM: "1",
		},
	};
}

/**
 * That `gitDir` is `toplevel`'s own (S2): a `.git` file can name any git
 * directory, a trusted repository's included, so what git found is held to
 * point back. The main work tree's is its `.git` directory, or one whose
 * `core.worktree` names it (a submodule's, which git sets; a
 * `--separate-git-dir` repository's only once a person sets it, since git
 * does not: without it, which repository the folder is in cannot be told,
 * and the refusal says `git config core.worktree <work tree>` would let it
 * be); a linked work tree's is `<common>/worktrees/<name>`, whose `gitdir`
 * file names a `.git` in it (relative to it, as git 2.48 may write it),
 * compared as a folder. A `.git`
 * that is a symbolic link is none of these: the checks would follow it to
 * the work tree it names, and lend a folder that one's identity. And the
 * folder asked about is in that work tree: a `.git` file naming a
 * submodule's git directory would otherwise give a folder anywhere that
 * submodule's identity. One that does not throws: which repository it is
 * in cannot be told.
 */
async function pointsBack(
	command: GitCommand,
	gitDir: string,
	commonDir: string,
	toplevel: string,
	asked: string,
): Promise<void> {
	const script = [
		"git=$1 g=$2 c=$3 t=$4",
		'd=$(cd "$5" && pwd -P) || { echo "the folder asked about does not read"; exit 0; }',
		'case $d in "$t"|"$t"/*) ;; *) echo "the folder asked about, $d, is not in that work tree"; exit 0 ;; esac',
		'if [ -L "$t/.git" ]; then echo "its .git is a symbolic link, which [ -ef ] would follow to another work tree\'s"; exit 0; fi',
		'if [ "$g" = "$c" ]; then',
		'  if [ "$g" -ef "$t/.git" ]; then echo ok; exit 0; fi',
		'  w=$("$git" --git-dir="$g" config --get core.worktree) || { echo "it has no core.worktree; if it is $t\x27s own, made with --separate-git-dir, git --git-dir=$g config core.worktree $t lets it be told"; exit 0; }',
		"  case $w in /*) ;; *) w=$g/$w ;; esac",
		'  if [ "$w" -ef "$t" ]; then echo ok; else echo "its core.worktree names $w"; fi',
		"else",
		'  case $g in "$c"/worktrees/*) ;; *) echo "it is not a linked work tree of $c"; exit 0 ;; esac',
		'  p=$(cat "$g/gitdir") || { echo "its gitdir file does not read"; exit 0; }',
		"  case $p in /*) ;; *) p=$g/$p ;; esac",
		'  case $p in */.git) ;; *) echo "its gitdir file names $p, which is no .git"; exit 0 ;; esac',
		// Compared as folders: a hard link of a linked work tree's .git
		// file is that file, to [ -ef ].
		'  if [ "${p%/.git}" -ef "$t" ]; then echo ok; else echo "its gitdir file names $p"; fi',
		"fi",
	].join("\n");
	const answer = await command.runtime.exec({
		argv: [
			"/bin/sh",
			"-c",
			script,
			"sh",
			command.git,
			gitDir,
			commonDir,
			toplevel,
			asked,
		],
		env: await gitEnvironment(command),
		deadline: OperationDeadline.in(LOCAL_TIMEOUT_MS),
		cancel: new CancellationToken(),
		limits: GIT_LIMITS,
	});
	const said = answer.stdout.toString("utf8").trim();
	if (answer.code === 0 && said === "ok") return;
	throw new Error(
		`${toplevel} names the git directory ${gitDir}, which is not its own (${said === "" ? `the check exited ${String(answer.code)}: ${answer.stderr.toString("utf8").trim()}` : said}), so which repository it is in cannot be told`,
	);
}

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
	const git = trustGit(command);
	let output: string;
	try {
		output = await runGit(
			git,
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
	const identity = await identityFrom(output, folder, async () => {
		try {
			const kind = await runGit(git, ["cat-file", "-t", "HEAD:./"], {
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
	if (identity.kind === "repository")
		await pointsBack(
			git,
			identity.gitDir,
			identity.commonDir,
			identity.toplevel,
			folder,
		);
	return identity;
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

/** The work tree a directory is in, for a program's place (`FolderTrust.programsCovered`). */
export type WorkTree =
	| {
			readonly kind: "repository";
			readonly commonDir: string;
			readonly toplevel: string;
	  }
	| { readonly kind: "none"; readonly reason: "not-a-repository" }
	| { readonly kind: "none"; readonly reason: "git-unavailable" };

/**
 * The work tree `directory` is in: one `git rev-parse`, and no `HEAD`
 * asked, since a program's place is judged by the work tree it is in,
 * tracked or not. Every failure but "not a repository" throws.
 */
export async function readWorkTree(
	command: GitCommand | undefined,
	directory: string,
): Promise<WorkTree> {
	if (command === undefined) return { kind: "none", reason: "git-unavailable" };
	const git = trustGit(command);
	let output: string;
	try {
		output = await runGit(
			git,
			[
				"rev-parse",
				"--path-format=absolute",
				"--git-dir",
				"--git-common-dir",
				"--show-toplevel",
			],
			{ cwd: directory },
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
	const lines = output.replace(/\n$/u, "").split("\n");
	const [gitDir, commonDir, toplevel] = lines;
	if (
		lines.length !== 3 ||
		gitDir === undefined ||
		commonDir === undefined ||
		toplevel === undefined ||
		![gitDir, commonDir, toplevel].every((path) => path.startsWith("/"))
	)
		throw new Error(
			`git rev-parse in ${directory} answered ${JSON.stringify(output)}, not the three absolute lines asked for; DevHub needs git 2.31 or newer to tell which repository a folder is in`,
		);
	await pointsBack(git, gitDir, commonDir, toplevel, directory);
	return { kind: "repository", commonDir, toplevel };
}
