/**
 * What each workspace is working on, kept up to date.
 *
 * Two questions. The first is cheap and always answerable: which branch is
 * checked out, asked of the machine the checkout is on. The second costs a
 * round trip to GitHub and is asked for any workspace whose `origin` is a
 * GitHub repository — *what is this branch about?*, which is one question with
 * two halves: the pull request out from the branch, and the Issue the branch
 * names when it names one. GitHub is always asked from *this* machine, whatever
 * machine the checkout is on: the credentials and the network are here, and all
 * that has to come from the far end is the remote and the branch.
 *
 * **A clock per machine, not a clock.** A poll interval is a fact about a link
 * — the number that is a fork on this Mac is a flood on a host across an ocean
 * — so each machine with an open Workspace on it gets its own pair of clocks at
 * its own `cadence.repositoryPollMs`, and a slow host cannot hold this Mac's
 * rows up. There is still exactly one projection, published by all of them, so
 * no row can be drawn two ways.
 *
 * **The branch is the unit.** Everything remote is keyed by
 * `owner/repo@branch`, which every workspace in a GitHub repository has. An
 * Issue is not: keyed by its number, a workspace on `spike/rework` with a pull
 * request open would have nothing to show.
 *
 * **A failed look never blanks the display.** What was last known stays on
 * screen and the reason travels beside it, until a later look succeeds and
 * replaces both. The alternative — clearing on failure — makes a flaky network
 * look like an Issue that was closed.
 *
 * **How many are read at once is nobody's business but DevHub's.** Every
 * branch is read every round, in as few requests as GitHub takes, and each has
 * an age of its own (`branchReadings.ts`). What the Orchestrator learned of an
 * item meanwhile is on the row at once (`githubItemKeeper.ts`). What somebody opens, points at or
 * acts on is read then, if it is older than they would call current
 * (`looked`). Until a branch's first answer its row says it is being read;
 * where GitHub's own limit holds it back, it says from when it goes on.
 *
 * **What makes a row change, and how late it can be.** Four triggers, named in
 * `diagnostics/rounds.ts` and reported per Workspace by `devhub --metrics`, so
 * "the sidebar feels slow" can be answered with which one last fired rather
 * than with a guess. A *full round* is `refresh` — every local fact for every
 * Workspace on one machine, then GitHub for every branch among them, the
 * selected Workspace's first. A *branch
 * round* is `refreshBranches` — one `git` per Workspace and nothing else.
 *
 * | trigger  | what fires it                        | what it runs               |
 * | -------- | ------------------------------------ | -------------------------- |
 * | `poll`   | a clock at `cadence.repositoryPollMs`| a full round (and, on a second clock, a branch round) |
 * | `head`   | `HEAD`/`refs/`/`packed-refs` written | a branch round, then a full round for each machine whose branch moved |
 * | `focus`  | the window coming to the front       | a full round per machine, at most one per `cadence.repositoryFocusRefreshMinIntervalMs` |
 * | `manual` | the refresh chord (`Cmd+Q R`)        | a full round per machine   |
 *
 * Worst case per fact, on this Mac's minute:
 *
 * | fact                | refreshed by                  | worst case |
 * | ------------------- | ----------------------------- | ---------- |
 * | branch              | `head`, and every trigger     | ~1 s after a checkout (250 ms debounce, 1 s ceiling); a minute if the watch could not be armed |
 * | dirty               | full rounds and `looked` — no watcher | a minute, or 10 s once the window is re-focused or the row looked at |
 * | ahead (upstream)    | full rounds only              | as dirty; a commit writes `HEAD`, so `head` covers it too |
 * | remote / push name  | full rounds only              | a minute; these change about never |
 * | pull request state  | full rounds, `looked`, and the Orchestrator's reading | a minute, or 10 s on re-focus or once looked at; a checkout drags it along via `head` |
 * | Issue linkage       | full rounds only              | as the pull request |
 *
 * The one fact with no event behind it is *dirty* (an Editor that shows the
 * changes has it read again as it hears of them: `checkoutChanges.ts`). A watcher on the working
 * tree would give it one, and it is deliberately not here: a repository being
 * built writes thousands of files a second, and the watch would have to be
 * taught every `.gitignore` in the tree to stay quiet — which is `git status`
 * again, run on every write. A focus round is the cheap answer to the case
 * that actually bites, which is coming back from a terminal where you just
 * edited something.
 */

import type { MachineId } from "../../model/machineId.js";
import { CheckoutChanges } from "./checkoutChanges.js";
import type { Workspace } from "../../model/workspace.js";
import type { RemoteIdentity } from "../../model/location.js";
import { activityCounters, COUNTER } from "../diagnostics/counters.js";
import type {
	RepositoryRoundTrigger,
	WorkspaceRepositoryRound,
} from "../diagnostics/rounds.js";
import {
	issueFromBranch,
	type RepositoryReference,
	repositoryUrl,
} from "../../model/github.js";
import { gitHubRepositoryOf } from "../../model/remoteIdentity.js";
import { watchLimitAdvice } from "../../model/unfollowedWords.js";
import { HeadWatcher } from "./headWatcher.js";
import type {
	RepositoryStatusWire,
	WorkspaceRepositoryWire,
} from "../../ipc/repositoryStatus.js";
import {
	readAhead,
	readBranch,
	readRepository,
	type RepositoryFacts,
} from "./gitReadings.js";
import { type GitCommand } from "./git.js";
import { clockTime } from "../../model/clockTime.js";
import { reasonOf } from "../../model/failure.js";
import { because, type Wording } from "../../model/notice.js";
import { reasonIn, type Reason } from "../../model/refusal.js";
import type { Runtime } from "../runtime/runtime.js";
import {
	BranchReadings,
	branchKey,
	LOOKED,
	NEWEST,
	ROUND,
	type ReadingTrust,
} from "./branchReadings.js";
import {
	paceEvery,
	STEADY_PACE,
	type PollPace,
	type PollWait,
} from "./pollCadence.js";
import { readGitHubToken } from "./ghCli.js";
import { type BranchReference } from "./github.js";
import type { GitHubItemKeeper } from "./githubItemKeeper.js";

