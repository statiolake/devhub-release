/**
 * What DevHub asks GitHub, and what the answers can come to.
 *
 * Two subjects, because there are two ways this file talks to GitHub and they
 * fail differently. Asking `gh` for a token is a process that may not exist;
 * asking the API what a branch is about is a round trip that may be refused.
 *
 * The `gh` tests run a real `gh` off a real PATH rather than a mock, because
 * the whole distinction lives in how the process fails: a spawn that never
 * starts and a process that starts and exits non-zero are different events, and
 * a stub that resolves a value tests neither.
 */

import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { errorWire, failureText } from "../../model/wire.js";
import {
	GRAPHQL_FLOOR_MS,
	postGraphQl,
	readBranchStatus,
	resetBranchMemory,
	readGitHubLogin,
	readGitHubToken,
	readIssueLinkedBranch,
	readIssueProjects,
	readItemKinds,
	resetProjectScopeMemory,
	readPullRequestHead,
} from "./github.js";
import {
	GitHubUnavailable,
	parseRateHeaders,
	readGitHubApis,
	resetGitHubCalls,
} from "./githubHttp.js";
import { gitHubRest } from "./githubRest.js";
import { rateVerdict } from "../../model/githubBudget.js";

let directory: string;

/** A `gh` on PATH that behaves however this test needs it to. */
async function fakeGh(script: string): Promise<void> {
	const path = join(directory, "gh");
	await writeFile(path, `#!/bin/sh\n${script}\n`, { mode: 0o755 });
}

beforeEach(async () => {
	directory = await mkdtemp(join(tmpdir(), "devhub-gh-"));
});

afterEach(async () => {
	await rm(directory, { recursive: true, force: true });
	vi.unstubAllGlobals();
});

/**
 * "There is no token" used to cover both a `gh` that is not installed and a
 * `gh` that is installed and logged out. One answer meant one sentence, and the
 * sentence told a person with no GitHub CLI at all to run `gh auth login` —
 * advice that cannot work, for a reason that was never the reason.
 */
describe("reading the GitHub token", () => {
	it("is the token when `gh` is holding one", async () => {
		await fakeGh('echo "gho_example"');
		const result = await readGitHubToken({ PATH: directory });
		expect(result).toEqual({ kind: "token", token: "gho_example" });
	});

	it("is `unauthenticated` when `gh` runs and declines", async () => {
		// The logged-out case: `gh` is installed and exits non-zero. The fix is
		// `gh auth login`, and this is the only outcome for which that is true.
		await fakeGh("exit 1");
		const result = await readGitHubToken({ PATH: directory });
		expect(result).toEqual({ kind: "unauthenticated" });
	});

	it("is `unauthenticated` when `gh` succeeds but says nothing", async () => {
		await fakeGh("exit 0");
		const result = await readGitHubToken({ PATH: directory });
		expect(result).toEqual({ kind: "unauthenticated" });
	});

	it("is `unrunnable`, naming PATH, when there is no `gh` to run", async () => {
		// Not a logged-out `gh`: no `gh`. Telling this person to log in is the bug
		// this outcome exists to prevent.
		const result = await readGitHubToken({ PATH: directory });
		expect(result).toEqual({
			kind: "unrunnable",
			reason: "there is no `gh` on DevHub's PATH",
		});
	});
});

/**
 * Who `gh` says this machine is.
 *
 * Two answers here rather than three: a page that wanted an owner and did not
 * get one has the same thing to do — say so, and ask for `owner/name` — whether
 * `gh` is missing or logged out. The *reason* still differs, because the reason
 * is what a person acts on, so it is carried rather than collapsed.
 */
describe("reading who GitHub says this machine is", () => {
	it("is the login when `gh` answers with one", async () => {
		await fakeGh('echo "octocat"');
		const result = await readGitHubLogin({ PATH: directory });
		expect(result).toEqual({ kind: "login", login: "octocat" });
	});

	it("says to log in when `gh` runs and declines", async () => {
		await fakeGh("exit 1");
		const result = await readGitHubLogin({ PATH: directory });
		expect(result).toEqual({
			kind: "unknown",
			reason: "`gh` is not signed in to GitHub — run `gh auth login`",
		});
	});

	it("names PATH, not the login, when there is no `gh` to run", async () => {
		const result = await readGitHubLogin({ PATH: directory });
		expect(result).toEqual({
			kind: "unknown",
			reason: "there is no `gh` on DevHub's PATH",
		});
	});
});

const REFERENCE = {
	owner: "example",
	repository: "widget",
	headOwner: "example",
	branch: "feature/128-tidy",
	remoteBranch: "feature/128-tidy",
	issueNumber: 128,
};

/** The same workspace, done in a fork: the branch is mine, the Issue is theirs. */
const FORKED = {
	owner: "example",
	repository: "widget",
	headOwner: "contributor",
	branch: "feature/128-tidy",
	remoteBranch: "feature/128-tidy",
	issueNumber: 128,
};

