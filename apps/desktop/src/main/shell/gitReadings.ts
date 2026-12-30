/**
 * What git says of a repository: its branches, its worktrees, its remotes, and
 * where a folder stands among them. Nothing here changes anything.
 */

import { OBJECT_ID } from "../../model/objectId.js";
import type { WorktreeOnBranch } from "../../model/worktrees.js";
import { readableShellWord } from "../../model/shellQuote.js";
import { isLinkedWorktree } from "../runtime/worktreeMount.js";
import { numberTyped } from "../../model/numberTyped.js";
import type { Branch } from "../../model/branch.js";
import {
	CHECKOUT_ARGUMENTS,
	notAsAsked,
	readCheckoutAnswer,
	readTopAnswer,
	type WorkTreePlace,
	TOP_ARGUMENTS,
	isWorkTreeTop,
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
	gitBytes,
	runGit,
	askGit,
	askGitWhole,
	saysNoRepository,
	mayBeCut,
	gitIn,
	type GitIn,
} from "./git.js";
import type {
	GitChanges,
	GitFileChange,
	GitFileState,
} from "../../model/gitChanges.js";
import { saidLines } from "../../model/cutText.js";

const BRANCHES = "refs/heads/";
const REMOTE_BRANCHES = "refs/remotes/";
const EVERY_BRANCH = [BRANCHES, REMOTE_BRANCHES];

/** A local branch by its whole name: a tag of the same name is never taken for it. */
export const branchRef = (branch: string): string => `${BRANCHES}${branch}`;
/** `branch` as the clone last saw it on `remote`. */
const remoteRef = (remote: string, branch: string): string =>
	`${REMOTE_BRANCHES}${remote}/${branch}`;

const branchOfRef = (ref: string): string | undefined =>
	ref.startsWith(BRANCHES) ? ref.slice(BRANCHES.length) : undefined;