/** How long somebody waits for what is old of a Workspace to be read again. */
const LOOK_WAIT_MS = 2_000;

export interface RepositoryStatusDeps {
	/** The git for one machine, resolved on it. */
	readonly gitCommand: (runtime: Runtime) => Promise<GitCommand>;
	/** Where what GitHub says of an item is kept, whoever asked it. */
	readonly items: GitHubItemKeeper;
	/** This machine's child environment (`childEnvironment`), read at each use. */
	readonly environment: () => Readonly<Record<string, string | undefined>>;
	readonly workspaces: () => readonly Workspace[];
	/**
	 * The machine a Workspace's folder is on. Each Workspace's own: two open
	 * ones can sit on two machines, the git that reads one of them means
	 * nothing on the other, and what a poll may cost is a property of the link.
	 */
	readonly runtimeOf: (workspace: Workspace) => Runtime;
	/** The Workspace the selection is on: its branch is read first in a round. */
	readonly selected: () => string | undefined;
	/** The rows, and what is wrong that no row says. */
	readonly publish: (
		status: RepositoryStatusWire,
		troubles: readonly RepositoryTrouble[],
	) => void;
	/**
	 * The Workspaces in the order their rows are in, read before and after a
	 * reading is published: which repository each is a checkout of is this
	 * watcher's answer, and the order is made of it (`model/workspaceOrder.ts`).
	 */
	readonly order: () => readonly string[];
	/** What was just published moved that order. */
	readonly reordered: () => void;
	/** What the two clocks wait on: stretched while nobody is looking (`pollCadence.ts`). */
	readonly pace?: PollPace;
}

/** What a trouble no row says is about: at most one of each stands at a time. */
export const REPOSITORY_TROUBLES = ["github", "watch"] as const;

/**
 * Something that keeps the rows from being as current as they should be and
 * that no row says, as its notice: which it is and what helps, in the
 * person's words, and the program's beside them. It is over when a later
 * reading no longer has it, and by no other rule.
 */
export interface RepositoryTrouble extends Wording {
	readonly about: (typeof REPOSITORY_TROUBLES)[number];
}

/**
 * What this workspace's checked-out branch gives GitHub to answer about.
 *
 * Three answers, because there are three situations and only one of them is
 * "nothing to show". A workspace whose `origin` is not a GitHub repository has
 * nothing to ask, and that is a fact, not a failure. A branch that *names an
 * Issue* but whose remote cannot be turned into a GitHub repository is a
 * failure, and it used to be drawn exactly like the fact — which is how a
 * person on `feature/128-tidy` with a working `gh` was left with a blank line
 * and nothing to read.
 */
type BranchReading =
	| { readonly kind: "none" }
	| { readonly kind: "branch"; readonly reference: BranchReference }
	| {
			readonly kind: "unresolved";
			readonly number: number;
			readonly reason: Reason;
	  };

/**
 * Where a checkout's Issues and pull requests are numbered: `upstream` in a
 * fork, else `origin`, and nothing when `origin` is not a github.com
 * repository.
 *
 * In a fork the branch is in `origin` and the Issue it names is in
 * `upstream`: a fork's own Issues are either turned off or numbered
 * independently, so asking `origin` about `#128` answers about a different
 * Issue or about none. `upstream` is the name `gh repo fork` gives it, which
 * is what makes this a rule rather than a guess.
 *
 * An `upstream` DevHub cannot read as a github.com repository is ignored
 * rather than reported: it is a remote the person added for their own
 * reasons, and `origin` is still a perfectly good answer.
 *
 * The one answer for every question asked of a number: what a branch's pull
 * request and Issue are looked up in, and what a bare `#128` in a GUI
 * Agent's conversation links to (`WorkspaceRepositoryWire.issueRepository`).
 */
function issueRepositoryOf(
	remote: RemoteIdentity | undefined,
	upstream: RemoteIdentity | undefined,
): RepositoryReference | undefined {
	const head = remote && gitHubRepositoryOf(remote);
	return head && ((upstream && gitHubRepositoryOf(upstream)) ?? head);
}

/**
 * What a workspace is working on: whatever its checked-out branch is about.
 *
 * The branch is the only link, for the Issue and for the pull request alike: a
 * record of the Issue a Workspace was given could not follow a checkout. The
 * branch is read every round, so switching branches moves both the Issue
 * and the pull request with it, and a workspace sitting on `master` is linked
 * to whatever `master` itself has, which is the true answer.
 *
 * Only against a GitHub remote: a branch name means nothing without knowing
 * whose repository it is in, and the branch cannot say. That is why the remote
 * is still read from git rather than derived alongside it.
 *
 * **An alias is not resolved here, and deliberately.** `remoteIdentity` already
 * normalises a remote as far as it can be normalised without leaving the
 * machine — credentials, scheme, trailing `.git` — and what is left is a host
 * that is either `github.com` or is not. A `~/.ssh/config` alias (`git@gh:me/x`)
 * and a non-default port both survive that as something this pattern rejects.
 * Reading the SSH config to fold them in was considered and refused: the
 * identity is what a clone is matched to a repository by (`git.ts`,
 * `issues.ts`), so a second rule that only this call site applies would make
 * two remotes equal here and unequal there — one fact with two answers, which
 * is the shape of bug this whole file exists to avoid. So the alias stays
 * unresolved and says so, and if folding aliases is ever wanted it belongs in
 * `remoteIdentity`, once, for every caller at the same time.
 */
