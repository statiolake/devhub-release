/**
 * What git says of a repository: its branches, its worktrees, its remotes, and
 * where a folder stands among them. Nothing here changes anything.
 *
 * Each question is asked in one place, and every reader of its answer asks it
 * there. Whether "there is no repository" is an answer or a failure is each
 * question's own to say (`askGit`, `git.ts`).
 */

import { isLinkedWorktree } from "../runtime/worktreeMount.js";
import { numberTyped } from "../../model/numberTyped.js";
import type { Branch } from "../../model/branch.js";
import {
	CHECKOUT_ARGUMENTS,
	notAsAsked,
	readCheckoutAnswer,
	readTopAnswer,
	TOP_ARGUMENTS,
} from "./folderInGit.js";
import {
	issueFromBranch,
	type BranchIssue,
	repositoryName,
} from "../../model/github.js";
import { CancellationToken } from "../terminal/ports.js";
import { pastOutsiders, type OutsideWait } from "./gitContention.js";
import { gitHubRemote, remoteIdentity } from "../../model/remoteIdentity.js";
import type { RemoteIdentity } from "../../model/location.js";
import { DomainError } from "../../model/domainError.js";
import {
	failureText,
	NamedFailure,
	workspaceFailure,
	isCancellation,
} from "../../model/failure.js";
import {
	type GitCommand,
	runGit,
	askGit,
	askGitWhole,
	saysNoRepository,
	mayBeCut,
} from "./git.js";
import type {
	GitChanges,
	GitFileChange,
	GitFileState,
} from "../../model/gitChanges.js";
import { saidLines } from "../../model/cutText.js";

const BRANCHES = "refs/heads/";

/** A local branch by its whole name: a tag of the same name is never taken for it. */
export const branchRef = (branch: string): string => `${BRANCHES}${branch}`;

/** The local branch `ref` is; undefined for a ref of another kind. */
const branchOfRef = (ref: string): string | undefined =>
	ref.startsWith(BRANCHES) ? ref.slice(BRANCHES.length) : undefined;

/** What DevHub knows about the repository a workspace sits in. */
export interface RepositoryFacts {
	/** Every checkout git lists, the main one first. */
	readonly worktrees: readonly ListedWorktree[];
	/** The main worktree, whichever worktree was asked. */
	readonly mainWorktree: string;
	/**
	 * The root of the checkout the directory is *in*.
	 *
	 * The same as `mainWorktree` for the repository itself, and a different path
	 * for one of its worktrees — so the two together are what says which of the
	 * two a directory belongs to.
	 *
	 * Read separately from the asked-for directory, because that directory is
	 * often neither: a workspace opened at `repo/packages/app` is a subdirectory,
	 * and comparing *it* to `mainWorktree` says "not the main worktree", which is
	 * true and is not the question. That comparison is what made a plain
	 * subdirectory read as a worktree, and offered to remove it as one.
	 */
	readonly worktree: string;
	/** The branch checked out here, or nothing when the head is detached. */
	readonly branch: string | undefined;
	/**
	 * The checkout has no commits yet.
	 *
	 * A clone of an empty repository is a real repository in a real state, and
	 * not a failure: `git clone` prints a warning and exits zero, and the person
	 * who has just made a repository on GitHub and cloned it is exactly the
	 * person this happens to. It is a field rather than an absence because every
	 * question that is answered differently here — what the row says, whether a
	 * worktree can be cut from it, whether a status poll is worth running — is
	 * answered by asking *this*, and a `branch` with no commit under it is
	 * otherwise indistinguishable from a branch with one.
	 */
	readonly unborn: boolean;
	/**
	 * What this branch is called on the remote it is pushed to.
	 *
	 * Not always the local name. `git push origin HEAD:release-2` and a
	 * `branch.<name>.merge` written by hand both leave a branch whose local and
	 * remote names differ, and a pull request's head is the *remote* one — so
	 * searching for pull requests by the local name finds nothing at all for
	 * exactly the people who set this up deliberately.
	 *
	 * `%(push)` is git's own answer to "where does this branch push to", so it
	 * follows `push.default`, `remote.pushDefault` and
	 * `branch.<name>.pushRemote` without any of them being read here — but it is
	 * empty under the default `push.default=simple` for exactly the branches
	 * this field exists for, because `simple` refuses to push a branch whose
	 * remote name differs from its local one. So `%(upstream)` answers when
	 * `%(push)` does not: the branch is tracking `origin/release-2`, and
	 * `release-2` is what a pull request from it is headed by.
	 *
	 * Push first and upstream second, never the other way round: in the fork
	 * layout `gh repo fork` sets up, the upstream is `upstream/main` and the
	 * push destination is `origin/feature`. Reading upstream first would answer
	 * `main` — the trunk of somebody else's repository — for every branch in
	 * every fork.
	 *
	 * The upstream is only taken when it is a branch of `origin` other than
	 * `origin`'s default branch: a branch tracking the trunk it was started
	 * from is not pushed there, and a branch of another remote is not the
	 * owner's head. See `remoteBranchOf`.
	 *
	 * Absent when the branch has neither — nobody has pushed it and it tracks
	 * nothing — and the caller falls back to the local name, which is what the
	 * branch will be called the first time somebody pushes it.
	 */
	readonly pushBranch: string | undefined;
	/** `origin`, normalised so an HTTPS and an SSH clone compare equal. */
	readonly remote: RemoteIdentity | undefined;
	/**
	 * What `origin` says its default branch is, when the clone knows.
	 *
	 * `refs/remotes/origin/HEAD`, which a normal clone sets and a repository
	 * somebody built up by hand may not have. Absent is *not knowing*, and the
	 * one thing that reads it treats not knowing as a reason to stay quiet: it
	 * decides whether this branch is the trunk, and offering to open a pull
	 * request from the trunk is a button that cannot do anything useful.
	 */
	readonly defaultBranch: string | undefined;
	/**
	 * `upstream`, when the clone has one — the repository this one was forked
	 * from, by the name `gh repo fork` gives it.
	 *
	 * Read because Issues and pull requests do not live where the branch does in
	 * a fork. `origin` is the person's own fork: its Issues are either turned off
	 * or independently numbered, so `#128` in a branch name means an Issue in
	 * `upstream` and asking `origin` about it answers about the wrong repository
	 * or about nothing at all.
	 */
	readonly upstream: RemoteIdentity | undefined;
}

