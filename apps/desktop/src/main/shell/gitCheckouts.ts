/**
 * What git does to a repository's checkouts: a branch is fetched and checked
 * out, in a worktree of its own or in the root, and a worktree is locked, let
 * go of and removed.
 *
 * The knowledge about *where* things go is not here; it is in
 * `model/worktrees.ts`, because the page has to show the person the same answer
 * before anything is run.
 */

import { whileOnMachine } from "../runtime/machineHolds.js";
import type { Runtime } from "../runtime/runtime.js";
import { folderIsDirectory } from "./folderThere.js";
import { CancellationToken } from "../terminal/ports.js";
import {
	inRepositoryTurn,
	repositoryBusy,
	thisMoment,
	type RepositoryTurn,
} from "./repositoryTurns.js";
import type { WorktreeStep } from "../../model/workspace.js";
import {
	failureSaying,
	isCancellation,
	failureText,
	NamedFailure,
	workspaceFailure,
} from "../../model/failure.js";
import { LOOSE_COMMITS, UNCOMMITTED } from "../../model/closeInspection.js";
import { baseName, parentPath } from "../../model/pathNames.js";
import { readableShellWord } from "../../model/shellQuote.js";
import {
	branchNowhere,
	newWorktreeDirectory,
	type OriginFetch,
	type WorkItem,
	type WorktreeTerms,
	type WorktreeWanted,
	type WorktreeWork,
} from "../../model/worktrees.js";
import {
	type GitCommand,
	NETWORK_TIMEOUT_MS,
	runGit,
	type GitIn,
	gitIn,
} from "./git.js";
import {
	BEING_MADE,
	branchCommand,
	commitsOnNoBranch,
	readBranch,
	readDirty,
	WORKTREE_LOCK_REASON,
	ORCHESTRATOR_LOCK_REASON,
	readCommit,
	readRepository,
	originDefault,
	commonDirectory,
	despiteOutsiders,
	type ListedWorktree,
	listWorktrees,
	type BranchWhereabouts,
	findBranch,
	remoteNames,
	worktreeForBranch,
	branchRef,
} from "./gitReadings.js";
import { numbersAtLeast } from "../../model/versions.js";

/**
 * The fetch before a new branch did not work.
 *
 * Its own failure, and its own code, because it is the only one here that has a
 * second answer: `origin` as of the last successful fetch is still on disk, and
 * whether to start a branch from a copy that may be days old is the person's
 * call. The reason is in its title, which is what the question quotes.
 */
function fetchFailure(reason: string): NamedFailure {
	return failureSaying(
		"git_fetch_failed",
		`最新の変更を取得できませんでした: ${reason}`,
	);
}

/**
 * Remove a worktree. Let git refuse, unless the person has already been asked.
 *
 * Without `force`, git declines to remove a worktree with changes in it, and
 * that refusal is the last check standing between somebody and work they cannot
 * get back — DevHub's own idea of "clean" is a poll up to a minute old, so it is
 * never the authority. This is the path a removal takes when DevHub believes the
 * worktree is clean: nothing is confirmed, because there is nothing to lose, and
 * if the poll was stale git says so and nothing has happened.
 *
 * `force` is the other path, and it is only ever reached through the question
 * that names what will be destroyed. It exists because git's refusal is a dead
 * end otherwise: a worktree with uncommitted changes could not be removed from
 * DevHub at all, however sure the person was.
 *
 * git looks for what is not tracked whatever the person set
 * (`status.showUntrackedFiles=no`, which spares a large repository's `git
 * status`): with that, it would take a worktree with new files in it for clean,
 * and delete them.
 *
 * The branch is not touched either way: see `deleteWorktree` in the controller.
 */
export async function removeWorktree(
	git: GitIn,
	worktree: string,
	force: boolean,
): Promise<void> {
	await runGit(
		git,
		["worktree", "remove", ...(force ? ["--force"] : []), worktree],
		{
			cwd: git.folder,
			settings: { "status.showUntrackedFiles": "normal" },
		},
	);
}

/**
 * Unlock a worktree DevHub locked, before it is removed: the reason it was
 * locked with, to lock it with again if it stays (`lockWorktree`); undefined
 * for one that is not locked, or not there, which is what is wanted already.
 *
 * Only DevHub's own lock. One somebody else put there (`git worktree lock`, for
 * a disk that is not always mounted; git's own, while it makes one) says that
 * the worktree is to stay, and is theirs to take off.
 */