function branchFromLocal({
	remote,
	upstream,
	branch,
	pushBranch,
}: RepositoryFacts): BranchReading {
	if (branch === undefined) return { kind: "none" };
	const named = issueFromBranch(branch);
	const number = named?.number;
	const head = remote && gitHubRepositoryOf(remote);
	const item = issueRepositoryOf(remote, upstream);
	if (!head || !item) {
		// Nothing to ask, and whether that is worth saying depends entirely on
		// whether the branch was making a claim. `spike/rework` on a self-hosted
		// remote is a workspace with nothing to show and no problem;
		// `feature/128-tidy` on the same remote is a branch that says it is about
		// Issue 128 and a row that cannot say whose.
		if (number === undefined) return { kind: "none" };
		return {
			kind: "unresolved",
			number,
			reason:
				remote === undefined
					? {
							message:
								"this branch names an issue, but the workspace has no `origin` remote to say whose.",
							shown:
								"このリポジトリにはリモート `origin` がないため、どのリポジトリの Issue かわかりません。",
						}
					: {
							message: `\`origin\` is \`${remote}\`, which DevHub cannot read as a github.com repository, so it cannot tell whose issue this is.`,
							shown: `リモート \`origin\`（${remote}）が github.com のリポジトリではないため、どのリポジトリの Issue かわかりません。`,
						},
		};
	}
	return {
		kind: "branch",
		reference: {
			owner: item.owner,
			repository: item.repository,
			headOwner: head.owner,
			branch,
			// The name on the remote when git knows one, and the local name when
			// it does not. One rule, and the fallback is not a guess: a branch
			// with no push destination has not been pushed, and the name it will
			// have the first time somebody pushes it is the one it has here.
			remoteBranch: pushBranch ?? branch,
			...(number === undefined ? {} : { issueNumber: number }),
			// A tracker's Issue is numbered where the branch says, not where the
			// checkout numbers its own.
			...(named?.in === undefined ? {} : { issueIn: named.in }),
		},
	};
}

/** One workspace, as far as the local half of the round could get. */
interface LocalReading {
	readonly workspace: Workspace;
	/** When this look at the checkout began (ms since the epoch). */
	readonly readAt: number;
	/** What git said of it; a folder that is no repository has none. */
	readonly facts?: RepositoryFacts;
	/** Work here that removing the folder would destroy, as of the last look. */
	readonly dirty?: boolean;
	/** Commits the branch's upstream does not have, as of the last look. */
	readonly ahead?: number;
	/** What GitHub is asked about, when there is a GitHub repository to ask. */
	readonly reference?: BranchReference;
	/** The Issue the branch named, when it named one nothing could be read for. */
	readonly number?: number;
	/** Why this row cannot answer, when the local half already knows. */
	readonly reason?: Reason;
}

/** A look at a checkout, with what the branch it is on asks of GitHub. */
function readingOf(
	look: Pick<LocalReading, "workspace" | "readAt" | "dirty" | "ahead">,
	facts: RepositoryFacts | undefined,
): LocalReading {
	if (facts === undefined) return look;
	const asked = branchFromLocal(facts);
	return {
		...look,
		facts,
		...(asked.kind === "branch" ? { reference: asked.reference } : {}),
		...(asked.kind === "unresolved"
			? { number: asked.number, reason: asked.reason }
			: {}),
	};
}

/**
 * The two clocks one machine's checkouts are polled on.
 *
 * Per machine and not per watcher, because a poll interval is a fact about a
 * link: the number that is a fork on this Mac is a flood on a host across an
 * ocean, and one pair of clocks covering both would have to pick one of them.
 */
interface Clocks {
	readonly runtime: Runtime;
	readonly slow: PollWait;
	readonly fast: PollWait;
}

export class RepositoryStatusWatcher {
	/** One pair of clocks per machine that has an open Workspace on it. */
	private readonly clocks = new Map<MachineId, Clocks>();
	/** The machines whose checkouts are being read, so a slow link never stacks rounds. */
	private readonly inFlight = new Set<MachineId>();
	/** What was being watched when the last look was started. */
	private watching: string | undefined;
	/**
	 * What GitHub said of each branch. Asked from *this* machine, whichever
	 * machine the checkout is on: the token and the network are here, and the
	 * host the repository sits on may have neither.
	 */
	private readonly branches: BranchReadings;
	/** The last local reading for each workspace, by workspace id. */
	private readonly readings = new Map<string, LocalReading>();
	/** The checkouts somebody looked at, being read again, by workspace id. */
	private readonly rereading = new Map<string, Promise<void>>();
	/** git, as each machine's last round resolved it, by machine. */
	private readonly commands = new Map<MachineId, GitCommand>();
	/**
	 * When each machine's checkouts were last read by a round, so a focus can
	 * tell whether looking again would learn anything. What GitHub said has an
	 * age of its own, per branch (`branchReadings.ts`).
	 *
	 * Per machine and not per Workspace, because a round *is* per machine: the
	 * unit that reads git once covers every Workspace on that host at the same
	 * time, and a per-Workspace budget over a shared round would be two answers
	 * to "may this run now". What is per Workspace is the *reading* below —
	 * which is a report of what happened, not a decision.
	 */
	private readonly lastRoundAt = new Map<MachineId, number>();
	/** Each Workspace's last full round, by workspace id, for `--metrics`. */
	private readonly lastRound = new Map<
		string,
		{ readonly at: number; readonly trigger: RepositoryRoundTrigger }
	>();
	/** What is changed in each checkout, for the rows and for the Editors that show it. */
	readonly changes: CheckoutChanges;
	/** `HEAD`, watched, so a checkout is noticed rather than polled for. */
	private readonly heads = new HeadWatcher(
		() => {
			this.changes.touchedAll();
			void this.refreshBranches();
		},
		() => {
			this.publish();
		},
	);
	/**
	 * It runs from `start` to `stop`. DevHub's projection moves before `start`
	 * too, and a round then would ask for git before there is the login
	 * shell's environment to find it in.
	 */
	private stopped = true;
	private published: RepositoryStatusWire = { workspaces: [] };