/**
 * The branch checked out in `directory`, in one command: the one way DevHub
 * asks git for it.
 *
 * `undefined` is no branch to report: this is not a repository, or the head is
 * detached. A checkout with no commits yet has one, and it is named.
 *
 * `branch --show-current` and not `rev-parse --abbrev-ref HEAD`, which asks
 * about a commit (fatal where there is none) and calls a branch that has a
 * tag's name `heads/v1`, which is no branch's name.
 */
export async function readBranch(
	command: GitCommand,
	directory: string,
	cancel?: CancellationToken,
): Promise<string | undefined> {
	const branch = await askGit(
		command,
		["branch", "--show-current"],
		directory,
		cancel,
	);
	return branch === undefined || branch.length === 0 ? undefined : branch;
}

/**
 * What git is asked for what is changed and not committed. Untracked files
 * are asked for by name: the person's own `status.showUntrackedFiles = no`
 * would otherwise leave them out without a word.
 *
 * `--no-optional-locks`: it is asked while the person or an Agent works in
 * the same repository, and writing the index would be in their way, and
 * would be seen as a change of its own (`headWatcher.ts`).
 */
const STATUS = [
	"--no-optional-locks",
	"status",
	"--untracked-files=normal",
] as const;

/**
 * Is there work here that removing this folder would destroy?
 *
 * `git status --porcelain` with untracked files included, because an untracked
 * file is work too: it is the thing somebody has written and not yet added, and
 * a folder deleted out from under it is the one way to lose it with no reflog
 * to go back to.
 *
 * `undefined` means DevHub could not tell — git would not answer — which is
 * deliberately different from "clean". Nothing destructive is offered on a
 * maybe.
 */
export async function readDirty(
	command: GitCommand,
	directory: string,
): Promise<boolean | undefined> {
	return readChanges(command, directory).then(
		(changes) => changes.length > 0,
		() => undefined,
	);
}

/**
 * What is changed in this checkout and not committed, untracked files
 * included: a line of `git status --porcelain` each, its two letters first. A
 * git that does not answer is thrown.
 */
export async function readChanges(
	command: GitCommand,
	directory: string,
): Promise<readonly string[]> {
	const status = await runGit(command, [...STATUS, "--porcelain"], {
		cwd: directory,
	});
	return status.split("\n").filter((line) => line.trim().length > 0);
}

/** More changed files than this are not listed: what shows them could show nothing of it. */
const MAX_CHANGED_FILES = 20_000;

/**
 * What is changed in the checkout `directory` is in, file by file; nothing:
 * it is in no repository. A git that does not answer is thrown, and so are
 * more changes than are read (`GIT_LIMITS` cuts an answer without a word,
 * and part of a list would say of the rest that it is unchanged).
 */
export async function readGitChanges(
	command: GitCommand,
	directory: string,
): Promise<GitChanges | undefined> {
	const where = await standing(command, directory, IN_WORK_TREE);
	if (where === undefined) return undefined;
	const status = await runGit(
		command,
		[...STATUS, "--porcelain=v2", "--branch", "-z"],
		{ cwd: directory },
	);
	const tooMany = () =>
		workspaceFailure(
			"変更されたファイルが多すぎるため、Git の変更を表示できません。",
		);
	if (mayBeCut(status)) throw tooMany();
	const changes = parseGitChanges(status);
	if (changes.files.length > MAX_CHANGED_FILES) throw tooMany();
	return { top: topOf(directory, where), ...changes };
}

/**
 * The checkout's root as `directory` is spelt: git answers with real paths,
 * and what is shown knows the Workspace's folder by its own.
 */
function topOf(directory: string, where: WorkTreeTop): string {
	const prefix = where.prefix.replace(/\/$/u, "");
	if (prefix === "") return directory;
	return directory.endsWith(`/${prefix}`)
		? directory.slice(0, -prefix.length - 1) || "/"
		: where.toplevel;
}