export async function unlockWorktree(
	git: GitIn,
	worktree: string,
): Promise<string | undefined> {
	const lock = (await listWorktrees(git)).find(
		(record) => record.path === worktree,
	)?.lock;
	if (lock !== undefined && !lock.startsWith(WORKTREE_LOCK_REASON))
		throw workspaceFailure(
			`${worktree} は DevHub 以外が git worktree lock でロックしている${lock === "" ? "" : `（理由: ${lock}）`}ため、削除しませんでした。削除してよければ「git -C ${readableShellWord(git.folder)} worktree unlock ${readableShellWord(worktree)}」でロックを外してから、もう一度削除してください。`,
		);
	try {
		await runGit(git, ["worktree", "unlock", worktree], {
			cwd: git.folder,
		});
	} catch (failure: unknown) {
		if (lock !== undefined) throw failure;
		return undefined;
	}
	// A git before 2.31 lists no locks: it was locked, and DevHub locks its own.
	return lock ?? WORKTREE_LOCK_REASON;
}

/**
 * Lock the worktree DevHub made, so that a `git worktree prune` run inside its
 * dev container, where the record's back-pointer names a path that is not
 * there, cannot forget it (see `runtime/worktreeMount.ts`). A git that cannot
 * leaves it unlocked, and says so in the log: the worktree is there, and
 * failing it for this would orphan it.
 */
export async function lockWorktree(
	git: GitIn,
	worktree: string,
	reason: string,
): Promise<void> {
	await runGit(git, ["worktree", "lock", "--reason", reason, worktree], {
		cwd: git.folder,
	}).catch((failure: unknown) => {
		bestEffortFailed(`locking the worktree ${worktree}`, failure);
	});
}

/**
 * Forget a worktree whose folder is not there any more: git keeps an
 * administrative record per worktree, and leaving it behind is what makes the
 * *next* `git worktree add` on that path refuse. This one and no other, as a
 * `git worktree prune` would: another whose folder cannot be seen now may be on
 * a disk that is not mounted, and what only its record holds (a commit no
 * branch has, what was staged) would go with it. One git has no record of is
 * forgotten already.
 */
export async function forgetWorktree(
	git: GitIn,
	worktree: string,
): Promise<void> {
	const records = await listWorktrees(git);
	if (records.some((record) => record.path === worktree))
		await removeWorktree(git, worktree, false);
}

/**
 * Bring one branch here from a remote other than `origin`, for a question
 * rather than for work: a pull request's head on a fork this clone already
 * has as a remote.
 *
 * Best effort, and deliberately so: what it changes is only how much this
 * clone knows about somebody else's copy — a branch that arrives can be
 * offered, one that does not is reported as out of reach. `origin` itself is
 * never fetched here; the assignment fetched it once, first
 * (`fetchOriginFirst`).
 */
export async function fetchBranchFrom(
	git: GitIn,
	remote: string,
	branch: string,
	cancel?: CancellationToken,
): Promise<void> {
	const asked = thisMoment();
	try {
		const common = await commonDirectory(git, cancel);
		if (common === undefined) return;
		await inRepositoryTurn(
			common,
			asked,
			(turn) => fetchInTurn(turn, git, [remote, branch], cancel),
			cancel,
		);
	} catch (failure: unknown) {
		bestEffortFailed(`fetching ${branch} from ${remote}`, failure);
	}
}

/**
 * The one `git fetch` DevHub runs: in a turn of the repository, shared with
 * whoever came before it began, and kept going past a git outside DevHub.
 *
 * `--quiet`: only what went wrong is said, so that a fetch of hundreds of
 * branches cannot push its own error past what DevHub reads of it.
 */
async function fetchInTurn(
	turn: RepositoryTurn,
	git: GitIn,
	from: readonly string[],
	cancel?: CancellationToken,
): Promise<void> {
	// git takes options after the remote too, and a pull request's branch is
	// named by whoever pushed it: `--upload-pack=…` is a name one can push.
	const args = ["fetch", "--quiet", "--", ...from];
	await turn.shared(args.join(" "), () =>
		despiteOutsiders(
			git,
			() =>
				runGit(git, args, {
					cwd: git.folder,
					timeoutMs: NETWORK_TIMEOUT_MS,
					cancel,
				}),
			cancel,
		),
	);
}