/** GitHub's answer, as the one round trip returns it. */
function answers(body: unknown, headers: Record<string, string> = {}) {
	const fetchMock = vi.fn().mockResolvedValue({
		ok: true,
		status: 200,
		headers: new Headers(headers),
		json: () => Promise.resolve(body),
	});
	vi.stubGlobal("fetch", fetchMock);
	return fetchMock;
}

/** One answer of the fake GitHub below. */
function reply(
	status: number,
	body: unknown,
	headers: Record<string, string> = {},
) {
	return {
		ok: status >= 200 && status < 300,
		status,
		headers: new Headers(headers),
		json: () => Promise.resolve(body),
	};
}

/**
 * GitHub as a branch's read meets it: REST's pull requests of a head, its
 * Issue, and the head commit's check runs and status; GraphQL's details of
 * the chosen pull request (by number) and the Issue's Projects.
 */
function withPullRequests(
	pulls: readonly ReturnType<typeof pullRequest>[],
	issue: unknown = {
		number: 128,
		title: "Tidy",
		state: "open",
		html_url: "i",
	},
) {
	const fetchMock = vi.fn((url: string, init: { body?: string }) => {
		if (url.endsWith("/graphql")) {
			const sent = JSON.parse(init.body ?? "{}") as {
				query: string;
				variables: { number?: number };
			};
			if (sent.query.includes("projectItems"))
				return Promise.resolve(
					reply(200, {
						data: { repository: { issue: { projectItems: { nodes: [] } } } },
					}),
				);
			const chosen = pulls.find((one) => one.number === sent.variables.number);
			return Promise.resolve(
				reply(200, {
					data: {
						repository: {
							pullRequest:
								chosen === undefined
									? null
									: {
											number: chosen.number,
											reviewDecision: chosen.reviewDecision,
											reviewThreads: chosen.reviewThreads,
											commits: chosen.commits,
										},
						},
					},
				}),
			);
		}
		if (/\/pulls\?/u.test(url))
			return Promise.resolve(
				reply(
					200,
					pulls.map((one) => one.rest),
					{ etag: '"pulls"' },
				),
			);
		if (/\/issues\/\d+$/u.test(url))
			return Promise.resolve(
				issue === null
					? reply(404, { message: "Not Found" })
					: reply(200, issue, { etag: '"issue"' }),
			);
		if (/\/check-runs\?/u.test(url))
			return Promise.resolve(
				reply(200, { total_count: 0, check_runs: [] }, { etag: '"runs"' }),
			);
		if (/\/status$/u.test(url))
			return Promise.resolve(
				reply(200, { state: "pending", statuses: [] }, { etag: '"status"' }),
			);
		return Promise.resolve(reply(404, { message: "Not Found" }));
	});
	vi.stubGlobal("fetch", fetchMock);
	return fetchMock;
}

/** The URLs the fake GitHub was asked, in order. */
function urlsOf(fetchMock: ReturnType<typeof vi.fn>): string[] {
	return fetchMock.mock.calls.map((call) => String(call[0]));
}

/** A pull request: REST's half (`rest`) and GraphQL's details beside it. */
function pullRequest(
	over: {
		number?: number;
		state?: "open" | "closed";
		draft?: boolean;
		merged?: boolean;
		headOwner?: string | null;
		reviewDecision?: string | null;
		reviewThreads?: unknown;
		commits?: unknown;
	} = {},
) {
	const number = over.number ?? 1;
	return {
		number,
		reviewDecision: over.reviewDecision ?? null,
		reviewThreads:
			"reviewThreads" in over
				? over.reviewThreads
				: { totalCount: 0, nodes: [] },
		commits:
			"commits" in over
				? over.commits
				: { nodes: [{ commit: { statusCheckRollup: null } }] },
		rest: {
			number,
			html_url: "p",
			title: "Tidy the picker",
			state: over.state ?? "open",
			draft: over.draft ?? false,
			merged_at: over.merged === true ? "2026-01-01T00:00:00Z" : null,
			updated_at: "2026-01-01T00:00:00Z",
			head: {
				sha: `sha${String(number)}`,
				ref: "feature/128-tidy",
				repo:
					over.headOwner === null
						? null
						: { name: "widget", owner: { login: over.headOwner ?? "example" } },
			},
		},
	};
}

beforeEach(() => {
	gitHubRest.reset();
	resetBranchMemory();
	resetProjectScopeMemory();
});

/**
 * A branch's pull request is asked of REST by its head — `owner:branch` —
 * rather than by reading pull requests' bodies for a closing keyword. That is
 * what makes a merged pull request, a closed one, and a pull request on a
 * branch that names no Issue all visible; these are the small decisions that
 * answer leaves open.
 */