type WorkTreeTop = NonNullable<ReturnType<typeof readTopAnswer>>;

const IN_WORK_TREE = { asks: TOP_ARGUMENTS, read: readTopAnswer };
const IN_REPOSITORY = { asks: CHECKOUT_ARGUMENTS, read: readCheckoutAnswer };

/**
 * Where `directory` stands in git (`folderInGit.ts`), or nothing when it is in
 * no repository. An answer that does not read is thrown, as every other
 * failure.
 */
async function standing<Place>(
	command: GitCommand,
	directory: string,
	{
		asks,
		read,
	}: {
		readonly asks: readonly string[];
		readonly read: (output: string) => Place | undefined;
	},
	cancel?: CancellationToken,
): Promise<Place | undefined> {
	const output = await askGitWhole(command, asks, directory, cancel);
	if (output === undefined) return undefined;
	const place = read(output);
	if (place === undefined) throw notAsAsked(output, command.runtime, directory);
	return place;
}

/** `git status --porcelain=v2 --branch -z`, read. */
export function parseGitChanges(status: string): Omit<GitChanges, "top"> {
	const files: GitFileChange[] = [];
	let head: string | undefined;
	const records = status.split("\0");
	for (let i = 0; i < records.length; i += 1) {
		const record = records[i] ?? "";
		/** What follows the record's first `n` words: a path, spaces and all. */
		const after = (n: number) => record.split(" ").slice(n).join(" ");
		const word = (n: number) => record.split(" ")[n] ?? "";
		switch (record[0]) {
			case "#":
				if (word(1) === "branch.oid" && word(2) !== "(initial)") head = word(2);
				break;
			case "1":
				files.push({
					path: after(8),
					state: stateOf(word(1)),
					...indexed(word(7)),
				});
				break;
			case "2":
				files.push({ path: after(9), state: "renamed", ...indexed(word(7)) });
				// Where it was, a record of its own.
				i += 1;
				break;
			case "u":
				files.push({ path: after(10), state: "conflict" });
				break;
			case "?":
				files.push({
					path: after(1).replace(/\/$/u, ""),
					state: "untracked",
				});
				break;
		}
	}
	return { ...(head === undefined ? {} : { head }), files };
}

function stateOf(xy: string): GitFileState {
	if (xy.includes("D")) return "deleted";
	return xy.startsWith("A") ? "added" : "changed";
}

/** git's stand-in for "no object": an unborn HEAD's commit, a blob that is not there. */
const isNoObject = (id: string): boolean => /^0*$/u.test(id);

/** The index's blob, where it has one. */
function indexed(blob: string): { readonly index?: string } {
	return isNoObject(blob) ? {} : { index: blob };
}

/**
 * The blob the index has of the file `path`, and what is in it as text;
 * nothing: git does not follow the file, or a merge left it in conflict.
 * `known` is the blob whose text the caller has: it is not read again.
 */
export async function readIndexed(
	command: GitCommand,
	directory: string,
	path: string,
	known?: string,
): Promise<{ readonly blob: string; readonly text?: string } | undefined> {
	const listed = await runGit(
		command,
		["--literal-pathspecs", "ls-files", "--stage", "-z", "--", path],
		{ cwd: directory },
	);
	const blob = /^\d+ ([0-9a-f]+) 0\t/u.exec(listed)?.[1];
	if (blob === undefined) return undefined;
	if (blob === known) return { blob };
	return {
		blob,
		text: await runGit(command, ["cat-file", "blob", blob], {
			cwd: directory,
		}),
	};
}

/**
 * The commit `name` (a branch, `HEAD`) is at, whole. Nothing: there is none,
 * or git could not say within `timeoutMs`.
 */
export async function readCommit(
	command: GitCommand,
	directory: string,
	name: string,
	timeoutMs?: number,
): Promise<string | undefined> {
	const said = await runGit(
		command,
		["rev-parse", "--verify", "--quiet", `${name}^{commit}`],
		{ cwd: directory, ...(timeoutMs === undefined ? {} : { timeoutMs }) },
	).catch(() => "");
	const commit = said.trim();
	return /^[0-9a-f]{40,64}$/iu.test(commit) ? commit : undefined;
}

/**
 * How many commits are here that the branch's upstream does not have.
 *
 * `0` for a branch that is level with what it tracks, and `undefined` for a
 * branch with nothing to compare against — one nobody has pushed yet, or a
 * repository with no remotes. Those two are one answer here because they are
 * one answer to the question being asked: *is there anything to push?* is
 * unanswerable without an upstream, and a number invented for that case would
 * be a button offered for work that has nowhere to go.
 *
 * `@{u}` is git's own name for "whatever this branch tracks", so the comparison
 * follows a branch that was pushed somewhere other than `origin` and a fork
 * whose upstream is the fork. Reading it fails loudly for a repository git
 * cannot run in and quietly for a branch with no upstream, which is the same
 * split `askGit` makes everywhere else.
 */