/**
 * A step that is allowed to not happen — a fork's branch fetched for a
 * question, a lock, the clone's idea of `origin`'s default — not having
 * happened. What it was for goes on without it, as each step's doc says; the
 * failure is not dropped: it is logged in git's own words. A cancel is not a
 * failure of the step but the person stopping all of it, and goes on up.
 */
function bestEffortFailed(step: string, failure: unknown): void {
	if (isCancellation(failure)) throw failure;
	console.warn(`[devhub] git: ${step} did not happen: ${failureText(failure)}`);
}

/**
 * Fetch `origin` once, before anything is decided about the work's branch.
 *
 * Assigning an Issue asks several questions whose answers are on the remote —
 * does the Issue's branch exist there, which is a pull request's head, which
 * branch is the default to start a new one from — and they are only as good as
 * the last fetch. So the fetch comes first, once, and every later step is
 * handed its result (`WorktreeOptions.origin`) rather than fetching again.
 *
 * A fetch that fails stops here with git's own reason (`fetchFailure`), unless
 * the person has already said to go on from the copy on disk
 * (`allowStaleBase`): the window asks them, the command line takes it as
 * `--offline`.
 */
export async function fetchOriginFirst(
	git: GitIn,
	options: Pick<WorktreeOptions, "allowStaleBase" | "says" | "cancel"> = {},
	/** Stops the fetch itself; `options.cancel` only gives up its turn. */
	cancel?: CancellationToken,
): Promise<OriginFetch> {
	const asked = thisMoment();
	const [remotes, common] = await Promise.all([
		remoteNames(git, cancel),
		commonDirectory(git, cancel),
	]);
	// Nothing to fetch, so no turn to wait for.
	if (common === undefined || !remotes.includes("origin")) return "on-disk";
	const { says, cancel: left } = options;
	if (repositoryBusy(common)) says?.("waiting_for_git");
	const fetched = await inRepositoryTurn(
		common,
		asked,
		(turn) => {
			left?.check();
			says?.("worktree");
			return fetchOrigin(turn, git, remotes, options, cancel);
		},
		cancel,
	);
	return fetched ? "fetched" : "on-disk";
}

/** How `ensureWorktree` makes one, and what it tells whoever asked. */
export interface WorktreeOptions extends WorktreeTerms {
	/** Told how far it is, for whoever asked to show. */
	readonly says?: (step: WorktreeStep) => void;
	/**
	 * Whoever asked has left. The caller is answered at once (`cancelled`). A
	 * git that is running is not cut off: a worktree half made is what every
	 * later git in the clone stops on. A fetch ends as it would have, and is
	 * the answer of whoever waits for it; the worktree made is taken away
	 * again, and the branch made for it.
	 */
	readonly cancel?: CancellationToken;
	/**
	 * Told of the worktree at `path` that could not be taken away again, and
	 * why: somebody, or a hook, has put files there.
	 */
	readonly stays?: (path: string, reason: string) => void;
	/** Told of the worktree made at `path`, there from now on; of one found, nothing. */
	readonly made?: (path: string) => void;
}

/** The branch asked for, by name. */
function askedBranch(branch: string): string {
	const name = branch.trim();
	if (name.length === 0) {
		throw workspaceFailure("ブランチ名を入力してください。");
	}
	return name;
}

/**
 * The repository `git.folder` is of, to check a branch out from. One with no
 * commit has nothing to check out: git answers "invalid reference" for
 * whatever base it is given. Refused here, in a sentence that says what would
 * fix it, rather than letting git refuse it in terms that describe the
 * argument DevHub built instead of the thing the person asked for.
 */
async function checkedOutFrom(git: GitIn) {
	const [repository, common] = await Promise.all([
		readRepository(git, git.folder),
		commonDirectory(git),
	]);
	if (!repository || common === undefined) {
		throw workspaceFailure(`${git.folder} は Git リポジトリではありません。`);
	}
	if (repository.unborn) {
		throw workspaceFailure(
			`${baseName(repository.mainWorktree)} にはまだコミットがないため、チェックアウトするものがありません。最初のコミットをプッシュしてから再試行してください。`,
		);
	}
	return { repository, common };
}

