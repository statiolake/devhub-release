/** What GitHub says of a branch, a pull request and an Issue, and what the answers can come to. */

import { parseGitHubItemUrl } from "../../model/github.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { errorWire, failureText } from "../../model/failure.js";
import { bothRead } from "../../model/refusal.js";
import {
	branchStatusOf,
	GRAPHQL_FLOOR_MS,
	readBranchStatuses,
	resetProjectScope,
	readIssueLinkedBranch,
	readItemKinds,
	readPullRequestHead,
	type BranchAnswer,
	type BranchReference,
	type BranchStatus,
} from "./github.js";
import { GitHubUnavailable, resetGitHubBudgets } from "./githubHttp.js";
import { GitHubItemKeeper, type ItemAsker } from "./githubItemKeeper.js";
import { gitHubRest } from "./githubRest.js";
import { answers, reply } from "./gitHubAnswers.testKit.js";

/** What is known of the items, by whoever looks at the branches. */
let items: ItemAsker;

/** An answer, with how the branch stands by what is known then. */
type Answered = BranchAnswer & { readonly status?: BranchStatus };

function answered(one: BranchAnswer): Answered {
	const known =
		one.about === undefined ? undefined : branchStatusOf(one.about, items);
	return known === undefined ? one : { ...one, status: known.status };
}

/** One look at `references`, in the groups its answers came in. */
async function look(
	references: readonly BranchReference[],
	now = Date.now(),
	trustedMs = GRAPHQL_FLOOR_MS,
): Promise<readonly (readonly Answered[])[]> {
	const groups: (readonly Answered[])[] = [];
	for await (const answers of readBranchStatuses(references, "token", {
		items,
		now,
		trustedMs,
	}))
		groups.push(answers.map(answered));
	return groups;
}

/** What one look at one branch says of it, or its refusal. */
async function readBranchStatus(
	reference: BranchReference,
	token: string,
	now?: number,
): Promise<BranchStatus> {
	let last: Answered | undefined;
	for await (const [answer] of readBranchStatuses([reference], token, {
		items,
		now,
	}))
		last = answered(answer!);
	if (last?.failure !== undefined) throw last.failure;
	return last!.status!;
}