export async function readAhead(
	command: GitCommand,
	directory: string,
	/** The branch checked out there (`RepositoryFacts.branch`). */
	branch: string | undefined,
): Promise<number | undefined> {
	// A detached HEAD tracks nothing.
	if (branch === undefined) return undefined;
	// Asked of that one branch's ref, which answers every quiet case without
	// failing — an unborn branch lists nothing, a branch that tracks nothing
	// has no upstream, and one whose upstream is not on this clone (deleted
	// with its pull request, never fetched) is `gone` — so any failure left
	// is git not working here, and is thrown.
	const ref = branchRef(branch);
	const lines = await askGit(
		command,
		[
			"for-each-ref",
			"--format=%(refname)%09%(upstream)%09%(upstream:track,nobracket)",
			ref,
		],
		directory,
	);
	if (lines === undefined) return undefined;
	// The pattern takes `refs/heads/<branch>/…` too: only the branch itself.
	const current = lines
		.split("\n")
		.map((line) => line.split("\t"))
		.find(([name]) => name === ref);
	if (current === undefined) return undefined;
	const [, upstream = "", track = ""] = current;
	if (upstream === "" || track === "gone") return undefined;
	const ahead = /\bahead (\d+)/u.exec(track)?.[1];
	return ahead === undefined ? 0 : Number.parseInt(ahead, 10);
}

/**
 * How many commits of `worktree`'s HEAD no branch, tag or remote branch has:
 * ones made with HEAD detached, as in the middle of a rebase. Only that
 * worktree names them, so they go with it, and git removes a clean one
 * without a word of it. On a branch there are none: the branch has them.
 */
export async function commitsOnNoBranch(
	command: GitCommand,
	worktree: string,
): Promise<number> {
	if ((await readBranch(command, worktree)) !== undefined) return 0;
	const count = await runGit(
		command,
		[
			"rev-list",
			"--count",
			"HEAD",
			"--not",
			"--branches",
			"--tags",
			"--remotes",
		],
		{ cwd: worktree },
	);
	const commits = numberTyped(count);
	if (!Number.isInteger(commits))
		throw workspaceFailure(
			`${worktree} のコミットがブランチに残っているか確かめられませんでした (git rev-list --count の答え: ${count.trim()})。`,
		);
	return commits;
}

/** Why DevHub locks the worktrees it creates. */
export const WORKTREE_LOCK_REASON =
	"devhub: keeps git worktree prune in a dev container from forgetting it";

/**
 * The same, of one made for the orchestrator's side. The lock is where who made
 * a worktree is written down: it is git's own record of it, there for as long
 * as the worktree, whatever Workspace opens on it. One without this was made by
 * the person, or by nobody known.
 */
export const ORCHESTRATOR_LOCK_REASON = `${WORKTREE_LOCK_REASON}; made for the orchestrator`;

/** Whether DevHub made worktree `worktree` for the orchestrator's side. */
export async function madeForOrchestrator(
	command: GitCommand,
	mainWorktree: string,
	worktree: string,
): Promise<boolean> {
	return (await listWorktrees(command, mainWorktree)).some(
		(record) => record.path === worktree && record.forOrchestrator === true,
	);
}

/**
 * Read the repository a directory belongs to, or nothing when it is a plain
 * folder.
 */
export async function readRepository(
	command: GitCommand,
	directory: string,
	/** Abandons the reads below, and kills whichever git is in flight. */
	cancel?: CancellationToken,
): Promise<RepositoryFacts | undefined> {
	const records = await readCheckouts(command, directory, cancel);
	if (records === undefined) return undefined;
	const mainWorktree = records[0]?.path;
	if (mainWorktree === undefined) return undefined;
	// Which record describes the directory that was asked about — the main
	// worktree for the repository itself, one of the others for a worktree of
	// it. Whether *that* checkout has a commit is the question; the main
	// worktree's answer would be the wrong one for a worktree beside it.
	const here =
		records.find((record) => record.path === directory) ?? records[0];
	const unborn = here?.unborn ?? false;

	// Where this checkout starts, which is not where DevHub was asked to look:
	// the workspace may be any directory inside it.
	const where = await standing(command, directory, IN_WORK_TREE, cancel);
	if (where === undefined) return undefined;
	const worktree = where.toplevel;

	const branch = await readBranch(command, directory, cancel);
	const remotes = await remoteNames(command, directory, cancel);
	const remote = await remoteNamed(
		command,
		directory,
		remotes,
		"origin",
		cancel,
	);
	const upstream = await remoteNamed(
		command,
		directory,
		remotes,
		"upstream",
		cancel,
	);
	const defaultBranch = await originDefault(command, directory, cancel);
	const pushBranch =
		branch === undefined
			? undefined
			: await remoteBranchOf(command, directory, branch, defaultBranch, cancel);
	return {
		defaultBranch,
		worktrees: records,
		mainWorktree,
		worktree,
		pushBranch,
		upstream,
		unborn,
		branch,
		remote,
	};
}

/**
 * Everywhere the repository `directory` is in is checked out, or nothing when
 * it is in none. The first is always the main worktree, which is the one
 * every worktree path in DevHub is measured from.
 *
 * One git, where `readRepository` runs one for each fact it gives.
 */