	constructor(private readonly deps: RepositoryStatusDeps) {
		this.changes = new CheckoutChanges(deps);
		this.branches = new BranchReadings({
			items: deps.items,
			token: () => readGitHubToken(deps.environment()),
			changed: () => {
				this.publish();
			},
		});
	}

	/**
	 * The last reading published: the answer a page gets when it asks — a
	 * window opened between two rounds must not have to wait a minute to draw
	 * a branch name.
	 */
	get last(): RepositoryStatusWire {
		return this.published;
	}

	/** What the last reading says of a Workspace; nothing before its first round. */
	of(workspaceId: string | undefined): WorkspaceRepositoryWire | undefined {
		return this.published.workspaces.find(
			(entry) => entry.workspaceId === workspaceId,
		);
	}

	/**
	 * How old what the row says is: when the oldest part of it was read, git's
	 * or GitHub's, and why GitHub's last look at it was incomplete, where the
	 * row does not say so itself.
	 */
	ageOf(workspaceId: string): {
		readonly readAt?: number;
		readonly incomplete?: Reason;
	} {
		const entry = this.readings.get(workspaceId);
		if (entry === undefined) return {};
		if (entry.reference === undefined) return { readAt: entry.readAt };
		const { asOf, failure } = this.branches.of(entry.reference);
		return {
			...(asOf === undefined ? {} : { readAt: Math.min(entry.readAt, asOf) }),
			...(failure === undefined || this.of(workspaceId)?.unavailable
				? {}
				: { incomplete: failure.reason }),
		};
	}

	/**
	 * Which repository each Workspace is a checkout of (`RepositoryOf`), for
	 * the projection: the reading the Sidebar's button draws, so the order on
	 * screen and the order the chords step through are the same list.
	 */
	readonly repositoryOf = (workspaceId: string): string | undefined =>
		this.of(workspaceId)?.mainWorktree;

	/**
	 * A reading goes out, and is the last one. One that changes which
	 * repository a Workspace is a checkout of changes the list, and the list is
	 * the projection's: it is told so only when the order actually moved, so a
	 * poll that learned nothing redraws nothing.
	 */
	private publish(): void {
		if (this.stopped) return;
		const before = this.deps.order().join("\0");
		this.published = this.project();
		this.deps.publish(this.published, this.troubled());
		if (before !== this.deps.order().join("\0")) this.deps.reordered();
	}

	start(): void {
		this.stopped = false;
		this.observe();
	}

	stop(): void {
		this.stopped = true;
		this.watching = undefined;
		this.heads.stop();
		for (const id of [...this.clocks.keys()]) this.unfollow(id);
	}

	/**
	 * Run a pair of clocks for exactly the machines that have Workspaces on them.
	 *
	 * The only place a clock is started or stopped, for the reason the Agent
	 * reconciler has one: "which loops exist" has to have one answer. A machine
	 * that has just gained its first Workspace is polled at once rather than
	 * waiting the interval out, and one that has lost its last stops costing
	 * anything — an ssh runtime with nothing open on it must not go on paying a
	 * round trip a minute to be told so.
	 */
	private follow(): void {
		if (this.stopped) return;
		const wanted = new Map<MachineId, Runtime>();
		for (const workspace of this.deps.workspaces()) {
			wanted.set(workspace.machine, this.deps.runtimeOf(workspace));
		}
		for (const id of [...this.clocks.keys()]) {
			if (!wanted.has(id)) this.unfollow(id);
		}
		for (const [id, runtime] of wanted) {
			if (this.clocks.has(id)) continue;
			// On the pace (`pollCadence.ts`): a minute in front of a person,
			// longer while nobody looks, and due again the moment they are back.
			const pace = this.deps.pace ?? STEADY_PACE;
			const interval = (): number => runtime.cadence.repositoryPollMs;
			this.clocks.set(id, {
				runtime,
				slow: paceEvery(pace, interval, () => {
					activityCounters.record(COUNTER.repositoryStatusRound);
					void this.refresh(runtime, "poll");
				}),
				// The fast clock, and the whole reason there are two. Which branch
				// is checked out changes while somebody watches — they run
				// `git switch` and look at the Sidebar — and it costs one command
				// to answer. What GitHub says about an Issue costs a round trip and
				// changes when somebody on another continent clicks a button.
				// Putting both on the slow clock meant a branch you had just
				// changed took up to a minute to appear.
				//
				// The safety net, not the mechanism. `heads` is what makes a
				// checkout appear at once; this is what keeps a branch from staying
				// wrong forever if an event is ever missed or a checkout could not
				// be watched at all.
				fast: paceEvery(pace, interval, () => {
					activityCounters.record(COUNTER.repositoryBranchRound);
					void this.refreshBranches();
				}),
			});
			void this.refresh(runtime, "poll");
		}
	}

	private unfollow(id: MachineId): void {
		const clocks = this.clocks.get(id);
		if (!clocks) return;
		clocks.slow.cancel();
		clocks.fast.cancel();
		this.clocks.delete(id);
		this.commands.delete(id);
		// A machine nothing is open on any more has no round to have been recent:
		// keeping the stamp would make the first focus after re-opening a
		// Workspace on it the one focus that decides not to look.
		this.lastRoundAt.delete(id);
	}