describe("the pull request a branch is about", () => {
	it("is the one out from the branch, whatever its body says", async () => {
		withPullRequests([pullRequest({ number: 7 })]);
		const status = await readBranchStatus(REFERENCE, "token");
		expect(status.pullRequest).toEqual({
			number: 7,
			url: "p",
			title: "Tidy the picker",
			state: "open",
			conversations: { unresolved: 0, uncounted: 0 },
		});
	});

	it("searches for the branch's name on the remote, not its name here", async () => {
		const fetchMock = withPullRequests([]);
		await readBranchStatus(
			{ ...REFERENCE, branch: "local-name", remoteBranch: "release-2" },
			"token",
		);
		expect(urlsOf(fetchMock)[0]).toContain(
			`head=${encodeURIComponent("example:release-2")}`,
		);
	});

	it("asks the repository the numbers live in, by its head, newest first", async () => {
		const fetchMock = withPullRequests([]);
		await readBranchStatus(REFERENCE, "token");
		expect(urlsOf(fetchMock)[0]).toBe(
			`https://api.github.com/repos/example/widget/pulls?head=${encodeURIComponent("example:feature/128-tidy")}&state=all&sort=updated&direction=desc&per_page=10`,
		);
	});

	it("asks a tracker's Issue of the tracker, and the pull request of the code repository", async () => {
		// `feature/acme/tracker#128-tidy` in a clone of example/widget: the
		// Issue is acme/tracker#128, never example/widget#128.
		const fetchMock = withPullRequests([]);
		const status = await readBranchStatus(
			{ ...REFERENCE, issueIn: { owner: "acme", repository: "tracker" } },
			"token",
		);
		const urls = urlsOf(fetchMock);
		expect(urls[0]).toContain("/repos/example/widget/pulls?");
		expect(urls[1]).toBe(
			"https://api.github.com/repos/acme/tracker/issues/128",
		);
		expect(
			urls.some((url) => url.includes("/repos/example/widget/issues/")),
		).toBe(false);
		expect(status.issue?.number).toBe(128);
	});

	it("is nothing at all when nobody has opened one", async () => {
		withPullRequests([]);
		const status = await readBranchStatus(REFERENCE, "token");
		expect(status.pullRequest).toBeUndefined();
		expect(status.issue?.number).toBe(128);
	});

	it("ignores a pull request from somebody else's branch of the same name", async () => {
		withPullRequests([pullRequest({ number: 99, headOwner: "somebody-else" })]);
		expect(
			(await readBranchStatus(REFERENCE, "token")).pullRequest,
		).toBeUndefined();
	});

	it("ignores a pull request whose fork has been deleted", async () => {
		withPullRequests([pullRequest({ headOwner: null })]);
		expect(
			(await readBranchStatus(REFERENCE, "token")).pullRequest,
		).toBeUndefined();
	});

	it("reports a merged pull request as merged", async () => {
		withPullRequests([pullRequest({ state: "closed", merged: true })]);
		expect(
			(await readBranchStatus(REFERENCE, "token")).pullRequest?.state,
		).toBe("merged");
	});

	it("reports a closed pull request as closed", async () => {
		withPullRequests([pullRequest({ state: "closed" })]);
		expect(
			(await readBranchStatus(REFERENCE, "token")).pullRequest?.state,
		).toBe("closed");
	});

	it("reports an open draft as a draft", async () => {
		withPullRequests([pullRequest({ draft: true })]);
		expect(
			(await readBranchStatus(REFERENCE, "token")).pullRequest?.state,
		).toBe("draft");
	});

	it("does not call a closed draft a draft", async () => {
		withPullRequests([pullRequest({ state: "closed", draft: true })]);
		expect(
			(await readBranchStatus(REFERENCE, "token")).pullRequest?.state,
		).toBe("closed");
	});

	it("prefers a live pull request to a more recently touched dead one", async () => {
		withPullRequests([
			pullRequest({ number: 4, state: "closed" }),
			pullRequest({ number: 5 }),
		]);
		const status = await readBranchStatus(REFERENCE, "token");
		expect(status.pullRequest?.number).toBe(5);
		expect(status.pullRequest?.state).toBe("open");
	});

	it("takes the most recently updated when none of them are live", async () => {
		withPullRequests([
			pullRequest({ number: 4, state: "closed", merged: true }),
			pullRequest({ number: 3, state: "closed" }),
		]);
		expect(
			(await readBranchStatus(REFERENCE, "token")).pullRequest?.number,
		).toBe(4);
	});
});

/**
 * What only GraphQL says of the pull request — its review decision, its
 * conversations, its CI verdict — is read again only when REST saw something
 * move, or the floor went by.
 */