export async function readCheckouts(
	command: GitCommand,
	directory: string,
	cancel?: CancellationToken,
): Promise<readonly ListedWorktree[] | undefined> {
	const output = await askGit(command, WORKTREE_LIST, directory, cancel);
	return output === undefined ? undefined : parseWorktrees(output);
}

/**
 * What this clone takes `origin`'s default branch to be: `main`, of a
 * `refs/remotes/origin/HEAD` that names `origin/main`. Nothing when it was
 * never told, or when the branch named is not there any more, which is not
 * the same as `main`.
 *
 * Asked of the ref list, which leaves out a ref that is not there or leads
 * nowhere instead of failing, so a failure here is git's and is thrown.
 */
export async function originDefault(
	command: GitCommand,
	directory: string,
	cancel?: CancellationToken,
): Promise<string | undefined> {
	const head = await askGit(
		command,
		["for-each-ref", "--format=%(symref)", "refs/remotes/origin/HEAD"],
		directory,
		cancel,
	);
	return trimRemote("origin", head);
}

/** Which repository `directory`'s `origin` is, or nothing when it has none DevHub can name. */
export async function readOrigin(
	command: GitCommand,
	directory: string,
	cancel?: CancellationToken,
): Promise<RemoteIdentity | undefined> {
	return remoteNamed(
		command,
		directory,
		await remoteNames(command, directory, cancel),
		"origin",
		cancel,
	);
}

/**
 * The directory every checkout of `directory`'s clone shares (its common git
 * directory), with its machine: the name the clone's turns are taken under
 * (`repositoryTurns.ts`). Nothing when it is not a repository.
 */
export async function commonDirectory(
	command: GitCommand,
	directory: string,
	cancel?: CancellationToken,
): Promise<string | undefined> {
	const where = await standing(command, directory, IN_REPOSITORY, cancel);
	return where && `${command.runtime.id} ${where.commonDir}`;
}

/**
 * `step`, run in a turn of the repository `directory` is in, kept going past a
 * git outside DevHub that is writing there too (`pastOutsiders`).
 */
export function despiteOutsiders<T>(
	command: GitCommand,
	directory: string,
	step: () => Promise<T>,
	cancel?: CancellationToken,
	waits?: OutsideWait["waits"],
): Promise<T> {
	return pastOutsiders(step, {
		runtime: command.runtime,
		checkouts: async () =>
			(await listWorktrees(command, directory)).map((record) => record.path),
		...(cancel === undefined ? {} : { cancel }),
		...(waits === undefined ? {} : { waits }),
	});
}

/**
 * Whether a folder is a clone's main checkout, as git on its machine says now:
 * three answers, because "it is not" and "DevHub could not tell" are
 * different facts and only the first may refuse what depends on it.
 */
export type CheckoutAnswer =
	/** The top of a clone's own checkout: not a linked worktree, not bare, with an `origin`. */
	| { readonly kind: "main" }
	/** git answered, and it is not one; `why` says which way. */
	| {
			readonly kind: "not";
			readonly why:
				| "no-repository"
				| "worktree"
				| "subfolder"
				| "bare"
				| "no-origin";
	  }
	/** git did not answer (timed out, the host unreachable, git failing): its own reason. */
	| { readonly kind: "unknown"; readonly reason: string };

/**
 * Is `directory` a clone's main checkout? The one question every caller that
 * decides by it asks (`agent new --branch`/`--worktree-name`), on the
 * folder's own machine and at the moment it matters — never read off the
 * Sidebar's last status round, whose failure (a loaded host's timeout) leaves
 * no repository facts and so read as "no repository".
 *
 * Only git's own "not a git repository" is the answer "no repository"; every
 * other way git can fail (a timeout, a connection error, an exit with its
 * stderr) is `unknown`, with git's reason as `runGit` words it. The timeout is
 * `runGit`'s for a read of the local repository, as for every other such git
 * on any machine (`LOCAL_TIMEOUT_MS`).
 */
export async function readCheckout(
	command: GitCommand,
	directory: string,
	cancel?: CancellationToken,
): Promise<CheckoutAnswer> {
	let output: string;
	try {
		// One git for all of it: at the top (an empty prefix, whatever
		// symlinks the path was spelled with), and the checkout's own git
		// directory the repository's common one.
		output = await runGit(command, CHECKOUT_ARGUMENTS, {
			cwd: directory,
			...(cancel === undefined ? {} : { cancel }),
		});
	} catch (error: unknown) {
		if (!(error instanceof NamedFailure)) {
			if (isCancellation(error)) throw error;
			return { kind: "unknown", reason: failureText(error) };
		}
		const said = failureText(error);
		return saysNoRepository(error)
			? { kind: "not", why: "no-repository" }
			: { kind: "unknown", reason: said };
	}
	const place = readCheckoutAnswer(output);
	if (place === undefined)
		return {
			kind: "unknown",
			reason: failureText(notAsAsked(output, command.runtime, directory)),
		};
	if (place.bare) return { kind: "not", why: "bare" };
	if (place.prefix !== "") return { kind: "not", why: "subfolder" };
	if (isLinkedWorktree(place)) return { kind: "not", why: "worktree" };
	let remotes: readonly string[];
	try {
		remotes = await remoteNames(command, directory, cancel);
	} catch (error: unknown) {
		if (isCancellation(error)) throw error;
		return { kind: "unknown", reason: failureText(error) };
	}
	return remotes.includes("origin")
		? { kind: "main" }
		: { kind: "not", why: "no-origin" };
}