afterEach(() => {
	vi.unstubAllGlobals();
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

/**
 * GitHub as a branch's read meets it: REST's pull requests of a head, its
 * Issue, and the head commit's check runs and status; GraphQL's details of
 * the pull requests and the Issues' Projects, by node id.
 */
function withPullRequests(
	pulls: readonly ReturnType<typeof pullRequest>[],
	issue: unknown = {
		node_id: "I_128",
		number: 128,
		title: "Tidy",
		state: "open",
		html_url: "https://github.com/example/widget/issues/128",
	},
) {
	const fetchMock = vi.fn((url: string, init: { body?: string }) => {
		if (url.endsWith("/graphql")) {
			const sent = JSON.parse(init.body ?? "{}") as {
				query: string;
				variables: { ids: readonly string[] };
			};
			return Promise.resolve(
				reply(200, {
					data: {
						nodes: sent.variables.ids.map((id) => {
							if (sent.query.includes("projectItems"))
								return { projectItems: { nodes: [] } };
							const chosen = pulls.find((one) => one.rest.node_id === id);
							return chosen === undefined
								? null
								: {
										reviewDecision: chosen.reviewDecision,
										reviewThreads: chosen.reviewThreads,
										commits: chosen.commits,
									};
						}),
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
			node_id: `PR_${String(number)}`,
			number,
			html_url: `https://github.com/example/widget/pull/${String(number)}`,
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
	resetProjectScope();
	items = new GitHubItemKeeper().asker(() => undefined);
	resetGitHubBudgets();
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
			kind: "pull",
			owner: "example",
			repository: "widget",
			number: 7,
			nodeId: "PR_7",
			title: "Tidy the picker",
			state: "open",
			// Nobody asks a row's pull request what Projects it is on.
			boards: [],
			boardsUnread: "partial",
			pull: { conversations: { unresolved: 0, uncounted: 0 } },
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
		await readBranchStatus(REFERENCE, "token", 1_000);
		// Details and the Issue's Projects: two GraphQL requests.
		expect(graphql(fetchMock)).toBe(2);
		await readBranchStatus(REFERENCE, "token", 61_000);
		expect(graphql(fetchMock)).toBe(2);
		await readBranchStatus(REFERENCE, "token", 1_000 + GRAPHQL_FLOOR_MS);
		expect(graphql(fetchMock)).toBe(4);
	});

	it("is asked again sooner by whoever trusts it for less", async () => {
		const fetchMock = withPullRequests([pullRequest({ number: 7 })]);
		await look([REFERENCE], 1_000);
		await look([REFERENCE], 12_000, 10_000);
		expect(graphql(fetchMock)).toBe(4);
	});

	it("is not asked for what another asker has read meanwhile", async () => {
		const keeper = new GitHubItemKeeper();
		items = keeper.asker(() => undefined);
		const fetchMock = withPullRequests([pullRequest({ number: 7 })]);
		await look([REFERENCE], 1_000);
		keeper
			.asker(() => undefined)
			.learn([
				{
					item: parseGitHubItemUrl("https://github.com/example/widget/pull/7")!,
					at: GRAPHQL_FLOOR_MS,
					pull: {
						conversations: { unresolved: 2, uncounted: 0 },
						review: "approved",
					},
				},
			]);
		const [[answer]] = (await look([REFERENCE], 1_000 + GRAPHQL_FLOOR_MS)) as [
			[Answered],
		];
		// The Issue's Projects are past the floor; the pull request is not.
		expect(graphql(fetchMock)).toBe(3);
		expect(answer.status?.pullRequest).toMatchObject({
			pull: { review: "approved", conversations: { unresolved: 2 } },
		});
	});

	it("is asked again when the head commit's checks move", async () => {
		const fetchMock = withPullRequests([pullRequest({ number: 7 })]);
		await readBranchStatus(REFERENCE, "token", 1_000);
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
		await readBranchStatus(REFERENCE, "token", 2_000);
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
	it("are asked of the chosen pull request by its node id, one page of threads", async () => {
		const fetchMock = withPullRequests([pullRequest({ number: 7 })]);
		await readBranchStatus(REFERENCE, "token");
		const details = fetchMock.mock.calls
			.filter((call) => String(call[0]).endsWith("/graphql"))
			.map(
				(call) =>
					JSON.parse((call[1] as { body: string }).body) as {
						query: string;
						variables: { ids: readonly string[] };
					},
			)
			.find((one) => one.query.includes("reviewThreads"));
		expect(details?.query).toMatch(
			/reviewThreads\(first:100\)\{ totalCount nodes\{ isResolved \} \}/,
		);
		expect(details?.variables).toEqual({ ids: ["PR_7"] });
	});

	it("counts the threads nobody has resolved", async () => {
		withPullRequests([
			pullRequest({ reviewThreads: threads([false, true, false, false]) }),
		]);
		expect(
			(await readBranchStatus(REFERENCE, "token")).pullRequest?.pull
				?.conversations,
		).toEqual({ unresolved: 3, uncounted: 0 });
	});

	it("is nought when every thread is resolved", async () => {
		withPullRequests([pullRequest({ reviewThreads: threads([true, true]) })]);
		expect(
			(await readBranchStatus(REFERENCE, "token")).pullRequest?.pull
				?.conversations,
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
			(await readBranchStatus(REFERENCE, "token")).pullRequest?.pull
				?.conversations,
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
			(await readBranchStatus(REFERENCE, "token")).pullRequest?.pull
				?.conversations,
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
		expect(chosen?.pull?.conversations.unresolved).toBe(1);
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
		return (await readBranchStatus(REFERENCE, "token")).pullRequest?.pull
			?.checks;
	}

	it("is GitHub's rollup on the head commit", async () => {
		const fetchMock = withPullRequests([pullRequest({ number: 7 })]);
		await readBranchStatus(REFERENCE, "token");
		const queries = fetchMock.mock.calls
			.filter((call) => String(call[0]).endsWith("/graphql"))
			.map((call) => (call[1] as { body: string }).body);
		expect(
			queries.some((one) =>
				one.includes("commits(last:1){ nodes{ commit{ oid statusCheckRollup{"),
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
			node_id: "PR_7",
			number: 7,
			title: "Tidy the picker",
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
			detail: expect.stringMatching(/どのブランチからのもの/u) as string,
			technical: expect.stringMatching(/did not say which branch/u) as string,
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
			"GitHub から取得できませんでした。GitHub 側でエラーが起きています。 (GitHub answered 500 to /repos/example/widget/pulls.)",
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
	/** The fake GitHub, with GraphQL's answer about Projects replaced. */
	function withLanes(answer: (ids: readonly string[]) => unknown) {
		const fetchMock = withPullRequests([]);
		const plain = fetchMock.getMockImplementation()!;
		const asked = vi.fn();
		fetchMock.mockImplementation((url: string, init: { body?: string }) => {
			if (!url.endsWith("/graphql")) return plain(url, init);
			const { variables } = JSON.parse(init.body ?? "{}") as {
				variables: { ids: readonly string[] };
			};
			asked(variables.ids);
			return Promise.resolve(reply(200, answer(variables.ids)));
		});
		return asked;
	}
	const issueOf = async (now?: number) =>
		(await readBranchStatus(REFERENCE, "token", now)).issue;

	it("are read from projectItems", async () => {
		withLanes(() => ({
			data: {
				nodes: [
					{
						projectItems: {
							nodes: [
								{
									project: {
										number: 3,
										title: "DevHub Roadmap",
										owner: { login: "example" },
									},
									status: { name: "In Review", color: "YELLOW" },
								},
							],
						},
					},
				],
			},
		}));
		expect((await issueOf())?.boards).toEqual([
			{
				ref: "example/3",
				title: "DevHub Roadmap",
				lane: "In Review",
				color: "YELLOW",
			},
		]);
	});

	it("are quietly unreadable without read:project, and not asked again soon", async () => {
		const asked = withLanes(() => ({
			data: { nodes: [null] },
			errors: [
				{
					type: "INSUFFICIENT_SCOPES",
					message:
						"Your token has not been granted the required scopes: read:project",
				},
			],
		}));
		expect((await issueOf(1_000))?.boardsUnread).toBe("unreadable");
		expect((await issueOf(1_000 + GRAPHQL_FLOOR_MS))?.boardsUnread).toBe(
			"unreadable",
		);
		expect(asked).toHaveBeenCalledTimes(1);
	});

	it("leave the Issue itself standing when a limit refuses them, and the look says so", async () => {
		withLanes(() => ({
			data: null,
			errors: [{ type: "RATE_LIMITED", message: "API rate limit exceeded." }],
		}));
		const [answers] = await look([REFERENCE]);
		expect(answers?.[0]?.status?.issue?.number).toBe(128);
		expect(answers?.[0]?.failure?.reason.message).toBe(
			"GitHub: API rate limit exceeded.",
		);
	});
});

/** However many there are, they are one look: nobody waits for a next round. */
describe("many branches at once", () => {
	/** `count` branches of one repository, each with an Issue and a pull request. */
	function branches(count: number): readonly BranchReference[] {
		return Array.from({ length: count }, (_, at) => ({
			owner: "example",
			repository: "widget",
			headOwner: "example",
			branch: `feature/${String(at + 1)}-x`,
			remoteBranch: `feature/${String(at + 1)}-x`,
			issueNumber: at + 1,
		}));
	}

	/** GitHub answering each of `branches` with pull request N+1000 and Issue N. */
	function withBranches(
		graphql?: (
			ids: readonly string[],
			query: string,
		) => ReturnType<typeof reply> | undefined,
	) {
		const sent: { readonly query: string; readonly ids: readonly string[] }[] =
			[];
		const fetchMock = vi.fn((url: string, init: { body?: string }) => {
			if (url.endsWith("/graphql")) {
				const { query, variables } = JSON.parse(init.body ?? "{}") as {
					query: string;
					variables: { ids: readonly string[] };
				};
				sent.push({ query, ids: variables.ids });
				return Promise.resolve(
					graphql?.(variables.ids, query) ??
						reply(200, { data: { nodes: variables.ids.map(details) } }),
				);
			}
			const head = /head=example%3Afeature%2F(\d+)-x/u.exec(url)?.[1];
			if (head !== undefined)
				return Promise.resolve(
					reply(200, [pullRequest({ number: 1000 + Number(head) }).rest]),
				);
			const issue = /\/issues\/(\d+)$/u.exec(url)?.[1];
			if (issue !== undefined)
				return Promise.resolve(
					reply(200, {
						node_id: `I_${issue}`,
						number: Number(issue),
						title: `Issue ${issue}`,
						state: "open",
						html_url: `https://github.com/example/widget/issues/${issue}`,
					}),
				);
			return Promise.resolve(reply(200, {}));
		});
		vi.stubGlobal("fetch", fetchMock);
		return sent;
	}
	const details = (id: string) =>
		id.startsWith("PR_")
			? {
					reviewDecision: "APPROVED",
					reviewThreads: { totalCount: 0, nodes: [] },
					commits: { nodes: [{ commit: { statusCheckRollup: null } }] },
				}
			: { projectItems: { nodes: [] } };

	it("are all answered, ten to a GraphQL request for what each of the two kinds needs", async () => {
		const sent = withBranches();
		const answers = (await look(branches(40))).flat();
		expect(answers).toHaveLength(40);
		expect(
			answers.every(
				({ reference, status, failure }) =>
					failure === undefined &&
					status?.issue?.number === reference.issueNumber &&
					status?.pullRequest?.number === 1000 + (reference.issueNumber ?? 0) &&
					status.pullRequest.pull?.review === "approved",
			),
		).toBe(true);
		expect(sent.map(({ ids }) => ids.length)).toEqual(
			Array.from({ length: 8 }, () => 10),
		);
	});

	it.each([
		["a failure of its own", () => reply(502, {})],
		[
			"an error that names none of them",
			() =>
				reply(200, {
					data: null,
					errors: [
						{ message: "Something went wrong while executing your query." },
					],
				}),
		],
	])(
		"are asked for one by one, at once, when GitHub gave up on them together with %s: only the one it cannot answer goes without",
		async (_, ended) => {
			// The third branch's pull request alone takes GitHub too long.
			const sent = withBranches((ids) =>
				ids.includes("PR_1003") ? ended() : undefined,
			);
			const answers = (await look(branches(12))).flat();
			expect(
				answers
					.filter(({ status }) => status === undefined)
					.map(({ reference }) => reference.issueNumber),
			).toEqual([3]);
			const pulls = sent
				.map(({ ids }) => ids)
				.filter(([first]) => first?.startsWith("PR_") === true);
			// Ten, those ten each on its own, and the two left.
			expect(pulls.map((ids) => ids.length)).toEqual([
				10,
				...Array.from({ length: 10 }, () => 1),
				2,
			]);
		},
	);

	it("are not asked for one by one when GitHub refuses the token, or its limit is reached", async () => {
		for (const refused of [
			() => reply(401, {}),
			() =>
				reply(200, {
					data: null,
					errors: [{ type: "RATE_LIMITED", message: "Over." }],
				}),
		]) {
			const sent = withBranches((_, query) =>
				query.includes("reviewThreads") ? refused() : undefined,
			);
			await look(branches(3), Date.now(), 0);
			expect(
				sent.filter(({ query }) => query.includes("reviewThreads")),
			).toHaveLength(1);
		}
	});

	it("each say their own refusal: an error is of the node it names", async () => {
		withBranches((ids, query) =>
			query.includes("reviewThreads")
				? reply(200, {
						data: {
							nodes: ids.map((id, at) => (at === 1 ? null : details(id))),
						},
						errors: [{ message: "Something went wrong.", path: ["nodes", 1] }],
					})
				: undefined,
		);
		const answers = (await look(branches(3))).flat();
		expect(answers.map(({ status }) => status !== undefined)).toEqual([
			true,
			false,
			true,
		]);
		expect(answers.map(({ failure }) => failure?.reason.message)).toEqual([
			undefined,
			"GitHub: Something went wrong.",
			undefined,
		]);
	});

	it("are answered in REST's part at once where nothing is due from GraphQL", async () => {
		withBranches();
		const [first, second] = branches(2);
		await look([first!], 1_000);
		const groups = await look([first!, second!], 2_000);
		expect(
			groups.map((group) => group.map(({ reference }) => reference.branch)),
		).toEqual([[first!.branch], [second!.branch]]);
	});

	it("keep what was said of a pull request while GraphQL's limit holds it back, and say until when", async () => {
		const reset = Math.floor(Date.now() / 1000) + 1800;
		let limited = false;
		const sent = withBranches(() =>
			limited
				? reply(
						200,
						{
							data: null,
							errors: [{ type: "RATE_LIMITED", message: "Over." }],
						},
						{
							"x-ratelimit-limit": "5000",
							"x-ratelimit-remaining": "0",
							"x-ratelimit-used": "5000",
							"x-ratelimit-reset": String(reset),
							"x-ratelimit-resource": "graphql",
						},
					)
				: undefined,
		);
		await look(branches(1));
		limited = true;
		const [held] = (await look(branches(1), Date.now(), 0)).flat();
		expect(held?.status?.pullRequest?.pull?.review).toBe("approved");
		expect(held?.failure?.until).toBe(reset * 1000);
		// Until then GraphQL is not asked at all, and one with nothing known
		// has nothing but the reason.
		const before = sent.length;
		const answers = (await look(branches(2), Date.now(), 0)).flat();
		expect(sent).toHaveLength(before);
		expect(answers.map(({ status }) => status !== undefined)).toEqual([
			true,
			false,
		]);
		expect(answers.map(({ failure }) => failure?.until)).toEqual([
			reset * 1000,
			reset * 1000,
		]);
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
				pages: 1,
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
			3: new GitHubUnavailable(bothRead("GitHub has no such Issue."), {
				status: 404,
			}),
			4: new GitHubUnavailable(bothRead("Gone."), { status: 410 }),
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
				restOf({
					1: new GitHubUnavailable(bothRead("rate limited"), { status: 403 }),
				}),
			),
		).rejects.toThrow();
		await expect(
			readItemKinds([at(1)], "t", restOf({ 1: { number: 7 } })),
		).rejects.toThrow();
	});
});
