/**
 * What a workspace is working on, and what makes it change.
 *
 * The whole of the link is the branch that is checked out. DevHub used to
 * prefer a record written when the person assigned an Issue and fall back to
 * the branch name — but a record cannot follow a checkout, so a workspace
 * assigned Issue 128 and then switched to `master` went on claiming 128. These
 * pin the replacement: the branch decides, every round.
 *
 * And the branch is now the whole of the *remote* question too. GitHub is asked
 * what is out from this branch, rather than being asked about an Issue and then
 * searched for a pull request whose body mentions it — so a workspace on a
 * branch that names no Issue can still have a pull request, and a pull request
 * that has been merged or closed is still something the row can say.
 */

import { aWorkspaceId } from "../../model/ids.testKit.js";
import type { WorkspaceId } from "../../model/ids.js";
import type { WorkspaceRepositories } from "../../model/workspaceRepository.js";
import type { MachineId } from "../../model/machineId.js";
import { knownItem, pullState } from "../../model/github.testKit.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bothRead } from "../../model/refusal.js";
import { learnedFrom } from "./branchStatus.testKit.js";
import type { BranchReference, BranchStatus } from "./github.js";
import { GitHubItemKeeper, type ItemAsker } from "./githubItemKeeper.js";
import type { RepositoryTrouble } from "./repositoryStatus.js";
import type { Runtime } from "../runtime/runtime.js";
import type { Workspace } from "../../model/workspace.js";
import { fakeOf } from "../../model/fake.testKit.js";
import { THIS_MACHINE, machineOfHost } from "../../model/machineId.js";

const readRepository = vi.fn();
const readBranch = vi.fn();
const readDirty = vi.fn();
const readAhead = vi.fn();
const lookAtBranch = vi.fn();
const readGitHubToken = vi.fn();

vi.mock("./gitReadings.js", () => ({
	readRepository: (...args: unknown[]) => readRepository(...args),
	readBranch: (...args: unknown[]) => readBranch(...args),
	readGitChanges: async (...args: unknown[]) => ({
		top: "/w",
		files: (await readDirty(...args)) ? [{ path: "a", state: "changed" }] : [],
	}),
	readIndexed: () => Promise.resolve(undefined),
	readAhead: (...args: unknown[]) => readAhead(...args),
}));
/**
 * What the `HEAD` watcher would call when git writes under a `.git`.
 *
 * The watcher has its own tests, against a real repository, because what it
 * does is filesystem behaviour and nothing about it can be learned from a
 * stand-in. Here it is a stand-in with one wire out of it, so a case can *be* a
 * checkout: the real thing calls this after its debounce, and everything above
 * that line — the branch round, and the full round it asks for — is what these
 * cases are about.
 */
let headChanged: () => void = () => undefined;
/** The checkouts it says it could not watch. */
let unwatched: readonly { worktree: string; reason: string }[] = [];

vi.mock("./headWatcher.js", () => ({
	HeadWatcher: class {
		constructor(onChange: () => void) {
			headChanged = onChange;
		}
		arm(): Promise<void> {
			return Promise.resolve();
		}
		failures(): readonly { worktree: string; reason: string }[] {
			return unwatched;
		}
		stop(): void {}
	},
}));
vi.mock("./ghCli.js", async (importOriginal) => ({
	...(await importOriginal<Record<string, unknown>>()),
	readGitHubToken: (...args: unknown[]) => readGitHubToken(...args),
}));
vi.mock("./github.js", async (importOriginal) => ({
	...(await importOriginal<Record<string, unknown>>()),
	// One look at many branches, as `lookAtBranch` answers each: they are
	// answered together, and one that is refused says so on its own.
	readBranchStatuses: async function* (
		references: readonly BranchReference[],
		token: string,
		{ items }: { readonly items: ItemAsker },
	) {
		yield await Promise.all(
			references.map(async (reference) => {
				try {
					const status = (await lookAtBranch(reference, token)) as BranchStatus;
					return { reference, about: learnedFrom(status, items, Date.now()) };
				} catch (failure: unknown) {
					if (!(failure instanceof GitHubUnavailable)) throw failure;
					return { reference, failure };
				}
			}),
		);
	},
}));

const { RepositoryStatusWatcher } = await import("./repositoryStatus.js");
const { GitHubUnavailable, limitReached } = await import("./githubHttp.js");
const { LOCAL_CADENCE } = await import("../runtime/local.js");
/**
 * The one number both of the watcher's clocks run on, from the machine the
 * checkouts are on. It used to be two constants in `repositoryStatus.ts` that
 * happened to agree with a third in `local.ts`.
 */
const POLL_MS = LOCAL_CADENCE.repositoryPollMs;

/** The last machine made under each id. */
const MACHINES = new Map<MachineId, Runtime>();

/**
 * A machine, as the watcher reads one: an id and a cadence.
 *
 * The watcher runs a pair of clocks per machine, so a case with two of these
 * is a case about two links — which is the whole reason the interval stopped
 * being a constant.
 */
function machine(
	id: MachineId,
	repositoryPollMs = LOCAL_CADENCE.repositoryPollMs,
	answers = true,
): Runtime {
	const made = fakeOf<Runtime>("Runtime", {
		id,
		cadence: { ...LOCAL_CADENCE, repositoryPollMs },
		// The focus trigger asks this before it spends a round: a host that is
		// not answering is a host the round would spend its timeout on.
		silence: () => (answers ? undefined : { since: 0, doing: "asking" }),
		ptyPlan: undefined,
		deepestExisting: undefined,
		linkAt: () => Promise.resolve(undefined),
	});
	MACHINES.set(id, made);
	return made;
}

/** An open Workspace on `runtime`. */
function open(id: string, root: string, runtime: Runtime): Workspace {
	return fakeOf<Workspace>("Workspace", { id, root, machine: runtime.id });
}

/** The machine a Workspace is on, for the watcher. */
const runtimeOf = ({ machine: id }: Workspace): Runtime => {
	const runtime = MACHINES.get(id);
	if (runtime === undefined) throw new Error(`no machine ${id}`);
	return runtime;
};

/** The focus rule's own number, from the machine the checkouts are on. */
const FOCUS_MIN_MS = LOCAL_CADENCE.repositoryFocusRefreshMinIntervalMs;

const HERE = machine(THIS_MACHINE);

const WORKSPACE = open("w-1", "/projects/widget", HERE);

/** What git says is checked out here. */
function checkedOut(branch: string | undefined) {
	readRepository.mockResolvedValue({
		mainWorktree: "/projects/widget",
		worktree: "/projects/widget",
		branch,
		pushBranch: branch,
		remote: "github.com/example/widget",
	});
	// The fast clock asks the cheap question; it must agree with the slow one
	// until a test says otherwise.
	readBranch.mockResolvedValue(branch);
	readDirty.mockResolvedValue(false);
	readAhead.mockResolvedValue(0);
}

/** What no row says, as of the last publish. */
let said: readonly RepositoryTrouble[] = [];