/**
 * The worktree for a piece of work's branch, made if it is not there yet.
 *
 * Where the branch already is decides first: git's record of which worktree
 * holds which branch is the answer to "is this work checked out", whatever the
 * folder is called — so a worktree made by hand, or by an earlier DevHub that
 * named folders after branches, is switched to rather than duplicated. Only a
 * branch that is checked out nowhere gets a new worktree, and that one goes
 * where `newWorktreeDirectory` says: named for the Issue, not for the branch.
 *
 * A directory already at that name is never written into. A worktree holding
 * a different branch there is refused with the branch it holds — it may be the
 * same Issue's work under an older name, and which of the two to keep is the
 * person's call, not a folder to open under the wrong branch — and anything
 * else there is refused as being in the way. A branch that exists locally or
 * on a remote is checked out rather than forked; one that does not exist yet
 * starts from the remote's default branch (see `baseRef`).
 *
 * All of that is decided and done in one turn of the repository
 * (`repositoryTurns.ts`), so that two callers wanting one branch get the one
 * worktree. A branch whose worktree is there already is answered before the
 * turn: it waits for nobody's fetch.
 */
export async function ensureWorktree(
	git: GitIn,
	work: WorktreeWork,
	branch: string,
	options: WorktreeOptions = {},
): Promise<string> {
	const asked = thisMoment();
	const name = askedBranch(branch);
	const { folder, says, cancel } = options;
	if (folder !== undefined && (await folderIsDirectory(git.runtime, folder)))
		return folder;
	const { repository, common } = await checkedOutFrom(git);

	const named = newWorktreeDirectory(repository.mainWorktree, {
		...options,
		work,
		branch: name,
	});
	const exact = options.folderName === undefined ? undefined : named;
	/** The worktree that holds the branch; refused when it is not the one named. */
	const holding = (
		worktrees: readonly ListedWorktree[],
	): ListedWorktree | undefined => {
		const existing = worktrees.find((record) => record.branch === name);
		if (existing && exact !== undefined && existing.path !== exact)
			throw workspaceFailure(
				`${name} is checked out in the worktree ${existing.path}, not in ${exact}. Pass --worktree-name ${baseName(existing.path)} to work there, or another branch.`,
			);
		return existing;
	};
	// One still being made is not there yet: the turn waits for whoever makes it.
	const there = holding(
		repository.worktrees.filter(({ lock }) => lock !== BEING_MADE),
	);
	if (there !== undefined && !(await wasDeletedByHand(git.runtime, there.path)))
		return there.path;

	const startOf = branchStart(git, work, name, options);
	const make = (turn: RepositoryTurn) => {
		says?.("worktree");
		const step = async (): Promise<string> => {
			let worktrees = await listWorktrees(git);
			const existing = holding(worktrees);
			if (existing !== undefined) {
				if (!(await wasDeletedByHand(git.runtime, existing.path)))
					return existing.path;
				// Its record holds the branch, which is made a worktree again.
				const main = gitIn(git, repository.mainWorktree);
				await unlockWorktree(main, existing.path);
				await forgetWorktree(main, existing.path);
				worktrees = worktrees.filter((record) => record !== existing);
			}

			const target =
				folder !== undefined &&
				!worktrees.some((record) => record.path === folder) &&
				!(await exists(git.runtime, folder))
					? folder
					: named;
			const occupant = worktrees.find((record) => record.path === target);
			if (occupant) {
				throw workspaceFailure(
					`${target} はすでに ${name} ではなく ${occupant.branch ?? "切り離された HEAD"} のワークツリーです。そのワークツリーを削除するか、自分で ${name} をチェックアウトしてから再試行してください。`,
				);
			}
			if (await exists(git.runtime, target)) {
				throw workspaceFailure(
					`${target} はすでに存在し、${name} のワークツリーではありません。`,
				);
			}

			const start = await startOf(turn);
			// `--relative-paths` where this git has it: see `worktreeAddArguments`.
			const add = await worktreeAddArguments(git);
			cancel?.check();
			await runGit(
				git,
				start.kind === "new"
					? // A new branch does not track the trunk it starts from: that is
						// where it came from, not where it goes, and git's default
						// `autoSetupMerge` would make `origin/main` its upstream — which
						// every later question about "this branch on the remote" reads.
						[...add, "--no-track", "-b", name, target, start.base]
					: start.kind === "local"
						? [...add, target, name]
						: // Started from the remote-tracking ref by name: a branch of the
							// same name on a second remote must not be able to decide this. A
							// picked remote branch says `--track` outright, so the local
							// branch it becomes follows the remote one whatever
							// `branch.autoSetupMerge` says.
							[
								...add,
								...(work.kind === "branch" ? ["--track"] : []),
								"-b",
								name,
								target,
								start.ref,
							],
				{
					cwd: git.folder,
					// Checking out a branch that only exists on `origin` fetches it.
					timeoutMs: NETWORK_TIMEOUT_MS,
				},
			);
			if (cancel?.isCancelled === true) {
				await takeBack(
					git,
					target,
					start.kind === "local" ? undefined : name,
					options.stays,
				);
				cancel.check();
			}
			// `disposeWorktreeFolder` unlocks it before removing.
			await lockWorktree(
				git,
				target,
				options.forOrchestrator === true
					? ORCHESTRATOR_LOCK_REASON
					: WORKTREE_LOCK_REASON,
			);
			options.made?.(target);
			return target;
		};
		return despiteOutsiders(git, step, cancel, (waiting) =>
			says?.(waiting ? "waiting_for_git" : "worktree"),
		);
	};
	if (repositoryBusy(common)) says?.("waiting_for_git");
	// Left by whoever asked, it goes on until what it made is taken away.
	return inRepositoryTurn(
		common,
		asked,
		(turn) => whileOnMachine(git.runtime.id, () => make(turn)),
		cancel,
	);
}

