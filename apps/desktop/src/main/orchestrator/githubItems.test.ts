import { GITHUB_MAX_BACKOFF_MS } from "../shell/githubRest.js";
import { itemAt } from "../../model/github.testKit.js";
import { taskId } from "../../model/orchestrationIds.js";
import { aTask } from "../../model/taskMoment.testKit.js";
import { NOTHING } from "./invariant.testKit.js";
import { anAgentId } from "../../model/ids.testKit.js";
import {
	type ItemSummary,
	gitHubItemUrl,
	linkId,
	parseGitHubItemUrl,
	sameItem,
	inPopulation,
} from "../../model/github.js";
import { agentAs } from "../../model/agents.testKit.js";
import { sourceWith } from "./githubSource.testKit.js";
import { GitHubItemKeeper } from "../shell/githubItemKeeper.js";
import { CardGoneError } from "./cardGone.js";
import { limitLength } from "../../model/amounts.js";
import { clockTime } from "../../model/clockTime.js";
import { describe, expect, it } from "vitest";
import { MAX_WATCHED_PULLS, UNREAD_PASSES } from "./githubItems.js";
import { GITHUB_PAGE, GITHUB_TIMEOUT_MS } from "../shell/githubHttp.js";
import { githubQuery, SEARCH_QUERY } from "./githubQuery.js";
import { fairPick, MAX_LINKED_ITEMS, nextDelay } from "./githubPace.js";
import {
	parseItem,
	parseReading,
	MISSING_SCOPE_FIX,
	withThreadsPage,
} from "./githubReading.js";
import { readInvariant } from "./invariant.js";
import {
	ME,
	START,
	answerFrom,
	HEAD,
	node,
	url,
	type GitHub,
	type Node,
} from "./githubFake.testKit.js";
import { seeded } from "../../model/random.testKit.js";
import type { GraphQlAnswer } from "../shell/githubGraphQl.js";

// --- fixtures: a GitHub that answers what is asked (`githubFake.testKit.ts`) ---

/** A source over `github`, with a clock and timers the test runs. */
function world(
	github: GitHub,
	options: {
		projects?: string[];
		linked?: string[];
		random?: () => number;
		/** The blind waits armed on the pace, by their base: none when absent. */
		paced?: number[];
	} = {},
) {
	const asked: { query: string; variables: Record<string, unknown> }[] = [];
	const clock = { now: START };
	let pending: { ms: number; run: () => void } | undefined;
	const delays: number[] = [];
	const settings = {
		projects: options.projects ?? ["acme/7"],
		interval: "90s",
	};
	const linked = { urls: options.linked ?? [] };
	const keeper = new GitHubItemKeeper(() => clock.now);
	const learned = { times: 0 };
	const source = sourceWith({
		items: keeper,
		learned: () => {
			learned.times += 1;
		},
		settings: () => settings,
		linked: () => linked.urls.map(itemAt),
		token: () => Promise.resolve({ kind: "token" as const, token: "t" }),
		post: (body) => {
			const one = body as (typeof asked)[number];
			asked.push(one);
			if (github.failing === true)
				return Promise.reject(new Error("GitHub answered 502."));
			if (typeof github.failing === "string")
				return Promise.reject(new Error(github.failing));
			if (
				github.flakyLater !== undefined &&
				one.variables["after"] !== undefined &&
				one.variables["after"] !== null
			) {
				github.laterAsked = (github.laterAsked ?? 0) + 1;
				if (github.laterAsked % 2 === 1)
					return Promise.reject(new Error(github.flakyLater));
			}
			return Promise.resolve(answerFrom(github, one));
		},
		after: (ms, run) => {
			delays.push(ms);
			const timer = { ms, run };
			pending = timer;
			return () => {
				if (pending === timer) pending = undefined;
			};
		},
		now: () => clock.now,
		random: options.random ?? (() => 0),
		...(options.paced === undefined
			? {}
			: {
					pace: {
						after: (ms: number, run: () => void) => {
							options.paced?.push(ms);
							const timer = { ms, run };
							pending = timer;
							return () => {
								if (pending === timer) pending = undefined;
							};
						},
					},
				}),
	});
	source.follow(true);
	return {
		asked,
		source,
		keeper,
		learned,
		delays,
		settings,
		linked,
		clock,
		/** Wait out the pending timer and poll, as the app would. */
		async next() {
			const timer = pending;
			if (timer === undefined) throw new Error("nothing scheduled");
			clock.now += timer.ms;
			pending = undefined;
			await source.tick();
		},
		get pending() {
			return pending;
		},
	};
}

const searches = (asked: { variables: Record<string, unknown> }[]) =>
	asked.filter((one) => "q" in one.variables);

// --- tests ---------------------------------------------------------------------