function watcher(published: WorkspaceRepositories[]) {
	return new RepositoryStatusWatcher({
		order: () => [],
		selected: () => undefined,
		reordered: () => undefined,
		items: new GitHubItemKeeper(),
		gitCommand: () => Promise.resolve({} as never),
		environment: () => ({}),
		runtimeOf,
		workspaces: () => [WORKSPACE],
		publish: (status, troubles) => {
			published.push(status);
			said = troubles;
		},
	});
}

/** One round, run and waited for: what it published, and what no row says. */
async function round(): Promise<
	WorkspaceRepositories & { readonly troubles: readonly RepositoryTrouble[] }
> {
	const running = watcher([]);
	running.start();
	await vi.waitFor(() => {
		expect(running.rounds()).toHaveLength(1);
	});
	running.stop();
	return { ...running.last, troubles: said };
}

beforeEach(() => {
	readAhead.mockResolvedValue(0);
	readGitHubToken.mockResolvedValue({ kind: "token", token: "token" });
	lookAtBranch.mockImplementation(
		(reference: {
			owner: string;
			repository: string;
			branch: string;
			issueNumber?: number;
		}) => ({
			issue:
				reference.issueNumber === undefined
					? undefined
					: {
							number: reference.issueNumber,
							title: `Issue ${String(reference.issueNumber)}`,
							state: "open",
							url: `https://github.com/${reference.owner}/${reference.repository}/issues/${String(reference.issueNumber)}`,
						},
		}),
	);
});

afterEach(() => {
	vi.clearAllMocks();
	unwatched = [];
});