/**
 * What a branch is called on the remote, or nothing when it has no remote at
 * all.
 *
 * Asks git for both destinations at once and takes the push destination when
 * there is one — see `pushBranch` for why that order and not the reverse.
 *
 * The remote's own name comes back alongside the ref so the prefix can be taken
 * off as a string. A remote may be called `my/fork`, and then
 * `refs/remotes/my/fork/release-2` has four leading components rather than
 * three: any fixed `strip` count answers `fork/release-2` for it, which is not
 * a branch anybody has.
 */
async function remoteBranchOf(
	command: GitCommand,
	directory: string,
	branch: string,
	/** `origin`'s default branch, when the clone knows it. */
	trunk: string | undefined,
	cancel?: CancellationToken,
): Promise<string | undefined> {
	const line = await askGit(
		command,
		[
			"for-each-ref",
			"--format=%(push:remotename)%09%(push)%09%(upstream:remotename)%09%(upstream)",
			branchRef(branch),
		],
		directory,
		cancel,
	);
	// A branch that is not there lists nothing; it does not fail.
	if (line === undefined || line === "") return undefined;
	const [pushRemote, push, upstreamRemote, upstream] = line.split("\t");
	const pushed = trimRemote(pushRemote, push);
	if (pushed !== undefined) return ownHead(branch, pushed, trunk);
	// The upstream stands in for the push destination only where it can be
	// the branch's own head: a branch of `origin` — the remote whose owner a
	// pull request's head is matched against — that is not `origin`'s trunk.
	// A branch started with `git worktree add -b feature/x … origin/main` (or
	// `git switch -c feature/x origin/main`) tracks the trunk it came from,
	// and `simple` then declines to answer `%(push)`; reading the upstream
	// answered `main` for it, and the row showed whatever pull request had
	// ever been opened from `main`. A branch tracking `upstream/main` in a
	// fork is the same mistake with somebody else's trunk.
	const tracked = trimRemote(upstreamRemote, upstream);
	if (upstreamRemote !== "origin" || tracked === undefined) return undefined;
	return ownHead(branch, tracked, trunk);
}

/**
 * A remote name, kept only when it can be this branch's own head.
 *
 * A pull request is this branch's only when its head *is* this branch, and the
 * remote name is what that head is matched against — so a remote name that
 * belongs to some other branch hands this row some other branch's pull
 * request. Two shapes do that, whichever of `%(push)` or `%(upstream)` said it
 * (`push.default=upstream` answers `%(push)` with the upstream):
 *
 * - **The trunk**, for a branch that is not the trunk: started from
 *   `origin/main` and tracking it.
 * - **A branch that names a different Issue**: `feature/130-…` started from
 *   `origin/feature/128-…` tracks it, sits at the same commit, and was shown
 *   #128's pull request — the "a PR with the same commit is mistaken for this
 *   branch's" report. A branch says which Issue it is about; a remote name
 *   that says another is not where it is going.
 *
 * Either way the local name stands in, which is what the branch will be
 * called the first time somebody pushes it.
 */
function ownHead(
	branch: string,
	remoteName: string,
	trunk: string | undefined,
): string | undefined {
	if (remoteName === branch) return remoteName;
	if (remoteName === trunk) return undefined;
	const mine = issueFromBranch(branch);
	const theirs = issueFromBranch(remoteName);
	if (theirs !== undefined && !sameBranchIssue(theirs, mine)) return undefined;
	return remoteName;
}

/** Two branches name one Issue: the same number, in the same repository. */
function sameBranchIssue(
	left: BranchIssue,
	right: BranchIssue | undefined,
): boolean {
	const where = (issue: BranchIssue) =>
		issue.in === undefined ? "" : repositoryName(issue.in).toLowerCase();
	return (
		right !== undefined &&
		left.number === right.number &&
		where(left) === where(right)
	);
}

/** `refs/remotes/origin/release-2` under `origin`, as `release-2`. */
function trimRemote(
	remote: string | undefined,
	ref: string | undefined,
): string | undefined {
	if (!remote || !ref) return undefined;
	const prefix = `refs/remotes/${remote}/`;
	// A ref that does not start with its own remote is git telling us something
	// we do not understand, and answering the tail of it anyway would put a name
	// nobody has into a pull request search.
	if (!ref.startsWith(prefix)) return undefined;
	const name = ref.slice(prefix.length);
	return name.length > 0 ? name : undefined;
}

/**
 * One named remote, normalised, or nothing when the clone has no such remote.
 *
 * By name rather than by position, because the two names DevHub reads mean
 * different things: `origin` is where the branch is pushed and `upstream` is
 * where the work is discussed. A clone with neither is answered `undefined`
 * twice, which is what a repository with no remotes is.
 */