describe("GraphQL, on demand, for a branch", () => {
	const graphql = (fetchMock: ReturnType<typeof vi.fn>) =>
		urlsOf(fetchMock).filter((url) => url.endsWith("/graphql")).length;

	it("asks nothing of GraphQL for a branch with no pull request and no Issue", async () => {
		const fetchMock = withPullRequests([]);
		await readBranchStatus({ ...REFERENCE, issueNumber: undefined }, "token");
		expect(graphql(fetchMock)).toBe(0);
	});

	it("is not asked again while REST sees nothing move, and is after the floor", async () => {
		const fetchMock = withPullRequests([pullRequest({ number: 7 })]);
		await readBranchStatus(REFERENCE, "token", gitHubRest, 1_000);
		// Details and the Issue's Projects: two GraphQL requests.
		expect(graphql(fetchMock)).toBe(2);
		await readBranchStatus(REFERENCE, "token", gitHubRest, 61_000);
		expect(graphql(fetchMock)).toBe(2);
		await readBranchStatus(
			REFERENCE,
			"token",
			gitHubRest,
			1_000 + GRAPHQL_FLOOR_MS,
		);
		expect(graphql(fetchMock)).toBe(4);
	});

	it("is asked again when the head commit's checks move", async () => {
		const fetchMock = withPullRequests([pullRequest({ number: 7 })]);
		await readBranchStatus(REFERENCE, "token", gitHubRest, 1_000);
		const plain = fetchMock.getMockImplementation()!;
		fetchMock.mockImplementation((url: string, init: { body?: string }) =>
			/\/check-runs\?/u.test(url)
				? Promise.resolve(
						reply(
							200,
							{ total_count: 1, check_runs: [{}] },
							{ etag: '"runs2"' },
						),
					)
				: plain(url, init),
		);
		await readBranchStatus(REFERENCE, "token", gitHubRest, 2_000);
		// The details again; the Issue did not move, so its Projects did not.
		expect(graphql(fetchMock)).toBe(3);
	});

	it("asks REST conditionally: a second round sends the ETags it was given", async () => {
		const fetchMock = withPullRequests([pullRequest({ number: 7 })]);
		await readBranchStatus(REFERENCE, "token");
		fetchMock.mockClear();
		await readBranchStatus(REFERENCE, "token");
		const conditional = fetchMock.mock.calls.filter(
			(call) =>
				!String(call[0]).endsWith("/graphql") &&
				(call[1] as { headers: Record<string, string> }).headers[
					"if-none-match"
				] !== undefined,
		);
		expect(conditional.length).toBe(4);
	});
});

/** Review threads, as GitHub lists them: oldest first, resolved or not. */
function threads(resolved: readonly boolean[], totalCount = resolved.length) {
	return {
		totalCount,
		nodes: resolved.map((isResolved) => ({ isResolved })),
	};
}

describe("the conversations in a branch's pull request", () => {
	it("are asked of the chosen pull request by number, one page of threads", async () => {
		const fetchMock = withPullRequests([pullRequest({ number: 7 })]);
		await readBranchStatus(REFERENCE, "token");
		const details = fetchMock.mock.calls
			.filter((call) => String(call[0]).endsWith("/graphql"))
			.map(
				(call) =>
					JSON.parse((call[1] as { body: string }).body) as {
						query: string;
						variables: { threads: number; number: number };
					},
			)
			.find((one) => one.query.includes("reviewThreads"));
		expect(details?.query).toMatch(
			/reviewThreads\(first:\$threads\)\{ totalCount nodes\{ isResolved \} \}/,
		);
		expect(details?.variables).toMatchObject({ threads: 100, number: 7 });
	});

	it("counts the threads nobody has resolved", async () => {
		withPullRequests([
			pullRequest({ reviewThreads: threads([false, true, false, false]) }),
		]);
		expect(
			(await readBranchStatus(REFERENCE, "token")).pullRequest?.conversations,
		).toEqual({ unresolved: 3, uncounted: 0 });
	});

	it("is nought when every thread is resolved", async () => {
		withPullRequests([pullRequest({ reviewThreads: threads([true, true]) })]);
		expect(
			(await readBranchStatus(REFERENCE, "token")).pullRequest?.conversations,
		).toEqual({ unresolved: 0, uncounted: 0 });
	});

	it("says how many threads were past the page it counted", async () => {
		withPullRequests([
			pullRequest({
				reviewThreads: threads(
					Array.from({ length: 100 }, (_, index) => index % 10 !== 0),
					250,
				),
			}),
		]);
		expect(
			(await readBranchStatus(REFERENCE, "token")).pullRequest?.conversations,
		).toEqual({ unresolved: 10, uncounted: 150 });
	});

	it("does not count a thread GitHub would not show as resolved", async () => {
		withPullRequests([
			pullRequest({
				reviewThreads: {
					totalCount: 3,
					nodes: [{ isResolved: false }, null, { isResolved: true }],
				},
			}),
		]);
		expect(
			(await readBranchStatus(REFERENCE, "token")).pullRequest?.conversations,
		).toEqual({ unresolved: 1, uncounted: 1 });
	});

	it("counts the chosen pull request's threads, not another's", async () => {
		withPullRequests([
			pullRequest({
				number: 3,
				state: "closed",
				reviewThreads: threads([false, false]),
			}),
			pullRequest({ number: 4, reviewThreads: threads([false]) }),
		]);
		const chosen = (await readBranchStatus(REFERENCE, "token")).pullRequest;
		expect(chosen?.number).toBe(4);
		expect(chosen?.conversations.unresolved).toBe(1);
	});

	it("is a failure, not a nought, when GitHub leaves the threads out", async () => {
		withPullRequests([pullRequest({ number: 5, reviewThreads: null })]);
		const failure = await readBranchStatus(REFERENCE, "token").catch(
			(error: unknown) => error,
		);
		expect(failure).toBeInstanceOf(GitHubUnavailable);
		expect(failureText(failure)).toContain(
			"GitHub did not list the review conversations of example/widget#5.",
		);
	});
});

