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
import { aMachine } from "../runtime/runtime.testKit.js";
import { aGitCommand } from "./gitRepository.testKit.js";
import type { GitCommand } from "./git.js";

function watching(
	given: Partial<ConstructorParameters<typeof RepositoryStatusWatcher>[0]> &
		Pick<
			ConstructorParameters<typeof RepositoryStatusWatcher>[0],
			"workspaces"
		>,
) {
	return new RepositoryStatusWatcher({
		order: () => [],
		selected: () => undefined,
		reordered: () => undefined,
		items: new GitHubItemKeeper(),
		gitCommand: (runtime) => Promise.resolve(aGitCommand(runtime)),
		environment: () => ({}),
		runtimeOf: runtimeOf,
		publish: () => undefined,
		...given,
	});
}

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
 * What the `HEAD` watcher calls, after its debounce, when git writes under a
 * `.git`. Here it is a stand-in, so a case can *be* a checkout; the watcher's
 * own tests run against a real repository.
 */
let headChanged: () => void = () => undefined;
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
const POLL_MS = LOCAL_CADENCE.repositoryPollMs;

const MACHINES = new Map<MachineId, Runtime>();

function machine(
	id: MachineId,
	repositoryPollMs = LOCAL_CADENCE.repositoryPollMs,
	answers = true,
): Runtime {
	const made = aMachine({
		id,
		cadence: { ...LOCAL_CADENCE, repositoryPollMs },
		silence: () => (answers ? undefined : { since: 0, doing: "asking" }),
	});
	MACHINES.set(id, made);
	return made;
}

function open(id: string, root: string, runtime: Runtime): Workspace {
	return fakeOf<Workspace>("Workspace", { id, root, machine: runtime.id });
}

const runtimeOf = ({ machine: id }: Workspace): Runtime => {
	const runtime = MACHINES.get(id);
	if (runtime === undefined) throw new Error(`no machine ${id}`);
	return runtime;
};

const FOCUS_MIN_MS = LOCAL_CADENCE.repositoryFocusRefreshMinIntervalMs;

const HERE = machine(THIS_MACHINE);