describe("the GitHub items", () => {
	it("asks GitHub for the population: one search, never a whole Project", () => {
		const { query, variables } = githubQuery({
			search: { after: null },
			boards: [{ owner: "acme", number: 7 }],
			linked: [itemAt(url(5, "issues"))],
			pulls: ["P9"],
		});
		expect(query).toContain(
			`search(type:ISSUE, query:$q, first:${String(GITHUB_PAGE)}, after:$after){
    issueCount `,
		);
		expect(query).toContain("projectItems(first:20");
		expect(query).toContain('fieldValueByName(name:"Status")');
		expect(query).toContain("p0: repositoryOwner(login:$o0)");
		// Each registered Project: its title and its lanes (the Status options).
		expect(query).toContain(
			'projectV2(number:$n0){ title url field(name:"Status"){ ... on ProjectV2SingleSelectField{ options{ id name } } } }',
		);
		// An item's lane, by its name (workflows match lanes by name), and its
		// colour, which the Sidebar draws.
		expect(query).toContain(
			"ProjectV2ItemFieldSingleSelectValue{ name color }",
		);
		expect(query).not.toMatch(/projectV2\(number:\$n0\)\{ title\s+items/u);
		expect(query).toContain("l0: resource(url:$u0)");
		expect(query).toContain("pulls: nodes(ids:$pulls)");
		expect(query).toContain("rateLimit");
		expect(variables).toMatchObject({
			q: SEARCH_QUERY,
			after: null,
			o0: "acme",
			n0: 7,
			u0: url(5, "issues"),
			pulls: ["P9"],
		});
		expect(SEARCH_QUERY).toBe("is:open assignee:@me archived:false");
		// A page alone carries nothing else.
		const page = githubQuery({ search: { after: "c1" } });
		expect(page.query).not.toContain("repositoryOwner");
		expect(page.query).not.toContain("nodes(ids:");
		expect(page.query).not.toContain("resource(");
	});

	it("gives the items on the registered Projects, one on two with a lane on each, and leaves out one on another Project only", async () => {
		const run = world(
			{
				assigned: [
					{
						kind: "Issue",
						id: "I1",
						number: 1,
						boards: [
							{ ref: "acme/7", lane: "In Progress" },
							{ ref: "corp/2", lane: null },
						],
					},
					{ kind: "Issue", id: "I2", number: 2, boards: [{ ref: "corp/2" }] },
					{ kind: "Issue", id: "I3", number: 3, boards: [{ ref: "else/1" }] },
					{ kind: "Issue", id: "I4", number: 4, boards: [] },
				],
			},
			{ projects: ["acme/7", "CORP/2"] },
		);
		await run.next();
		const items = run.source.items()!;
		expect(items.map((one) => one.number)).toEqual([1, 2]);
		expect(items[0]).toMatchObject({
			kind: "issue",
			state: "open",
			assignedToMe: true,
			boards: [
				{ ref: "acme/7", lane: "In Progress" },
				{ ref: "CORP/2", lane: null },
			],
		});
		expect(run.source.state()).toMatchObject({
			assigned: 2,
			boards: [{ ref: "acme/7", title: "Board acme/7" }, { ref: "CORP/2" }],
		});
	});

	it("tells whether the viewer wrote an item's last comment by its author alone: the person and an agent with their token are one author", async () => {
		const run = world({
			assigned: [
				{
					kind: "Issue",
					id: "I1",
					number: 1,
					comments: {
						count: 2,
						last: { author: ME.toUpperCase(), body: "ここも直して" },
					},
				},
				{
					kind: "Issue",
					id: "I2",
					number: 2,
					comments: {
						count: 1,
						last: { author: "carol", body: "[devhub] 進捗" },
					},
				},
				{ kind: "Issue", id: "I3", number: 3, comments: { count: 0 } },
			],
		});
		await run.next();
		const items = run.source.items()!;
		expect(items.map((one) => one.comments)).toEqual([
			{
				count: 2,
				last: {
					url: `${url(1, "issues")}#issuecomment-1`,
					author: ME.toUpperCase(),
					devhub: false,
					mine: true,
				},
			},
			{
				count: 1,
				last: {
					url: `${url(2, "issues")}#issuecomment-1`,
					author: "carol",
					devhub: true,
					mine: false,
				},
			},
			{ count: 0 },
		]);
	});

	it("counts as awaiting only the unresolved threads whose last comment is not ours (review_comments)", async () => {
		const run = world({
			assigned: [{ kind: "PullRequest", id: "P9", number: 9 }],
			details: {
				P9: { decision: "CHANGES_REQUESTED", unresolved: 3, answered: 2 },
			},
		});
		await run.next();
		await run.next();
		expect(run.source.items()?.[0]?.pull).toMatchObject({
			conversations: { unresolved: 3, uncounted: 0 },
			awaiting: 1,
		});
		expect(run.asked[1]?.query).toContain(
			"latest: comments(last:1){ nodes{ author{ login } } }",
		);
	});

	it("gives a pull request as an item, with its details read once a pass", async () => {
		const run = world({
			assigned: [{ kind: "PullRequest", id: "P9", number: 9 }],
			details: {
				P9: {
					decision: "CHANGES_REQUESTED",
					unresolved: 2,
					checks: "FAILURE",
					additions: 120,
					deletions: 8,
					base: "develop",
					headRepo: "someone/fork",
				},
			},
		});
		await run.next();
		// Known now, its details not yet: the extras alone follow at once.
		// Not read is not none: no review, threads or checks are said yet.
		expect(run.source.items()?.[0]).toMatchObject({
			kind: "pull",
			number: 9,
			title: "#9",
			state: "open",
		});
		expect(run.source.items()?.[0]?.pull).toBeUndefined();
		expect(run.delays.at(-1)).toBe(0);
		await run.next();
		expect(run.asked[1]?.variables).toMatchObject({ pulls: ["P9"] });
		expect(run.asked[1]?.variables).not.toHaveProperty("q");
		expect(run.source.items()?.[0]?.pull).toEqual({
			review: "changes_requested",
			conversations: { unresolved: 2, uncounted: 0 },
			awaiting: 2,
			commentMarkers: [],
			authoredByMe: false,
			checks: { state: "failing", total: 1, failing: 1, pending: 0 },
			// For the PR row: its diff's size (free with the rest).
			additions: 120,
			deletions: 8,
			// Where it is to merge, and the repository its head is in.
			base: "develop",
			headRepo: "someone/fork",
			// The commit its checks are of.
			head: HEAD,
		});
		// The query asks the size with the review state, and the base and
		// the head's repository of every pull request (workflows or none).
		expect(run.asked[1]?.query).toContain("additions deletions");
		expect(run.asked[1]?.query).toContain(
			"baseRefName headRepository{ nameWithOwner }",
		);
		// From then on, one request a pass: the search, carrying the details.
		expect(run.delays.at(-1)).toBe(90_000);
		await run.next();
		expect(run.asked).toHaveLength(3);
		expect(run.asked[2]?.variables).toMatchObject({
			q: SEARCH_QUERY,
			pulls: ["P9"],
		});
		expect(run.delays.at(-1)).toBe(90_000);
	});

	it("does not fetch PR details through an Issue's closing references", async () => {
		const run = world({
			assigned: [
				{
					kind: "Issue",
					id: "I1",
					number: 1,
					linked: [{ id: "P2", number: 11 }],
				},
			],
		});
		await run.next();
		await run.next();
		expect(run.asked.flatMap((one) => one.variables["pulls"] ?? [])).toEqual(
			[],
		);
	});

	it("reads a linked item the search did not give by URL: a closed one is closed, an unassigned one unassigned", async () => {
		const closed = url(5, "issues");
		const theirs = url(6, "issues");
		const run = world(
			{
				assigned: [],
				byUrl: {
					[closed]: { kind: "Issue", id: "I5", number: 5, state: "CLOSED" },
					[theirs]: {
						kind: "Issue",
						id: "I6",
						number: 6,
						assignees: ["someone"],
						boards: [{ ref: "else/1" }],
					},
				},
			},
			{ linked: [closed, theirs] },
		);
		await run.next();
		expect(run.asked[0]?.variables).toMatchObject({ u0: closed, u1: theirs });
		const items = run.source.items()!;
		expect(
			items.map((one) => [one.number, one.state, one.assignedToMe]),
		).toEqual([
			[5, "closed", true],
			[6, "open", false],
		]);
		expect(run.source.state().assigned).toBe(0);
		const agent = (issue: string) =>
			agentAs({
				id: anAgentId(`a-${issue}`),
				status: "working",
				meta: { issue },
			});
		const reading = readInvariant({
			...NOTHING,
			items,
			agents: [agent(closed), agent(theirs)],
			tasks: [],
		});
		// Read, and outside the population: no task is asked for them.
		expect(
			[...reading.items.values()].map(({ item }) => inPopulation(item)),
		).toEqual([false, false]);
		expect(
			reading.needsAction.filter((one) => one.type !== "agent.untasked"),
		).toEqual([]);
	});

	it("says a linked item on no registered Project is not in a Project, and reads no item the search gave by URL", async () => {
		const elsewhere = url(3, "issues");
		const mine = url(1, "issues");
		const run = world(
			{
				assigned: [
					{ kind: "Issue", id: "I1", number: 1 },
					{ kind: "Issue", id: "I3", number: 3, boards: [{ ref: "else/1" }] },
				],
				byUrl: {},
			},
			{ linked: [elsewhere, mine] },
		);
		await run.next();
		// No search was read yet: both asked by URL once; neither is asked again.
		await run.next();
		expect(run.asked.slice(1).every((one) => !("u0" in one.variables))).toBe(
			true,
		);
		const items = run.source.items()!;
		expect(items.map((one) => [one.number, one.boards.length])).toEqual([
			[1, 1],
			[3, 0],
		]);
		const reading = readInvariant({
			...NOTHING,
			items,
			agents: [
				agentAs({
					id: anAgentId("a1"),
					status: "working",
					meta: { issue: elsewhere },
				}),
			],
			tasks: [],
		});
		// On no registered Project: read, and not in the population.
		expect(
			[...reading.items.values()].map((one) => [
				one.item.number,
				inPopulation(one.item),
			]),
		).toEqual([
			[1, true],
			[3, false],
		]);
	});

	it(`reads at most ${String(MAX_LINKED_ITEMS)} linked items a request`, async () => {
		const many = Array.from({ length: 30 }, (_, index) =>
			url(100 + index, "issues"),
		);
		const run = world({ assigned: [] }, { linked: many });
		await run.next();
		const variables = run.asked[0]!.variables;
		expect(
			Object.keys(variables).filter((key) => /^u\d+$/u.test(key)),
		).toHaveLength(MAX_LINKED_ITEMS);
	});

	it("reads the search's further pages one after another, and knows the population only after the last", async () => {
		const assigned = Array.from(
			{ length: 5 },
			(_, index): Node => ({
				kind: "Issue",
				id: `I${String(index)}`,
				number: index + 1,
			}),
		);
		const run = world({ assigned, pageSize: 2 });
		expect(run.source.state().reading).toEqual({
			of: "assigned",
			page: 1,
		});
		await run.next();
		expect(run.source.items()).toBeUndefined();
		expect(run.source.state().reading).toEqual({
			of: "assigned",
			page: 2,
		});
		expect(run.delays.at(-1)).toBe(0);
		await run.next();
		await run.next();
		expect(run.source.items()).toHaveLength(5);
		expect(run.source.state().reading).toBeUndefined();
		expect(run.delays.at(-1)).toBe(90_000);
		expect(searches(run.asked).map((one) => one.variables["after"])).toEqual([
			null,
			"2",
			"4",
		]);
		// The further pages carry nothing else.
		expect(run.asked[1]?.query).not.toContain("repositoryOwner");
		// The next pass starts over, after the interval.
		await run.next();
		expect(run.asked[3]?.variables["after"]).toBeNull();
		expect(run.source.items()).toHaveLength(5);
	});

	it("takes nothing for gone that a search counted and did not give, and says how many it did not", async () => {
		const issue = (number: number): Node => ({
			kind: "Issue",
			id: `I${String(number)}`,
			number,
		});
		const numbers = () =>
			run.source.items()?.map((one) => [one.number, one.state]);
		const github: GitHub = { assigned: [1, 2, 3, 4].map(issue) };
		const run = world(github);
		await run.next();
		expect(run.source.state()).not.toHaveProperty("notGiven");
		// GitHub counts four and gives two: the other two stand as last read.
		github.assigned = [1, 2].map(issue);
		github.counted = 4;
		await run.next();
		expect(numbers()).toEqual([
			[1, "open"],
			[2, "open"],
			[3, "open"],
			[4, "open"],
		]);
		expect(run.source.state()).toMatchObject({ assigned: 4, notGiven: 2 });
		// The item itself, read again, is what says that it is closed.
		github.byUrl = { [url(3, "issues")]: { ...issue(3), state: "CLOSED" } };
		await run.source.refresh([itemAt(url(3, "issues"))]);
		expect(numbers()).toContainEqual([3, "closed"]);
		github.counted = 3;
		await run.next();
		expect(numbers()).toEqual([
			[1, "open"],
			[2, "open"],
			[4, "open"],
		]);
		expect(run.source.state()).toMatchObject({ assigned: 3, notGiven: 1 });
		// An answer with all it counts: what is not in it is gone.
		delete github.counted;
		await run.next();
		expect(numbers()).toEqual([
			[1, "open"],
			[2, "open"],
		]);
		expect(run.source.state()).not.toHaveProperty("notGiven");
	});

	it("counts what a first search did not give, known or not", async () => {
		const run = world({
			assigned: [{ kind: "Issue", id: "I1", number: 1 }],
			counted: 1204,
		});
		await run.next();
		expect(run.source.items()?.map((one) => one.number)).toEqual([1]);
		expect(run.source.state()).toMatchObject({ assigned: 1, notGiven: 1203 });
	});

	it("reads the cards the tasks link, and their pull requests' details, with no Project registered: no search, a pass one request at the interval, the population empty and known", async () => {
		const pr = url(9, "pull");
		const run = world(
			{
				assigned: [{ kind: "Issue", id: "I1", number: 1 }],
				byUrl: { [pr]: { kind: "PullRequest", id: "P9", number: 9 } },
				details: { P9: { checks: "FAILURE" } },
			},
			{ projects: [], linked: [pr] },
		);
		// Followed as with a Project: active, its first pass at once.
		expect(run.source.state().state).toBe("active");
		expect(run.pending?.ms).toBe(0);
		expect(run.source.items()).toBeUndefined();
		expect(run.source.state().reading).toEqual({ of: "linked" });
		await run.next();
		// The pass: the linked card by URL, nothing searched, no Project.
		expect(searches(run.asked)).toEqual([]);
		expect(run.asked[0]?.variables).toMatchObject({ u0: pr });
		expect(run.asked[0]?.query).not.toContain("repositoryOwner");
		// Known: the population empty, the linked card read.
		expect(run.source.items()).toMatchObject([
			{ kind: "pull", number: 9, boards: [] },
		]);
		expect(run.source.state()).toMatchObject({ assigned: 0, boards: [] });
		expect(run.source.state().reading).toBeUndefined();
		// Its pull request's details, never read yet, follow at once.
		expect(run.delays.at(-1)).toBe(0);
		await run.next();
		expect(run.asked[1]?.variables["pulls"]).toEqual(["P9"]);
		expect(searches(run.asked)).toEqual([]);
		expect(run.source.items()?.[0]?.pull).toMatchObject({
			checks: { state: "failing" },
		});
		expect(run.source.due()).toEqual({ read: [], unread: [] });
		// Read through the invariant: its task's card is read, not unknown,
		// and the failing checks are an observation for the member.
		const reading = readInvariant({
			...NOTHING,
			items: run.source.items()!,
			agents: [],
			tasks: [
				aTask({
					issue: itemAt(url(1, "issues")),
					pulls: [itemAt(pr)],
					agents: [],
				}),
			],
		});
		expect(
			reading.observations.get(taskId(1))?.seen.map((one) => one.kind),
		).toContain("ci_failing");
		// The next pass at the interval: one request, the card and its
		// details together, still nothing searched.
		expect(run.delays.at(-1)).toBe(90_000);
		await run.next();
		expect(run.asked).toHaveLength(3);
		expect(searches(run.asked)).toEqual([]);
		expect(run.asked[2]?.variables).toMatchObject({ u0: pr, pulls: ["P9"] });
		// No orchestrator: idle, forgotten.
		run.source.follow(false);
		expect(run.source.state().state).toBe("idle");
		expect(run.source.state()).not.toHaveProperty("nextAt");
		expect(run.source.items()).toBeUndefined();
	});

	it("never reuses a search read under other Projects: one taken off and put back reads afresh, unknown till then", async () => {
		const github: GitHub = {
			assigned: [{ kind: "Issue", id: "I1", number: 1 }],
		};
		const run = world(github);
		await run.next();
		expect(run.source.items()?.map((one) => one.number)).toEqual([1]);
		// Taken off: no Project, the population empty.
		run.settings.projects = [];
		await run.next();
		expect(run.source.items()).toEqual([]);
		// Meanwhile #1 is no longer mine; the Project is put back.
		github.assigned = [];
		run.settings.projects = ["acme/7"];
		expect(run.source.items()).toBeUndefined();
		while (run.source.items() === undefined) await run.next();
		expect(run.source.items()).toEqual([]);
	});

	it("reads a search afresh when another Project is registered, the old one not standing for the new set, and a pass under way starts again", async () => {
		const github: GitHub = {
			assigned: [
				{ kind: "Issue", id: "I1", number: 1 },
				{ kind: "Issue", id: "I2", number: 2, boards: [{ ref: "acme/8" }] },
			],
			pageSize: 1,
		};
		const run = world(github);
		while (run.source.items() === undefined) await run.next();
		expect(run.source.items()?.map((one) => one.number)).toEqual([1]);
		// A second Project: what was read under the first alone is not it.
		run.settings.projects = ["acme/7", "acme/8"];
		expect(run.source.items()).toBeUndefined();
		// Its first page read, then the set changes back mid-pass: that
		// pass starts again under the set it is read for.
		do await run.next();
		while (searches(run.asked).at(-1)?.variables["after"] !== null);
		const asked = run.asked.length;
		await run.next();
		run.settings.projects = ["acme/7"];
		await run.next();
		expect(run.asked.length).toBeGreaterThan(asked);
		expect(searches(run.asked).at(-1)?.variables["after"]).toBeNull();
		while (run.source.items() === undefined) await run.next();
		expect(run.source.items()?.map((one) => one.number)).toEqual([1]);
	});

	it("raises nothing with no Project registered and no card linked, GitHub failing every pass: the error is said, nothing is unread", async () => {
		const run = world(
			{ assigned: [], failing: true },
			{ projects: [], linked: [] },
		);
		for (let pass = 0; pass <= UNREAD_PASSES + 1; pass += 1) {
			await run.next().catch(() => undefined);
			run.clock.now += 90_000;
		}
		expect(run.asked.length).toBeGreaterThan(UNREAD_PASSES);
		expect(run.source.state().problem).toContain("502");
		expect(run.source.due()).toEqual({ read: [], unread: [] });
	});

	it("reads the linked cards with no Project registered as with one, and has nothing due for there being none", async () => {
		const urls = Array.from({ length: 30 }, (_, index) =>
			url(100 + index, "issues"),
		);
		const run = world(
			{
				assigned: [],
				byUrl: Object.fromEntries(
					urls.map((one, index) => [
						one,
						{
							kind: "Issue" as const,
							id: `I${String(index)}`,
							number: 100 + index,
						},
					]),
				),
			},
			{ projects: [], linked: urls },
		);
		expect(run.source.due()?.read).toEqual([]);
		await run.next();
		// Read fairly, a pass at a time: none unread for good.
		for (let pass = 0; pass < UNREAD_PASSES + 2; pass += 1) await run.next();
		expect(run.source.due()).toEqual({ read: [], unread: [] });
		expect(run.source.items()).toHaveLength(30);
	});

	it("runs only while there is an orchestrator, and forgets when it stops", async () => {
		const run = world({ assigned: [{ kind: "Issue", id: "I1", number: 1 }] });
		await run.next();
		expect(run.source.items()).toHaveLength(1);
		run.source.follow(false);
		expect(run.source.items()).toBeUndefined();
		expect(run.source.state().state).toBe("idle");
	});

	it("takes no answer asked for before it stopped, though it runs again when that comes", async () => {
		const run = world({ assigned: [{ kind: "Issue", id: "I1", number: 1 }] });
		const pass = run.next();
		while (run.asked.length === 0) await Promise.resolve();
		run.source.follow(false);
		run.source.follow(true);
		await pass;
		expect(run.source.items()).toBeUndefined();
		await run.next();
		expect(run.source.items()).toHaveLength(1);
	});

	it("waits for its next pass on the pace (stretched while nobody looks); its first is at once", async () => {
		const paced: number[] = [];
		const run = world(
			{ assigned: [{ kind: "Issue", id: "I1", number: 1, boards: [] }] },
			{ paced },
		);
		// REST's first round and the first pass.
		expect(run.delays).toEqual([0, 0]);
		expect(paced).toEqual([]);
		await run.next();
		expect(run.delays).toEqual([0, 0]);
		expect(paced).toEqual([90_000]);
	});
});

describe("the GitHub cost", () => {
	it("is one request a pass, whatever the Projects hold", async () => {
		const run = world(
			{ assigned: [{ kind: "Issue", id: "I1", number: 1 }] },
			{ projects: ["acme/7", "corp/2"] },
		);
		// An hour.
		while (run.clock.now < START + 3_600_000) await run.next();
		expect(run.asked.length).toBeLessThanOrEqual(3_600_000 / 90_000 + 1);
	});

	it("does not hammer GitHub after a rate-limit reset: a long run stays at the interval's pace", async () => {
		const github: GitHub = {
			assigned: [
				{ kind: "PullRequest", id: "P9", number: 9 },
				{
					kind: "Issue",
					id: "I1",
					number: 1,
					linked: [{ id: "P2", number: 2 }],
				},
			],
			pageSize: 1,
			remaining: 20,
			resetAt: START + 600_000,
		};
		const run = world(github, { linked: [url(50, "issues")] });
		await run.next();
		// Low: paused until the reset.
		expect(run.delays.at(-1)).toBeGreaterThanOrEqual(600_000);
		expect(run.source.state().nextAt).toBeGreaterThanOrEqual(START + 600_000);
		// After it, plenty left: six hours of polling.
		github.remaining = 5000;
		github.resetAt = START + 7 * 3_600_000;
		const before = run.asked.length;
		while (run.clock.now < START + 6 * 3_600_000) {
			await run.next();
			// Never a next poll before the last one sent.
			const state = run.source.state();
			expect(state.nextAt!).toBeGreaterThanOrEqual(state.lastAt!);
			expect(state.lastOutcome).toBe("ok");
		}
		const passes = (6 * 3_600_000 - 600_000) / 90_000;
		// Two pages a pass (two items a page of one), plus a request of extras now and then.
		expect(run.asked.length - before).toBeLessThanOrEqual(passes * 2 + 4);
		expect(run.delays.filter((ms) => ms === 0).length).toBeLessThanOrEqual(
			passes + 4,
		);
	});

	it("backs off after a failure, doubling, and reads on after it", async () => {
		const github: GitHub = { assigned: [], failing: true };
		const run = world(github);
		await run.next();
		expect(run.source.state()).toMatchObject({
			problem: "GitHub answered 502.",
			lastOutcome: "failed",
		});
		expect(run.delays.at(-1)).toBe(180_000);
		await run.next();
		expect(run.delays.at(-1)).toBe(360_000);
		github.failing = false;
		await run.next();
		expect(run.source.state().problem).toBeUndefined();
		expect(run.source.items()).toEqual([]);
		expect(run.delays.at(-1)).toBe(90_000);
	});

	it("says the last poll as sent, in flight while it is out, and the next only after it", async () => {
		let release: (() => void) | undefined;
		const asked: unknown[] = [];
		const clock = { now: START };
		const source = sourceWith({
			settings: () => ({ projects: ["acme/7"], interval: "90s" }),
			token: () => Promise.resolve({ kind: "token" as const, token: "t" }),
			post: (body) => {
				asked.push(body);
				return new Promise((resolve) => {
					release = () =>
						resolve(
							answerFrom(
								{ assigned: [] },
								body as Parameters<typeof answerFrom>[1],
							),
						);
				});
			},
			now: () => clock.now,
		});
		source.follow(true);
		const tick = source.tick();
		await Promise.resolve();
		await Promise.resolve();
		expect(source.state()).toMatchObject({
			lastAt: START,
			lastOutcome: "in_flight",
		});
		expect(source.state().nextAt).toBeUndefined();
		clock.now += 5_000;
		release?.();
		await tick;
		expect(source.state()).toMatchObject({
			lastAt: START,
			lastOutcome: "ok",
			nextAt: START + 5_000 + 90_000,
		});
	});
});

/** A source whose GitHub answers each request with `respond`'s value. */
function raw(
	respond: (body: {
		query: string;
		variables: Record<string, unknown>;
	}) => unknown,
	projects = ["acme/7"],
) {
	const source = sourceWith({
		settings: () => ({ projects, interval: "90s" }),
		token: () => Promise.resolve({ kind: "token" as const, token: "t" }),
		post: (body) =>
			Promise.resolve(
				respond(
					body as { query: string; variables: Record<string, unknown> },
				) as GraphQlAnswer<never>,
			),
		now: () => START,
	});
	source.follow(true);
	return { source };
}

describe("an Issue and the pull requests related to it, as GitHub says", () => {
	it("relates each side by Fixes #n or a Development link, keeps assignment per card, and drops a link disconnected since", async () => {
		const run = world({
			assigned: [
				{ kind: "Issue", id: "I1", number: 1 },
				{
					kind: "PullRequest",
					id: "P2",
					number: 2,
					assignees: ["other"],
					closes: [1],
				},
				{ kind: "PullRequest", id: "P3", number: 3, assignees: ["other"] },
				{
					kind: "Issue",
					id: "I4",
					number: 4,
					assignees: ["other"],
					connected: [url(5, "pull"), url(7, "pull")],
					disconnected: [url(7, "pull")],
				},
				{ kind: "PullRequest", id: "P5", number: 5 },
			],
		});
		await run.next();
		const by = new Map(run.source.items()!.map((one) => [one.number, one]));
		// Assignment is the card's own: never carried over the relation.
		expect(by.get(2)).toMatchObject({
			assignedToMe: false,
			related: [itemAt(url(1, "issues"))],
		});
		expect(by.get(3)?.related).toEqual([]);
		// Connected, and one disconnected after: only the standing one.
		expect(by.get(4)).toMatchObject({
			assignedToMe: false,
			related: [itemAt(url(5, "pull"))],
		});
	});

	it("asks GitHub for the Development box's disconnects too", () => {
		expect(githubQuery({ search: { after: null } }).query).toContain(
			"itemTypes:[CONNECTED_EVENT, DISCONNECTED_EVENT]",
		);
	});
});

const knownBlocker = (
	number: number,
	summary: Pick<ItemSummary, "title" | "state">,
) => ({
	...parseGitHubItemUrl(url(number, "issues"))!,
	nodeId: `I${String(number)}`,
	...summary,
});

describe("an Issue's blocked-by, read and written", () => {
	it("reads the blockers only when given in full, and writes changes as one request of aliased mutations", () => {
		expect(githubQuery({ search: { after: null } }).query).toContain(
			"blockedBy(first:20){ pageInfo{ hasNextPage } nodes{ id url title state } }",
		);
		const one = node({ kind: "Issue", id: "I1", number: 1 });
		const blockers = {
			pageInfo: { hasNextPage: false },
			nodes: [
				{
					id: "I2",
					url: "https://github.com/acme/app/issues/2",
					title: "x",
					state: "OPEN",
				},
				{
					id: "I3",
					url: "https://github.com/acme/app/issues/3",
					title: "y",
					state: "CLOSED",
				},
			],
		};
		expect(parseItem({ ...one, blockedBy: blockers }, ME)?.blockedBy).toEqual([
			knownBlocker(2, { title: "x", state: "open" }),
			knownBlocker(3, { title: "y", state: "closed" }),
		]);
		expect(
			parseItem(
				{
					...one,
					blockedBy: { ...blockers, pageInfo: { hasNextPage: true } },
				},
				ME,
			)?.blockedBy,
		).toBeUndefined();
		expect(
			parseItem({ ...one, blockedBy: null }, ME)?.blockedBy,
		).toBeUndefined();
	});
});

describe("an API without issue dependencies", () => {
	it("reads Issues without blockedBy from the first refusal on, and says why", async () => {
		const asked: string[] = [];
		const source = sourceWith({
			settings: () => ({ projects: [], interval: "5m" }),
			token: () => Promise.resolve({ kind: "token" as const, token: "t" }),
			post: (body) => {
				asked.push(body.query);
				return Promise.resolve(
					body.query.includes("blockedBy")
						? {
								errors: [
									{
										message: "Field 'blockedBy' doesn't exist on type 'Issue'",
										type: "undefinedField",
									},
								],
							}
						: { data: { l0: null } },
				);
			},
		});
		expect(
			githubQuery({ linked: [itemAt(url(1, "issues"))], noBlockedBy: true })
				.query,
		).not.toContain("blockedBy");
		await source
			.readNow(itemAt("https://github.com/acme/app/issues/1"))
			.catch(() => undefined);
		expect(source.blockedByProblem()).toMatch(
			/GitHub refused an Issue's blockedBy/u,
		);
		await source
			.readNow(itemAt("https://github.com/acme/app/issues/1"))
			.catch(() => undefined);
		expect(asked).toHaveLength(2);
		expect(asked[1]).not.toContain("blockedBy");
	});
});

describe("the GitHub items, never silently unread", () => {
	it("reads why a closed Issue closed in the same answer (stateReason)", () => {
		expect(githubQuery({ search: { after: null } }).query).toMatch(
			/\.\.\. on Issue\{ id [^]*? stateReason/u,
		);
		const one = node({ kind: "Issue", id: "I1", number: 1, state: "CLOSED" });
		expect(
			parseItem({ ...one, stateReason: "NOT_PLANNED" }, ME)?.stateReason,
		).toBe("not_planned");
		expect(parseItem(one, ME)?.stateReason).toBeUndefined();
	});

	it("knows an item's relations not in full when its Development events were cut off at the start", () => {
		expect(githubQuery({ search: { after: null } }).query).toContain(
			"pageInfo{ hasPreviousPage }",
		);
		const pr = node({ kind: "PullRequest", id: "P1", number: 1 }) as Record<
			string,
			unknown
		>;
		expect(parseItem(pr, ME)?.relatedUnknown).toBeUndefined();
		const timeline = pr["timelineItems"] as Record<string, unknown>;
		expect(
			parseItem(
				{
					...pr,
					timelineItems: { ...timeline, pageInfo: { hasPreviousPage: true } },
				},
				ME,
			)?.relatedUnknown,
		).toMatch(/timelineItems cut short/u);
	});

	it("tells an item on no Project from one whose Projects were not all given, in the same answer", () => {
		const pr = node({ kind: "PullRequest", id: "P1", number: 1, boards: [] });
		expect(githubQuery({ search: { after: null } }).query).toContain(
			"projectItems(first:20, includeArchived:false){ pageInfo{ hasNextPage } nodes{",
		);
		// Answered in full, empty: on no Project.
		expect(parseItem(pr, ME)?.boardsUnread).toBeUndefined();
		// Not answered (a scope missing), cut short, or a card on a Project
		// the token cannot read: not known to be on none.
		expect(parseItem({ ...pr, projectItems: null }, ME)?.boardsUnread).toBe(
			"partial",
		);
		expect(
			parseItem(
				{
					...pr,
					projectItems: { pageInfo: { hasNextPage: true }, nodes: [] },
				},
				ME,
			)?.boardsUnread,
		).toBe("partial");
		expect(
			parseItem(
				{
					...pr,
					projectItems: { nodes: [{ status: null, project: null }] },
				},
				ME,
			)?.boardsUnread,
		).toBe("partial");
	});

	const scopes = {
		type: "INSUFFICIENT_SCOPES",
		message:
			"Your token has not been granted the required scopes to execute this query. The 'projectItems' field requires one of the following scopes: ['read:project'], but your token has only been granted the: ['gist', 'read:org', 'repo'] scopes.",
	};

	it("names a Project GitHub answers as nothing, though GitHub says nothing of it", async () => {
		const run = raw((body) => answerFrom({ assigned: [], projects: [] }, body));
		await run.source.tick();
		expect(run.source.state().problem).toBe(
			"Project acme/7: GitHub に見つかりません。番号が違うか、トークンでこの Project を読めません。設定の Project と、トークンのスコープ（repo, read:project）と、リポジトリ・Project へのアクセスを確かめてください",
		);
		expect(run.source.state().problemAt).toBe(START);
	});

	it("says a missing read:project scope while searching, and how to add it", async () => {
		const run = raw((body) => ({
			...answerFrom({ assigned: [] }, body),
			errors: [{ ...scopes, path: ["search", "nodes", 0, "projectItems"] }],
		}));
		await run.source.tick();
		expect(run.source.state().problem).toBe(
			`検索: ${scopes.message} — ${MISSING_SCOPE_FIX}`,
		);
	});

	it("does not take an answer without the search it asked for one that found nothing", async () => {
		let answers = true;
		const run = raw((body) => {
			const answer = answerFrom(
				{ assigned: [{ kind: "Issue", id: "I1", number: 1 }] },
				body,
			);
			return answers
				? answer
				: {
						data: { ...answer.data, search: null },
						errors: [{ message: "Something went wrong.", path: ["search"] }],
					};
		});
		await run.source.tick();
		answers = false;
		await run.source.tick();
		expect(run.source.items()?.map((one) => one.number)).toEqual([1]);
		expect(run.source.state()).toMatchObject({
			lastOutcome: "failed",
			problem: expect.stringContaining("検索: Something went wrong."),
		});
	});

	it("says the scope's fix when GitHub refuses the whole request for it", async () => {
		const run = raw(() => ({ errors: [scopes] }));
		await run.source.tick();
		expect(run.source.state().problem).toBe(
			`GitHub: ${scopes.message} — ${MISSING_SCOPE_FIX}`,
		);
		expect(run.source.items()).toBeUndefined();
	});

	it("names each Project, linked item and the details its complaints are about", () => {
		const reading = parseReading(
			{
				data: {
					viewer: { login: ME },
					p0: {
						projectV2: {
							title: "A",
							url: "https://github.com/users/acme/projects/7",
							field: {
								options: [
									{ id: "o1", name: "Todo" },
									{ id: "o2", name: "ほぼ完了" },
								],
							},
						},
					},
					p1: null,
					l0: null,
				},
				errors: [
					{
						type: "FORBIDDEN",
						message: "Resource protected by organization SAML enforcement.",
						path: ["p1", "projectV2"],
					},
					{
						type: "NOT_FOUND",
						message: "Could not resolve to a resource with the URL",
						path: ["l0"],
					},
					{
						type: "NOT_FOUND",
						message: "Could not resolve to a node with the global id of 'P1'",
						path: ["pulls", 0],
					},
				],
			},
			{
				search: false,
				boards: ["acme/7", "corp/2"],
				linked: [itemAt(url(5, "issues"))],
			},
		);
		expect(reading.problems).toEqual([
			"Project corp/2: Resource protected by organization SAML enforcement.",
			`リンクした項目 ${url(5, "issues")}: Could not resolve to a resource with the URL`,
			"プルリクエストの詳細: Could not resolve to a node with the global id of 'P1'",
		]);
		expect(reading.projects.get("acme/7")).toEqual({
			ref: "acme/7",
			title: "A",
			url: "https://github.com/users/acme/projects/7",
		});
		expect(reading.lanes.get("acme/7")).toEqual([
			{ id: "o1", name: "Todo" },
			{ id: "o2", name: "ほぼ完了" },
		]);
		expect(reading.lanes.has("corp/2")).toBe(false);
	});
});

describe("the GitHub interval", () => {
	const now = START;
	const rate = (remaining: number) => ({
		resource: "graphql",
		cost: 2,
		remaining,
		limit: 5000,
		used: 5000 - remaining,
		readAt: now,
		resetAt: now + 600_000,
	});

	it("starts from the base and only backs off", () => {
		expect(nextDelay(90_000, undefined, now).ms).toBe(90_000);
		expect(nextDelay(90_000, rate(4900), now).ms).toBe(90_000);
		expect(nextDelay(90_000, rate(1000), now).ms).toBe(180_000);
	});

	it("pauses until the reset when little is left", () => {
		expect(nextDelay(90_000, rate(50), now).ms).toBe(605_000);
	});

	it("asks the rest of a pass at once, unless the rate limit says to slow down", () => {
		expect(nextDelay(90_000, undefined, now, 0, true).ms).toBe(0);
		expect(nextDelay(90_000, rate(4900), now, 0, true).ms).toBe(0);
		expect(nextDelay(90_000, rate(1000), now, 0, true).ms).toBe(180_000);
		expect(nextDelay(90_000, rate(50), now, 0, true).ms).toBe(605_000);
		expect(nextDelay(90_000, undefined, now, 1, true).ms).toBe(180_000);
	});

	it("doubles after each failure, up to a ceiling", () => {
		expect(nextDelay(90_000, undefined, now, 1).ms).toBe(180_000);
		expect(nextDelay(90_000, undefined, now, 9).ms).toBe(GITHUB_MAX_BACKOFF_MS);
	});
});

describe("an Issue in a tracker repository and its pull request in a code repository", () => {
	it("are related, by the pull request's closing reference or a Development link", async () => {
		const TRACKER = "https://github.com/acme/kanban/issues/9";
		const run = world({
			assigned: [
				{ kind: "Issue", id: "I9", number: 9, repo: "acme/kanban" },
				{
					kind: "PullRequest",
					id: "P2",
					number: 2,
					assignees: ["other"],
					connected: [TRACKER],
				},
			],
		});
		await run.next();
		const by = new Map(
			run.source.items()!.map((one) => [gitHubItemUrl(one), one]),
		);
		expect(by.get(url(2, "pull"))?.related).toEqual([itemAt(TRACKER)]);
		// One side's word is enough: the card tree reads relations both ways.
		expect(by.get(TRACKER)?.related).toEqual([]);
	});
});

const linkedAsked = (one: { variables: Record<string, unknown> }) =>
	Object.entries(one.variables)
		.filter(([name]) => /^u\d+$/u.test(name))
		.map(([, value]) => String(value));

/** `count` closed Issues no search gives, linked by tasks. */
function uncovered(
	count: number,
	from = 100,
): { github: GitHub; urls: string[] } {
	const urls = Array.from({ length: count }, (_, index) =>
		url(from + index, "issues"),
	);
	const byUrl: Record<string, Node> = {};
	for (const [index, one] of urls.entries())
		byUrl[one] = {
			kind: "Issue",
			id: `L${String(from + index)}`,
			number: from + index,
			state: "CLOSED",
		};
	// Under half the rate limit left: one batch a pass, never more.
	return { github: { assigned: [], byUrl, remaining: 2000 }, urls };
}

describe("reading every capped list fairly (no starvation)", () => {
	it("picks never read first, then the least recently read, ties at random", () => {
		const readAt = new Map([
			["a", 5],
			["b", 1],
			["c", 3],
		]);
		expect(fairPick(["a", "b", "c", "d"], readAt, 3, () => 0)).toEqual([
			"d",
			"b",
			"c",
		]);
		const many = Array.from({ length: 30 }, (_, index) => String(index));
		const one = fairPick(many, new Map(), 10, seeded(1));
		expect(fairPick(many, new Map(), 10, seeded(1))).toEqual(one);
		expect(fairPick(many, new Map(), 10, seeded(2))).not.toEqual(one);
	});

	it("reads every one of 60 uncovered linked items within ceil(60/batch) passes", async () => {
		const { github, urls } = uncovered(60);
		const run = world(github, { linked: urls, random: seeded(7) });
		const read = new Set<string>();
		for (let request = 0; request < 12 && read.size < 60; request += 1) {
			await run.next();
			for (const one of linkedAsked(run.asked.at(-1)!)) read.add(one);
			expect(linkedAsked(run.asked.at(-1)!).length).toBeLessThanOrEqual(
				MAX_LINKED_ITEMS,
			);
		}
		expect(read.size).toBe(60);
		expect(searches(run.asked).length).toBeLessThanOrEqual(
			Math.ceil(60 / MAX_LINKED_ITEMS),
		);
		// Each read item is kept, not just the last batch.
		expect(run.source.items()).toHaveLength(60);
	});

	it("reads more batches a pass while the rate limit is healthy", async () => {
		const { github, urls } = uncovered(60);
		github.remaining = 4900;
		const run = world(github, { linked: urls });
		// The first request knows no rate limit yet: one batch; the rest of
		// the pass then asks the other 40 (and the 20 again, up to the
		// budget) in one request, not two.
		await run.next();
		const first = linkedAsked(run.asked[0]!);
		expect(first).toHaveLength(20);
		await run.next();
		const second = linkedAsked(run.asked[1]!);
		expect(second).toHaveLength(60);
		expect(second.slice(0, 40).some((one) => first.includes(one))).toBe(false);
		expect(searches(run.asked)).toHaveLength(1);
		expect(run.source.items()).toHaveLength(60);
	});

	it("reads the never-read ones before the stale ones", async () => {
		const { github, urls } = uncovered(30);
		const run = world(github, { linked: urls, random: seeded(3) });
		await run.next();
		const first = new Set(linkedAsked(run.asked[0]!));
		expect(first.size).toBe(20);
		await run.next();
		const second = linkedAsked(run.asked[1]!);
		const never = urls.filter((one) => !first.has(one));
		expect(never).toHaveLength(10);
		expect(second.slice(0, 10).sort()).toEqual([...never].sort());
		// Then the stale ones, oldest first: none is read twice before all once.
		expect(new Set(second).size).toBe(second.length);
	});

	it("breaks ties between equally due items at random (seeded)", async () => {
		const pick = async (seed: number) => {
			const { github, urls } = uncovered(40);
			const run = world(github, { linked: urls, random: seeded(seed) });
			await run.next();
			return linkedAsked(run.asked[0]!);
		};
		expect(await pick(11)).toEqual(await pick(11));
		expect(await pick(11)).not.toEqual(await pick(12));
	});

	it("gives the pull requests' details the same fairness", async () => {
		const count = MAX_WATCHED_PULLS + 30;
		const assigned: Node[] = Array.from({ length: count }, (_, index) => ({
			kind: "PullRequest",
			id: `P${String(index)}`,
			number: 1000 + index,
		}));
		const run = world({ assigned, remaining: 2000 }, { random: seeded(5) });
		const read = new Set<string>();
		for (let request = 0; request < 6 && read.size < count; request += 1) {
			await run.next();
			const pulls = (run.asked.at(-1)!.variables["pulls"] ?? []) as string[];
			expect(pulls.length).toBeLessThanOrEqual(MAX_WATCHED_PULLS);
			for (const id of pulls) read.add(id);
		}
		expect(read.size).toBe(count);
		expect(searches(run.asked).length).toBeLessThanOrEqual(
			Math.ceil(count / MAX_WATCHED_PULLS),
		);
	});
});

describe("a linked item that closes", () => {
	it("is shown closed as the read that saw it said, once the search gives it no more", async () => {
		const issue: Node = { kind: "Issue", id: "I1", number: 1 };
		const one = url(1, "issues");
		const github: GitHub = { assigned: [issue] };
		const run = world(github, { linked: [one] });
		const states = () =>
			run.source.items()?.map((item) => [item.number, item.state]);
		await run.next();
		expect(states()).toEqual([[1, "open"]]);
		// REST saw it move, and it is read by URL; then a pass's search, of
		// what is open, leaves it out.
		github.byUrl = { [one]: { ...issue, state: "CLOSED" } };
		github.assigned = [];
		await run.source.refresh([itemAt(one)]);
		expect(states()).toEqual([[1, "closed"]]);
		await run.next();
		expect(states()).toEqual([[1, "closed"]]);
		expect(run.source.due()).toEqual({ read: [], unread: [] });
	});
});

describe("linked items due a read on demand (due)", () => {
	/** A pass at the interval, past whatever timer a read on demand armed. */
	const pass = async (run: ReturnType<typeof world>) => {
		run.clock.now += 90_000;
		await run.source.tick();
	};

	it("has a card the pass did not read read on demand within the pass, once, and nothing due once it is read", async () => {
		const { github, urls } = uncovered(2);
		const late = url(300, "issues");
		const run = world(github, { linked: urls });
		// The first pass on its way reads them itself: nothing due.
		expect(run.source.due()).toEqual({ read: [], unread: urls.map(itemAt) });
		await run.next();
		expect(run.source.due()).toEqual({ read: [], unread: [] });
		// Linked since: due at once, not at the next pass.
		run.linked.urls = [...urls, late];
		github.byUrl![late] = { kind: "Issue", id: "L300", number: 300 };
		expect(run.source.due()).toEqual({
			read: [itemAt(late)],
			unread: [itemAt(late)],
		});
		const asked = run.asked.length;
		const reading = run.source.readNow(itemAt(late));
		// In flight: not due again, and the same read for a second ask.
		expect(run.source.due()?.read).toEqual([]);
		expect(run.source.readNow(itemAt(late))).toBe(reading);
		await reading;
		expect(run.asked.length).toBe(asked + 1);
		expect(run.source.due()).toEqual({ read: [], unread: [] });
		expect(run.source.items()?.map((one) => one.number)).toContain(300);
	});

	it("says the name GitHub answered a link with, and keeps the item under that one alone", async () => {
		const old = "https://github.com/acme/old/issues/300";
		const run = world(
			{
				assigned: [],
				byUrl: { [old]: { kind: "Issue", id: "I300", number: 300 } },
			},
			{ linked: [old] },
		);
		expect(run.source.renamed().size).toBe(0);
		await run.next();
		expect([...run.source.renamed()]).toEqual([
			[old, itemAt("https://github.com/acme/app/issues/300")],
		]);
		expect(run.source.items()?.map((one) => one.number)).toEqual([300]);
		// Read, whichever name it is asked by: not due again.
		expect(run.source.due()?.unread).toEqual([]);
		run.linked.urls = [url(300, "issues")];
		expect(run.source.due()?.unread).toEqual([]);
	});

	it("tries a card GitHub answers as nothing once a pass, with GitHub's words, and again the next pass", async () => {
		const { github, urls } = uncovered(1);
		const missing = url(404, "issues");
		const run = world(github, { linked: [...urls, missing] });
		await run.next();
		// The pass asked it and GitHub answered nothing: unread, due now.
		expect(linkedAsked(run.asked[0]!)).toContain(missing);
		expect(run.source.due()).toEqual({
			read: [itemAt(missing)],
			unread: [itemAt(missing)],
		});
		await expect(run.source.readNow(itemAt(missing))).rejects.toThrow(
			/がありません。消えたか/u,
		);
		// Tried this pass: still unread, not tried again until the next.
		expect(run.source.due()).toEqual({
			read: [],
			unread: [itemAt(missing)],
		});
		await pass(run);
		expect(run.source.due()?.read).toEqual([itemAt(missing)]);
	});

	it("reads what the cap leaves, MAX_LINKED_ITEMS a pass at most, and a card not read again for UNREAD_PASSES passes is due", async () => {
		const { github, urls } = uncovered(200);
		const run = world(github, { linked: urls, random: seeded(1) });
		await run.next();
		// The request of extras that follows the pass at once comes first.
		expect(run.source.due()?.read).toEqual([]);
		await run.next();
		const due = run.source.due()!;
		expect(due.unread).toHaveLength(200 - 2 * MAX_LINKED_ITEMS);
		expect(due.read).toHaveLength(MAX_LINKED_ITEMS);
		await Promise.all(due.read.map((one) => run.source.readNow(one)));
		// The pass's share read on demand: nothing more this pass.
		expect(run.source.due()?.read).toEqual([]);
		expect(run.source.due()?.unread).toHaveLength(200 - 3 * MAX_LINKED_ITEMS);
		// Never read on demand again: what was read goes stale.
		for (let at = 0; at <= UNREAD_PASSES; at += 1) await pass(run);
		const stale = run.source
			.due()!
			.unread.filter(
				(one) =>
					due.read.some((read) => sameItem(read, one)) ||
					linkedAsked(run.asked[0]!).includes(gitHubItemUrl(one)),
			);
		expect(stale.length).toBeGreaterThan(0);
		expect(run.source.due()!.read.length).toBeLessThanOrEqual(MAX_LINKED_ITEMS);
	});

	it("holds the reads while the rate limit is low, saying its reset, and reads after it", async () => {
		const { github, urls } = uncovered(1);
		const late = url(300, "issues");
		github.remaining = 50;
		github.resetAt = START + 600_000;
		const run = world(github, { linked: urls });
		await run.next();
		run.linked.urls = [...urls, late];
		const held = run.source.due()!;
		expect(held.read).toEqual([]);
		expect(held.unread).toEqual([itemAt(late)]);
		expect(held.held).toContain("rate limit");
		expect(held.held).toContain("残り 50/5,000");
		expect(held.held).toContain(clockTime(START + 600_000, START));
		// Past the reset: read.
		run.clock.now = START + 600_001;
		expect(run.source.due()).toEqual({
			read: [itemAt(late)],
			unread: [itemAt(late)],
		});
	});

	it("before the first complete pass, has every linked card read on demand once GitHub erred on that pass", async () => {
		const { github, urls } = uncovered(3);
		github.failing = true;
		const run = world(github, { linked: urls });
		expect(run.source.due()?.read).toEqual([]);
		await run.next();
		expect(run.source.items()).toBeUndefined();
		expect(run.source.due()!.read.map(gitHubItemUrl).sort()).toEqual(
			[...urls].sort(),
		);
	});

	it("reads a task's merged pull request's details through: a miss is due at once, read with them, and kept across passes", async () => {
		const pr = url(40, "pull");
		const github: GitHub = {
			assigned: [],
			byUrl: {
				[pr]: { kind: "PullRequest", id: "P40", number: 40, state: "MERGED" },
			},
			details: { P40: { state: "MERGED", decision: "APPROVED" } },
		};
		const run = world(github, { linked: [pr] });
		await run.next();
		// The pass read the card, never its details (it watches open ones):
		// a miss like an unread card, never "not read yet" for good.
		expect(run.source.items()?.[0]).toMatchObject({ state: "merged" });
		expect(run.source.items()?.[0]?.pull).toBeUndefined();
		expect(run.source.due()).toEqual({
			read: [itemAt(pr)],
			unread: [itemAt(pr)],
		});
		const read = await run.source.readNow(itemAt(pr));
		expect(read).toMatchObject({
			state: "merged",
			pull: { review: "approved" },
		});
		expect(run.source.due()).toEqual({ read: [], unread: [] });
		// Kept across passes while a task links it, whatever its state.
		await pass(run);
		await pass(run);
		expect(run.source.items()?.[0]).toMatchObject({
			state: "merged",
			pull: { review: "approved" },
		});
		expect(run.source.due()).toEqual({ read: [], unread: [] });
	});

	it("counts details whose review threads go on past the page as a miss, read through to the last page", async () => {
		const pr = url(42, "pull");
		const github: GitHub = {
			assigned: [],
			byUrl: {
				[pr]: { kind: "PullRequest", id: "P42", number: 42, state: "OPEN" },
			},
			details: { P42: { unresolved: 1, moreThreads: true } },
		};
		const run = world(github, { linked: [pr] });
		await run.next();
		await pass(run);
		// The pass read one page of threads: not whole, so never laid out as
		// the pull request's facts — a miss, due at once.
		expect(run.source.items()?.[0]?.pull).toBeUndefined();
		expect(run.source.due()?.unread).toEqual([itemAt(pr)]);
		const read = await run.source.readNow(itemAt(pr));
		expect(read?.pull).toMatchObject({
			conversations: { unresolved: 2, uncounted: 0 },
			commentMarkers: ["[later]"],
			authoredByMe: false,
		});
		expect(run.source.due()).toEqual({ read: [], unread: [] });
	});

	it("never lays a task's pull request's older details over its newer state: they are read again", async () => {
		const pr = url(41, "pull");
		const github: GitHub = {
			assigned: [],
			byUrl: {
				[pr]: { kind: "PullRequest", id: "P41", number: 41, state: "CLOSED" },
			},
			details: { P41: { state: "CLOSED" } },
		};
		const run = world(github, { linked: [pr] });
		await run.next();
		await run.source.readNow(itemAt(pr));
		expect(run.source.items()?.[0]).toMatchObject({
			state: "closed",
			pull: { awaiting: 0 },
		});
		// Reopened: the pass reads the card, its details (closed, unwatched) not.
		github.byUrl![pr] = { ...github.byUrl![pr]!, state: "OPEN" };
		github.details = { P41: { state: "OPEN", decision: "APPROVED" } };
		await pass(run);
		expect(run.source.items()?.[0]).toMatchObject({ state: "open" });
		expect(run.source.items()?.[0]?.pull).toBeUndefined();
		expect(run.source.due()?.read).toEqual([itemAt(pr)]);
		await run.source.readNow(itemAt(pr));
		expect(run.source.items()?.[0]).toMatchObject({
			state: "open",
			pull: { review: "approved" },
		});
		expect(run.source.due()).toEqual({ read: [], unread: [] });
	});

	it("has nothing due while stopped", async () => {
		const { github, urls } = uncovered(3);
		github.failing = true;
		const run = world(github, { linked: urls });
		await run.next();
		run.source.follow(false);
		expect(run.source.due()).toBeUndefined();
	});
});

describe("reading one card on demand (readNow)", () => {
	it("refreshes workflow observations when reading a PR directly", async () => {
		const card = url(1, "pull");
		const requests: string[] = [];
		const source = sourceWith({
			settings: () => ({
				projects: ["acme/7"],
				interval: "90s",
				workflows: { "acme/7": [{ name: "work", work: "active", when: [] }] },
			}),
			token: async () => ({ kind: "token" as const, token: "fake" }),
			post: async ({ query }) => {
				requests.push(query);
				const viewer = { login: ME };
				if (query.includes("pulls:")) {
					return {
						data: {
							viewer,
							pulls: [
								{
									id: "PR1",
									url: card,
									state: "OPEN",
									isDraft: true,
									baseRefName: "integration",
									headRefName: "work/example",
									author: { login: ME },
									commits: { nodes: [] },
									reviewThreads: {
										totalCount: 2,
										pageInfo: { hasNextPage: false },
										nodes: [
											{
												isResolved: false,
												comments: {
													nodes: [
														{ body: "[consider] Could this be simpler?" },
													],
												},
											},
											{
												isResolved: true,
												comments: { nodes: [{ body: "[fix] Done." }] },
											},
										],
									},
								},
							],
						},
					};
				}
				return {
					data: {
						viewer,
						l0: node({
							kind: "PullRequest",
							id: "PR1",
							number: 1,
						}),
					},
				};
			},
		});
		const read = await source.readNow(itemAt(card));
		expect(requests).toHaveLength(2);
		expect(read).toMatchObject({
			state: "draft",
			pull: {
				base: "integration",
				authoredByMe: true,
				commentMarkers: ["[consider]"],
			},
		});
	});

	it("reads a pull request's review threads past the first page through to the last, and a deleted author is not the viewer", async () => {
		const card = url(1, "pull");
		const asked: unknown[] = [];
		const thread = (body: string, by: string) => ({
			isResolved: false,
			comments: { nodes: [{ body }] },
			latest: { nodes: [{ author: { login: by } }] },
		});
		const source = sourceWith({
			settings: () => ({ projects: ["acme/7"], interval: "90s" }),
			token: async () => ({ kind: "token" as const, token: "fake" }),
			post: async ({ query, variables }) => {
				const viewer = { login: ME };
				if (query.includes("after:$after")) {
					asked.push((variables as { after: unknown }).after);
					return {
						data: {
							viewer,
							pulls: [
								{
									id: "PR1",
									reviewThreads: {
										pageInfo: { hasNextPage: false, endCursor: null },
										nodes: [thread("[must] Fix the name.", "reviewer")],
									},
								},
							],
						},
					};
				}
				if (query.includes("pulls:"))
					return {
						data: {
							viewer,
							pulls: [
								{
									id: "PR1",
									url: card,
									state: "MERGED",
									isDraft: false,
									baseRefName: "main",
									headRefName: "work/example",
									author: null,
									commits: { nodes: [] },
									reviewThreads: {
										totalCount: 2,
										pageInfo: { hasNextPage: true, endCursor: "page-2" },
										nodes: [thread("[consider] Simpler?", ME)],
									},
								},
							],
						},
					};
				return {
					data: {
						viewer,
						l0: node({
							kind: "PullRequest",
							id: "PR1",
							number: 1,
							state: "MERGED",
						}),
					},
				};
			},
		});
		const read = await source.readNow(itemAt(card));
		expect(asked).toEqual(["page-2"]);
		expect(read).toMatchObject({
			state: "merged",
			pull: {
				conversations: { unresolved: 2, uncounted: 0 },
				awaiting: 1,
				authoredByMe: false,
				commentMarkers: ["[consider]", "[must]"],
			},
		});
	});

	it("reads the one card, keeps it like a linked read, and shares one request among concurrent calls", async () => {
		const card = url(500, "issues");
		const github: GitHub = {
			assigned: [],
			byUrl: {
				[card]: {
					kind: "Issue",
					id: "C500",
					number: 500,
					boards: [{ ref: "acme/7", lane: "Blocked" }],
				},
			},
		};
		const run = world(github);
		await run.next();
		expect(run.source.items()).toEqual([]);
		const before = run.asked.length;
		const [one, two] = await Promise.all([
			run.source.readNow(itemAt(card)),
			run.source.readNow(itemAt(`${card}#issuecomment-1`)),
		]);
		expect(run.asked.length - before).toBe(1);
		expect(linkedAsked(run.asked.at(-1)!)).toEqual([card]);
		expect("q" in run.asked.at(-1)!.variables).toBe(false);
		expect(one?.number).toBe(500);
		expect(two).toBe(one);
		// Kept: `items` gives it, though no task links it yet.
		expect(run.source.items()?.map((item) => item.number)).toEqual([500]);
		// Once settled, a new call reads again.
		await run.source.readNow(itemAt(card));
		expect(run.asked.length - before).toBe(2);
	});

	it("fails with GitHub's words: not found, and the rate limit with its reset", async () => {
		const github: GitHub = { assigned: [] };
		const run = world(github);
		await run.next();
		await expect(run.source.readNow(itemAt(url(9, "issues")))).rejects.toThrow(
			/がありません。消えたか/u,
		);
		// GitHub answered for the card itself: definitive (`CardGoneError`).
		await expect(
			run.source.readNow(itemAt(url(9, "issues"))),
		).rejects.toBeInstanceOf(CardGoneError);
		github.remaining = 50;
		await run.source.readNow(itemAt(url(9, "issues"))).catch(() => undefined);
		const asked = run.asked.length;
		const limited = run.source.readNow(itemAt(url(9, "issues")));
		await expect(limited).rejects.toThrow(
			/rate limit: 残り 50\/5,000 points、.*リセット/u,
		);
		// The rate limit may pass: not a card gone.
		await expect(limited).rejects.not.toBeInstanceOf(CardGoneError);
		// Exhausted: not even asked.
		expect(run.asked.length).toBe(asked);
	});

	it("gives up after what one request of GitHub's may take, and says how long that was", async () => {
		const waits: number[] = [];
		const source = sourceWith({
			settings: () => ({ projects: [], interval: "5m" }),
			post: () => new Promise(() => undefined),
			after: (ms, run) => {
				waits.push(ms);
				queueMicrotask(run);
				return () => undefined;
			},
		});
		await expect(source.readNow(itemAt(url(1, "issues")))).rejects.toThrow(
			`GitHub が ${limitLength(GITHUB_TIMEOUT_MS)}以内に答えませんでした。`,
		);
		expect(waits).toEqual([GITHUB_TIMEOUT_MS]);
	});
});

describe("readNow: a card GitHub answers is gone", () => {
	const answering = (errors: readonly Record<string, unknown>[]) =>
		sourceWith({
			settings: () => ({ projects: [], interval: "5m" }),
			token: () => Promise.resolve({ kind: "token" as const, token: "t" }),
			post: () =>
				Promise.resolve({
					data: { viewer: { login: ME }, l0: null },
					...(errors.length === 0 ? {} : { errors }),
				}),
		});
	const card = "https://github.com/acme/app/pull/9";

	it("is definitive when GitHub answers nothing for it, or only not found or forbidden", async () => {
		for (const errors of [
			[],
			[{ type: "NOT_FOUND", message: "Could not resolve", path: ["l0"] }],
			[{ type: "FORBIDDEN", message: "Resource not accessible", path: ["l0"] }],
		]) {
			await expect(
				answering(errors).readNow(itemAt(card)),
			).rejects.toBeInstanceOf(CardGoneError);
		}
	});

	it("is not when GitHub answered a node DevHub could not read", async () => {
		const read = sourceWith({
			settings: () => ({ projects: [], interval: "5m" }),
			token: () => Promise.resolve({ kind: "token" as const, token: "t" }),
			post: () =>
				Promise.resolve({
					data: { viewer: { login: ME }, l0: { __typename: "Mystery" } },
				}),
		}).readNow(itemAt(card));
		await expect(read).rejects.toThrow(/がないか、このトークンでは読めません/u);
		await expect(read).rejects.not.toBeInstanceOf(CardGoneError);
	});

	it("is not when the token changed: what another account cannot see is not gone", async () => {
		let who = ME;
		const run = raw((body) => {
			const answer = answerFrom({ assigned: [] }, body) as {
				data: Record<string, unknown>;
			};
			return {
				...answer,
				data: { ...answer.data, viewer: { login: who }, l0: null },
			};
		});
		await run.source.tick();
		who = "someone-else";
		const read = run.source.readNow(itemAt(card));
		await expect(read).rejects.toThrow(/トークンが変わり/u);
		await expect(read).rejects.not.toBeInstanceOf(CardGoneError);
	});

	it("is not, with any other error beside it: that one may pass", async () => {
		const read = answering([
			{ type: "NOT_FOUND", message: "Could not resolve", path: ["l0"] },
			{ type: "SERVICE_UNAVAILABLE", message: "try again" },
		]).readNow(itemAt(card));
		await expect(read).rejects.toThrow();
		await expect(read).rejects.not.toBeInstanceOf(CardGoneError);
	});
});

describe("readNow, whatever the polling does", () => {
	const card = url(600, "issues");
	const github = (): GitHub => ({
		assigned: [],
		byUrl: {
			[card]: {
				kind: "Issue",
				id: "C600",
				number: 600,
				boards: [{ ref: "acme/7", lane: "Blocked" }],
			},
		},
	});

	it("reads before the first complete pass: its facts are known though the population is not", async () => {
		const run = world(github());
		expect(run.source.items()).toBeUndefined();
		expect(run.source.readAt(linkId(card))).toBeUndefined();
		const facts = await run.source.readNow(itemAt(card));
		expect(facts?.number).toBe(600);
		expect(run.source.readAt(linkId(card))).toBeTypeOf("number");
		expect(facts?.boards).toMatchObject([{ ref: "acme/7", lane: "Blocked" }]);
		expect(run.source.items()).toBeUndefined();
		expect(run.source.onDemandItems().map((one) => one.number)).toEqual([600]);
	});

	it("reads while not polling at all", async () => {
		const idle = world(github());
		idle.source.stop();
		expect((await idle.source.readNow(itemAt(card)))?.number).toBe(600);
	});

	it("still fails on a real failure: no token", async () => {
		const source = sourceWith({
			settings: () => ({ projects: ["acme/7"], interval: "90s" }),
			token: () => Promise.resolve({ kind: "unauthenticated" as const }),
			post: () => Promise.reject(new Error("not asked")),
		});
		await expect(source.readNow(itemAt(card))).rejects.toThrow(
			/gh auth login/u,
		);
	});
});

describe("Project workflow placement", () => {
	const card = url(123, "issues");
	const snapshot = (typename = "Organization") => ({
		viewer: { id: "alice-id", login: "alice" },
		owner: { __typename: typename, projectV2: { id: "board-id" } },
		issue: {
			id: "issue-id",
			state: "OPEN",
			assignees: {
				totalCount: 0,
				nodes: [] as { id: string; login: string }[],
			},
			projectItems: {
				pageInfo: { hasNextPage: false },
				nodes: [
					{
						id: "card-id",
						fullDatabaseId: "9001",
						project: { id: "board-id" },
						status: { name: "Unmatched", optionId: "red" },
					},
				],
			},
		},
	});
	const fields = [
		{ id: 11, name: "Title", data_type: "title" },
		{
			id: 42,
			name: "Status",
			data_type: "single_select",
			options: [
				{ id: "red", name: { raw: "Unmatched", html: "Unmatched" } },
				{ id: "blue", name: { raw: "Queue", html: "Queue" } },
			],
		},
	];
	const entry = {
		entry: { lane: "Queue", assign_to_me: true },
		expected: { lane: "Unmatched", assignees: [] },
		onProject: true,
	} as const;
	/** A REST that answers the fields, and each write as GitHub would. */
	function rest(
		options: { readonly ignore?: string; readonly patched?: string } = {},
	) {
		const written: { method: string; path: string; body?: unknown }[] = [];
		let assignees: string[] = [];
		return {
			written,
			get: (path: string) =>
				Promise.resolve({
					body: path.includes("/fields") ? fields : {},
					changed: true,
					known: false,
					stamp: "s",
					pages: 1,
				}),
			write: (method: string, path: string, _token: string, body?: unknown) => {
				written.push({ method, path, ...(body === undefined ? {} : { body }) });
				if (path.endsWith("/assignees")) {
					const names = (body as { assignees: string[] }).assignees.filter(
						(one) => one !== options.ignore,
					);
					assignees =
						method === "POST"
							? [...assignees, ...names]
							: assignees.filter((one) => !names.includes(one));
					return Promise.resolve({
						assignees: assignees.map((login) => ({ login })),
					});
				}
				if (method === "POST") return Promise.resolve({ id: 777 });
				return Promise.resolve({ node_id: options.patched ?? "card-id" });
			},
		};
	}

	it("writes a state's entry, its lane and the viewer assigned, with REST writes", async () => {
		const queries: string[] = [];
		const github = rest();
		const source = sourceWith({
			settings: () => ({ projects: ["acme/7"], interval: "90s" }),
			token: async () => ({ kind: "token" as const, token: "fake" }),
			post: async ({ query }) => {
				queries.push(query);
				return { data: snapshot() };
			},
			rest: github,
		});
		await source.changeWorkflowPlacement(itemAt(card), "acme/7", entry);
		// One GraphQL read to verify; every write is REST's.
		expect(queries).toHaveLength(1);
		expect(queries[0]).toMatch(/^query/u);
		expect(github.written).toEqual([
			{
				method: "PATCH",
				path: "/orgs/acme/projectsV2/7/items/9001",
				body: { fields: [{ id: 42, value: "blue" }] },
			},
			{
				method: "POST",
				path: "/repos/acme/app/issues/123/assignees",
				body: { assignees: ["alice"] },
			},
		]);
	});

	it("never takes over another person's assignment", async () => {
		const github = rest();
		const theirs = snapshot();
		theirs.issue.assignees = {
			totalCount: 1,
			nodes: [{ id: "bob-id", login: "bob" }],
		};
		const source = sourceWith({
			settings: () => ({ projects: ["acme/7"], interval: "90s" }),
			token: async () => ({ kind: "token" as const, token: "fake" }),
			post: async () => ({ data: theirs }),
			rest: github,
		});
		await expect(
			source.changeWorkflowPlacement(itemAt(card), "acme/7", {
				...entry,
				expected: { lane: "Unmatched", assignees: ["bob"] },
			}),
		).rejects.toThrow(/ほかの人に割り当てられています/u);
		expect(github.written).toEqual([]);
	});

	it("adds the Issue to a user's Project by its repository and number, then sets the lane", async () => {
		const github = rest();
		const outside = snapshot("User");
		outside.issue.projectItems.nodes = [];
		outside.issue.assignees = { totalCount: 0, nodes: [] };
		const source = sourceWith({
			settings: () => ({ projects: ["acme/7"], interval: "90s" }),
			token: async () => ({ kind: "token" as const, token: "fake" }),
			post: async () => ({ data: outside }),
			rest: github,
		});
		await source.changeWorkflowPlacement(itemAt(card), "acme/7", {
			entry: { lane: "Queue" },
			expected: { lane: null, assignees: [] },
			onProject: false,
		});
		expect(github.written).toEqual([
			{
				method: "POST",
				path: "/users/acme/projectsV2/7/items",
				body: { type: "Issue", owner: "acme", repo: "app", number: 123 },
			},
			{
				method: "PATCH",
				path: "/users/acme/projectsV2/7/items/777",
				body: { fields: [{ id: 42, value: "blue" }] },
			},
		]);
	});

	it("refuses when REST's item is not the one GraphQL named", async () => {
		const source = sourceWith({
			settings: () => ({ projects: ["acme/7"], interval: "90s" }),
			token: async () => ({ kind: "token" as const, token: "fake" }),
			post: async () => ({ data: snapshot() }),
			rest: rest({ patched: "another-card" }),
		});
		await expect(
			source.changeWorkflowPlacement(itemAt(card), "acme/7", entry),
		).rejects.toThrow(/この Issue のもの \(card-id\) ではない/u);
	});

	it("refuses when GitHub silently leaves out an assignee", async () => {
		const source = sourceWith({
			settings: () => ({ projects: ["acme/7"], interval: "90s" }),
			token: async () => ({ kind: "token" as const, token: "fake" }),
			post: async () => ({ data: snapshot() }),
			rest: rest({ ignore: "alice" }),
		});
		await expect(
			source.changeWorkflowPlacement(itemAt(card), "acme/7", entry),
		).rejects.toThrow(/alice を割り当てませんでした/u);
	});

	it("refuses placement writes if another actor already changed the Issue", async () => {
		const github = rest();
		const source = sourceWith({
			settings: () => ({ projects: ["acme/7"], interval: "90s" }),
			token: async () => ({ kind: "token" as const, token: "fake" }),
			post: async ({ query }) => {
				expect(query).toMatch(/^query/u);
				return { data: snapshot() };
			},
			rest: github,
		});
		await expect(
			source.changeWorkflowPlacement(itemAt(card), "acme/7", {
				...entry,
				expected: { lane: "Some other lane", assignees: [] },
			}),
		).rejects.toThrow(/担当者か列が変わっていました/u);
		expect(github.written).toEqual([]);
	});
});

describe("what GitHub says of an item, kept once for all who read it", () => {
	const PULL: Node = { kind: "PullRequest", id: "PR9", number: 9 };
	const of = (one: ReturnType<typeof world>) =>
		one.source.items()?.find(({ number }) => number === 9);

	it("another's news of an item stands on it at once: said, and nothing asked", async () => {
		const one = world({ assigned: [PULL] });
		await one.next();
		await one.next();
		const asked = one.asked.length;
		expect(of(one)?.state).toBe("open");
		one.clock.now += 1_000;
		one.keeper
			.asker(() => undefined)
			.learn([
				{
					item: parseGitHubItemUrl(url(9, "pull"))!,
					at: one.clock.now,
					summary: { nodeId: "PR9", title: "#9", state: "merged" },
				},
			]);
		expect(one.learned.times).toBe(1);
		expect(of(one)).toMatchObject({
			state: "merged",
			stateAhead: true,
		});
		expect(one.asked).toHaveLength(asked);
		// What is asked follows its own reading: the next pass is as it was.
		await one.next();
		expect(one.asked.at(-1)?.variables["pulls"]).toEqual(["PR9"]);
	});

	it("news of an item it does not give is not its own", async () => {
		const one = world({ assigned: [PULL] });
		await one.next();
		one.keeper
			.asker(() => undefined)
			.learn([
				{
					item: parseGitHubItemUrl(url(77, "pull"))!,
					at: one.clock.now,
					summary: { nodeId: "PR77", title: "#77", state: "merged" },
				},
			]);
		expect(one.learned.times).toBe(0);
	});

	it("an answer asked before its own reading changes nothing", async () => {
		const one = world({ assigned: [PULL] });
		await one.next();
		one.keeper
			.asker(() => undefined)
			.learn([
				{
					item: parseGitHubItemUrl(url(9, "pull"))!,
					at: one.clock.now - 1,
					summary: { nodeId: "PR9", title: "#9", state: "closed" },
				},
			]);
		expect(of(one)?.state).toBe("open");
		expect(of(one)?.stateAhead).toBeUndefined();
	});

	it("an item another found off its Project stays in the population till the next pass says so", async () => {
		const one = world({ assigned: [PULL] });
		await one.next();
		one.clock.now += 1_000;
		const other = one.keeper.asker(() => undefined);
		const on = (boards: { ref: string; lane: string }[]) => {
			one.clock.now += 1;
			other.learn([
				{
					item: parseGitHubItemUrl(url(9, "pull"))!,
					at: one.clock.now,
					boards: { boards },
				},
			]);
			return of(one)?.boards;
		};
		expect(on([{ ref: "acme/7", lane: "Done" }])).toEqual([
			{ ref: "acme/7", lane: "Done" },
		]);
		expect(on([])).toMatchObject([{ ref: "acme/7", lane: "Todo" }]);
	});

	it("tells the others what a pass, once complete, and a read on demand said", async () => {
		const github: GitHub = {
			assigned: [PULL, { kind: "Issue", id: "I5", number: 5 }],
			pageSize: 1,
			byUrl: { [url(9, "pull")]: { ...PULL, state: "MERGED" } },
		};
		const one = world(github);
		const heard: string[][] = [];
		const other = one.keeper.asker((keys) => heard.push([...keys]));
		await one.next();
		// The first of its two pages: a search is taken in whole.
		expect(heard).toEqual([]);
		await one.next();
		expect(heard).toHaveLength(1);
		expect(heard[0]).toHaveLength(2);
		expect(
			other.now(parseGitHubItemUrl(url(9, "pull"))!).summary?.said.state,
		).toBe("open");
		one.clock.now += 1_000;
		await one.source.readNow(itemAt(url(9, "pull")));
		expect(
			other.now(parseGitHubItemUrl(url(9, "pull"))!).summary?.said.state,
		).toBe("merged");
	});
});

describe("a pull request's details, as every reader keeps them", () => {
	const details = (over: Record<string, unknown> = {}) =>
		parseReading(
			{
				data: {
					viewer: { login: ME },
					pulls: [
						{
							id: "PR9",
							url: url(9, "pull"),
							state: "OPEN",
							reviewDecision: "APPROVED",
							reviewThreads: {
								totalCount: 3,
								pageInfo: { hasNextPage: true, endCursor: "c" },
								nodes: [{ isResolved: false }, { isResolved: true }],
							},
							commits: {
								nodes: [
									{
										commit: {
											oid: "abc",
											statusCheckRollup: {
												state: "FAILURE",
												contexts: {
													totalCount: 2,
													checkRunCountsByState: [
														{ state: "FAILURE", count: 1 },
														{ state: "SUCCESS", count: 1 },
													],
													statusContextCountsByState: [],
												},
											},
										},
									},
								],
							},
							...over,
						},
					],
				},
			},
			{ search: false, boards: [], linked: [] },
		).pulls.get("PR9");

	it("say the review, the counts and the commit, and the threads as they are paged through", () => {
		expect(details()).toMatchObject({
			state: "open",
			pull: {
				review: "approved",
				conversations: { unresolved: 1, uncounted: 1 },
				awaiting: 1,
				checks: { state: "failing", total: 2, failing: 1, pending: 0 },
				head: "abc",
			},
			threadsAfter: "c",
		});
		expect(
			withThreadsPage(details()!, {
				count: 1,
				unresolved: 1,
				awaiting: 1,
				commentMarkers: [],
			}).pull,
		).toMatchObject({
			conversations: { unresolved: 2, uncounted: 0 },
			awaiting: 2,
		});
	});

	it("are not read where GitHub answered too little: never none", () => {
		expect(details({ commits: null })).toBeUndefined();
		expect(details({ reviewThreads: null })).toBeUndefined();
	});
});