export interface RepositoryFacts {
	/** Every checkout git lists, the main one first. */
	readonly worktrees: readonly ListedWorktree[];
	readonly mainWorktree: string;
	/**
	 * The root of the checkout the directory is *in*, which is often neither that
	 * directory nor `mainWorktree` (`WorkspaceRepository.worktree`).
	 */
	readonly worktree: string;
	/** Nothing when the head is detached. */
	readonly branch: string | undefined;
	/**
	 * The checkout has no commits yet: a clone of an empty repository, which is a
	 * real state and not a failure (`git clone` prints a warning and exits zero).
	 * `branch` alone cannot tell it: it is named all the same.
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
	 * `upstream`, when the clone has one: the repository this one was forked from,
	 * by the name `gh repo fork` gives it. A fork's own Issues are either turned
	 * off or independently numbered, so `#128` in a branch name means an Issue in
	 * `upstream`.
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
		gitIn(command, directory),
		["branch", "--show-current"],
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
 * Is there work here that removing this folder would destroy? An untracked file
 * is work too: a folder deleted out from under it is the one way to lose it
 * with no reflog to go back to.
 *
 * `undefined` means DevHub could not tell, git not answering, which is not
 * "clean".
 */
export async function readDirty(git: GitIn): Promise<boolean | undefined> {
	return readChanges(git).then(
		(changes) => changes.length > 0,
		() => undefined,
	);
}

/** A change of a checkout as `git status --porcelain` says it. */
export interface GitChangeLine {
	/** Its line, as git wrote it: two letters, then the path. */
	readonly said: string;
	readonly path: string;
}

/**
 * What is changed in this checkout and not committed, untracked files
 * included. A
 * git that does not answer is thrown.
 */
export async function readChanges(
	git: GitIn,
): Promise<readonly GitChangeLine[]> {
	const status = await runGit(git, [...STATUS, "--porcelain"], {
		cwd: git.folder,
	});
	return status
		.split("\n")
		.filter((line) => line.trim().length > 0)
		.map((line) => ({ said: line.trimEnd(), path: line.slice(3) }));
}

/** More changed files than this are not listed: what shows them could show nothing of it. */
const MAX_CHANGED_FILES = 20_000;

/**
 * What is changed in the checkout `git.folder` is in, file by file; nothing:
 * it is in no repository. A git that does not answer is thrown, and so are
 * more changes than are read (`GIT_LIMITS` cuts an answer without a word,
 * and part of a list would say of the rest that it is unchanged).
 */
export async function readGitChanges(
	git: GitIn,
): Promise<GitChanges | undefined> {
	const where = await standing(git, IN_WORK_TREE);
	if (where === undefined) return undefined;
	const status = await runGit(
		git,
		[...STATUS, "--porcelain=v2", "--branch", "-z"],
		{ cwd: git.folder },
	);
	const tooMany = () =>
		workspaceFailure(
			"変更されたファイルが多すぎるため、Git の変更を表示できません。",
		);
	if (mayBeCut(status)) throw tooMany();
	const changes = parseGitChanges(status);
	if (changes.files.length > MAX_CHANGED_FILES) throw tooMany();
	return { top: topOf(git.folder, where), ...changes };
}

/**
 * The checkout's root as `git.folder` is spelt: git answers with real paths,
 * and what is shown knows the Workspace's folder by its own.
 */
function topOf(
	directory: string,
	where: Pick<WorkTreePlace, "prefix" | "toplevel">,
): string {
	const prefix = where.prefix.replace(/\/$/u, "");
	if (prefix === "") return directory;
	return directory.endsWith(`/${prefix}`)
		? directory.slice(0, -prefix.length - 1) || "/"
		: where.toplevel;
}

const IN_WORK_TREE = { asks: TOP_ARGUMENTS, read: readTopAnswer };
const IN_REPOSITORY = { asks: CHECKOUT_ARGUMENTS, read: readCheckoutAnswer };

/**
 * Where `git.folder` stands in git (`folderInGit.ts`), or nothing when it is in
 * no repository. An answer that does not read is thrown, as every other
 * failure.
 */
async function standing<Place>(
	git: GitIn,
	{
		asks,
		read,
	}: {
		readonly asks: readonly string[];
		readonly read: (output: string) => Place | undefined;
	},
	cancel?: CancellationToken,
): Promise<Place | undefined> {
	const output = await askGitWhole(git, asks, cancel);
	if (output === undefined) return undefined;
	const place = read(output);
	if (place === undefined) throw notAsAsked(output, git.runtime, git.folder);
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

function indexed(blob: string): { readonly index?: string } {
	return isNoObject(blob) ? {} : { index: blob };
}

/** A file as the index has it: its blob, and that one's bytes where they were read. */
export interface IndexedFile {
	readonly blob: string;
	readonly bytes?: Uint8Array;
}

/**
 * The blob the index has of the file `path`, and what is in it;
 * nothing: git does not follow the file, or a merge left it in conflict.
 * `known` is the blob whose bytes the caller has: it is not read again.
 */
export async function readIndexed(
	git: GitIn,
	path: string,
	known?: string,
): Promise<IndexedFile | undefined> {
	const listed = await runGit(
		git,
		["--literal-pathspecs", "ls-files", "--stage", "-z", "--", path],
		{ cwd: git.folder },
	);
	const blob = /^\d+ ([0-9a-f]+) 0\t/u.exec(listed)?.[1];
	if (blob === undefined) return undefined;
	if (blob === known) return { blob };
	return {
		blob,
		bytes: await gitBytes(git, ["cat-file", "blob", blob], {
			cwd: git.folder,
		}),
	};
}

/**
 * The commit `name` (a branch, `HEAD`) is at, whole. Nothing: there is none,
 * or git could not say within `timeoutMs`.
 */
export async function readCommit(
	git: GitIn,
	name: string,
	timeoutMs?: number,
): Promise<string | undefined> {
	const said = await runGit(
		git,
		["rev-parse", "--verify", "--quiet", `${name}^{commit}`],
		{ cwd: git.folder, ...(timeoutMs === undefined ? {} : { timeoutMs }) },
	).catch(() => "");
	const commit = said.trim();
	return OBJECT_ID.test(commit) ? commit : undefined;
}

/**
 * `WorkspaceRepository.ahead`, against whatever git says the branch tracks: a
 * branch pushed somewhere other than `origin`, and a fork whose upstream is the
 * fork, are followed.
 */
export async function readAhead(
	command: GitCommand,
	directory: string,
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
	const lines = await askGit(gitIn(command, directory), [
		"for-each-ref",
		"--format=%(refname)%09%(upstream)%09%(upstream:track,nobracket)",
		ref,
	]);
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
export async function commitsOnNoBranch(git: GitIn): Promise<number> {
	if ((await readBranch(git, git.folder)) !== undefined) return 0;
	const count = await runGit(
		git,
		[
			"rev-list",
			"--count",
			"HEAD",
			"--not",
			"--branches",
			"--tags",
			"--remotes",
		],
		{ cwd: git.folder },
	);
	const commits = numberTyped(count);
	if (!Number.isInteger(commits))
		throw workspaceFailure(
			`${git.folder} のコミットがブランチに残っているか確かめられませんでした (git rev-list --count の答え: ${count.trim()})。`,
		);
	return commits;
}

/** The command that gives the commits no branch has in `root` one. */
export function branchCommand(root: string): string {
	return `git -C ${readableShellWord(root)} branch <ブランチ名>`;
}

export const WORKTREE_LOCK_REASON =
	"devhub: keeps git worktree prune in a dev container from forgetting it";

/**
 * `WORKTREE_LOCK_REASON`, of a worktree made for the orchestrator's side. The
 * lock is git's own record of the worktree, there for as long as it is,
 * whatever Workspace opens on it.
 */
export const ORCHESTRATOR_LOCK_REASON = `${WORKTREE_LOCK_REASON}; made for the orchestrator`;

export async function madeForOrchestrator(
	git: GitIn,
	worktree: string,
): Promise<boolean> {
	return (await listWorktrees(git)).some(
		(record) =>
			record.path === worktree && record.lock === ORCHESTRATOR_LOCK_REASON,
	);
}

/**
 * Read the repository a directory belongs to, or nothing when it is a plain
 * folder.
 */
export async function readRepository(
	command: GitCommand,
	directory: string,
	cancel?: CancellationToken,
): Promise<RepositoryFacts | undefined> {
	const git = gitIn(command, directory);
	const records = await readCheckouts(git, cancel);
	if (records === undefined) return undefined;
	const mainWorktree = records[0]?.path;
	if (mainWorktree === undefined) return undefined;
	// Where this checkout starts, which is not where DevHub was asked to look.
	const where = await standing(git, IN_WORK_TREE, cancel);
	if (where === undefined) return undefined;
	const worktree = where.toplevel;
	// Whether this checkout has a commit: the main worktree's answer would be
	// the wrong one for a worktree beside it.
	const unborn =
		records.find((record) => record.path === worktree)?.unborn ?? false;

	const branch = await readBranch(command, directory, cancel);
	const remotes = await remoteNames(git, cancel);
	const remote = await remoteNamed(git, remotes, "origin", cancel);
	const upstream = await remoteNamed(git, remotes, "upstream", cancel);
	const defaultBranch = await originDefault(git, cancel);
	const pushBranch =
		branch === undefined
			? undefined
			: await remoteBranchOf(git, branch, defaultBranch, cancel);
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
 * Everywhere the repository `git.folder` is in is checked out, or nothing when
 * it is in none. The first is always the main worktree, which is the one
 * every worktree path in DevHub is measured from.
 *
 * One git, where `readRepository` runs one for each fact it gives.
 */
export async function readCheckouts(
	git: GitIn,
	cancel?: CancellationToken,
): Promise<readonly ListedWorktree[] | undefined> {
	const output = await askGit(git, WORKTREE_LIST, cancel);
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
	git: GitIn,
	cancel?: CancellationToken,
): Promise<string | undefined> {
	const head = await askGit(
		git,
		["for-each-ref", "--format=%(symref)", remoteRef("origin", "HEAD")],
		cancel,
	);
	return trimRemote("origin", head);
}

/** Which repository `git.folder`'s `origin` is, or nothing when it has none DevHub can name. */
export async function readOrigin(
	git: GitIn,
	cancel?: CancellationToken,
): Promise<RemoteIdentity | undefined> {
	return remoteNamed(git, await remoteNames(git, cancel), "origin", cancel);
}

/**
 * The directory every checkout of `git.folder`'s clone shares (its common git
 * directory), with its machine: the name the clone's turns are taken under
 * (`repositoryTurns.ts`). Nothing when it is not a repository.
 */
export async function commonDirectory(
	git: GitIn,
	cancel?: CancellationToken,
): Promise<string | undefined> {
	const where = await standing(git, IN_REPOSITORY, cancel);
	return where && `${git.runtime.id} ${where.commonDir}`;
}

/**
 * `step`, run in a turn of the repository `git.folder` is in, kept going past a
 * git outside DevHub that is writing there too (`pastOutsiders`).
 */
export function despiteOutsiders<T>(
	git: GitIn,
	step: () => Promise<T>,
	cancel?: CancellationToken,
	waits?: OutsideWait["waits"],
): Promise<T> {
	return pastOutsiders(step, {
		runtime: git.runtime,
		checkouts: async () =>
			(await listWorktrees(git)).map((record) => record.path),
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
	/** `why` says which way. */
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
 * Is `git.folder` a clone's main checkout? Never read off the Sidebar's last
 * status round (`docs/orchestrator.md`, "A clone's main checkout is git's
 * answer, asked when it matters").
 *
 * Only git's own "not a git repository" is the answer "no repository"; every
 * other way git can fail is `unknown`, with git's reason as `runGit` words it.
 */
export async function readCheckout(
	git: GitIn,
	cancel?: CancellationToken,
): Promise<CheckoutAnswer> {
	let output: string;
	try {
		// One git for all of it: at the top (an empty prefix, whatever
		// symlinks the path was spelled with), and the checkout's own git
		// directory the repository's common one.
		output = await runGit(git, CHECKOUT_ARGUMENTS, {
			cwd: git.folder,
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
			reason: failureText(notAsAsked(output, git.runtime, git.folder)),
		};
	if (place.bare) return { kind: "not", why: "bare" };
	if (!isWorkTreeTop(place)) return { kind: "not", why: "subfolder" };
	if (isLinkedWorktree(place)) return { kind: "not", why: "worktree" };
	let remotes: readonly string[];
	try {
		remotes = await remoteNames(git, cancel);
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
 * all (`RepositoryFacts.pushBranch`).
 *
 * The remote's own name comes back alongside the ref so the prefix can be taken
 * off as a string. A remote may be called `my/fork`, and then
 * `refs/remotes/my/fork/release-2` has four leading components rather than
 * three: any fixed `strip` count answers `fork/release-2` for it, which is not
 * a branch anybody has.
 */
async function remoteBranchOf(
	git: GitIn,
	branch: string,
	trunk: string | undefined,
	cancel?: CancellationToken,
): Promise<string | undefined> {
	const line = await askGit(
		git,
		[
			"for-each-ref",
			"--format=%(push:remotename)%09%(push)%09%(upstream:remotename)%09%(upstream)",
			branchRef(branch),
		],
		cancel,
	);
	// A branch that is not there lists nothing; it does not fail.
	if (line === undefined || line === "") return undefined;
	const [pushRemote, push, upstreamRemote, upstream] = line.split("\t");
	const pushed = trimRemote(pushRemote, push);
	if (pushed !== undefined) return ownHead(branch, pushed, trunk);
	// The upstream stands in for the push destination only where it can be the
	// branch's own head: a branch of `origin` — the remote whose owner a pull
	// request's head is matched against — that is not `origin`'s trunk. A branch
	// started with `git worktree add -b feature/x … origin/main` (or
	// `git switch -c feature/x origin/main`) tracks the trunk it came from, and
	// `simple` then declines to answer `%(push)`: its upstream would show
	// whatever pull request was ever opened from `main`. A branch tracking
	// `upstream/main` in a fork is the same with somebody else's trunk.
	const tracked = trimRemote(upstreamRemote, upstream);
	if (upstreamRemote !== "origin" || tracked === undefined) return undefined;
	return ownHead(branch, tracked, trunk);
}

/**
 * A remote name, kept only when it can be this branch's own head
 * (`docs/agent-gui.md`, "Which Issue and pull request a Workspace has"). Both
 * `%(push)` and `%(upstream)` can say another's: `push.default=upstream`
 * answers `%(push)` with the upstream.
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
	const prefix = remoteRef(remote, "");
	// A ref that does not start with its own remote is git telling us something
	// we do not understand, and answering the tail of it anyway would put a name
	// nobody has into a pull request search.
	if (!ref.startsWith(prefix)) return undefined;
	const name = ref.slice(prefix.length);
	return name.length > 0 ? name : undefined;
}

async function remoteNamed(
	git: GitIn,
	remotes: readonly string[],
	name: string,
	cancel?: CancellationToken,
): Promise<RemoteIdentity | undefined> {
	// Looked for in the list first: asking `get-url` of a remote that is not
	// there fails, and that failure could not be told from git's own.
	if (!remotes.includes(name)) return undefined;
	const url = await askGit(git, ["remote", "get-url", name], cancel);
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

/** A worktree as git lists it: on no branch when its HEAD is detached. */
export interface ListedWorktree extends WorktreeOnBranch {
	/**
	 * The branch is checked out but has no commit yet: git lists such a worktree
	 * with an all-zero `HEAD` and names the branch anyway, so nothing has to ask
	 * `rev-parse HEAD` and read the fatal it answers with.
	 */
	readonly unborn: boolean;
	/**
	 * Why it is locked (`git worktree lock`: prune and remove leave it alone),
	 * `""` for no reason given; undefined when it is not. DevHub's own is
	 * `WORKTREE_LOCK_REASON`, or begins with it.
	 */
	readonly lock: string | undefined;
}

/** The lock of one a `git worktree add` is still making: git's own reason, until its files are there. */
export const BEING_MADE = "initializing";

const WORKTREE_LIST = ["worktree", "list", "--porcelain"];

export function parseWorktrees(output: string): readonly ListedWorktree[] {
	const records: ListedWorktree[] = [];
	let path: string | undefined;
	let branch: string | undefined;
	let unborn = false;
	let lock: string | undefined;
	const flush = () => {
		if (path !== undefined)
			records.push({
				path,
				...(branch === undefined ? {} : { branch }),
				unborn,
				lock,
			});
		path = undefined;
		branch = undefined;
		unborn = false;
		lock = undefined;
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
			lock = line.slice("locked ".length);
		}
	}
	flush();
	return records;
}

export async function listWorktrees(
	git: GitIn,
	cancel?: CancellationToken,
): Promise<readonly ListedWorktree[]> {
	return parseWorktrees(
		await runGit(git, WORKTREE_LIST, {
			cwd: git.folder,
			cancel,
		}),
	);
}

/**
 * Every branch of the repository `git.folder` is in, newest commit first:
 * the local ones, and the remote-tracking ones no local branch has the name
 * of yet, each named once — and where each one is checked out.
 *
 * The remote a ref is under comes from git's own list of remotes, as
 * `findBranch` reads it, because a remote may be called `my/fork`. Of two
 * remotes with the same branch, `origin`'s is the one offered.
 */
export async function listBranchCandidates(
	git: GitIn,
	cancel?: CancellationToken,
): Promise<readonly Branch[]> {
	const [refs, worktrees, remotes] = await Promise.all([
		runGit(
			git,
			[
				"for-each-ref",
				"--sort=-committerdate",
				"--format=%(committerdate:unix)%09%(refname)",
				...EVERY_BRANCH,
			],
			{ cwd: git.folder, cancel },
		),
		listWorktrees(git, cancel),
		remoteNames(git, cancel),
	]);
	return branchCandidates(refs, worktrees, remotes);
}

/** Exported for its tests. */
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
		if (!ref.startsWith(REMOTE_BRANCHES)) continue;
		const rest = ref.slice(REMOTE_BRANCHES.length);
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
	readonly ref: string;
}

/**
 * Where this clone can see the branch, or nothing when it cannot see it at all.
 *
 * Every remote is looked at rather than `origin` alone: a pull request from a
 * fork has its branch on the fork, and a clone that has already added that fork
 * as a remote can check the branch out like any other.
 */
export async function findBranch(
	git: GitIn,
	branch: string,
	remotes?: readonly string[],
): Promise<BranchWhereabouts | undefined> {
	const local = branchRef(branch);
	const refs = await branchRefs(git);
	if (refs.has(local)) return { kind: "local", ref: local };
	for (const remote of remotes ?? (await remoteNames(git))) {
		const ref = remoteRef(remote, branch);
		if (refs.has(ref)) return { kind: "remote", ref };
	}
	return undefined;
}

async function branchRefs(git: GitIn): Promise<ReadonlySet<string>> {
	return new Set(
		saidLines(
			await runGit(
				git,
				["for-each-ref", "--format=%(refname)", ...EVERY_BRANCH],
				{ cwd: git.folder },
			),
		),
	);
}

/** The remotes this clone has, in git's order. */
export async function remoteNames(
	git: GitIn,
	cancel?: CancellationToken,
): Promise<readonly string[]> {
	const output = await askGit(git, ["remote"], cancel);
	return saidLines(output ?? "");
}

/**
 * The remote that is one owner's copy of the repository, if the clone has one.
 * Nothing is added here (`issueAssignments.ts` says why).
 */
export async function remoteForRepository(
	git: GitIn,
	owner: string,
	repository: string,
): Promise<string | undefined> {
	const wanted = gitHubRemote({ owner, repository });
	const remotes = await remoteNames(git);
	for (const name of remotes) {
		const found = await remoteNamed(git, remotes, name);
		if (found === wanted) return name;
	}
	return undefined;
}

/**
 * Where a branch is already checked out, when it is. The repository root
 * counts: git refuses to give a branch checked out there a second worktree.
 */
export async function worktreeForBranch(
	git: GitIn,
	branch: string,
): Promise<string | undefined> {
	return (await listWorktrees(git)).find((record) => record.branch === branch)
		?.path;
}