	/**
	 * The set of workspaces may have moved: look again if it actually did.
	 *
	 * Called whenever the projection changes, which is far more often than
	 * anything here can have changed — a selection, a resize, an agent's status.
	 * Comparing what is being watched is what keeps a poll a poll rather than
	 * something that runs git on every keystroke. The machine is part of the
	 * comparison, because a Workspace relocated to another host is the same id
	 * asking a different machine.
	 */
	observe(): void {
		if (this.stopped) return;
		const signature = this.deps
			.workspaces()
			.map((workspace) => `${workspace.id}${workspace.machine}`)
			.join("\n");
		if (signature === this.watching) return;
		this.watching = signature;
		this.changes.keepOnly(
			new Set(this.deps.workspaces().map((workspace) => workspace.id)),
		);
		// `follow` polls a machine that has just appeared; the ones that were
		// already there are asked again because their set of Workspaces moved.
		const existing = [...this.clocks.values()].map((clocks) => clocks.runtime);
		this.follow();
		for (const runtime of existing) void this.refresh(runtime, "poll");
	}

	/**
	 * Look now, because somebody asked.
	 *
	 * The same round the slow clock runs, not a second path: what a person means
	 * by "refresh" is "do the poll you were going to do anyway, now" — and a
	 * refresh that read something the poll does not would make the sidebar say
	 * two different things depending on how it was last updated. What differs is
	 * how old GitHub's answers may be: not at all (`NEWEST`). A round already
	 * reading the checkouts is left to finish (`refresh` refuses to overlap),
	 * which is the honest answer to asking for a look while one is happening.
	 */
	look(): void {
		for (const clocks of this.clocks.values())
			void this.refresh(clocks.runtime, "manual");
	}

	/**
	 * Somebody opened this Workspace, points at its row, or is about to act on
	 * what the row says: whatever of it is older than they would call current is
	 * read again. The age is a focus's, for the checkout and for what GitHub says
	 * alike. This resolves once it has been read, or after `LOOK_WAIT_MS`: from
	 * then on they go by what was last known, and what comes later is published
	 * as any reading is.
	 *
	 * Only this Workspace's, and not a round: a pointer crossing the Sidebar
	 * must not be a `git status` of every checkout on the machine. One no round
	 * has read yet is left to the round that is on its way to it.
	 */
	async looked(workspaceId: string): Promise<void> {
		const look = this.readLooked(workspaceId);
		let waited: ReturnType<typeof setTimeout> | undefined;
		const late = new Promise<"late">((resolve) => {
			waited = setTimeout(resolve, LOOK_WAIT_MS, "late");
		});
		try {
			// The race holds a rejection back from whoever stopped waiting, and one
			// is a bug: a promise of its own takes it to the root handler.
			if ((await Promise.race([look, late])) === "late") void look.then();
		} finally {
			clearTimeout(waited);
		}
	}

	private async readLooked(workspaceId: string): Promise<void> {
		await this.checkoutLooked(workspaceId);
		const reference = this.readings.get(workspaceId)?.reference;
		if (reference !== undefined && !this.stopped)
			await this.branches.read([reference], LOOKED);
	}

	/**
	 * The checkout's half of `looked`, for what rests on git alone — whether a
	 * worktree may go without a question. Never two at a time for one Workspace.
	 */
	async checkoutLooked(workspaceId: string): Promise<void> {
		const underWay = this.rereading.get(workspaceId);
		if (underWay !== undefined) return underWay;
		const entry = this.readings.get(workspaceId);
		const runtime = entry && this.deps.runtimeOf(entry.workspace);
		const command = runtime && this.commands.get(runtime.id);
		if (
			entry === undefined ||
			runtime === undefined ||
			command === undefined ||
			this.stopped ||
			runtime.silence() !== undefined ||
			Date.now() - entry.readAt <
				runtime.cadence.repositoryFocusRefreshMinIntervalMs
		)
			return;
		const reading = this.readCheckout(command, entry.workspace).then((read) => {
			this.keep(read);
			this.publish();
		});
		this.rereading.set(workspaceId, reading);
		try {
			await reading;
		} finally {
			this.rereading.delete(workspaceId);
		}
	}

	/**
	 * One round, against one machine.
	 *
	 * The checkouts are never read twice at a time *per machine*: a slow link
	 * would otherwise stack a round's commands every minute, and two finishing
	 * out of order would publish an older answer over a newer one. Two machines
	 * do overlap, and must — that is the whole reason a cadence belongs to a
	 * link rather than to this class. GitHub's half keeps the same rule for each
	 * branch on its own (`branchReadings.ts`), so a round waiting on GitHub
	 * holds up no other.
	 *
	 * A round is over once every Workspace there is by then has been read: one
	 * opened while the others are read has asked for a round that this one
	 * stands for, and its row would name no branch until the next.
	 */
	private async refresh(
		runtime: Runtime,
		trigger: RepositoryRoundTrigger,
	): Promise<void> {
		if (this.inFlight.has(runtime.id)) return;
		this.inFlight.add(runtime.id);
		try {
			let unread = this.on(runtime);
			do {
				await this.readCheckouts(runtime, unread);
				unread = this.on(runtime).filter(
					({ id }) => this.readings.get(id)?.workspace.machine !== runtime.id,
				);
			} while (unread.length > 0 && !this.stopped);
		} finally {
			this.inFlight.delete(runtime.id);
		}
		this.lastRoundAt.set(runtime.id, Date.now());
		// The local half is done and costs nothing to show, so it is shown now
		// rather than after a round trip to GitHub. Branches, and the reasons a
		// row cannot name one, are on screen while the Issues are still being
		// asked about; the rows that are waiting say so.
		this.publish();
		if (this.stopped) return;
		await this.askGitHub(runtime, trigger === "manual" ? NEWEST : ROUND);
		// Stamped on the way out rather than on the way in, because what a
		// reading of "the last round" means is a round that *answered*.
		const at = Date.now();
		for (const workspace of this.on(runtime)) {
			this.lastRound.set(workspace.id, { at, trigger });
		}
	}