/**
 * The head commit's CI rollup, as GitHub answers it: the verdict, and the
 * counts by state of check runs and of commit statuses.
 */
function rollup(
	state: string,
	checkRuns: Record<string, number>,
	statuses: Record<string, number> = {},
) {
	const counts = (by: Record<string, number>) =>
		Object.entries(by).map(([name, count]) => ({ state: name, count }));
	const total = [
		...Object.values(checkRuns),
		...Object.values(statuses),
	].reduce((sum, count) => sum + count, 0);
	return {
		nodes: [
			{
				commit: {
					statusCheckRollup: {
						state,
						contexts: {
							totalCount: total,
							checkRunCountsByState: counts(checkRuns),
							statusContextCountsByState: counts(statuses),
						},
					},
				},
			},
		],
	};
}

/**
 * What the pull request's CI says: GitHub's own rollup on its head commit
 * (GraphQL — REST's check runs do not carry branch protection's EXPECTED),
 * never one recomputed from REST.
 */
describe("the CI of a branch's pull request", () => {
	async function checksOf(commits: unknown) {
		withPullRequests([pullRequest({ commits })]);
		return (await readBranchStatus(REFERENCE, "token")).pullRequest?.checks;
	}

	it("is GitHub's rollup on the head commit", async () => {
		const fetchMock = withPullRequests([pullRequest({ number: 7 })]);
		await readBranchStatus(REFERENCE, "token");
		const queries = fetchMock.mock.calls
			.filter((call) => String(call[0]).endsWith("/graphql"))
			.map((call) => (call[1] as { body: string }).body);
		expect(
			queries.some((one) =>
				one.includes("commits(last:1){ nodes{ commit{ statusCheckRollup{"),
			),
		).toBe(true);
	});

	it("is failing, counting what failed however it failed", async () => {
		expect(
			await checksOf(
				rollup(
					"FAILURE",
					{ SUCCESS: 7, FAILURE: 1, TIMED_OUT: 1, CANCELLED: 1, SKIPPED: 2 },
					{ ERROR: 1, SUCCESS: 1 },
				),
			),
		).toEqual({ state: "failing", total: 14, failing: 4, pending: 0 });
	});

	it("is failing when GitHub calls it an error", async () => {
		expect((await checksOf(rollup("ERROR", {}, { ERROR: 1 })))?.state).toBe(
			"failing",
		);
	});

	it("is pending, counting what has not finished or not started", async () => {
		expect(
			await checksOf(
				rollup(
					"PENDING",
					{ SUCCESS: 3, QUEUED: 1, IN_PROGRESS: 2, WAITING: 1 },
					{ EXPECTED: 1, PENDING: 1 },
				),
			),
		).toEqual({ state: "pending", total: 9, failing: 0, pending: 6 });
	});

	it("is pending when a status GitHub expects has not reported", async () => {
		expect(
			(await checksOf(rollup("EXPECTED", {}, { EXPECTED: 2 })))?.state,
		).toBe("pending");
	});

	it("is passing, with skipped and neutral checks in the total", async () => {
		expect(
			await checksOf(
				rollup("SUCCESS", { SUCCESS: 11, SKIPPED: 6, NEUTRAL: 1 }),
			),
		).toEqual({ state: "passing", total: 18, failing: 0, pending: 0 });
	});

	it("is absent when nothing has reported on the head commit", async () => {
		expect(
			await checksOf({ nodes: [{ commit: { statusCheckRollup: null } }] }),
		).toBeUndefined();
	});

	it("is a failure, not an absence, when GitHub leaves the commits out", async () => {
		withPullRequests([pullRequest({ number: 5, commits: null })]);
		const failure = await readBranchStatus(REFERENCE, "token").catch(
			(error: unknown) => error,
		);
		expect(failure).toBeInstanceOf(GitHubUnavailable);
		expect(failureText(failure)).toContain(
			"GitHub did not list the head commit of example/widget#5.",
		);
	});

	it("is a failure, not some other verdict, when the verdict is one it does not know", async () => {
		withPullRequests([
			pullRequest({ number: 6, commits: rollup("SOMETHING_NEW", {}) }),
		]);
		const failure = await readBranchStatus(REFERENCE, "token").catch(
			(error: unknown) => error,
		);
		expect(failure).toBeInstanceOf(GitHubUnavailable);
		expect(failureText(failure)).toContain(
			"GitHub said the CI of example/widget#6 is SOMETHING_NEW, which DevHub does not know.",
		);
	});
});