const WORKSPACE = open("w-1", "/projects/widget", HERE);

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
	return watching({
		workspaces: () => [WORKSPACE],
		publish: (status, troubles) => {
			published.push(status);
			said = troubles;
		},
	});
}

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
			issue?: { readonly number: number };
		}) => ({
			issue:
				reference.issue?.number === undefined
					? undefined
					: {
							number: reference.issue?.number,
							title: `Issue ${String(reference.issue?.number)}`,
							state: "open",
							url: `https://github.com/${reference.owner}/${reference.repository}/issues/${String(reference.issue?.number)}`,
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
		// The second round is a second checkout and nothing else.
		checkedOut("feature/128-tidy-the-picker");
		expect((await round()).workspaces[0]?.issue?.number).toBe(128);

		checkedOut("master");
		const after = await round();
		expect(after.workspaces[0]?.branch).toBe("master");
		expect(after.workspaces[0]?.issue).toBeUndefined();

		checkedOut("alice/fix/#9-crash");
		expect((await round()).workspaces[0]?.issue?.number).toBe(9);
	});

	it("reads a deep prefix with the number written as an Issue", async () => {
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
				issue: { number: 1234 },
			},
			"token",
		);
	});

	it("says on the row which Issue it is about when the look failed", async () => {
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
		expect(reason?.message).toBe(reason?.shown);
		expect(status.troubles).toEqual([]);
	});

	it("keeps what it last knew rather than the reason it could not refresh it", async () => {
		// One watcher across both rounds: a second would start knowing nothing.
		checkedOut("feature/128-tidy");
		const published: WorkspaceRepositories[] = [];
		let watched: readonly Workspace[] = [WORKSPACE];
		const running = watching({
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

			// `git switch`, and GitHub stops answering at the same moment.
			lookAtBranch.mockImplementation(() => new Promise(() => undefined));
			readBranch.mockResolvedValue("master");
			readRepository.mockResolvedValue({
				mainWorktree: "/projects/widget",
				branch: "master",
				remote: "github.com/example/widget",
			});
			const before = published.length;
			await vi.advanceTimersByTimeAsync(POLL_MS);

			// The very next publish is the fast clock's own.
			expect(published[before]?.workspaces[0]?.branch).toBe("master");
			running.stop();
		} finally {
			vi.useRealTimers();
		}
	});

	it("runs no git at all while nothing has happened", async () => {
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
		checkedOut("feature/128-tidy");
		const look = Promise.withResolvers<unknown>();
		lookAtBranch.mockReturnValue(look.promise);
		const published: WorkspaceRepositories[] = [];
		const running = watcher(published);
		running.start();
		// Published before GitHub has been heard from at all.
		await vi.waitFor(() => {
			expect(published.length).toBeGreaterThan(0);
		});
		running.stop();
		look.resolve({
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
		checkedOut("master");
		const status = await round();
		expect(status.workspaces[0]?.issue).toBeUndefined();
		expect(status.workspaces[0]?.pullRequest).toBeUndefined();
		expect(status.workspaces[0]?.pending).toBeUndefined();
		expect(status.workspaces[0]?.unavailable).toBeUndefined();
		expect(status.troubles).toEqual([]);
	});

	it("says nothing at all when the workspace is not a repository", async () => {
		readRepository.mockResolvedValue(undefined);
		const status = await round();
		expect(status.workspaces[0]?.branch).toBeUndefined();
		expect(status.workspaces[0]?.unavailable).toBeUndefined();
		expect(status.troubles).toEqual([]);
		expect(lookAtBranch).not.toHaveBeenCalled();
	});

	it("says on the row when git refused to read the repository", async () => {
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
		expect(status.troubles).toEqual([]);
		expect(lookAtBranch).not.toHaveBeenCalled();
	});
});

describe("the pull request out from a branch", () => {
	it("is asked for on a branch that names no Issue at all", async () => {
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
		checkedOut("master");
		lookAtBranch.mockRejectedValue(
			new GitHubUnavailable(bothRead("GitHub answered 502.")),
		);

		const status = await round();
		expect(status.workspaces[0]?.unavailable).toBeUndefined();
		expect(status.troubles).toMatchObject([
			{
				about: "github",
				summary: "Issue とプルリクエストの状態を GitHub から取得できません。",
				detail: "GitHub answered 502.",
			},
		]);
	});

	it("asks upstream about a fork's branch, and keeps the branch as the fork's", async () => {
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
				issue: { number: 128 },
			},
			"token",
		);
	});

	it("asks about a tracker's Issue in the repository the branch names", async () => {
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
				issue: {
					number: 128,
					in: { owner: "acme", repository: "tracker" },
				},
			},
			"token",
		);
	});

	it("asks about the branch's name on the remote, not its name here", async () => {
		// Pushed with `git push origin HEAD:release-2`.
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
		// Two branches that name different Issues and are pushed to one remote name.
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
		const running = watching({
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
		checkedOut("spike/rework");
		expect((await round()).workspaces[0]?.pullRequestUnknown).toBeUndefined();
		lookAtBranch.mockRejectedValue(
			new GitHubUnavailable(bothRead("GitHub answered 502.")),
		);
		expect((await round()).workspaces[0]?.pullRequestUnknown).toBe(true);
	});

	it("does not say it is asking on a branch that names no Issue", async () => {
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

describe("checkouts on more than one machine", () => {
	const THERE = machine(machineOfHost("build.example.com"));
	const REMOTE = open("w-2", "/srv/api", THERE);

	it("reads each row with the git its own machine resolved", async () => {
		checkedOut("main");
		const asked: string[] = [];
		const published: WorkspaceRepositories[] = [];
		const running = watching({
			gitCommand: (runtime) => {
				asked.push(runtime.id);
				return Promise.resolve({ runtime, git: "git" });
			},
			workspaces: () => [WORKSPACE, REMOTE],
			publish: (status) => published.push(status),
		});
		running.start();
		await vi.waitFor(() => {
			expect(published.at(-1)?.workspaces).toHaveLength(2);
		});
		running.stop();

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
		checkedOut("feature/128-tidy");
		const published: WorkspaceRepositories[] = [];
		const running = watching({
			gitCommand: (runtime) => Promise.resolve(aGitCommand(runtime)),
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
		vi.useFakeTimers();
		try {
			checkedOut("main");
			const slow = machine(
				machineOfHost("slow.example.com"),
				LOCAL_CADENCE.repositoryPollMs * 10,
			);
			const rounds: string[] = [];
			const running = watching({
				gitCommand: (runtime) => {
					rounds.push(runtime.id);
					return Promise.resolve(aGitCommand(runtime));
				},
				workspaces: () => [WORKSPACE, open("w-3", "/srv/slow", slow)],
			});
			running.start();
			await vi.advanceTimersByTimeAsync(0);
			const first = rounds.length;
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
		const git = Promise.withResolvers<GitCommand>();
		const running = watching({
			gitCommand: () => git.promise,
			workspaces: () => watched,
		});
		running.start();
		watched = [WORKSPACE, OPENED];
		running.observe();
		git.resolve(aGitCommand(aMachine({})));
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
		const running = watching({
			gitCommand: (runtime) => {
				asked.push(runtime.id);
				return Promise.resolve(aGitCommand(runtime));
			},
			workspaces: () => [WORKSPACE],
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
		vi.useFakeTimers();
		try {
			checkedOut("main");
			let watched = [WORKSPACE, REMOTE];
			const rounds: string[] = [];
			const running = watching({
				gitCommand: (runtime) => {
					rounds.push(runtime.id);
					return Promise.resolve(aGitCommand(runtime));
				},
				workspaces: () => watched,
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

describe("coming back to the window", () => {
	function counting(workspaces = [WORKSPACE]) {
		const rounds: string[] = [];
		const running = watching({
			gitCommand: (which) => {
				rounds.push(which.id);
				return Promise.resolve(aGitCommand(which));
			},
			workspaces: () => workspaces,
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

			await vi.advanceTimersByTimeAsync(FOCUS_MIN_MS / 2);
			running.focused();
			running.focused();
			await vi.advanceTimersByTimeAsync(0);
			expect(rounds.slice(from)).toEqual([]);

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
		vi.useFakeTimers();
		try {
			checkedOut("main");
			const look = Promise.withResolvers<unknown>();
			lookAtBranch.mockReturnValue(look.promise);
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

			look.resolve({});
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
		const running: InstanceType<typeof RepositoryStatusWatcher> = watching({
			workspaces: () => [WORKSPACE],
			publish: () => {
				told.push(running.of(aWorkspaceId("w-1"))?.branch);
			},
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

describe("every branch, however many are open", () => {
	const MANY = Array.from({ length: 40 }, (_, at) =>
		open(`w-${String(at + 1)}`, `/projects/w${String(at + 1)}`, HERE),
	);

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
		return watching({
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
		lookAtBranch.mockImplementation(({ issue }: BranchReference) =>
			issue?.number === 33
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
			const look = Promise.withResolvers<unknown>();
			lookAtBranch.mockReturnValue(look.promise);
			const before = running.of(WORKSPACE.id);
			let over = false;
			void running.looked(WORKSPACE.id).then(() => (over = true));
			await vi.advanceTimersByTimeAsync(1_999);
			expect(over).toBe(false);
			await vi.advanceTimersByTimeAsync(1);
			expect(over).toBe(true);
			expect(running.of(WORKSPACE.id)).toEqual(before);
			look.resolve({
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