	/**
	 * Ask GitHub about every branch checked out on one machine. The selected
	 * Workspace's is asked about on its own, ahead of the rest: they share their
	 * requests, and so are answered together once the last of them is.
	 */
	private async askGitHub(
		runtime: Runtime,
		trust: ReadingTrust,
	): Promise<void> {
		const selected = this.deps.selected();
		const wanted = new Map<string, BranchReference>();
		let first: BranchReference | undefined;
		for (const { id } of this.on(runtime)) {
			const reference = this.readings.get(id)?.reference;
			if (reference === undefined) continue;
			wanted.set(branchKey(reference), reference);
			if (id === selected) first = reference;
		}
		if (first !== undefined) wanted.delete(branchKey(first));
		await Promise.all([
			first === undefined ? undefined : this.branches.read([first], trust),
			this.branches.read([...wanted.values()], trust),
		]);
	}

	/**
	 * The window has come back to the front: look, unless one just looked.
	 *
	 * This is the trigger VS Code's own git extension has had all along — it
	 * refreshes on `window.onDidChangeWindowState` — and the reason is that the
	 * moment a person's attention returns is the moment the rows are most likely
	 * to be wrong: they went to a terminal, ran `git commit`, and came back.
	 * Nothing in DevHub was watching for that, so until the next minute was up
	 * the Sidebar showed what the repository looked like before they left.
	 *
	 * Rate-limited per machine, because focus is not a request: alt-tabbing back
	 * a dozen times in a minute must not be a dozen rounds. A round already in
	 * flight is left alone by `refresh` itself, which is the same rule and not a
	 * second one.
	 */
	focused(): void {
		const now = Date.now();
		for (const clocks of this.clocks.values()) {
			const runtime = clocks.runtime;
			// A host that is not answering is a host a round would spend its
			// timeout on and learn nothing from. The poll keeps trying; a focus
			// does not queue up behind it.
			if (runtime.silence() !== undefined) continue;
			const last = this.lastRoundAt.get(runtime.id);
			if (
				last !== undefined &&
				now - last < runtime.cadence.repositoryFocusRefreshMinIntervalMs
			) {
				continue;
			}
			void this.refresh(runtime, "focus");
		}
	}

	/** Each Workspace's last full round, for `devhub --metrics`. */
	rounds(): readonly WorkspaceRepositoryRound[] {
		return [...this.lastRound].map(([workspaceId, round]) => ({
			workspaceId,
			lastRepositoryRound: {
				at: new Date(round.at).toISOString(),
				trigger: round.trigger,
			},
		}));
	}

	/** The Workspaces whose folder is on one machine, in row order. */
	private on(runtime: Runtime): readonly Workspace[] {
		return this.deps
			.workspaces()
			.filter((workspace) => workspace.machine === runtime.id);
	}

	/**
	 * What is checked out, re-read and published at once.
	 *
	 * One command per workspace and nothing else: the remote and the main
	 * worktree are read on the slow clock because they are the same as they were
	 * an hour ago, and the Issue is asked about on the slow clock because that
	 * is a round trip. So a branch a person has just switched appears within a
	 * couple of seconds, and what the new branch is *about* fills in behind it.
	 *
	 * A branch that names an Issue nobody has asked about yet does not wait for
	 * the minute to be up: the slow round is asked for immediately, and until it
	 * answers the row says it is asking.
	 *
	 * Every machine at once, and each row against the git its own machine
	 * resolved. There is no per-machine version of this: what it costs is one
	 * cheap command per open Workspace either way, and splitting it would be a
	 * second answer to "what is checked out" for no saving.
	 */
	private async refreshBranches(): Promise<void> {
		let moved = false;
		const wantsLook = new Set<MachineId>();
		await Promise.all(
			this.deps.workspaces().map(async (workspace) => {
				const command = this.commands.get(workspace.machine);
				const entry = this.readings.get(workspace.id);
				if (!command || !entry || this.inFlight.has(workspace.machine)) {
					return;
				}
				// A row that could not be read at all is the slow round's problem:
				// re-running one command against a repository git refused would only
				// produce the same refusal, without the reason it collected.
				const { facts } = entry;
				if (entry.reason !== undefined && facts?.branch === undefined) return;
				const branch = await readBranch(command, entry.workspace.root).catch(
					() => facts?.branch,
				);
				if (branch === facts?.branch) return;
				moved = true;
				// Every branch that moved, not only the ones nothing is known
				// about. A checkout changes what the row says about far more than
				// the branch name: the pull request out from the new branch, the
				// Issue it names, how far ahead of its upstream it is, and whether
				// switching left anything uncommitted behind. It used to ask only
				// when the new branch had never been looked up, which meant
				// switching *back* to a branch showed that branch's pull request as
				// it stood the last time anybody asked — up to a minute stale, and
				// unboundedly stale for a branch whose pull request was merged
				// while DevHub was watching a different one.
				wantsLook.add(workspace.machine);
				// A folder that has just become a repository is read whole by the
				// round asked for below.
				if (facts === undefined) return;
				// The push name belongs to the branch that has just been left, so it
				// is dropped rather than carried onto the new one. Until the slow
				// round reads it again the new branch is asked about under its
				// local name — the same fallback a branch nobody has pushed gets.
				// The fast clock asks one question: whatever else the slow clock
				// last saw stands until it looks again.
				const { workspace: of, readAt, dirty, ahead } = entry;
				this.readings.set(
					workspace.id,
					readingOf(
						{ workspace: of, readAt, dirty, ahead },
						{ ...facts, branch, pushBranch: undefined, unborn: false },
					),
				);
			}),
		);
		if (!moved) return;
		this.publish();
		// The branch is on screen; what it is about is now worth asking for
		// rather than waiting the rest of the minute out. A full round, and not a
		// GitHub lookup bolted on here: the round is the one thing that reads
		// every fact a checkout can change, and a second path that read some of
		// them would be the second answer this file exists to avoid. It asks
		// GitHub about every branch it finds, so one whose pull request moved
		// while DevHub was on another branch is corrected rather than replayed.
		for (const id of wantsLook) {
			const clocks = this.clocks.get(id);
			if (clocks) void this.refresh(clocks.runtime, "head");
		}
	}