describe("what a workspace is about", () => {
	it("is the Issue its checked-out branch names", async () => {
		checkedOut("feature/128-tidy-the-picker");
		const status = await round();
		expect(status.workspaces[0]?.branch).toBe("feature/128-tidy-the-picker");
		expect(status.workspaces[0]?.issue?.number).toBe(128);
	});

	it("follows a checkout, because nothing was written down", async () => {
		// The report this replaced: assigned 128, switched to master, still
		// claimed 128. The second round is a second checkout and nothing else.
		checkedOut("feature/128-tidy-the-picker");
		expect((await round()).workspaces[0]?.issue?.number).toBe(128);

		checkedOut("master");
		const after = await round();
		expect(after.workspaces[0]?.branch).toBe("master");
		expect(after.workspaces[0]?.issue).toBeUndefined();

		// And back again, to a different Issue.
		checkedOut("alice/fix/#9-crash");
		expect((await round()).workspaces[0]?.issue?.number).toBe(9);
	});

	it("reads a deep prefix with the number written as an Issue", async () => {
		// The name from the report. Every step of the chain handles it: git
		// reports it, the convention reads 1234 out of it, and the reference goes
		// to GitHub — so a workspace on this branch that shows no Issue is a
		// workspace whose *lookup* failed, not one that was never linked.
		checkedOut("step/feature/#1234-issue-body");
		const status = await round();
		expect(status.workspaces[0]?.issue?.number).toBe(1234);
		expect(lookAtBranch).toHaveBeenCalledWith(
			{
				owner: "example",
				repository: "widget",
				headOwner: "example",
				branch: "step/feature/#1234-issue-body",
				remoteBranch: "step/feature/#1234-issue-body",
				issueNumber: 1234,
			},
			"token",
		);
	});

	it("says on the row which Issue it is about when the look failed", async () => {
		// The reason used to be one line at the foot of the whole Sidebar, so a
		// row whose Issue could not be read looked exactly like a row about no
		// Issue at all. Both facts are now on the row that has them.
		checkedOut("feature/128-tidy");
		lookAtBranch.mockRejectedValue(
			new GitHubUnavailable(
				bothRead("GitHub has no issue example/widget#128."),
			),
		);

		const status = await round();
		const row = status.workspaces[0];
		expect(row?.issue).toBeUndefined();
		expect(row?.unavailable).toEqual({
			number: 128,
			reason: bothRead("GitHub has no issue example/widget#128."),
		});
		// And no notice repeats it: the second would read as a second problem.
		expect(status.troubles).toEqual([]);
	});

	it("says so on every row when `gh` is there and holds no token", async () => {
		checkedOut("feature/128-tidy");
		readGitHubToken.mockResolvedValue({ kind: "unauthenticated" });

		const status = await round();
		expect(status.workspaces[0]?.unavailable?.reason.shown).toMatch(
			/gh auth login/u,
		);
		expect(lookAtBranch).not.toHaveBeenCalled();
	});

	it("tells somebody with no `gh` to install it, not to log in", async () => {
		// The two used to be one answer, and the one sentence it produced told a
		// person with no GitHub CLI to run `gh auth login` — advice that cannot
		// work, for a reason that was never the reason.
		checkedOut("feature/128-tidy");
		readGitHubToken.mockResolvedValue({
			kind: "unrunnable",
			reason: {
				message: "there is no `gh` on DevHub's PATH",
				shown: "GitHub CLI（gh）が見つかりません。",
			},
		});

		const status = await round();
		const reason = status.workspaces[0]?.unavailable?.reason;
		expect(reason?.shown).toBe("GitHub CLI（gh）が見つかりません。");
		expect(reason?.message).toMatch(/no `gh` on DevHub's PATH/u);
		expect(reason?.message).toMatch(/Install the GitHub CLI/u);
		expect(reason?.message).not.toMatch(/gh auth login/u);
		// Said once, on the row.
		expect(status.troubles).toEqual([]);
	});

	it("keeps what it last knew rather than the reason it could not refresh it", async () => {
		// The rule the Sidebar's note already followed: a network that dropped
		// must not read as an Issue that closed. So a row that has an answer
		// keeps showing it, and the reason travels beside it rather than on it.
		//
		// One watcher across both rounds, because what is being tested is the
		// answer it remembers — a second watcher would start knowing nothing.
		checkedOut("feature/128-tidy");
		const published: WorkspaceRepositories[] = [];
		let watched: readonly Workspace[] = [WORKSPACE];
		const running = new RepositoryStatusWatcher({
			order: () => [],
			selected: () => undefined,
			reordered: () => undefined,
			items: new GitHubItemKeeper(),
			gitCommand: () => Promise.resolve({} as never),
			environment: () => ({}),
			runtimeOf,
			workspaces: () => watched,
			publish: (status, troubles) => {
				published.push(status);
				said = troubles;
			},
		});
		running.start();
		await vi.waitFor(() => {
			expect(published.length).toBeGreaterThanOrEqual(2);
		});
		expect(published.at(-1)?.workspaces[0]?.issue?.number).toBe(128);

		// A second look, asked for the way a projection change asks for one.
		lookAtBranch.mockRejectedValue(
			new GitHubUnavailable(bothRead("GitHub answered 502.")),
		);
		watched = [WORKSPACE, open("w-2", "/projects/other", HERE)];
		const before = published.length;
		running.observe();
		await vi.waitFor(() => {
			expect(published.length).toBeGreaterThanOrEqual(before + 2);
		});
		running.stop();

		const after = published.at(-1)?.workspaces[0];
		expect(after?.issue?.number).toBe(128);
		expect(after?.unavailable).toBeUndefined();
		expect(said).toMatchObject([
			{ about: "github", detail: "GitHub answered 502." },
		]);
	});

	it("shows a branch it has just switched to without waiting for GitHub", async () => {
		// Two clocks, and this is why: the branch is one local command and
		// changes while somebody watches; what GitHub says is a round trip and
		// changes when somebody on another continent clicks a button. On one
		// clock a branch you had just changed took up to a minute to appear.
		vi.useFakeTimers();
		try {
			checkedOut("feature/128-tidy");
			const published: WorkspaceRepositories[] = [];
			const running = watcher(published);
			running.start();
			await vi.waitFor(() => {
				expect(published.length).toBeGreaterThan(0);
			});
			expect(published.at(-1)?.workspaces[0]?.branch).toBe("feature/128-tidy");

			// Somebody runs `git switch`, and GitHub stops answering at the same
			// moment. The branch must still appear: it is a local command, and
			// nothing about it waits on the round trip.
			lookAtBranch.mockImplementation(() => new Promise(() => undefined));
			readBranch.mockResolvedValue("master");
			readRepository.mockResolvedValue({
				mainWorktree: "/projects/widget",
				branch: "master",
				remote: "github.com/example/widget",
			});
			const before = published.length;
			await vi.advanceTimersByTimeAsync(POLL_MS);

			// The very next publish is the fast clock's own, made out of one local
			// command while GitHub is still being waited on.
			expect(published[before]?.workspaces[0]?.branch).toBe("master");
			running.stop();
		} finally {
			vi.useRealTimers();
		}
	});

	it("runs no git at all while nothing has happened", async () => {
		// The whole of what an idle DevHub costs here. A checkout writes `HEAD`
		// and the watcher notices it, so between one safety round and the next
		// there is nothing to ask and nothing is asked — where this used to be
		// one `git rev-parse` per workspace every two seconds, for ever.
		vi.useFakeTimers();
		try {
			checkedOut("feature/128-tidy");
			const published: WorkspaceRepositories[] = [];
			const running = watcher(published);
			running.start();
			// Advanced rather than waited for: `waitFor` moves a fake clock by
			// however much it takes, and this case is about exactly how far the
			// clock has gone. Ten milliseconds is the first round's own work.
			await vi.advanceTimersByTimeAsync(10);
			expect(published.length).toBeGreaterThan(0);
			const rounds = readRepository.mock.calls.length;
			const branches = readBranch.mock.calls.length;

			await vi.advanceTimersByTimeAsync(POLL_MS - 20);
			expect(readRepository).toHaveBeenCalledTimes(rounds);
			expect(readBranch).toHaveBeenCalledTimes(branches);
			running.stop();
		} finally {
			vi.useRealTimers();
		}
	});

	it("says it is asking while it has a number and no answer", async () => {
		// The gap the fast clock created: the branch is on screen a second or
		// two before GitHub answers, and a blank there would look exactly like a
		// branch that is about no Issue.
		checkedOut("feature/128-tidy");
		let answer: (value: unknown) => void = () => undefined;
		lookAtBranch.mockImplementation(
			() =>
				new Promise((resolve) => {
					answer = resolve;
				}),
		);
		const published: WorkspaceRepositories[] = [];
		const running = watcher(published);
		running.start();
		// The local half, published before GitHub has been heard from at all.
		await vi.waitFor(() => {
			expect(published.length).toBeGreaterThan(0);
		});
		running.stop();
		answer({
			issue: knownItem("https://github.com/example/widget/issues/128", {
				title: "Tidy",
			}),
		});

		const row = published.at(-1)?.workspaces[0];
		expect(row?.pending).toEqual({ number: 128 });
		expect(row?.issue).toBeUndefined();
		expect(row?.unavailable).toBeUndefined();
	});

	it("says which remote it could not read as a GitHub repository", async () => {
		// The branch carries a number and the remote is what says whose. A remote
		// that normalises perfectly well but is not github.com — an SSH alias out
		// of `~/.ssh/config`, a host on a non-default port, an Enterprise install
		// — used to fail this test silently, so a person with a working `gh` and
		// a branch named exactly right got a blank line and nothing to read.
		readRepository.mockResolvedValue({
			mainWorktree: "/projects/widget",
			branch: "feature/128-tidy",
			remote: "github-alt/example/widget",
		});
		const status = await round();
		const row = status.workspaces[0];
		expect(row?.branch).toBe("feature/128-tidy");
		expect(row?.issue).toBeUndefined();
		expect(row?.unavailable?.number).toBe(128);
		expect(row?.unavailable?.reason.message).toMatch(
			/github-alt\/example\/widget/u,
		);
		expect(row?.unavailable?.reason.shown).toMatch(
			/github-alt\/example\/widget.*github\.com のリポジトリではない/u,
		);
		// No repository to number anything in, so a bare `#128` links nowhere.
		expect(row?.issueRepository).toBeUndefined();
		expect(lookAtBranch).not.toHaveBeenCalled();
	});

	it("says so when the branch names an Issue and there is no remote at all", async () => {
		readRepository.mockResolvedValue({
			mainWorktree: "/projects/widget",
			branch: "feature/128-tidy",
			remote: undefined,
		});
		const status = await round();
		expect(status.workspaces[0]?.unavailable?.number).toBe(128);
		expect(status.workspaces[0]?.unavailable?.reason.shown).toMatch(
			/`origin` がない/u,
		);
	});

	it("says nothing at all when a branch that names no Issue has nothing out from it", async () => {
		// The one blank that is a fact rather than a failure, and it has to stay
		// blank: a reason on every `master` would be noise on most of the list.
		checkedOut("master");
		const status = await round();
		expect(status.workspaces[0]?.issue).toBeUndefined();
		expect(status.workspaces[0]?.pullRequest).toBeUndefined();
		expect(status.workspaces[0]?.pending).toBeUndefined();
		expect(status.workspaces[0]?.unavailable).toBeUndefined();
		expect(status.troubles).toEqual([]);
	});

	it("says nothing at all when the workspace is not a repository", async () => {
		// `readRepository` answers `undefined` for a plain folder, and that is the
		// only `undefined` that means "nothing is wrong".
		readRepository.mockResolvedValue(undefined);
		const status = await round();
		expect(status.workspaces[0]?.branch).toBeUndefined();
		expect(status.workspaces[0]?.unavailable).toBeUndefined();
		expect(status.troubles).toEqual([]);
		expect(lookAtBranch).not.toHaveBeenCalled();
	});

	it("says on the row when git refused to read the repository", async () => {
		// This was swallowed whole by a `.catch(() => undefined)`: a timeout, a
		// permission, a broken index or a repository owned by somebody else all
		// left the row with no branch, no Issue and no reason — identical to a
		// workspace nobody had started work in. It is the failure DevHub can
		// guess at least and the one most worth reading.
		const { NamedFailure } = await import("../../model/failure.js");
		const { errorWireAt, withSummary } = await import("../../model/failure.js");
		readRepository.mockRejectedValue(
			new NamedFailure(
				withSummary(
					errorWireAt("workspace_unavailable"),
					"fatal: detected dubious ownership in repository at '/projects/widget'",
				),
			),
		);

		const status = await round();
		const row = status.workspaces[0];
		expect(row?.unavailable?.reason.shown).toMatch(
			/^Git がこのフォルダのリポジトリを読み込めませんでした。.*dubious ownership/u,
		);
		expect(row?.unavailable?.reason.message).toMatch(
			/^DevHub could not read this repository: .*dubious ownership/u,
		);
		expect(row?.unavailable?.number).toBeUndefined();
		// The row says it, and no notice says it again.
		expect(status.troubles).toEqual([]);
		expect(lookAtBranch).not.toHaveBeenCalled();
	});
});

/**
 * The pull request, which is now a question about the branch rather than a
 * search of the repository.
 *
 * The old way asked GitHub for an Issue, pulled down the bodies of up to fifty
 * open pull requests, and looked for one that said `Closes #128`. That could
 * only find a pull request that was still open, only in a repository small
 * enough to page through, and only where somebody had written the keyword. The
 * branch knows what is out from it regardless.
 */
describe("the pull request out from a branch", () => {
	it("is asked for on a branch that names no Issue at all", async () => {
		// The case the old design could not express: there was no Issue to key the
		// question by, so a workspace on `spike/rework` with a pull request open
		// had nothing to show.
		checkedOut("spike/rework");
		lookAtBranch.mockResolvedValue({
			pullRequest: knownItem("https://github.com/example/widget/pull/7", {
				title: "Rework the picker",
				pull: pullState(),
			}),
		});

		const status = await round();
		expect(lookAtBranch).toHaveBeenCalledWith(
			{
				owner: "example",
				repository: "widget",
				headOwner: "example",
				branch: "spike/rework",
				remoteBranch: "spike/rework",
			},
			"token",
		);
		const row = status.workspaces[0];
		expect(row?.issue).toBeUndefined();
		expect(row?.pullRequest).toEqual(
			knownItem("https://github.com/example/widget/pull/7", {
				title: "Rework the picker",
				pull: pullState(),
			}),
		);
	});

	it("is still there after it is merged", async () => {
		// The other thing the old design could not express: it only ever looked at
		// open pull requests, so the moment work landed the row went blank — at
		// exactly the moment "this has landed" is the most useful thing it could
		// say about a branch nobody has deleted yet.
		checkedOut("feature/128-tidy");
		lookAtBranch.mockResolvedValue({
			issue: knownItem("https://github.com/example/widget/issues/128", {
				title: "Tidy",
				state: "closed",
			}),
			pullRequest: knownItem("https://github.com/example/widget/pull/9", {
				title: "Tidy the picker",
				state: "merged",
				pull: pullState(),
			}),
		});

		const row = (await round()).workspaces[0];
		expect(row?.pullRequest?.state).toBe("merged");
		expect(row?.issue?.state).toBe("closed");
	});

	it("does not put a reason on a row that was never expecting an answer", async () => {
		// Every branch in a GitHub repository is asked about now, including the
		// ones that will never have a pull request. Surfacing GitHub's failure on
		// all of them would put a red line on every row in the window whenever the
		// network drops, to say once per row what the Sidebar's foot says once.
		// A branch that *names* an Issue is making a claim the row cannot back up,
		// and that one says so — the test above pins it.
		checkedOut("master");
		lookAtBranch.mockRejectedValue(
			new GitHubUnavailable(bothRead("GitHub answered 502.")),
		);

		const status = await round();
		expect(status.workspaces[0]?.unavailable).toBeUndefined();
		// Not swallowed: one network failure is said once, as a notice.
		expect(status.troubles).toMatchObject([
			{
				about: "github",
				summary: "Issue とプルリクエストの状態を GitHub から取得できません。",
				detail: "GitHub answered 502.",
			},
		]);
	});

	it("asks upstream about a fork's branch, and keeps the branch as the fork's", async () => {
		// The rule for a fork: the numbers live in `upstream`, the branch lives in
		// `origin`. Asking `origin` about `#128` answers about a different Issue
		// or about none, because a fork's Issues are turned off or numbered on
		// their own.
		readRepository.mockResolvedValue({
			mainWorktree: "/projects/widget",
			worktree: "/projects/widget",
			branch: "feature/128-tidy",
			pushBranch: "feature/128-tidy",
			remote: "github.com/contributor/widget",
			upstream: "github.com/example/widget",
		});
		readBranch.mockResolvedValue("feature/128-tidy");
		readDirty.mockResolvedValue(false);
		readAhead.mockResolvedValue(0);

		const status = await round();
		// And the same repository is where a bare `#128` in the conversation of
		// an Agent in this workspace links to.
		expect(status.workspaces[0]?.issueRepository).toEqual({
			owner: "example",
			repository: "widget",
		});
		expect(lookAtBranch).toHaveBeenCalledWith(
			{
				owner: "example",
				repository: "widget",
				headOwner: "contributor",
				branch: "feature/128-tidy",
				remoteBranch: "feature/128-tidy",
				issueNumber: 128,
			},
			"token",
		);
	});

	it("asks about a tracker's Issue in the repository the branch names", async () => {
		// A clone of example/widget working on acme/tracker#128: a bare number
		// would have been read as example/widget#128.
		readRepository.mockResolvedValue({
			mainWorktree: "/projects/widget",
			worktree: "/projects/widget",
			branch: "feature/acme/tracker#128-tidy",
			pushBranch: "feature/acme/tracker#128-tidy",
			remote: "github.com/example/widget",
		});
		readBranch.mockResolvedValue("feature/acme/tracker#128-tidy");
		readDirty.mockResolvedValue(false);
		readAhead.mockResolvedValue(0);

		await round();
		expect(lookAtBranch).toHaveBeenCalledWith(
			{
				owner: "example",
				repository: "widget",
				headOwner: "example",
				branch: "feature/acme/tracker#128-tidy",
				remoteBranch: "feature/acme/tracker#128-tidy",
				issueNumber: 128,
				issueIn: { owner: "acme", repository: "tracker" },
			},
			"token",
		);
	});

	it("asks about the branch's name on the remote, not its name here", async () => {
		// `git push origin HEAD:release-2` leaves a branch called one thing here
		// and another there. A pull request's head is the remote name, so that is
		// what is searched for — the row is still about the local branch.
		readRepository.mockResolvedValue({
			mainWorktree: "/projects/widget",
			worktree: "/projects/widget",
			branch: "feature/128-tidy",
			pushBranch: "release-2",
			remote: "github.com/example/widget",
		});
		readBranch.mockResolvedValue("feature/128-tidy");
		readDirty.mockResolvedValue(false);

		await round();
		expect(lookAtBranch).toHaveBeenCalledWith(
			expect.objectContaining({
				branch: "feature/128-tidy",
				remoteBranch: "release-2",
			}),
			"token",
		);
	});

	it("shows the Issue the branch names, never one from another answer", async () => {
		// Two workspaces whose branches name different Issues but resolve to the
		// same remote name shared one cache entry, so whichever was answered
		// last put its Issue on both rows.
		const second = open("w-2", "/projects/widget-2", HERE);
		const branches: Record<string, string> = {
			[WORKSPACE.root]: "feature/128-tidy",
			[second.root]: "feature/130-other",
		};
		readRepository.mockImplementation((_command: unknown, root: string) =>
			Promise.resolve({
				mainWorktree: "/projects/widget",
				worktree: root,
				branch: branches[root],
				pushBranch: "feature/128-tidy",
				remote: "github.com/example/widget",
			}),
		);
		readBranch.mockImplementation((_command: unknown, root: string) =>
			Promise.resolve(branches[root]),
		);
		readDirty.mockResolvedValue(false);
		const published: WorkspaceRepositories[] = [];
		const running = new RepositoryStatusWatcher({
			order: () => [],
			selected: () => undefined,
			reordered: () => undefined,
			items: new GitHubItemKeeper(),
			gitCommand: () => Promise.resolve({} as never),
			environment: () => ({}),
			runtimeOf,
			workspaces: () => [WORKSPACE, second],
			publish: (status) => published.push(status),
		});
		running.start();
		await vi.waitFor(() => {
			const last = published[published.length - 1];
			expect(last?.workspaces.length).toBe(2);
			expect(last?.workspaces.every((row) => row.issue)).toBe(true);
		});
		running.stop();
		const rows = published[published.length - 1]?.workspaces ?? [];
		expect(rows.find((row) => row.workspaceId === "w-1")?.issue?.number).toBe(
			128,
		);
		expect(rows.find((row) => row.workspaceId === "w-2")?.issue?.number).toBe(
			130,
		);
	});

	it("falls back to the local name for a branch nobody has pushed", async () => {
		// No push destination, so no remote name to read. The local name is not a
		// guess here: it is what the branch will be called the first time
		// somebody pushes it.
		readRepository.mockResolvedValue({
			mainWorktree: "/projects/widget",
			worktree: "/projects/widget",
			branch: "spike/rework",
			pushBranch: undefined,
			remote: "github.com/example/widget",
		});
		readBranch.mockResolvedValue("spike/rework");
		readDirty.mockResolvedValue(false);

		await round();
		expect(lookAtBranch).toHaveBeenCalledWith(
			expect.objectContaining({ remoteBranch: "spike/rework" }),
			"token",
		);
	});

	it("stays on origin when there is no upstream to prefer", async () => {
		checkedOut("feature/128-tidy");
		const status = await round();
		expect(status.workspaces[0]?.issueRepository).toEqual({
			owner: "example",
			repository: "widget",
		});
		expect(lookAtBranch).toHaveBeenCalledWith(
			expect.objectContaining({ owner: "example", headOwner: "example" }),
			"token",
		);
	});

	it("says a failure no row can show as a notice", async () => {
		// Every workspace here is on a branch that names no Issue, so no row is
		// making a claim it cannot back up and no row draws a reason — and without
		// the notice, `gh` being missing would produce a window that silently
		// never shows a pull request.
		checkedOut("master");
		readGitHubToken.mockResolvedValue({
			kind: "unrunnable",
			reason: {
				message: "there is no `gh` on DevHub's PATH",
				shown: "GitHub CLI（gh）が見つかりません。",
			},
		});

		const status = await round();
		expect(status.workspaces[0]?.unavailable).toBeUndefined();
		expect(status.troubles).toMatchObject([
			{ about: "github", detail: "GitHub CLI（gh）が見つかりません。" },
		]);
	});

	it("says it does not know yet whether one is out, until GitHub has answered", async () => {
		// No `pullRequest` otherwise means that there is none, which is what a
		// Smart Button offers to open one on.
		checkedOut("spike/rework");
		expect((await round()).workspaces[0]?.pullRequestUnknown).toBeUndefined();
		lookAtBranch.mockRejectedValue(
			new GitHubUnavailable(bothRead("GitHub answered 502.")),
		);
		expect((await round()).workspaces[0]?.pullRequestUnknown).toBe(true);
	});

	it("does not say it is asking on a branch that names no Issue", async () => {
		// A spinner is suspense, and there is nothing to be in suspense about: the
		// ordinary answer for `master` is "there is no pull request", and drawing
		// that as a pending row on every workspace every minute would be noise on
		// most of the list.
		checkedOut("master");
		lookAtBranch.mockImplementation(() => new Promise(() => undefined));
		const published: WorkspaceRepositories[] = [];
		const running = watcher(published);
		running.start();
		await vi.waitFor(() => {
			expect(published.length).toBeGreaterThan(0);
		});
		running.stop();

		expect(published.at(-1)?.workspaces[0]?.pending).toBeUndefined();
	});
});

/**
 * Two machines, one projection.
 *
 * The whole of what step 7 changed here. A Workspace on another machine used
 * to be left out of the watcher, so its row had no branch, no Issue and no
 * pull request and said so; git runs on the folder's own machine now, and the
 * only thing that must not follow it there is the clock — a poll interval is a
 * fact about a link, and a host across an ocean must not decide how often this
 * Mac's checkouts are read.
 */
describe("checkouts on more than one machine", () => {
	const THERE = machine(machineOfHost("build.example.com"));
	const REMOTE = open("w-2", "/srv/api", THERE);

	it("reads each row with the git its own machine resolved", async () => {
		checkedOut("main");
		const asked: string[] = [];
		const published: WorkspaceRepositories[] = [];
		const running = new RepositoryStatusWatcher({
			order: () => [],
			selected: () => undefined,
			reordered: () => undefined,
			items: new GitHubItemKeeper(),
			gitCommand: (runtime) => {
				asked.push(runtime.id);
				return Promise.resolve({ runtime, git: "git" } as never);
			},
			environment: () => ({}),
			runtimeOf,
			workspaces: () => [WORKSPACE, REMOTE],
			publish: (status) => published.push(status),
		});
		running.start();
		await vi.waitFor(() => {
			expect(published.at(-1)?.workspaces).toHaveLength(2);
		});
		running.stop();

		// One git per machine, and each row read with its own. A single command
		// for both would be this Mac's `git` pointed at a path on somebody's
		// server, which answers "not a repository" and looks like an empty row.
		expect([...new Set(asked)].toSorted()).toEqual([
			"local",
			"ssh:build.example.com",
		]);
		for (const call of readRepository.mock.calls) {
			const [command, root] = call as [{ runtime: { id: string } }, string];
			expect(command.runtime.id).toBe(
				root === REMOTE.root ? THERE.id : HERE.id,
			);
		}
	});

	it("gives the remote row the same branch, Issue and pull request", async () => {
		// The row a person reads. Nothing about it says which machine it came
		// from, which is the point: the answer is the same shape either way.
		checkedOut("feature/128-tidy");
		const published: WorkspaceRepositories[] = [];
		const running = new RepositoryStatusWatcher({
			order: () => [],
			selected: () => undefined,
			reordered: () => undefined,
			items: new GitHubItemKeeper(),
			gitCommand: (runtime) => Promise.resolve({ runtime } as never),
			environment: () => ({}),
			runtimeOf,
			workspaces: () => [REMOTE],
			publish: (status) => published.push(status),
		});
		running.start();
		await vi.waitFor(() => {
			expect(published.at(-1)?.workspaces[0]?.issue?.number).toBe(128);
		});
		running.stop();
		expect(published.at(-1)?.workspaces[0]?.branch).toBe("feature/128-tidy");
	});

	it("polls each machine on its own clock", async () => {
		// A slow link does not slow the fast one down, and the fast one does not
		// flood the slow one. One interval for both would have to be one of the
		// two numbers, and either choice is wrong for the other machine.
		vi.useFakeTimers();
		try {
			checkedOut("main");
			const slow = machine(
				machineOfHost("slow.example.com"),
				LOCAL_CADENCE.repositoryPollMs * 10,
			);
			const rounds: string[] = [];
			const running = new RepositoryStatusWatcher({
				order: () => [],
				selected: () => undefined,
				reordered: () => undefined,
				items: new GitHubItemKeeper(),
				gitCommand: (runtime) => {
					rounds.push(runtime.id);
					return Promise.resolve({ runtime } as never);
				},
				environment: () => ({}),
				runtimeOf,
				workspaces: () => [WORKSPACE, open("w-3", "/srv/slow", slow)],
				publish: () => undefined,
			});
			running.start();
			await vi.advanceTimersByTimeAsync(0);
			const first = rounds.length;
			// One local interval on: the fast machine has come round again and the
			// slow one has not.
			await vi.advanceTimersByTimeAsync(LOCAL_CADENCE.repositoryPollMs);
			running.stop();
			const after = rounds.slice(first);
			expect(after).toContain("local");
			expect(after).not.toContain("ssh:slow.example.com");
		} finally {
			vi.useRealTimers();
		}
	});

	it("reads a Workspace opened while the others are being read in the same round", async () => {
		checkedOut("main");
		const OPENED = open("w-2", "/projects/other", HERE);
		let watched = [WORKSPACE];
		let read: (() => void) | undefined;
		const git = new Promise<never>((resolve) => {
			read = () => {
				resolve({} as never);
			};
		});
		const running = new RepositoryStatusWatcher({
			order: () => [],
			selected: () => undefined,
			reordered: () => undefined,
			items: new GitHubItemKeeper(),
			gitCommand: () => git,
			environment: () => ({}),
			runtimeOf,
			workspaces: () => watched,
			publish: () => undefined,
		});
		running.start();
		watched = [WORKSPACE, OPENED];
		running.observe();
		read?.();
		await vi.waitFor(() => {
			expect(running.rounds()).toHaveLength(2);
		});
		running.stop();
		expect(running.last.workspaces.map((one) => one.branch)).toEqual([
			"main",
			"main",
		]);
	});

	it("asks for no git before it is started, however the Workspaces move", async () => {
		// The first projection is made before the login shell's environment is
		// there: a git looked for then is looked for on the launcher's PATH.
		checkedOut("main");
		const asked: string[] = [];
		const running = new RepositoryStatusWatcher({
			order: () => [],
			selected: () => undefined,
			reordered: () => undefined,
			items: new GitHubItemKeeper(),
			gitCommand: (runtime) => {
				asked.push(runtime.id);
				return Promise.resolve({ runtime } as never);
			},
			environment: () => ({}),
			runtimeOf,
			workspaces: () => [WORKSPACE],
			publish: () => undefined,
		});
		running.observe();
		expect(asked).toEqual([]);
		running.start();
		expect(asked).toEqual([HERE.id]);
		await vi.waitFor(() => {
			expect(running.rounds()).toHaveLength(1);
		});
		running.stop();
	});

	it("stops polling a machine once nothing is open on it", async () => {
		// A loop is a cost. An ssh runtime with no Workspace left on it must not
		// go on paying a round trip a minute to be told there is nothing there.
		vi.useFakeTimers();
		try {
			checkedOut("main");
			let watched = [WORKSPACE, REMOTE];
			const rounds: string[] = [];
			const running = new RepositoryStatusWatcher({
				order: () => [],
				selected: () => undefined,
				reordered: () => undefined,
				items: new GitHubItemKeeper(),
				gitCommand: (runtime) => {
					rounds.push(runtime.id);
					return Promise.resolve({ runtime } as never);
				},
				environment: () => ({}),
				runtimeOf,
				workspaces: () => watched,
				publish: () => undefined,
			});
			running.start();
			await vi.advanceTimersByTimeAsync(0);
			watched = [WORKSPACE];
			running.observe();
			await vi.advanceTimersByTimeAsync(0);
			const from = rounds.length;
			await vi.advanceTimersByTimeAsync(LOCAL_CADENCE.repositoryPollMs * 2);
			running.stop();
			expect(rounds.slice(from)).not.toContain(THERE.id);
		} finally {
			vi.useRealTimers();
		}
	});
});

/**
 * The trigger DevHub was missing, and the reason the Sidebar felt slow.
 *
 * A person leaves the window for a terminal, commits, switches a branch, comes
 * back — and until this existed the only thing that would look again was a
 * clock a minute wide. VS Code's git extension has refreshed on
 * `window.onDidChangeWindowState` all along, and the GitHub Pull Requests
 * extension re-runs its queries on the same event; this is that, with a
 * per-machine floor under it so alt-tabbing is not traffic.
 */
describe("coming back to the window", () => {
	/** A watcher over one machine, with every round it starts recorded. */
	function counting(workspaces = [WORKSPACE]) {
		const rounds: string[] = [];
		const running = new RepositoryStatusWatcher({
			order: () => [],
			selected: () => undefined,
			reordered: () => undefined,
			items: new GitHubItemKeeper(),
			gitCommand: (which) => {
				rounds.push(which.id);
				return Promise.resolve({ runtime: which } as never);
			},
			environment: () => ({}),
			runtimeOf,
			workspaces: () => workspaces,
			publish: () => undefined,
		});
		return { rounds, running };
	}

	it("runs one round for every machine a Workspace is open on", async () => {
		vi.useFakeTimers();
		try {
			checkedOut("main");
			const there = machine(machineOfHost("build.example.com"));
			const { rounds, running } = counting([
				WORKSPACE,
				open("w-2", "/srv/api", there),
			]);
			running.start();
			await vi.advanceTimersByTimeAsync(0);
			const from = rounds.length;

			await vi.advanceTimersByTimeAsync(FOCUS_MIN_MS);
			running.focused();
			await vi.advanceTimersByTimeAsync(0);
			running.stop();
			expect(rounds.slice(from).toSorted()).toEqual([
				"local",
				"ssh:build.example.com",
			]);
		} finally {
			vi.useRealTimers();
		}
	});

	it("skips a second focus inside the machine's own minimum", async () => {
		// Alt-tabbing back a dozen times must not be a dozen `git` runs and a
		// dozen GraphQL queries to learn what the last one learned a second ago.
		vi.useFakeTimers();
		try {
			checkedOut("main");
			const { rounds, running } = counting();
			running.start();
			await vi.advanceTimersByTimeAsync(0);

			await vi.advanceTimersByTimeAsync(FOCUS_MIN_MS);
			running.focused();
			await vi.advanceTimersByTimeAsync(0);
			const from = rounds.length;

			// Straight back again, well inside the floor.
			await vi.advanceTimersByTimeAsync(FOCUS_MIN_MS / 2);
			running.focused();
			running.focused();
			await vi.advanceTimersByTimeAsync(0);
			expect(rounds.slice(from)).toEqual([]);

			// And once the floor is behind it, it looks again.
			await vi.advanceTimersByTimeAsync(FOCUS_MIN_MS);
			running.focused();
			await vi.advanceTimersByTimeAsync(0);
			running.stop();
			expect(rounds.slice(from)).toEqual(["local"]);
		} finally {
			vi.useRealTimers();
		}
	});

	it("does not ask GitHub again about a branch it is still waiting on", async () => {
		// The checkouts are read again, since they are old by then; a branch
		// GitHub has not answered about is asked about once.
		vi.useFakeTimers();
		try {
			checkedOut("main");
			let release: (() => void) | undefined;
			lookAtBranch.mockImplementation(
				() =>
					new Promise<Record<string, never>>((resolve) => {
						release = () => {
							resolve({});
						};
					}),
			);
			const { rounds, running } = counting();
			running.start();
			await vi.advanceTimersByTimeAsync(0);
			expect(rounds).toEqual(["local"]);

			// The first round is still hanging on GitHub. Focus, twice.
			await vi.advanceTimersByTimeAsync(FOCUS_MIN_MS * 2);
			running.focused();
			running.focused();
			await vi.advanceTimersByTimeAsync(0);
			expect(rounds).toEqual(["local", "local"]);
			expect(lookAtBranch).toHaveBeenCalledTimes(1);

			release?.();
			await vi.advanceTimersByTimeAsync(0);
			running.stop();
		} finally {
			vi.useRealTimers();
		}
	});

	it("leaves a machine that is not answering alone", async () => {
		vi.useFakeTimers();
		try {
			checkedOut("main");
			const gone = machine(machineOfHost("gone.example.com"), POLL_MS, false);
			const { rounds, running } = counting([open("w-4", "/srv/gone", gone)]);
			running.start();
			await vi.advanceTimersByTimeAsync(0);
			const from = rounds.length;

			await vi.advanceTimersByTimeAsync(FOCUS_MIN_MS);
			running.focused();
			await vi.advanceTimersByTimeAsync(0);
			running.stop();
			expect(rounds.slice(from)).toEqual([]);
		} finally {
			vi.useRealTimers();
		}
	});
});

describe("a checkout somebody has just made", () => {
	it("asks GitHub about the new branch, not only about a new one", async () => {
		// The bug this pins: the full round used to be asked for only when the
		// new branch had never been looked up, so switching *back* to a branch
		// showed that branch's pull request as it stood the last time anybody
		// asked — and a pull request merged in between stayed drawn as open.
		vi.useFakeTimers();
		try {
			checkedOut("main");
			const published: WorkspaceRepositories[] = [];
			const running = watcher(published);
			running.start();
			await vi.advanceTimersByTimeAsync(0);

			// Away to a second branch and back, so `main` is a branch GitHub has
			// already answered about once.
			checkedOut("feature/128-tidy");
			headChanged();
			await vi.advanceTimersByTimeAsync(0);
			checkedOut("main");
			lookAtBranch.mockClear();

			headChanged();
			await vi.advanceTimersByTimeAsync(0);
			running.stop();
			expect(
				lookAtBranch.mock.calls.map(
					(call) => (call[0] as { branch: string }).branch,
				),
			).toContain("main");
		} finally {
			vi.useRealTimers();
		}
	});
});

describe("what `devhub --metrics` says fired", () => {
	it("names the trigger of each Workspace's last round", async () => {
		vi.useFakeTimers();
		try {
			checkedOut("main");
			const published: WorkspaceRepositories[] = [];
			const running = watcher(published);
			running.start();
			await vi.advanceTimersByTimeAsync(0);
			const round = () => running.rounds()[0]?.lastRepositoryRound;
			expect(round()?.trigger).toBe("poll");
			expect(round()?.at).toMatch(/^\d{4}-\d\d-\d\dT/u);

			running.look();
			await vi.advanceTimersByTimeAsync(0);
			expect(round()?.trigger).toBe("manual");

			await vi.advanceTimersByTimeAsync(FOCUS_MIN_MS);
			running.focused();
			await vi.advanceTimersByTimeAsync(0);
			expect(round()?.trigger).toBe("focus");

			checkedOut("release-2");
			headChanged();
			await vi.advanceTimersByTimeAsync(0);
			expect(round()?.trigger).toBe("head");

			await vi.advanceTimersByTimeAsync(POLL_MS);
			running.stop();
			expect(round()?.trigger).toBe("poll");
		} finally {
			vi.useRealTimers();
		}
	});
});

describe("the last reading", () => {
	it("is what a Workspace is asked about between two rounds, and moves the rows only when it moves their order", async () => {
		checkedOut("main");
		const reordered = vi.fn();
		const told: (string | undefined)[] = [];
		const running: InstanceType<typeof RepositoryStatusWatcher> =
			new RepositoryStatusWatcher({
				items: new GitHubItemKeeper(),
				gitCommand: () => Promise.resolve({} as never),
				environment: () => ({}),
				runtimeOf,
				workspaces: () => [WORKSPACE],
				publish: () => {
					// Whoever is told reads the new reading, not the one before it.
					told.push(running.of(aWorkspaceId("w-1"))?.branch);
				},
				selected: () => undefined,
				// The rows follow the repository a Workspace is a checkout of.
				order: () => [String(running.repositoryOf(aWorkspaceId("w-1")))],
				reordered,
			});
		expect(running.last).toEqual({ workspaces: [] });
		expect(running.of(aWorkspaceId("w-1"))).toBeUndefined();
		running.start();
		await vi.waitFor(() => {
			expect(told.length).toBeGreaterThanOrEqual(2);
		});
		running.stop();
		expect(new Set(told)).toEqual(new Set(["main"]));
		expect(running.repositoryOf(aWorkspaceId("w-1"))).toBe("/projects/widget");
		expect(running.of(undefined)).toBeUndefined();
		// The first reading put it under its repository; the rest said the same.
		expect(reordered).toHaveBeenCalledTimes(1);
	});
});

/**
 * More Workspaces than anybody would call a few: how many are read at once is
 * DevHub's own business, and no row waits for a next round.
 */
describe("every branch, however many are open", () => {
	const MANY = Array.from({ length: 40 }, (_, at) =>
		open(`w-${String(at + 1)}`, `/projects/w${String(at + 1)}`, HERE),
	);

	/** Each Workspace on a branch naming the Issue of its own number. */
	function eachOnItsOwn() {
		const branchAt = (root: string) => `feature/${root.slice(11)}-x`;
		readRepository.mockImplementation((_command: unknown, root: string) =>
			Promise.resolve({
				mainWorktree: root,
				worktree: root,
				branch: branchAt(root),
				pushBranch: branchAt(root),
				remote: "github.com/example/widget",
			}),
		);
		readBranch.mockImplementation((_command: unknown, root: string) =>
			Promise.resolve(branchAt(root)),
		);
		readDirty.mockResolvedValue(false);
	}

	function many(selected?: WorkspaceId) {
		return new RepositoryStatusWatcher({
			order: () => [],
			reordered: () => undefined,
			items: new GitHubItemKeeper(),
			gitCommand: () => Promise.resolve({} as never),
			environment: () => ({}),
			runtimeOf,
			workspaces: () => MANY,
			selected: () => selected,
			publish: (_, troubles) => {
				said = troubles;
			},
		});
	}

	it("is answered in the round it is asked in", async () => {
		eachOnItsOwn();
		const running = many();
		running.start();
		await vi.waitFor(() => {
			expect(running.rounds()).toHaveLength(MANY.length);
		});
		running.stop();
		expect(
			running.last.workspaces.map((row) => [
				row.issue?.number,
				row.pending,
				row.unavailable,
			]),
		).toEqual(MANY.map((_, at) => [at + 1, undefined, undefined]));
		expect(said).toEqual([]);
	});

	it("is answered first where the selection is", async () => {
		eachOnItsOwn();
		const others = new Promise(() => undefined);
		lookAtBranch.mockImplementation(({ issueNumber }: BranchReference) =>
			issueNumber === 33
				? {
						issue: knownItem("https://github.com/example/widget/issues/33", {
							title: "t",
						}),
					}
				: others,
		);
		const running = many(aWorkspaceId("w-33"));
		running.start();
		await vi.waitFor(() => {
			expect(running.of(aWorkspaceId("w-33"))?.issue?.number).toBe(33);
		});
		// The rest say that they are being read: nothing is wrong with them.
		expect(running.of(aWorkspaceId("w-34"))?.pending).toEqual({ number: 34 });
		expect(running.of(aWorkspaceId("w-34"))?.unavailable).toBeUndefined();
		running.stop();
	});
});

describe("where GitHub's own limit holds the reading back", () => {
	const UNTIL = Date.parse("2026-12-01T10:30:00Z");

	it("says from when it goes on, on the row and in a notice that is no error", async () => {
		checkedOut("feature/128-tidy");
		lookAtBranch.mockRejectedValue(limitReached("over", UNTIL));
		const onRow = await round();
		expect(onRow.workspaces[0]?.pending).toEqual({ number: 128, until: UNTIL });
		expect(onRow.workspaces[0]?.unavailable).toBeUndefined();
		expect(onRow.troubles).toEqual([]);

		checkedOut("master");
		const inNotice = await round();
		expect(inNotice.troubles).toMatchObject([
			{
				about: "github",
				level: "info",
				summary: expect.stringContaining("利用上限") as string,
				detail: expect.stringContaining("以降に自動で再開") as string,
				technical: "over",
			},
		]);
	});
});

describe("a checkout that could not be watched", () => {
	it("is a notice of its own: the branch, not GitHub, is what is behind", async () => {
		checkedOut("master");
		unwatched = [
			{ worktree: "/projects/widget", reason: "ENOSPC: no space left" },
			{ worktree: "/projects/other", reason: "EMFILE" },
		];
		const { troubles } = await round();
		expect(troubles).toHaveLength(1);
		expect(troubles[0]).toMatchObject({ about: "watch", level: "info" });
		expect(troubles[0]?.detail).toMatch(
			/^\/projects\/widget ほか 1 件のフォルダ/u,
		);
		expect(troubles[0]?.detail).not.toMatch(/gh|ENOSPC/u);
		expect(troubles[0]?.technical).toMatch(/ENOSPC.*\n.*EMFILE/u);
	});
});

/** Opened, pointed at or acted on: what is old is read then, and no more. */
describe("somebody looking at a Workspace", () => {
	it("has its checkout and its branch read again once they are old", async () => {
		vi.useFakeTimers();
		try {
			checkedOut("feature/128-tidy");
			const running = watcher([]);
			running.start();
			await vi.advanceTimersByTimeAsync(FOCUS_MIN_MS - 1);
			readRepository.mockClear();
			lookAtBranch.mockClear();

			await running.looked(WORKSPACE.id);
			expect(readRepository).not.toHaveBeenCalled();
			expect(lookAtBranch).not.toHaveBeenCalled();

			readDirty.mockResolvedValue(true);
			lookAtBranch.mockResolvedValue({
				issue: knownItem("https://github.com/example/widget/issues/128", {
					title: "Tidy",
					state: "closed",
				}),
			});
			await vi.advanceTimersByTimeAsync(1);
			await running.looked(WORKSPACE.id);
			running.stop();
			expect(running.of(WORKSPACE.id)).toMatchObject({
				dirty: true,
				issue: { state: "closed" },
			});
			expect(readRepository).toHaveBeenCalledTimes(1);
			expect(lookAtBranch).toHaveBeenCalledTimes(1);
		} finally {
			vi.useRealTimers();
		}
	});

	it("keeps nobody waiting for a GitHub that does not answer: the last known stands, and what comes later is said", async () => {
		vi.useFakeTimers();
		try {
			checkedOut("feature/128-tidy");
			const running = watcher([]);
			running.start();
			await vi.advanceTimersByTimeAsync(FOCUS_MIN_MS);
			let answer: (status: unknown) => void = () => undefined;
			lookAtBranch.mockImplementation(
				() => new Promise((resolve) => (answer = resolve)),
			);
			const before = running.of(WORKSPACE.id);
			let over = false;
			void running.looked(WORKSPACE.id).then(() => (over = true));
			await vi.advanceTimersByTimeAsync(1_999);
			expect(over).toBe(false);
			await vi.advanceTimersByTimeAsync(1);
			expect(over).toBe(true);
			expect(running.of(WORKSPACE.id)).toEqual(before);
			answer({
				issue: knownItem("https://github.com/example/widget/issues/128", {
					title: "Tidy",
					state: "closed",
				}),
			});
			await vi.advanceTimersByTimeAsync(0);
			expect(running.of(WORKSPACE.id)?.issue?.state).toBe("closed");
			running.stop();
		} finally {
			vi.useRealTimers();
		}
	});

	it("reads the folder anew where only it matters, however lately it was read, and asks GitHub nothing", async () => {
		vi.useFakeTimers();
		try {
			checkedOut("feature/128-tidy");
			const running = watcher([]);
			running.start();
			await vi.advanceTimersByTimeAsync(0);
			lookAtBranch.mockClear();
			readDirty.mockResolvedValue(true);
			await running.checkoutLooked(WORKSPACE.id);
			running.stop();
			expect(running.of(WORKSPACE.id)?.dirty).toBe(true);
			expect(lookAtBranch).not.toHaveBeenCalled();
		} finally {
			vi.useRealTimers();
		}
	});

	it("does nothing about one no round has read yet", async () => {
		const running = watcher([]);
		await running.looked(aWorkspaceId("w-gone"));
		expect(readRepository).not.toHaveBeenCalled();
		expect(running.ageOf(aWorkspaceId("w-gone"))).toEqual({});
	});
});

describe("how old a row is", () => {
	it("is the older of git's and GitHub's answers, a failed look making nothing newer, and says why that was incomplete", async () => {
		vi.useFakeTimers();
		try {
			checkedOut("feature/128-tidy");
			const running = watcher([]);
			running.start();
			await vi.advanceTimersByTimeAsync(0);
			const first = Date.now();
			expect(running.ageOf(WORKSPACE.id)).toEqual({ readAt: first });

			lookAtBranch.mockRejectedValue(
				new GitHubUnavailable(bothRead("GitHub answered 502.")),
			);
			await vi.advanceTimersByTimeAsync(POLL_MS);
			running.stop();
			expect(running.ageOf(WORKSPACE.id)).toEqual({
				readAt: first,
				incomplete: bothRead("GitHub answered 502."),
			});
		} finally {
			vi.useRealTimers();
		}
	});
});