/**
 * Whether worktree `path`, which git has a record of, was deleted without git:
 * it is not there, and the folder it was in is. With that gone too, its disk
 * may only not be mounted, and nothing is known of it.
 */
async function wasDeletedByHand(
	runtime: Runtime,
	path: string,
): Promise<boolean> {
	try {
		return (
			(await runtime.stat(path)) === "absent" &&
			(await runtime.stat(parentPath(path))) === "directory"
		);
	} catch (error: unknown) {
		// Could not be looked at, which opening it says: not known to be gone.
		bestEffortFailed(`looking whether ${path} is there`, error);
		return false;
	}
}

/**
 * Take away the worktree just made in this turn, and the branch made for it:
 * whoever asked for it has left (`WorktreeOptions.cancel`). Not forced: what
 * somebody has put there since is theirs, and it stays, and is told (`stays`).
 */
async function takeBack(
	git: GitIn,
	target: string,
	made: string | undefined,
	stays: WorktreeOptions["stays"],
): Promise<void> {
	try {
		await removeWorktree(git, target, false);
	} catch (failure: unknown) {
		bestEffortFailed(`taking away the worktree ${target}`, failure);
		stays?.(target, failureText(failure));
		return;
	}
	if (made !== undefined)
		await runGit(git, ["branch", "-D", made], { cwd: git.folder }).catch(
			(failure: unknown) => {
				bestEffortFailed(`deleting the branch ${made}`, failure);
			},
		);
}

/** What a branch about to be checked out is, or starts from. */
type BranchStart =
	| BranchWhereabouts
	/** Nowhere yet: cut from `base`. */
	| { readonly kind: "new"; readonly base: string };

/**
 * Where the branch of a piece of work comes from: the one rule a worktree and
 * the clone's own folder check it out by. Read in the repository's turn, and
 * again each time the step it is part of runs again (`despiteOutsiders`).
 */