	/** The local half of a round: these checkouts of one machine, read and kept. */
	private async readCheckouts(
		runtime: Runtime,
		workspaces: readonly Workspace[],
	): Promise<void> {
		const readAt = Date.now();
		const command = await this.deps.gitCommand(runtime).catch(reasonOf);
		if ("message" in command) {
			// No git at all: every row is blocked by the one thing, and says so.
			this.commands.delete(runtime.id);
			for (const workspace of workspaces)
				this.keep({ workspace, readAt, reason: command });
		} else {
			this.commands.set(runtime.id, command);
			for (const reading of await Promise.all(
				workspaces.map((workspace) => this.readCheckout(command, workspace)),
			))
				this.keep(reading);
		}
		// Awaited, so a checkout that could not be watched is already known when
		// this round is published. Re-arming here and nowhere else is what makes a
		// worktree created or removed since the last round pick up, or lose, its
		// watcher.
		await this.armHeads();
	}

	/** Keep what was read of a checkout, unless a later look was kept already. */
	private keep(reading: LocalReading): void {
		const known = this.readings.get(reading.workspace.id);
		if (known !== undefined && known.readAt > reading.readAt) return;
		this.readings.set(reading.workspace.id, reading);
	}

	/** Everything git says of one checkout. */
	private async readCheckout(
		command: GitCommand,
		workspace: Workspace,
	): Promise<LocalReading> {
		const readAt = Date.now();
		let facts;
		let dirty: boolean | undefined;
		let ahead: number | undefined;
		try {
			facts = await readRepository(command, workspace.root);
			// Only where it can mean something. A workspace that is not a
			// repository has nothing to be dirty about, and asking anyway
			// would be one more command per row per minute for an answer
			// nobody reads. Their failures are the repository's too.
			if (facts) {
				const changes = await this.changes.read(command, workspace);
				// Not read is not known, which is not clean.
				dirty =
					changes.kind === "changes" ? changes.files.length > 0 : undefined;
				ahead = await readAhead(command, workspace.root, facts.branch);
			}
		} catch (error: unknown) {
			// `readRepository` answers `undefined` for the one case that is not
			// a failure — a plain folder that is not a repository — so anything
			// thrown here is git refusing: a timeout, a permission, a broken
			// index, a repository owned by somebody else, a host that would not
			// answer. It is the failure this file is least able to guess at and
			// the one most worth reading, so the row says it in git's own words.
			return {
				workspace,
				readAt,
				reason: reasonIn(
					reasonOf(error),
					(why) => `DevHub could not read this repository: ${why}`,
					(why) =>
						`Git がこのフォルダのリポジトリを読み込めませんでした。${why}`,
				),
			};
		}
		return readingOf({ workspace, readAt, dirty, ahead }, facts);
	}

	/**
	 * Watch every checkout that is open, and nothing else.
	 *
	 * Keyed by workspace, rooted at the checkout git reported rather than at the
	 * folder the workspace was opened at: a workspace opened three directories
	 * inside a repository has no `.git` of its own, and a linked worktree's
	 * `HEAD` is not the main one's.
	 *
	 * Every machine's checkouts at once, because the watcher is asked for the
	 * set it should be watching and a set with one machine's rows missing is a
	 * set that closes the other machine's watchers.
	 */
	private async armHeads(): Promise<void> {
		await this.heads.arm(
			[...this.readings.values()].flatMap((entry) => {
				const command = this.commands.get(entry.workspace.machine);
				// No git means no checkout was read on that machine, so there is
				// nothing whose git directory is known.
				if (entry.facts === undefined || command === undefined) return [];
				return [
					{
						key: entry.workspace.id,
						worktree: entry.facts.worktree,
						// The machine the checkout is on is the machine its git ran
						// on. There is not a second answer to ask for, and asking one
						// would be how the two drift.
						runtime: command.runtime,
					},
				];
			}),
		);
	}

	/**
	 * What is wrong that no row says, each as its notice.
	 *
	 * A failure is said once. A row says its own: git refusing its folder, and
	 * GitHub refusing the Issue its branch names while nothing is known of it.
	 * What is left is what keeps rows behind while they go on showing what was
	 * last known, or a branch that names no Issue without its pull request.
	 */
	private troubled(): readonly RepositoryTrouble[] {
		return [this.gitHubTrouble(), this.watchTrouble()].filter(
			(trouble) => trouble !== undefined,
		);
	}

	private gitHubTrouble(): RepositoryTrouble | undefined {
		const failed = [...this.readings.values()].flatMap(({ reference }) => {
			if (reference === undefined) return [];
			const { status, failure } = this.branches.of(reference);
			if (failure === undefined) return [];
			const onRow = status === undefined && reference.issueNumber !== undefined;
			return [{ failure, onRow }];
		});
		const onRows = new Set(
			failed.filter((one) => one.onRow).map((one) => one.failure.reason.shown),
		);
		const left = failed
			.map((one) => one.failure)
			.filter((failure) => !onRows.has(failure.reason.shown));
		const failure = left.find((one) => one.until === undefined) ?? left[0];
		if (failure === undefined) return undefined;
		return failure.until === undefined
			? {
					about: "github",
					...because(
						"Issue とプルリクエストの状態を GitHub から取得できません。",
						failure.reason,
					),
				}
			: {
					about: "github",
					// Nothing is wrong and nothing is to be done: it goes on by itself.
					level: "info",
					summary:
						"GitHub の利用上限に達したため、Issue とプルリクエストの状態の更新を止めています。",
					detail: `${clockTime(failure.until, Date.now())} 以降に自動で再開します。それまでは最後に取得した状態を表示します。`,
					technical: failure.reason.message,
				};
	}