async function remoteNamed(
	command: GitCommand,
	directory: string,
	/** The clone's remotes (`remoteNames`), read once by the caller. */
	remotes: readonly string[],
	name: string,
	cancel?: CancellationToken,
): Promise<RemoteIdentity | undefined> {
	// Looked for in the list first: asking `get-url` of a remote that is not
	// there fails, and that failure could not be told from git's own.
	if (!remotes.includes(name)) return undefined;
	const url = await askGit(
		command,
		["remote", "get-url", name],
		directory,
		cancel,
	);
	if (url === undefined || url.length === 0) return undefined;
	try {
		return remoteIdentity(url);
	} catch (error: unknown) {
		// A remote DevHub cannot normalise is a remote it cannot match against
		// anything — which is the same answer as having none, and is not a reason
		// to refuse to open the folder.
		if (error instanceof DomainError) return undefined;
		throw error;
	}
}

export interface ListedWorktree {
	readonly path: string;
	/** The branch checked out in it, short form, or nothing when detached. */
	readonly branch: string | undefined;
	/**
	 * The branch is checked out but has no commit yet.
	 *
	 * A repository cloned from an empty one is in this state, and git says so
	 * here for free: it lists the worktree with an all-zero `HEAD` and names the
	 * branch anyway. Reading it from a command that is already run is what keeps
	 * "there are no commits yet" from being discovered the expensive way — by
	 * asking `rev-parse HEAD` and reading the fatal it answers with.
	 */
	readonly unborn: boolean;
	/** Locked (`git worktree lock`): prune and remove leave it alone. */
	readonly locked: boolean;
	/**
	 * A `git worktree add` is still making it: git locks it with this reason of
	 * its own until its files are there.
	 */
	readonly beingMade?: true;
	/** Made for the orchestrator's side (`ORCHESTRATOR_LOCK_REASON`). */
	readonly forOrchestrator?: true;
}

/** What `parseWorktrees` reads. */
const WORKTREE_LIST = ["worktree", "list", "--porcelain"];

/** `git worktree list --porcelain`, as records. */
export function parseWorktrees(output: string): readonly ListedWorktree[] {
	const records: ListedWorktree[] = [];
	let path: string | undefined;
	let branch: string | undefined;
	let unborn = false;
	let locked = false;
	let beingMade = false;
	let forOrchestrator = false;
	const flush = () => {
		if (path !== undefined)
			records.push({
				path,
				branch,
				unborn,
				locked,
				...(beingMade ? { beingMade } : {}),
				...(forOrchestrator ? { forOrchestrator } : {}),
			});
		path = undefined;
		branch = undefined;
		unborn = false;
		locked = false;
		beingMade = false;
		forOrchestrator = false;
	};
	for (const line of output.split("\n")) {
		if (line.startsWith("worktree ")) {
			flush();
			path = line.slice("worktree ".length).trim();
		} else if (line.startsWith("HEAD ")) {
			unborn = isNoObject(line.slice("HEAD ".length).trim());
		} else if (line.startsWith("branch ")) {
			const ref = line.slice("branch ".length).trim();
			branch = branchOfRef(ref) ?? ref;
		} else if (line === "locked" || line.startsWith("locked ")) {
			locked = true;
			beingMade = line === "locked initializing";
			forOrchestrator = line === `locked ${ORCHESTRATOR_LOCK_REASON}`;
		}
	}
	flush();
	return records;
}

/** The repository's checkouts, as git lists them now. */
export async function listWorktrees(
	command: GitCommand,
	directory: string,
	cancel?: CancellationToken,
): Promise<readonly ListedWorktree[]> {
	return parseWorktrees(
		await runGit(command, WORKTREE_LIST, {
			cwd: directory,
			cancel,
		}),
	);
}

/**
 * Every branch of the repository `directory` is in, newest commit first:
 * the local ones, and the remote-tracking ones no local branch has the name
 * of yet, each named once — and where each one is checked out.
 *
 * The remote a ref is under comes from git's own list of remotes, as
 * `findBranch` reads it, because a remote may be called `my/fork`. Of two
 * remotes with the same branch, `origin`'s is the one offered.
 */
export async function listBranchCandidates(
	command: GitCommand,
	directory: string,
	cancel?: CancellationToken,
): Promise<readonly Branch[]> {
	const [refs, worktrees, remotes] = await Promise.all([
		runGit(
			command,
			[
				"for-each-ref",
				"--sort=-committerdate",
				"--format=%(committerdate:unix)%09%(refname)",
				"refs/heads",
				"refs/remotes",
			],
			{ cwd: directory, cancel },
		),
		listWorktrees(command, directory, cancel),
		remoteNames(command, directory, cancel),
	]);
	return branchCandidates(refs, worktrees, remotes);
}