function branchStart(
	git: GitIn,
	work: WorktreeWork,
	name: string,
	options: WorktreeOptions,
): (turn: RepositoryTurn) => Promise<BranchStart> {
	// Such a ref can be pushed and fetched, but git's own commands take it for
	// an option, or check its commit out with no branch.
	if (name.startsWith("-"))
		throw workspaceFailure(
			`${name} は - で始まり、git がブランチ名として受け付けないため、チェックアウトしません。リモートでブランチの名前を変えてから、もう一度開いてください。`,
		);
	/** The remote's ref an earlier run of the step began the branch from. */
	let begunFrom: string | undefined;
	return async (turn) => {
		const remotes = await remoteNames(git);
		const find = async (): Promise<BranchWhereabouts | undefined> => {
			const here = await findBranch(git, name, remotes);
			if (here?.kind === "remote") begunFrom = here.ref;
			// git makes the branch and then writes what it follows, so a config
			// locked from outside leaves one that follows nothing.
			else if (here !== undefined && begunFrom !== undefined)
				await runGit(git, ["branch", `--set-upstream-to=${begunFrom}`, name], {
					cwd: git.folder,
				});
			return here;
		};
		// Somebody else's branch, perhaps pushed since the last fetch: brought
		// here before asking whether it is here. A picked one was listed from
		// this clone's own refs, and has nothing to fetch.
		if (work.kind === "pull") await fetchOrigin(turn, git, remotes, options);
		const here = await find();
		if (here !== undefined) return here;
		// Work that exists already and is nowhere is a failure, not a branch to
		// create: that would hand somebody an empty branch under the name of
		// the work they asked for.
		if (work.kind === "pull" || (work.kind === "branch" && !work.create))
			throw workspaceFailure(
				work.kind === "branch"
					? branchNowhere(name, true)
					: `${branchNowhere(name)}フォークからのプルリクエストのブランチはフォーク側にあります。`,
			);
		const base = await baseRef(turn, git, remotes, options);
		// That fetched, unless this assignment had already: a branch of this name
		// somebody pushed since the last fetch is here now.
		const arrived = options.origin === undefined ? await find() : undefined;
		return arrived ?? { kind: "new", base };
	};
}

/**
 * Check a branch out in the repository's own folder rather than in a worktree,
 * starting it from the remote's default branch when it does not exist yet.
 *
 * The same rules as `ensureWorktree` for where the branch comes from — here,
 * on a remote, or new from `baseRef` without tracking the trunk — and for a
 * pull request whose branch is nowhere, which is refused rather than invented.
 *
 * A root with uncommitted changes is refused: `git switch` would carry them
 * onto the other branch or stop half-way, and either is a decision about
 * somebody's unsaved work that is theirs to make. A branch already checked out
 * in another worktree is refused too, because git gives one branch one folder.
 * And so is a root with commits no branch has: `git switch` would leave them
 * where only the reflog names them.
 */
export async function switchRootBranch(
	git: GitIn,
	work: WorkItem,
	branch: string,
	options: WorktreeOptions = {},
): Promise<string> {
	const asked = thisMoment();
	const name = askedBranch(branch);
	const { repository, common } = await checkedOutFrom(git);
	const root = repository.mainWorktree;
	const main = gitIn(git, root);
	const startOf = branchStart(main, work, name, options);
	return inRepositoryTurn(common, asked, (turn) =>
		despiteOutsiders(main, async () => {
			if ((await readBranch(git, root)) === name) return root;
			const holder = await worktreeForBranch(main, name);
			if (holder !== undefined) {
				throw workspaceFailure(
					`${name} はすでに ${holder} にチェックアウトされています。代わりにそのフォルダを開いてください。`,
				);
			}
			if ((await readDirty(main)) !== false) {
				throw workspaceFailure(
					`${baseName(root)} に${UNCOMMITTED}があります。コミットかスタッシュをするか、代わりにブランチをワークツリーとして開いてください。`,
				);
			}
			const loose = await commitsOnNoBranch(main);
			if (loose > 0)
				throw workspaceFailure(
					`${root} には、${LOOSE_COMMITS}が ${String(loose)} 件あり、ブランチを切り替えると失われるため、切り替えませんでした。「${branchCommand(root)}」でブランチに残すか、代わりにブランチをワークツリーとして開いてください。`,
				);
			const start = await startOf(turn);
			await runGit(
				git,
				start.kind === "new"
					? // Not tracking the trunk it starts from: see `ensureWorktree`.
						["switch", "--no-track", "-c", name, start.base]
					: start.kind === "local"
						? ["switch", name]
						: ["switch", "-c", name, start.ref],
				{ cwd: root, timeoutMs: NETWORK_TIMEOUT_MS },
			);
			return root;
		}),
	);
}

/** Where an Issue's branch is to be checked out, and on what terms. */
export interface IssueCheckoutOptions extends WorktreeOptions {
	/** In the clone's own folder (`switchRootBranch`) rather than a worktree. */
	readonly inRoot?: boolean;
}

/** The folder a branch is checked out in, and how the fetch before it went. */
export interface CheckedOut {
	readonly path: string;
	readonly origin: OriginFetch;
}