	/**
	 * A checkout that is only being polled.
	 *
	 * The fallback is safe — the branch is still re-read every round — and
	 * saying nothing about it is what would make it dangerous: a row a minute
	 * behind everything else looks exactly like DevHub working. So it is said,
	 * and `repository.head.watch.failed` counts it for `--metrics`.
	 */
	private watchTrouble(): RepositoryTrouble | undefined {
		const failures = this.heads.failures();
		const first = failures[0];
		if (!first) return undefined;
		const technical = failures
			.map(
				({ worktree, reason }) =>
					`DevHub could not watch ${worktree} for branch changes: ${reason}`,
			)
			.join("\n");
		const rest =
			failures.length > 1
				? ` ほか ${String(failures.length - 1)} 件のフォルダ`
				: "";
		return {
			about: "watch",
			level: "info",
			summary: "ブランチを切り替えても、すぐには表示に反映されません。",
			detail: `${first.worktree}${rest} の変更を監視できないため、約 1 分ごとに読み直しています。すぐに反映するには、「ブランチ、プルリクエスト、Issue の情報を更新」を実行してください。${watchLimitAdvice(technical, process.platform)}`,
			technical,
		};
	}

	/**
	 * The rows, from everything currently known.
	 *
	 * Built from state rather than from one round's locals, because three things
	 * publish it: the fast clock that has just re-read a branch, and one slow
	 * clock per machine that has just heard back from GitHub. One projection
	 * means none of them can draw a row differently.
	 */
	private project(): RepositoryStatusWire {
		const open = this.deps.workspaces();
		// A Workspace that has closed keeps no reading: the row it belonged to is
		// gone, and a reading nothing draws is a reading that goes stale unseen.
		const ids = new Set<string>(open.map((workspace) => workspace.id));
		for (const id of [...this.readings.keys()]) {
			if (!ids.has(id)) this.readings.delete(id);
		}
		// The same rule for the reading `--metrics` takes: a round against a
		// Workspace that has closed is not a fact about anything still on screen.
		for (const id of [...this.lastRound.keys()]) {
			if (!ids.has(id)) this.lastRound.delete(id);
		}
		this.branches.keepOnly(
			[...this.readings.values()].flatMap(({ reference }) => reference ?? []),
		);
		// In the model's order, and only the Workspaces a round has read: one
		// that opened a moment ago has no branch to draw yet and its machine's
		// round is already on its way.
		const entries = open.flatMap((workspace) => {
			const entry = this.readings.get(workspace.id);
			return entry ? [entry] : [];
		});
		const workspaces = entries.map((entry): WorkspaceRepositoryWire => {
			const { facts } = entry;
			const own = facts?.remote && gitHubRepositoryOf(facts.remote);
			const known =
				entry.reference === undefined
					? undefined
					: this.branches.of(entry.reference);
			const status = known?.status;
			const issueNumber = entry.reference?.issueNumber;
			// What was last known outranks a look that failed, so a network that
			// dropped never reads as an Issue that closed. The reason is drawn on
			// the row only when there is nothing known to draw instead.
			//
			// A reason the local half already found is always the row's own — git
			// refused for *this* workspace, or it has no remote to say whose branch
			// this is — and GitHub was never asked.
			//
			// GitHub's is drawn only where the row was expecting an answer a person
			// can name: a branch that names an Issue. Every branch in a GitHub
			// repository is asked about, including the ones that will never have a
			// pull request, so drawing that failure on all of them would put a red
			// line on every row in the window whenever the network drops, saying
			// once per row what one notice says once (`troubled`).
			//
			// Being asked again because somebody looked, and waiting for GitHub's
			// limit to pass, are not reasons: nothing is wrong, and an answer is on
			// its way.
			const failure =
				issueNumber === undefined || known?.asking === true
					? undefined
					: known?.failure;
			const reason =
				entry.reason ??
				(status === undefined && failure?.until === undefined
					? failure?.reason
					: undefined);
			const number = issueNumber ?? entry.number;
			return {
				workspaceId: entry.workspace.id,
				branch: facts?.branch,
				unborn: facts?.unborn,
				mainWorktree: facts?.mainWorktree,
				worktree: facts?.worktree,
				repositoryUrl: own && repositoryUrl(own),
				issueRepository: issueRepositoryOf(facts?.remote, facts?.upstream),
				dirty: entry.dirty,
				ahead: entry.ahead,
				defaultBranch: facts?.defaultBranch,
				// Only the Issue the branch names, never one that came with some
				// other answer: the branch is the one place a row's Issue comes from.
				issue:
					status?.issue !== undefined && status.issue.number === issueNumber
						? status.issue
						: undefined,
				pullRequest: status?.pullRequest,
				...(entry.reference !== undefined && status === undefined
					? { pullRequestUnknown: true as const }
					: {}),
				// Known which Issue, no answer yet, nothing wrong: the row says it
				// is being read — or from when, where GitHub's limit holds it back —
				// rather than showing the blank that means "about nothing". Only
				// ever one of the three.
				//
				// Only for a branch that names an Issue, for the same reason the
				// failure above is: a branch that names none is being asked a
				// question whose ordinary answer is "there is no pull request", and a
				// spinner on every row in the window every minute would be that
				// answer drawn as suspense.
				pending:
					status === undefined &&
					reason === undefined &&
					issueNumber !== undefined
						? {
								number: issueNumber,
								...(failure?.until === undefined
									? {}
									: { until: failure.until }),
							}
						: undefined,
				unavailable:
					reason === undefined
						? undefined
						: number === undefined
							? { reason }
							: { number, reason },
			};
		});

		return { workspaces };
	}
}