describe("a branch in a fork", () => {
	it("asks upstream, and takes the pull request out of the fork", async () => {
		const fetchMock = withPullRequests([
			pullRequest({ number: 12, headOwner: "contributor" }),
		]);
		const status = await readBranchStatus(FORKED, "token");
		expect(urlsOf(fetchMock)[0]).toContain(
			`/repos/example/widget/pulls?head=${encodeURIComponent("contributor:feature/128-tidy")}`,
		);
		expect(status.pullRequest?.number).toBe(12);
		expect(status.issue?.number).toBe(128);
	});

	it("does not take a pull request from a different fork of the same branch", async () => {
		withPullRequests([pullRequest({ number: 5, headOwner: "example" })]);
		expect(
			(await readBranchStatus(FORKED, "token")).pullRequest,
		).toBeUndefined();
	});
});

describe("the Issue a branch names", () => {
	it("is not asked for when the branch names none", async () => {
		const fetchMock = withPullRequests([], null);
		await readBranchStatus(
			{
				owner: "example",
				repository: "widget",
				headOwner: "example",
				branch: "spike/rework",
				remoteBranch: "spike/rework",
			},
			"token",
		);
		expect(urlsOf(fetchMock).some((url) => /\/issues\//u.test(url))).toBe(
			false,
		);
	});

	it("is a failure when the branch names one GitHub does not have", async () => {
		withPullRequests([], null);
		await expect(readBranchStatus(REFERENCE, "token")).rejects.toThrow(
			/no issue example\/widget#128/u,
		);
	});

	it("is a failure when the number is a pull request's", async () => {
		withPullRequests([], {
			number: 128,
			title: "A pull request",
			state: "open",
			html_url: "p",
			pull_request: {},
		});
		await expect(readBranchStatus(REFERENCE, "token")).rejects.toThrow(
			/no issue example\/widget#128/u,
		);
	});
});

describe("the branch a pull request is from", () => {
	const head = (over: Record<string, unknown>) =>
		answers({
			number: 7,
			state: "open",
			merged_at: null,
			head: { sha: "s", ref: "patch-1", repo: null },
			...over,
		});

	it("is the head ref, with the repository it is actually in, asked of REST", async () => {
		const fetchMock = head({
			head: {
				sha: "s",
				ref: "patch-1",
				repo: { name: "widget", owner: { login: "alice" } },
			},
		});
		expect(
			await readPullRequestHead(
				{ owner: "example", repository: "widget", number: 7 },
				"token",
			),
		).toEqual({
			branch: "patch-1",
			owner: "alice",
			repository: "widget",
			state: "open",
		});
		expect(urlsOf(fetchMock)).toEqual([
			"https://api.github.com/repos/example/widget/pulls/7",
		]);
	});

	it("belongs to the pull request's own repository when the fork is gone", async () => {
		head({
			state: "closed",
			merged_at: "2026-01-01T00:00:00Z",
			head: { sha: "s", ref: "release-2", repo: null },
		});
		expect(
			await readPullRequestHead(
				{ owner: "example", repository: "widget", number: 7 },
				"token",
			),
		).toEqual({
			branch: "release-2",
			owner: "example",
			repository: "widget",
			state: "merged",
		});
	});

	it("is a refusal when GitHub will not say which branch it is", async () => {
		answers({ number: 7 });
		expect(
			await drawnAs(
				readPullRequestHead(
					{ owner: "example", repository: "widget", number: 7 },
					"token",
				),
			),
		).toMatchObject({
			code: "github_unavailable",
			detail: expect.stringMatching(/did not say which branch/u) as string,
		});
	});
});

describe("the branch an Issue is linked to", () => {
	it("is the first branch GitHub has recorded against it", async () => {
		answers({
			data: {
				repository: {
					issue: {
						linkedBranches: {
							nodes: [
								{ ref: { name: "128-add-the-picker" } },
								{ ref: { name: "128-first-try" } },
							],
						},
					},
				},
			},
		});
		expect(
			await readIssueLinkedBranch(
				{ owner: "example", repository: "widget", number: 128 },
				"token",
			),
		).toBe("128-add-the-picker");
	});

	it("is nothing at all for an Issue nobody has started", async () => {
		answers({
			data: { repository: { issue: { linkedBranches: { nodes: [] } } } },
		});
		expect(
			await readIssueLinkedBranch(
				{ owner: "example", repository: "widget", number: 128 },
				"token",
			),
		).toBeUndefined();
	});
});

describe("a refusal", () => {
	it("is reported as GitHub's own words", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn().mockResolvedValue(reply(422, { message: "Validation Failed." })),
		);
		await expect(readBranchStatus(REFERENCE, "token")).rejects.toThrow(
			"Validation Failed",
		);
		expect(await drawnAs(readBranchStatus(REFERENCE, "token"))).toMatchObject({
			code: "github_unavailable",
			summary: "GitHub から取得できませんでした。",
		});
	});

	it("never carries the token", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn().mockResolvedValue({
				ok: false,
				status: 500,
				headers: new Headers(),
				json: () => ({}),
			}),
		);
		const failure: unknown = await readBranchStatus(
			REFERENCE,
			"secret-token",
		).then(
			() => undefined,
			(error: unknown) => error,
		);
		expect(failureText(failure)).toBe(
			"GitHub から取得できませんでした。GitHub answered 500 to /repos/example/widget/pulls.",
		);
		expect(JSON.stringify(errorWire(failure))).not.toContain("secret-token");
	});
});