/**
 * The folder for an Issue's or a pull request's branch, `origin` fetched first.
 *
 * The one order an assignment's git runs in: fetch `origin` once
 * (`fetchOriginFirst`) — unless the caller already did and hands the result
 * in — and only then look at which worktree holds the branch, whether it
 * exists here or on a remote, and what a new one starts from, each of which is
 * handed that result instead of fetching again.
 */
export async function prepareIssueCheckout(
	git: GitIn,
	work: WorkItem,
	branch: string,
	options: IssueCheckoutOptions = {},
): Promise<CheckedOut> {
	const origin = options.origin ?? (await fetchOriginFirst(git, options));
	options.cancel?.check();
	const terms: WorktreeOptions = { ...options, origin };
	const path =
		options.inRoot === true
			? await switchRootBranch(git, work, branch, terms)
			: await ensureWorktree(git, work, branch, terms);
	return { path, origin };
}

/**
 * The worktree a Workspace is asked for on, found or made: an assignment's
 * with its fetch first (`prepareIssueCheckout`), whose answer `origin` is.
 */
export async function wantedWorktree(
	command: GitCommand,
	{ clone, work, branch, ...terms }: WorktreeWanted,
	how: Pick<WorktreeOptions, "says" | "cancel" | "stays" | "made"> = {},
): Promise<Pick<CheckedOut, "path"> & Partial<CheckedOut>> {
	const options = { ...terms, ...how };
	const git = gitIn(command, clone);
	return work.kind === "branch"
		? {
				path: await ensureWorktree(git, work, branch, options),
			}
		: prepareIssueCheckout(git, work, branch, options);
}

/**
 * `git worktree add`, with `--relative-paths` when this git understands it.
 *
 * A worktree's `.git` is a one-line file, `gitdir: <path>`, pointing at its
 * record in the main repository's `.git/worktrees/<name>`, and git has always
 * written that path absolute — `/Users/me/src/widget/.git/worktrees/…`. That
 * is fine on this Mac and fatal in a dev container: the container sees the
 * worktree at `/workspaces/…`, the absolute path names a folder that is not
 * there, and every git command inside answers "not a git repository". Git 2.48
 * added `--relative-paths`, which writes both links (the worktree's `.git` and
 * the record's `gitdir` back-pointer) relative to each other, so the pair keeps
 * working wherever the two folders are mounted side by side — which is what
 * `devcontainer up --mount-git-worktree-common-dir` does (see
 * `runtime/worktreeMount.ts` and `docs/remote-containers.md`).
 *
 * An older git refuses the option outright, so the version is asked first and
 * an older one gets the plain command: its worktrees work everywhere they
 * always did, and a container gets the absolute-path fallback mount instead.
 * Existing worktrees are left as they are, and so is `worktree.useRelativePaths`:
 * `git worktree repair --relative-paths` converts one, and is the person's to
 * run, because it rewrites links that a git older than 2.48 — another tool's,
 * or the one inside an old container image — can no longer read.
 */
async function worktreeAddArguments(
	command: GitCommand,
): Promise<readonly string[]> {
	return (await gitSupportsRelativeWorktrees(command))
		? ["worktree", "add", "--relative-paths"]
		: ["worktree", "add"];
}

/** Whether `git worktree add --relative-paths` exists here (git >= 2.48). */
export async function gitSupportsRelativeWorktrees(
	command: GitCommand,
): Promise<boolean> {
	const version = await runGit(command, ["--version"]).catch(() => "");
	return gitVersionAtLeast(version, 2, 48);
}

/**
 * Whether `git --version`'s answer is at least `major.minor`.
 *
 * Read loosely, because vendors decorate it — "git version 2.39.5 (Apple
 * Git-154)" — and an answer that cannot be read at all is taken as too old:
 * the plain command is the one every git understands.
 */
export function gitVersionAtLeast(
	answer: string,
	major: number,
	minor: number,
): boolean {
	const found = /(\d+)\.(\d+)/u.exec(answer);
	if (!found) return false;
	return numbersAtLeast(found.slice(1).map(Number), [major, minor]);
}

