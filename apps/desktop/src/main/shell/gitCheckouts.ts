/**
 * What git does to a repository's checkouts: a branch is fetched and checked
 * out, in a worktree of its own or in the root, and a worktree is locked, let
 * go of and removed. Where a worktree goes is `model/worktrees.ts`'s to say.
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
import { LOOSE_COMMITS, UNCOMMITTED } from "../../model/workAtRisk.js";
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
 * The fetch before a new branch did not work. It has a code of its own because
 * it is the only failure here with a second answer: to start from `origin` as
 * it is on disk (`allowStaleBase`). The question quotes its title.
 */
function fetchFailure(reason: string): NamedFailure {
	return failureSaying(
		"git_fetch_failed",
		`最新の変更を取得できませんでした: ${reason}`,
	);
}

/**
 * Remove a worktree. Without `force`, git declines to remove one with changes
 * in it, and that refusal is the last check standing between somebody and work
 * they cannot get back: DevHub's own idea of "clean" is a poll up to a minute
 * old. `force` is only ever reached through the question that names what will
 * be destroyed.
 *
 * git looks for what is not tracked whatever the person set
 * (`status.showUntrackedFiles=no`, which spares a large repository's `git
 * status`): with that, it would take a worktree with new files in it for clean,
 * and delete them.
 *
 * The branch is not touched either way.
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
 * Lock the worktree DevHub made (`runtime/worktreeMount.ts` says why). A git
 * that cannot leaves it unlocked, and says so in the log: the worktree is
 * there, and failing it for this would orphan it.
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
 * branch has, what was staged) would go with it.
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
 * Bring one branch here from a remote other than `origin`: a pull request's
 * head on a fork this clone already has as a remote. Best effort: a branch that
 * does not arrive is reported as out of reach.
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
 * The one `git fetch` DevHub runs. `--quiet`: only what went wrong is said, so
 * that a fetch of hundreds of branches cannot push its own error past what
 * DevHub reads of it.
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
 * A step that is allowed to not happen did not: it is logged in git's own
 * words. A cancel is not a failure of the step but the person stopping all of
 * it, and goes on up.
 */
function bestEffortFailed(step: string, failure: unknown): void {
	if (isCancellation(failure)) throw failure;
	console.warn(`[devhub] git: ${step} did not happen: ${failureText(failure)}`);
}

/**
 * Fetch `origin` once, before anything is decided about the work's branch:
 * whether it exists there, which is a pull request's head, which branch is the
 * default. Every later step is handed the result (`WorktreeOptions.origin`).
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

export interface WorktreeOptions extends WorktreeTerms {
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

const OR_AS_A_WORKTREE =
	"か、代わりにブランチをワークツリーとして開いてください。";

function askedBranch(branch: string): string {
	const name = branch.trim();
	if (name.length === 0) {
		throw workspaceFailure("ブランチ名を入力してください。");
	}
	return name;
}

/**
 * The repository `git.folder` is of, to check a branch out from. One with no
 * commit is refused here: git would answer "invalid reference", which is about
 * the argument DevHub built and not about what the person asked for.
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
 * The worktree for a piece of work's branch, made if it is not there yet
 * (`docs/agent-gui.md`, "Resuming an earlier session").
 *
 * A directory already at the new one's name is refused, whatever branch it
 * holds: it may be the same Issue's work under an older name, and which of the
 * two to keep is the person's call.
 *
 * Looking for the branch and making the worktree are one turn of the repository
 * (`repositoryTurns.ts`), so that two callers wanting one branch get the one
 * worktree.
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
						: // From `ref` by name (`BranchWhereabouts`). A picked remote branch
							// says `--track` outright, so the local branch it becomes follows
							// the remote one whatever `branch.autoSetupMerge` says.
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
 * from where `branchStart` says.
 *
 * A root with uncommitted changes is refused: `git switch` would carry them
 * onto the other branch or stop half-way, and either is a decision about
 * somebody's unsaved work that is theirs to make. So is a branch already
 * checked out in another worktree, because git gives one branch one folder, and
 * a root with commits no branch has: `git switch` would leave them where only
 * the reflog names them.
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
					`${baseName(root)} に${UNCOMMITTED}があります。コミットかスタッシュをする${OR_AS_A_WORKTREE}`,
				);
			}
			const loose = await commitsOnNoBranch(main);
			if (loose > 0)
				throw workspaceFailure(
					`${root} には、${LOOSE_COMMITS}が ${String(loose)} 件あり、ブランチを切り替えると失われるため、切り替えませんでした。「${branchCommand(root)}」でブランチに残す${OR_AS_A_WORKTREE}`,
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

export interface IssueCheckoutOptions extends WorktreeOptions {
	/** In the clone's own folder (`switchRootBranch`) rather than a worktree. */
	readonly inRoot?: boolean;
}

export interface CheckedOut {
	readonly path: string;
	readonly origin: OriginFetch;
}

/**
 * The folder for an Issue's or a pull request's branch, `origin` fetched first
 * (`fetchOriginFirst`) unless the caller hands its own fetch in.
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
 * `git worktree add`, with `--relative-paths` when this git understands it: the
 * worktree's link and its record's then name each other relatively, so the pair
 * keeps working wherever the two folders are mounted side by side. DevHub's own
 * dev containers do not need it (`runtime/worktreeMount.ts`).
 *
 * An older git refuses the option outright. The worktrees there already are
 * left as they are, and so is `worktree.useRelativePaths`: `git worktree repair
 * --relative-paths` rewrites links that a git older than 2.48 (another tool's,
 * or one inside an old container image) can no longer read, so it is the
 * person's to run.
 */
async function worktreeAddArguments(
	command: GitCommand,
): Promise<readonly string[]> {
	return (await gitSupportsRelativeWorktrees(command))
		? ["worktree", "add", "--relative-paths"]
		: ["worktree", "add"];
}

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
 * Not the branch that happens to be checked out: a worktree made while standing
 * on somebody's half-finished branch would inherit it silently, which is the
 * kind of mistake that is only discovered in review.
 *
 * A clone with no `origin` has no such answer, and the branch checked out in it
 * is the closest thing the repository itself can say. When even that is missing
 * DevHub says so rather than picking something.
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
	if (local !== undefined) return branchRef(local);
	throw workspaceFailure(
		"新しいブランチの起点がわかりません: このリポジトリには origin もチェックアウト中のブランチもありません。",
	);
}

/**
 * Bring `origin` up to date; whether it was. A repository with no `origin` has
 * nothing to fetch and nothing to report.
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
		if (options.allowStaleBase !== true) throw fetchFailure(failureText(error));
		return false;
	}
}

/**
 * Whether there is anything at all at this path. Asked through the runtime and
 * not `node:fs`, because the checkout may be on another machine.
 */
async function exists(runtime: Runtime, path: string): Promise<boolean> {
	return (await runtime.stat(path)) !== "absent";
}