/** What a failure is drawn as, once whatever raised it has settled. */
async function drawnAs(settled: Promise<unknown>) {
	return errorWire(
		await settled.then(
			() => {
				throw new Error("it did not fail");
			},
			(failure: unknown) => failure,
		),
	);
}

describe("an Issue's Projects lanes", () => {
	const ISSUE = { owner: "example", repository: "widget", number: 128 };

	beforeEach(() => {
		resetProjectScopeMemory();
	});

	it("are read from projectItems", async () => {
		answers({
			data: {
				repository: {
					issue: {
						projectItems: {
							nodes: [
								{
									project: { title: "DevHub Roadmap" },
									fieldValueByName: { name: "In Review", color: "YELLOW" },
								},
							],
						},
					},
				},
			},
		});
		expect(await readIssueProjects(ISSUE, "token")).toEqual({
			lanes: [
				{ project: "DevHub Roadmap", status: "In Review", color: "YELLOW" },
			],
		});
	});

	it("are quietly unreadable without read:project, and not asked again soon", async () => {
		const fetchMock = answers({
			data: { repository: { issue: null } },
			errors: [
				{
					type: "INSUFFICIENT_SCOPES",
					message:
						"Your token has not been granted the required scopes: read:project",
				},
			],
		});
		expect(await readIssueProjects(ISSUE, "token", 1000)).toEqual({
			unreadable: true,
		});
		expect(await readIssueProjects(ISSUE, "token", 2000)).toEqual({
			unreadable: true,
		});
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});

	it("are nothing, not an error, when the request fails", async () => {
		answers({ errors: [{ message: "API rate limit exceeded." }] });
		expect(await readIssueProjects(ISSUE, "token")).toEqual({});
	});
});

describe("postGraphQl", () => {
	afterEach(() => {
		vi.useRealTimers();
		vi.unstubAllGlobals();
	});

	it("fails, not hangs, when the answer's body stalls past the timeout", async () => {
		vi.useFakeTimers();
		vi.stubGlobal(
			"fetch",
			vi.fn((_url: string, init: { signal: AbortSignal }) =>
				Promise.resolve({
					ok: true,
					status: 200,
					headers: new Headers(),
					json: () =>
						new Promise((_resolve, reject) => {
							init.signal.addEventListener("abort", () => {
								reject(new Error("This operation was aborted"));
							});
						}),
				}),
			),
		);
		const asked = postGraphQl({ query: "{}", variables: {} }, "token");
		const failed = expect(asked).rejects.toThrow(/could not be read/u);
		await vi.advanceTimersByTimeAsync(21_000);
		await failed;
	});

	it("says a 403 in GitHub's words: a secondary rate limit is not bad credentials", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn().mockResolvedValue({
				ok: false,
				status: 403,
				headers: new Headers({ "retry-after": "60" }),
				json: () =>
					Promise.resolve({
						message: "You have exceeded a secondary rate limit.",
					}),
			}),
		);
		await expect(
			postGraphQl({ query: "{}", variables: {} }, "token"),
		).rejects.toThrow(
			"GitHub answered 403: You have exceeded a secondary rate limit.",
		);
	});
});