/**
 * Where a new branch starts: the remote's default branch, brought up to date.
 *
 * Not the branch that happens to be checked out. Work on an Issue starts from
 * what everyone else is starting from, and a worktree made while standing on
 * somebody's half-finished branch would inherit it silently — which is the
 * kind of mistake that is only discovered in review.
 *
 * `origin/HEAD` is what "the default branch" means locally; it is refreshed
 * first, so a branch made today starts from what `origin` has today. A clone
 * with no `origin` has no such answer, and the branch checked out in the main
 * worktree is the closest thing the repository itself can say. When even that
 * is missing — a repository with no commits, or a detached head — DevHub says
 * so rather than picking something.
 *
 * The fetch happens every time — once, at the start of an assignment
 * (`fetchOriginFirst`, handed on as `options.origin`), or here when nobody
 * fetched first — and a fetch that fails is not worked around quietly. It stops the worktree and is reported with git's own reason, and the
 * step that asked for the branch offers the second answer: start from the
 * `origin` already on disk anyway. That is a decision with consequences — work
 * based on a copy that may be days old — so it is the person's to make, once,
 * where they can read why they are being asked.
 */
async function baseRef(
	turn: RepositoryTurn,
	git: GitIn,
	remotes: readonly string[],
	options: WorktreeOptions,
): Promise<string> {
	if (remotes.includes("origin")) {
		const fetched = await fetchOrigin(turn, git, remotes, options);
		// The remote's own answer first, when it can be asked: a local
		// `origin/HEAD` is only what the clone was told when it was made, and a
		// repository whose default moved from `master` to `main` keeps pointing
		// at `origin/master` — gone after a pruning fetch, or still there but
		// no longer where work starts. This is the only place DevHub talks to
		// the remote for an answer rather than for objects, so it is not
		// attempted at all when the network has just been shown not to work.
		if (fetched) {
			const named = await turn.shared("remote show origin", async () => {
				const shown = await runGit(git, ["remote", "show", "origin"], {
					cwd: git.folder,
					timeoutMs: NETWORK_TIMEOUT_MS,
				}).catch(() => "");
				return /^\s*HEAD branch:\s*(\S+)\s*$/mu.exec(shown)?.[1] ?? "";
			});
			if (
				named !== "" &&
				named !== "(unknown)" &&
				(await readCommit(git, `origin/${named}`)) !== undefined
			) {
				// Keep the clone's own idea of the default in step with it.
				await runGit(git, ["remote", "set-head", "origin", named], {
					cwd: git.folder,
				}).catch((failure: unknown) => {
					bestEffortFailed(`setting origin's HEAD to ${named}`, failure);
				});
				return `origin/${named}`;
			}
		}
		const known = await originDefault(git);
		if (known !== undefined) return `origin/${known}`;
	}
	const local = await readBranch(git, git.folder);
	// By its whole name: a tag of the same name would be taken for it.
	if (local !== undefined) return branchRef(local);
	throw workspaceFailure(
		"新しいブランチの起点がわかりません: このリポジトリには origin もチェックアウト中のブランチもありません。",
	);
}

/**
 * Bring `origin` up to date, or say why not.
 *
 * One implementation for the two reasons DevHub fetches — to start a branch
 * from what everyone else is starting from, and to find a branch somebody else
 * pushed — because they want the same thing from a failure: without leave to go
 * on it stops the worktree and is reported in git's own words, and with leave
 * it answers that the copy on disk is what there is.
 *
 * A repository with no `origin` has nothing to fetch and nothing to report.
 */
async function fetchOrigin(
	turn: RepositoryTurn,
	git: GitIn,
	remotes: readonly string[],
	options: Pick<WorktreeOptions, "allowStaleBase" | "origin">,
	cancel?: CancellationToken,
): Promise<boolean> {
	// Fetched already, at the start of this assignment: its answer stands.
	if (options.origin !== undefined) return options.origin === "fetched";
	if (!remotes.includes("origin")) return false;
	try {
		await fetchInTurn(turn, git, ["origin"], cancel);
		return true;
	} catch (error: unknown) {
		// Not swallowed: without leave to go on, this is the answer, and the
		// person is told what git said and asked what to do about it.
		if (options.allowStaleBase !== true) throw fetchFailure(failureText(error));
		return false;
	}
}

/**
 * Whether there is anything at all at this path, on the repository's machine.
 *
 * A probe through the runtime and not `node:fs`, because the path is beside a
 * checkout that may be on another machine, and a `stat` of it here would be a
 * question about the wrong disk — one that answers "nothing there" for a
 * folder that is very much there.
 */
async function exists(runtime: Runtime, path: string): Promise<boolean> {
	return (await runtime.stat(path)) !== "absent";
}