/** `listBranchCandidates`'s reading of git's answers. Exported for its tests. */
export function branchCandidates(
	refs: string,
	worktrees: readonly ListedWorktree[],
	remotes: readonly string[],
): readonly Branch[] {
	const held = new Map<string, string>();
	for (const record of worktrees) {
		if (record.branch !== undefined && !held.has(record.branch))
			held.set(record.branch, record.path);
	}
	// Longest first, so `my/fork` is matched before `my`.
	const byLength = [...remotes].sort((a, b) => b.length - a.length);
	const local: Branch[] = [];
	const remote = new Map<string, Branch>();
	for (const line of refs.split("\n")) {
		const cut = line.indexOf("\t");
		if (cut < 0) continue;
		// git says it in seconds.
		const committedAt = (Number(line.slice(0, cut)) || 0) * 1000;
		const ref = line.slice(cut + 1).trim();
		const branch = branchOfRef(ref);
		if (branch !== undefined) {
			const worktree = held.get(branch);
			local.push({
				name: branch,
				committedAt,
				...(worktree === undefined ? {} : { worktree }),
			});
			continue;
		}
		if (!ref.startsWith("refs/remotes/")) continue;
		const rest = ref.slice("refs/remotes/".length);
		const owner = byLength.find((each) => rest.startsWith(`${each}/`));
		if (owner === undefined) continue;
		const name = rest.slice(owner.length + 1);
		if (name === "HEAD" || name.length === 0) continue;
		const known = remote.get(name);
		if (
			known === undefined ||
			(owner === "origin" && known.remote !== "origin")
		)
			remote.set(name, { name, remote: owner, committedAt });
	}
	const locals = new Set(local.map((each) => each.name));
	return [
		...local,
		...[...remote.values()].filter((each) => !locals.has(each.name)),
	].sort((a, b) => b.committedAt - a.committedAt);
}

/**
 * Where a branch is, in the one form a `worktree add` can be given.
 *
 * `local` is a branch this clone has; `remote` is one only a remote has, and
 * then `ref` is the remote-tracking ref a local branch would be started from —
 * spelled out rather than left to git's DWIM, because DWIM answers only while
 * exactly one remote has the name and a fork layout is precisely the case where
 * two of them do.
 */
export interface BranchWhereabouts {
	readonly kind: "local" | "remote";
	/** `refs/heads/x`, or `refs/remotes/fork/x`. */
	readonly ref: string;
}

/**
 * Where this clone can see the branch, or nothing when it cannot see it at all.
 *
 * Every remote is looked at rather than `origin` alone. A pull request from a
 * fork has its branch on the fork, and a clone that has already added that fork
 * as a remote can check the branch out like any other — which is the whole of
 * the difference between "this pull request cannot be worked on here" and "it
 * can".
 *
 * The remote names come from git rather than from the ref path, because a
 * remote may be called `my/fork` and then a ref under it has one more component
 * than the pattern anybody would write.
 */
export async function findBranch(
	command: GitCommand,
	directory: string,
	branch: string,
	/** The clone's remotes, when the caller has read them. */
	remotes?: readonly string[],
): Promise<BranchWhereabouts | undefined> {
	const local = branchRef(branch);
	const refs = await branchRefs(command, directory);
	if (refs.has(local)) return { kind: "local", ref: local };
	for (const remote of remotes ?? (await remoteNames(command, directory))) {
		const ref = `refs/remotes/${remote}/${branch}`;
		if (refs.has(ref)) return { kind: "remote", ref };
	}
	return undefined;
}

/** Every branch ref of the clone, its own and its remotes'. */
async function branchRefs(
	command: GitCommand,
	directory: string,
): Promise<ReadonlySet<string>> {
	return new Set(
		saidLines(
			await runGit(
				command,
				["for-each-ref", "--format=%(refname)", "refs/heads", "refs/remotes"],
				{ cwd: directory },
			),
		),
	);
}

/** The remotes this clone has, in git's order. */
export async function remoteNames(
	command: GitCommand,
	directory: string,
	cancel?: CancellationToken,
): Promise<readonly string[]> {
	const output = await askGit(command, ["remote"], directory, cancel);
	return saidLines(output ?? "");
}

/**
 * The remote that is one owner's copy of the repository, if the clone has one.
 *
 * Asked about a pull request from a fork: the branch lives in `owner`'s copy,
 * and whether DevHub can offer to check it out is exactly the question of
 * whether this clone already talks to that copy. Nothing is added here — a flow
 * that assigns work is not the place to change somebody's remotes.
 */
export async function remoteForRepository(
	command: GitCommand,
	directory: string,
	owner: string,
	repository: string,
): Promise<string | undefined> {
	const wanted = gitHubRemote({ owner, repository });
	const remotes = await remoteNames(command, directory);
	for (const name of remotes) {
		const found = await remoteNamed(command, directory, remotes, name);
		if (found === wanted) return name;
	}
	return undefined;
}

/**
 * Where a branch is already checked out, when it is.
 *
 * The repository root counts: a branch checked out there is a branch git will
 * refuse to give a second worktree, and the honest answer to "make a worktree
 * for it" is that the work already has a folder and this is which one.
 */
export async function worktreeForBranch(
	command: GitCommand,
	directory: string,
	branch: string,
): Promise<string | undefined> {
	return (await listWorktrees(command, directory)).find(
		(record) => record.branch === branch,
	)?.path;
}