describe("GitHub's rate-limit headers", () => {
	afterEach(() => {
		resetGitHubCalls();
		vi.unstubAllGlobals();
	});

	it("parses the x-ratelimit-* headers (reset in epoch seconds) and retry-after", () => {
		const seen = parseRateHeaders(
			new Headers({
				"x-ratelimit-limit": "5000",
				"x-ratelimit-remaining": "4990",
				"x-ratelimit-used": "10",
				"x-ratelimit-reset": "1700000000",
				"x-ratelimit-resource": "graphql",
				"retry-after": "60",
			}),
			1_000,
		);
		expect(seen).toEqual({
			rate: {
				resource: "graphql",
				limit: 5000,
				remaining: 4990,
				used: 10,
				resetAt: 1_700_000_000_000,
				readAt: 1_000,
			},
			retryAfterUntil: 61_000,
		});
		expect(parseRateHeaders(new Headers({ "retry-after": "30" }), 0)).toEqual({
			retryAfterUntil: 30_000,
		});
		expect(parseRateHeaders(new Headers(), 0)).toEqual({});
	});

	it("keeps, per resource, what the last answers said, without a request of its own", async () => {
		const fetchMock = answers(
			{ data: {} },
			{
				"x-ratelimit-limit": "5000",
				"x-ratelimit-remaining": "4000",
				"x-ratelimit-used": "1000",
				"x-ratelimit-reset": "4102444800",
				"x-ratelimit-resource": "graphql",
			},
		);
		await postGraphQl({ query: "{ viewer { login } }", variables: {} }, "t");
		expect(fetchMock).toHaveBeenCalledTimes(1);
		expect(readGitHubApis(0).graphql.rates).toEqual([
			{
				resource: "graphql",
				limit: 5000,
				remaining: 4000,
				used: 1000,
				resetAt: 4_102_444_800_000,
				readAt: expect.any(Number) as number,
			},
		]);
		expect(readGitHubApis(0).graphql.lastOkAt).toEqual(expect.any(Number));
	});

	it("says every failure to the call log, a rate limit's as one", async () => {
		const limit = {
			"x-ratelimit-limit": "5000",
			"x-ratelimit-remaining": "4000",
			"x-ratelimit-used": "1000",
			"x-ratelimit-reset": "4102444800",
			"x-ratelimit-resource": "graphql",
		};
		answers({ data: {} }, limit);
		await postGraphQl({ query: "{}", variables: {} }, "t");
		const read = readGitHubApis(0).graphql;
		expect(read.lastFailure).toBeUndefined();
		// A secondary limit: 403, headers that still say 4,000 left.
		vi.stubGlobal(
			"fetch",
			vi
				.fn()
				.mockResolvedValue(
					reply(
						403,
						{ message: "You have exceeded a secondary rate limit." },
						limit,
					),
				),
		);
		await expect(
			postGraphQl({ query: "{}", variables: {} }, "t"),
		).rejects.toThrow(/secondary rate limit/u);
		expect(readGitHubApis(0).graphql.lastFailure).toMatchObject({
			reason: "GitHub answered 403: You have exceeded a secondary rate limit.",
			rateLimited: true,
		});
		// GraphQL's own way: 200, `RATE_LIMITED` in the body.
		answers({
			data: null,
			errors: [{ type: "RATE_LIMITED", message: "API rate limit exceeded" }],
		});
		await postGraphQl({ query: "{}", variables: {} }, "t");
		expect(readGitHubApis(0).graphql.lastFailure).toMatchObject({
			reason: "GitHub: API rate limit exceeded",
			rateLimited: true,
		});
		// The network: a failure, not a limit's; nothing of REST's moved.
		vi.stubGlobal(
			"fetch",
			vi.fn().mockRejectedValue(new Error("fetch failed")),
		);
		await expect(
			postGraphQl({ query: "{}", variables: {} }, "t"),
		).rejects.toThrow("fetch failed");
		expect(readGitHubApis(0).graphql.lastFailure).toMatchObject({
			reason: "fetch failed",
			rateLimited: false,
		});
		expect(readGitHubApis(0).rest.lastFailure).toBeUndefined();
	});

	it("reads a refusal that carried headers as of that moment: not stale by its own failure", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn().mockResolvedValue(
				reply(
					502,
					{ message: "Server Error" },
					{
						"x-ratelimit-limit": "5000",
						"x-ratelimit-remaining": "4000",
						"x-ratelimit-used": "1000",
						"x-ratelimit-reset": "4102444800",
						"x-ratelimit-resource": "graphql",
					},
				),
			),
		);
		await expect(
			postGraphQl({ query: "{}", variables: {} }, "t"),
		).rejects.toThrow("GitHub answered 502");
		const api = readGitHubApis().graphql;
		expect(api.lastFailure?.at).toBe(api.rates[0]?.readAt);
		expect(rateVerdict(api, api.rates[0]!, Date.now()).kind).toBe("live");
	});
});

describe("readItemKinds", () => {
	/** A REST client answering each `issues/N` from `answers`, by N. */
	function restOf(answers: Record<number, unknown>) {
		const get = vi.fn((path: string) => {
			const number = Number(/\/issues\/(\d+)$/u.exec(path)?.[1]);
			const answer = answers[number];
			if (answer instanceof Error) return Promise.reject(answer);
			return Promise.resolve({
				body: answer,
				changed: true,
				known: false,
				stamp: "s",
			});
		});
		return { get };
	}
	const at = (number: number) => ({
		owner: "acme",
		repository: "app",
		number,
	});

	it("says a pull request by GitHub's pull_request key, an Issue without it, and none for no such number", async () => {
		const rest = restOf({
			1: { number: 1, title: "An Issue" },
			2: { number: 2, title: "A pull request", pull_request: { url: "u" } },
			3: new GitHubUnavailable("GitHub has no such Issue.", 404),
			4: new GitHubUnavailable("Gone.", 410),
		});
		expect(
			await readItemKinds([at(1), at(2), at(3), at(4)], "t", rest),
		).toEqual(["issue", "pull", "none", "none"]);
		expect(rest.get).toHaveBeenCalledWith("/repos/acme/app/issues/2", "t");
	});

	it('throws a refusal that is not "no such number", and an answer that is not the number asked', async () => {
		await expect(
			readItemKinds(
				[at(1)],
				"t",
				restOf({ 1: new GitHubUnavailable("rate limited", 403) }),
			),
		).rejects.toThrow();
		await expect(
			readItemKinds([at(1)], "t", restOf({ 1: { number: 7 } })),
		).rejects.toThrow();
	});
});
