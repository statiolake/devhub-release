import { loopTurn } from "../../model/waiting.testKit.js";
import { HandClock } from "../../model/clock.testKit.js";
import { type KnownItem, gitHubItemUrl } from "../../model/github.js";
import { itemAt, knownItem } from "../../model/github.testKit.js";
import { sourceWith, freshnessWith } from "./githubSource.testKit.js";
import { describe, expect, it } from "vitest";
import { bothRead } from "../../model/refusal.js";
import { GitHubUnavailable } from "../shell/githubHttp.js";
import type { RestAnswer } from "../shell/githubRest.js";
import {
	FRESH_MS,
	REQUESTS_PER_MINUTE,
	notificationKey,
} from "./githubFreshness.js";
import { MIN_PASS_GAP_MS, PASS_FLOOR_MS } from "./githubItems.js";

const START = Date.parse("2026-11-05T00:00:00Z");

/**
 * GitHub's REST API as the client answers it: each path's body and version;
 * a path not listed is a 404, and `refuse` makes one fail with a status. A
 * list with `after` has those pages behind its body, read as `more` says.
 */
function fakeRest(world: {
	bodies: Record<
		string,
		{ v: number; body: unknown; after?: readonly unknown[][] }
	>;
	refuse?: Record<string, number>;
}) {
	const seen = new Map<string, number>();
	const asked: string[] = [];
	const written: { method: string; path: string; body?: unknown }[] = [];
	return {
		asked,
		written,
		write(method: string, path: string, _token: string, body?: unknown) {
			written.push({ method, path, ...(body === undefined ? {} : { body }) });
			return Promise.resolve({});
		},
		get(
			path: string,
			_token: string,
			options: { readonly more?: (page: unknown) => boolean } = {},
		): Promise<RestAnswer> {
			asked.push(path);
			const status = Object.entries(world.refuse ?? {}).find(([prefix]) =>
				path.startsWith(prefix),
			)?.[1];
			if (status !== undefined)
				return Promise.reject(
					new GitHubUnavailable(
						bothRead(`GitHub answered ${String(status)}.`),
						{ status },
					),
				);
			const key = Object.keys(world.bodies).find((one) => path.startsWith(one));
			if (key === undefined)
				return Promise.reject(
					new GitHubUnavailable(bothRead("GitHub answered 404."), {
						status: 404,
					}),
				);
			const one = world.bodies[key]!;
			const before = seen.get(path);
			seen.set(path, one.v);
			const pages = [one.body];
			for (const page of one.after ?? []) {
				if (options.more?.(pages.at(-1)) !== true) break;
				pages.push(page);
			}
			return Promise.resolve({
				body: pages.length === 1 ? one.body : pages.flat(),
				pages: pages.length,
				changed: before !== one.v,
				known: before !== undefined,
				stamp: `"${key}@${String(one.v)}"`,
			});
		},
	};
}

/** A clock whose timers read: `advanced` lets what each one due began settle. */
class SettledClock extends HandClock {
	async advanced(ms: number): Promise<void> {
		let left = ms;
		for (;;) {
			const [next] = this.waits;
			if (next === undefined || next > left) break;
			this.advance(next);
			left -= next;
			await loopTurn(20);
		}
		this.advance(left);
		await loopTurn(20);
	}
}

const ISSUE_URL = "https://github.com/acme/app/issues/5";
const PULL_URL = "https://github.com/acme/app/pull/9";
const ISSUE = knownItem(ISSUE_URL);
const PULL = knownItem(PULL_URL);

function baseWorld() {
	return {
		bodies: {
			"/issues?filter=assigned": {
				v: 1,
				body: [{ html_url: ISSUE_URL }, { html_url: PULL_URL }],
			},
			"/orgs/acme/projectsV2/7/items": {
				v: 1,
				body: [{ id: 1, updated_at: "a" }],
			},
			"/notifications": { v: 1, body: [] as unknown[] },
			"/repos/acme/app/issues/5": { v: 1, body: { number: 5 } },
			"/repos/acme/app/pulls/9": { v: 1, body: { head: { sha: "abc" } } },
			"/repos/acme/app/commits/abc/check-runs": {
				v: 1,
				body: { check_runs: [] },
			},
			"/repos/acme/app/commits/abc/status": { v: 1, body: { statuses: [] } },
		} as Record<
			string,
			{ v: number; body: unknown; after?: readonly unknown[][] }
		>,
		refuse: {} as Record<string, number>,
	};
}

function watch(world = baseWorld()) {
	const time = new SettledClock(START);
	const rest = fakeRest(world);
	const refreshed: string[][] = [];
	let wakes = 0;
	const logged: string[] = [];
	const stood: unknown[][] = [];
	const freshness = freshnessWith({
		stands: (...said) => stood.push(said),
		rest,
		token: () => Promise.resolve({ kind: "token" as const, token: "t" }),
		tracked: () => [ISSUE, PULL],
		boards: () => ["acme/7"],
		refresh: (items) => {
			refreshed.push(items.map(gitHubItemUrl));
			return Promise.resolve();
		},
		wake: () => {
			wakes += 1;
		},
		after: time.after,
		now: time.now,
		log: (line) => logged.push(line),
	});
	return {
		world,
		rest,
		time,
		stood,
		freshness,
		refreshed,
		logged,
		get wakes() {
			return wakes;
		},
	};
}

describe("REST's change detection", () => {
	it("keeps nothing of a round whose watch stopped while GitHub answered, and wakes nobody", async () => {
		const one = watch();
		one.freshness.start();
		await one.time.advanced(0);
		one.world.bodies["/repos/acme/app/issues/5"]!.v = 2;
		one.world.bodies["/issues?filter=assigned"] = { v: 2, body: [] };
		const get = one.rest.get;
		let asked = 0;
		Object.assign(one.rest, {
			get: async (...of: Parameters<typeof get>) => {
				const answer = await get(...of);
				asked += 1;
				one.freshness.stop();
				return answer;
			},
		});
		await one.time.advanced(FRESH_MS);
		// The first answer came after the stop: nothing more is asked.
		expect(asked).toBe(1);
		expect(one.wakes).toBe(0);
		expect(one.refreshed).toEqual([]);
		expect(one.freshness.quiet(0)).toBe(false);
	});

	it("says how each item it watched stands, where the answer tells", async () => {
		const world = baseWorld();
		world.bodies["/repos/acme/app/pulls/9"]!.body = {
			node_id: "PR_9",
			title: "Tidy",
			state: "closed",
			merged_at: "2026-11-05T00:00:00Z",
			head: { sha: "abc" },
		};
		const one = watch(world);
		one.freshness.start();
		await one.time.advanced(0);
		// The Issue's answer has neither a title nor a state.
		expect(one.stood).toEqual([
			[PULL, { nodeId: "PR_9", title: "Tidy", state: "merged" }, START],
		]);
	});

	it("takes its first round as the baseline: nothing is news, and it is quiet", async () => {
		const one = watch();
		one.freshness.start();
		await one.time.advanced(0);
		expect(one.wakes).toBe(0);
		expect(one.refreshed).toEqual([]);
		expect(one.freshness.quiet(START)).toBe(true);
		expect(one.freshness.quiet(START + 1)).toBe(false);
		expect(one.rest.asked).toEqual([
			"/issues?filter=assigned&state=open&sort=created&direction=desc&per_page=100",
			`/orgs/acme/projectsV2/7/items?per_page=100&q=${encodeURIComponent("is:open assignee:@me")}`,
			"/notifications?per_page=50",
			"/repos/acme/app/issues/5",
			"/repos/acme/app/pulls/9",
			"/repos/acme/app/commits/abc/check-runs?per_page=100",
			"/repos/acme/app/commits/abc/status",
		]);
	});

	it("keeps what GraphQL's reading does not say: a pull request in conflict, and the newest mention or review request", async () => {
		const one = watch();
		// Nothing read before the first round: not read, not false.
		expect(one.freshness.signals(PULL)).toEqual({});
		one.world.bodies["/repos/acme/app/pulls/9"]!.body = {
			head: { sha: "abc" },
			mergeable_state: "dirty",
		};
		one.freshness.start();
		await one.time.advanced(0);
		// Read: in conflict; the notifications read (the baseline), none asks.
		expect(one.freshness.signals(PULL)).toEqual({
			conflict: true,
			asked: null,
		});
		expect(one.freshness.signals(ISSUE)).toEqual({ asked: null });
		// An item REST never read: neither, not read is not false.
		expect(one.freshness.signals({ ...ISSUE, number: 77 })).toEqual({
			asked: null,
		});
		// A notification after the baseline that mentions the viewer.
		const notes = one.world.bodies["/notifications"]!;
		notes.v = 2;
		notes.body = [
			{
				updated_at: "2026-11-05T00:01:00Z",
				reason: "mention",
				subject: { url: "https://api.github.com/repos/acme/app/issues/5" },
			},
		];
		one.world.bodies["/repos/acme/app/pulls/9"]!.v = 2;
		one.world.bodies["/repos/acme/app/pulls/9"]!.body = {
			head: { sha: "abc" },
			mergeable_state: "clean",
		};
		await one.time.advanced(FRESH_MS);
		expect(one.freshness.signals(ISSUE)).toEqual({
			asked: { reason: "mention", at: "2026-11-05T00:01:00Z" },
		});
		expect(one.freshness.signals(PULL)).toEqual({
			conflict: false,
			asked: null,
		});
	});

	it("keeps nothing of a round it stopped under, though it was started again before that ended", async () => {
		const one = watch();
		one.freshness.start();
		const round = one.freshness.round();
		one.freshness.stop();
		one.freshness.start();
		await round;
		expect(one.freshness.quiet(START)).toBe(false);
		expect(one.stood).toEqual([]);
		expect(one.logged).toEqual([]);
		await one.time.advanced(0);
		expect(one.freshness.quiet(START)).toBe(true);
	});

	it("reads an item again when its own REST answer moves, without a pass", async () => {
		const one = watch();
		one.freshness.start();
		await one.time.advanced(0);
		one.world.bodies["/repos/acme/app/commits/abc/check-runs"]!.v = 2;
		await one.time.advanced(FRESH_MS);
		expect(one.refreshed).toEqual([[PULL_URL]]);
		expect(one.wakes).toBe(0);
		expect(one.freshness.quiet(START)).toBe(true);
	});

	it("wakes a pass when which items are assigned changes, not when one's content does", async () => {
		const one = watch();
		one.freshness.start();
		await one.time.advanced(0);
		const assigned = one.world.bodies["/issues?filter=assigned"]!;
		assigned.v = 2;
		assigned.body = [{ html_url: ISSUE_URL }, { html_url: PULL_URL }];
		await one.time.advanced(FRESH_MS);
		expect(one.wakes).toBe(0);
		assigned.v = 3;
		assigned.body = [{ html_url: ISSUE_URL }];
		const before = one.time.now();
		await one.time.advanced(FRESH_MS);
		expect(one.wakes).toBe(1);
		// A pass begun before the change is not the latest word.
		expect(one.freshness.quiet(before)).toBe(false);
	});

	it("wakes a pass when a card moves on a registered Project", async () => {
		const one = watch();
		one.freshness.start();
		await one.time.advanced(0);
		one.world.bodies["/orgs/acme/projectsV2/7/items"] = {
			v: 2,
			body: [{ id: 1, updated_at: "b" }],
		};
		await one.time.advanced(FRESH_MS);
		expect(one.wakes).toBe(1);
	});

	it("finds a user's Project after the organisation's 404, and remembers which it is", async () => {
		const world = baseWorld();
		world.bodies["/users/acme/projectsV2/7/items"] =
			world.bodies["/orgs/acme/projectsV2/7/items"]!;
		delete world.bodies["/orgs/acme/projectsV2/7/items"];
		const one = watch(world);
		one.freshness.start();
		await one.time.advanced(0);
		await one.time.advanced(FRESH_MS);
		const boards = one.rest.asked.filter((path) => path.includes("projectsV2"));
		expect(boards.map((path) => path.split("/")[1])).toEqual([
			"orgs",
			"users",
			"users",
		]);
		expect(one.freshness.lastRound()?.problem).toBeUndefined();
	});

	it("is not quiet, and says why, when a watch fails", async () => {
		const world = baseWorld();
		world.refuse["/issues?filter=assigned"] = 502;
		const one = watch(world);
		one.freshness.start();
		await one.time.advanced(0);
		expect(one.freshness.quiet(START)).toBe(false);
		expect(one.freshness.lastRound()?.problem).toMatch(/GitHub answered 502/u);
		expect(one.logged).toHaveLength(1);
	});

	it("is not quiet when a registered Project is not one REST knows", async () => {
		const world = baseWorld();
		delete world.bodies["/orgs/acme/projectsV2/7/items"];
		const one = watch(world);
		one.freshness.start();
		await one.time.advanced(0);
		expect(one.freshness.lastRound()?.problem).toMatch(
			/Project acme\/7: GitHub の REST に見つかりません/u,
		);
		expect(one.freshness.quiet(START)).toBe(false);
	});

	it("takes notifications as a wake-up: a tracked item's is read, another asking something wakes a pass", async () => {
		const one = watch();
		one.freshness.start();
		await one.time.advanced(0);
		one.world.bodies["/notifications"] = {
			v: 2,
			body: [
				{
					updated_at: "2026-11-05T00:00:10Z",
					reason: "comment",
					subject: { url: "https://api.github.com/repos/acme/app/issues/5" },
				},
				{
					updated_at: "2026-11-05T00:00:11Z",
					reason: "assign",
					subject: { url: "https://api.github.com/repos/acme/other/issues/1" },
				},
			],
		};
		await one.time.advanced(FRESH_MS);
		expect(one.refreshed).toEqual([[ISSUE_URL]]);
		expect(one.wakes).toBe(1);
	});

	it("does without notifications when the token may not read them, and stays healthy", async () => {
		const world = baseWorld();
		world.refuse["/notifications"] = 403;
		const one = watch(world);
		one.freshness.start();
		await one.time.advanced(0);
		await one.time.advanced(FRESH_MS);
		expect(one.freshness.notificationsProblem()).toMatch(
			/notifications are not read/u,
		);
		expect(one.freshness.lastRound()?.problem).toBeUndefined();
		expect(
			one.rest.asked.filter((path) => path.startsWith("/notifications")),
		).toHaveLength(1);
	});

	it("reads a closed item only every few rounds", async () => {
		const one = watch();
		const closed: KnownItem = { ...ISSUE, state: "closed" };
		const freshness = freshnessWith({
			stands: () => undefined,
			rest: one.rest,
			token: () => Promise.resolve({ kind: "token" as const, token: "t" }),
			tracked: () => [closed],
			boards: () => [],
			refresh: () => Promise.resolve(),
			wake: () => undefined,
			after: one.time.after,
			now: one.time.now,
		});
		freshness.start();
		await one.time.advanced(0);
		for (let round = 0; round < 6; round += 1)
			await one.time.advanced(FRESH_MS);
		expect(
			one.rest.asked.filter((path) => path === "/repos/acme/app/issues/5"),
		).toHaveLength(2);
	});

	it("spaces its rounds out to stay within its share of the secondary limit", async () => {
		const one = watch();
		one.world.bodies["/issues?filter=assigned"]!.after = [[], []];
		one.world.bodies["/orgs/acme/projectsV2/7/items"]!.after = [[]];
		const many = Array.from({ length: 100 }, (_, index) => ({
			...ISSUE,
			number: index + 1,
			url: `https://github.com/acme/app/issues/${String(index + 1)}`,
		}));
		const delays: number[] = [];
		const freshness = freshnessWith({
			stands: () => undefined,
			rest: one.rest,
			token: () => Promise.resolve({ kind: "token" as const, token: "t" }),
			tracked: () => many,
			boards: () => ["acme/7"],
			refresh: () => Promise.resolve(),
			wake: () => undefined,
			after: (ms, run) => {
				delays.push(ms);
				return one.time.after(ms, run);
			},
			now: one.time.now,
		});
		freshness.start();
		await one.time.advanced(0);
		// The 3 pages of the assigned items there are, the 2 of the Project's
		// cards, notifications, 100 Issues.
		expect(delays.at(-1)).toBe(
			Math.ceil(((3 + 2 + 1 + 100) * 60_000) / REQUESTS_PER_MINUTE),
		);
	});

	it.each(["/issues?filter=assigned", "/orgs/acme/projectsV2/7/items"])(
		"hears what moves on the last page of %s, however many there are",
		async (list) => {
			const one = watch();
			const behind = (last: string) =>
				Array.from({ length: 12 }, (_, page) => [
					{
						id: page + 2,
						html_url: `https://github.com/acme/app/issues/${String(page + 100)}${page === 11 ? last : ""}`,
						updated_at: page === 11 ? last : "a",
					},
				]);
			one.world.bodies[list]!.after = behind("0");
			let wakes = 0;
			const freshness = freshnessWith({
				stands: () => undefined,
				rest: one.rest,
				token: () => Promise.resolve({ kind: "token" as const, token: "t" }),
				tracked: () => [],
				boards: () => ["acme/7"],
				refresh: () => Promise.resolve(),
				wake: () => {
					wakes += 1;
				},
				after: one.time.after,
				now: one.time.now,
			});
			freshness.start();
			await one.time.advanced(0);
			await one.time.advanced(FRESH_MS);
			expect(wakes).toBe(0);
			one.world.bodies[list]!.after = behind("1");
			await one.time.advanced(FRESH_MS);
			expect(wakes).toBe(1);
		},
	);

	it("reads the notifications back to the newest it had seen, and no further", async () => {
		const one = watch();
		const thread = (number: number, at: string) => ({
			updated_at: at,
			reason: "subscribed",
			subject: {
				url: `https://api.github.com/repos/acme/app/issues/${String(number)}`,
			},
		});
		const news = one.world.bodies["/notifications"]!;
		news.body = [thread(1, "2026-11-05T00:00:01Z")];
		news.after = [[thread(5, "2026-11-04T00:00:00Z")]];
		const refreshed: string[] = [];
		const freshness = freshnessWith({
			stands: () => undefined,
			rest: one.rest,
			token: () => Promise.resolve({ kind: "token" as const, token: "t" }),
			tracked: () => [ISSUE],
			boards: () => [],
			refresh: (items) => {
				refreshed.push(...items.map(gitHubItemUrl));
				return Promise.resolve();
			},
			wake: () => undefined,
			after: one.time.after,
			now: one.time.now,
		});
		freshness.start();
		await one.time.advanced(0);
		// A page of news about other items, and behind it one about this Issue.
		news.v = 2;
		news.body = [thread(2, "2026-11-05T00:00:09Z")];
		news.after = [
			[thread(5, "2026-11-05T00:00:08Z"), thread(1, "2026-11-05T00:00:01Z")],
			[thread(5, "2026-11-04T00:00:00Z")],
		];
		await one.time.advanced(FRESH_MS);
		expect(refreshed).toEqual([ISSUE_URL]);
	});

	it("lists no items assigned to me with no Project registered: nothing is searched, so their membership wakes nothing", async () => {
		const one = watch();
		let wakes = 0;
		const freshness = freshnessWith({
			stands: () => undefined,
			rest: one.rest,
			token: () => Promise.resolve({ kind: "token" as const, token: "t" }),
			tracked: () => [ISSUE],
			boards: () => [],
			refresh: () => Promise.resolve(),
			wake: () => {
				wakes += 1;
			},
			after: one.time.after,
			now: one.time.now,
		});
		freshness.start();
		await one.time.advanced(0);
		one.world.bodies["/issues?filter=assigned"] = {
			v: 2,
			body: [{ html_url: ISSUE_URL }],
		};
		await one.time.advanced(FRESH_MS);
		expect(
			one.rest.asked.filter((path) => path.startsWith("/issues?")),
		).toEqual([]);
		expect(one.rest.asked).toContain("/repos/acme/app/issues/5");
		expect(wakes).toBe(0);
		expect(freshness.quiet(START)).toBe(true);
	});

	it("names a notification's subject by repository and number", () => {
		expect(
			notificationKey("https://api.github.com/repos/Acme/App/pulls/12"),
		).toBe("https://github.com/acme/app/issues/12");
		expect(
			notificationKey("https://api.github.com/repos/acme/app/commits/abc"),
		).toBeUndefined();
	});
});

// --- with the source -------------------------------------------------------------

/** A GraphQL item node, as the source reads one. */
function itemNode(number: number, state = "OPEN") {
	return {
		__typename: "Issue",
		id: `I${String(number)}`,
		number,
		title: `#${String(number)}`,
		url: `https://github.com/acme/app/issues/${String(number)}`,
		state,
		isDraft: false,
		repository: { nameWithOwner: "acme/app" },
		assignees: { nodes: [{ login: "me" }] },
		closedByPullRequestsReferences: { nodes: [] },
		timelineItems: { nodes: [] },
		projectItems: {
			nodes: [
				{
					status: { name: "Todo", optionId: "o" },
					project: { number: 7, title: "Board", owner: { login: "acme" } },
				},
			],
		},
	};
}

function sourceWorld(world = baseWorld()) {
	const linked = { urls: [] as string[] };
	const time = new SettledClock(START);
	const rest = fakeRest(world);
	const posted: { query: string; variables: Record<string, unknown> }[] = [];
	const github = { state: "OPEN" };
	const source = sourceWith({
		settings: () => ({ projects: ["acme/7"], interval: "90s" }),
		linked: () => linked.urls.map(itemAt),
		token: () => Promise.resolve({ kind: "token" as const, token: "t" }),
		post: (body) => {
			const one = body as (typeof posted)[number];
			posted.push(one);
			const data: Record<string, unknown> = {
				viewer: { login: "me" },
				rateLimit: {
					cost: 1,
					remaining: 4900,
					limit: 5000,
					resetAt: new Date(START + 3_600_000).toISOString(),
				},
			};
			if ("q" in one.variables)
				data["search"] = {
					pageInfo: { hasNextPage: false, endCursor: null },
					nodes: [itemNode(5, github.state)],
				};
			if ("o0" in one.variables) data["p0"] = { projectV2: { title: "Board" } };
			if ("u0" in one.variables) data["l0"] = itemNode(5, github.state);
			return Promise.resolve({ data });
		},
		rest,
		after: time.after,
		now: time.now,
		random: () => 0,
	});
	return { time, rest, posted, github, source, world, linked };
}

const passes = (posted: { variables: Record<string, unknown> }[]) =>
	posted.filter((one) => "q" in one.variables).length;

describe("the GitHub source with REST's change detection", () => {
	it("skips a pass while REST says nothing moved, and reads one at the floor", async () => {
		const one = sourceWorld();
		one.source.follow(true);
		await one.time.advanced(0);
		expect(passes(one.posted)).toBe(1);
		await one.time.advanced(5 * 60_000);
		expect(passes(one.posted)).toBe(1);
		await one.time.advanced(PASS_FLOOR_MS);
		expect(passes(one.posted)).toBe(2);
		expect(one.source.state().problem).toBeUndefined();
	});

	it("reads an item REST saw move at once, by URL, and gives its new state", async () => {
		const one = sourceWorld();
		one.source.follow(true);
		await one.time.advanced(0);
		expect(one.source.items()?.[0]?.state).toBe("open");
		// The round after the pass takes the item's baseline.
		await one.time.advanced(FRESH_MS);
		one.github.state = "CLOSED";
		one.world.bodies["/repos/acme/app/issues/5"]!.v = 2;
		await one.time.advanced(FRESH_MS);
		const byUrl = one.posted.filter((ask) => "u0" in ask.variables);
		expect(byUrl).toHaveLength(1);
		expect(byUrl[0]?.variables["u0"]).toBe(
			"https://github.com/acme/app/issues/5",
		);
		expect(passes(one.posted)).toBe(1);
		expect(one.source.items()?.[0]?.state).toBe("closed");
	});

	it("reads a pass soon when REST sees the population move", async () => {
		const one = sourceWorld();
		one.source.follow(true);
		await one.time.advanced(0);
		one.world.bodies["/issues?filter=assigned"] = {
			v: 2,
			body: [{ html_url: "https://github.com/acme/app/issues/6" }],
		};
		await one.time.advanced(FRESH_MS + MIN_PASS_GAP_MS);
		expect(passes(one.posted)).toBe(2);
	});

	it("reads passes at the interval, as without it, while a watch fails — and says why", async () => {
		const world = baseWorld();
		world.refuse["/issues?filter=assigned"] = 502;
		const one = sourceWorld(world);
		one.source.follow(true);
		await one.time.advanced(0);
		await one.time.advanced(90_000);
		expect(passes(one.posted)).toBe(2);
		expect(one.source.state().problem).toBeUndefined();
		expect(one.source.state().restPoll?.problem).toMatch(/502/u);
	});

	it("does not skip a pass while a task links an item no pass has read", async () => {
		const one = sourceWorld();
		one.source.follow(true);
		await one.time.advanced(0);
		one.linked.urls = ["https://github.com/acme/app/issues/40"];
		await one.time.advanced(90_000);
		expect(passes(one.posted)).toBe(2);
		expect(
			one.posted.some(
				(ask) =>
					ask.variables["u0"] === "https://github.com/acme/app/issues/40",
			),
		).toBe(true);
	});

	it("reads a pass soon after DevHub's own write", async () => {
		const one = sourceWorld();
		one.source.follow(true);
		await one.time.advanced(0);
		one.world.bodies["/repos/acme/lib/issues/6"] = {
			v: 1,
			body: { id: 606 },
		};
		await expect(
			one.source.writeBlockedBy([
				{
					kind: "add",
					blocked: itemAt("https://github.com/acme/app/issues/5"),
					blocker: itemAt("https://github.com/acme/lib/issues/6"),
				},
				{
					kind: "remove",
					blocked: itemAt("https://github.com/acme/app/issues/5"),
					blocker: itemAt("https://github.com/acme/lib/issues/6"),
				},
				{
					kind: "add",
					blocked: itemAt("https://github.com/acme/app/issues/5"),
					blocker: itemAt("https://github.com/acme/lib/issues/404"),
				},
			]),
		).resolves.toEqual([
			{
				at: 2,
				reason: {
					message: expect.stringMatching(/404/u) as string,
					shown: expect.any(String) as string,
				},
			},
		]);
		// REST, with the blocker's REST id; no GraphQL mutation.
		expect(one.rest.written).toEqual([
			{
				method: "POST",
				path: "/repos/acme/app/issues/5/dependencies/blocked_by",
				body: { issue_id: 606 },
			},
			{
				method: "DELETE",
				path: "/repos/acme/app/issues/5/dependencies/blocked_by/606",
			},
		]);
		expect(one.posted.some((ask) => ask.query.includes("mutation"))).toBe(
			false,
		);
		await one.time.advanced(MIN_PASS_GAP_MS);
		expect(passes(one.posted)).toBe(2);
	});

	it("says REST's last round on the state: when, and why it failed", async () => {
		const world = baseWorld();
		const one = sourceWorld(world);
		one.source.follow(true);
		await one.time.advanced(0);
		expect(one.source.state().restPoll).toMatchObject({ outcome: "ok" });
		world.refuse = { "/issues?filter=assigned": 403 };
		const at = one.time.now() + FRESH_MS;
		await one.time.advanced(FRESH_MS);
		expect(one.source.state().restPoll).toEqual({
			at,
			outcome: "failed",
			problem: "GitHub から取得できませんでした。GitHub answered 403.",
		});
	});

	it("stops watching when it stops", async () => {
		const one = sourceWorld();
		one.source.follow(true);
		await one.time.advanced(0);
		const asked = one.rest.asked.length;
		one.source.follow(false);
		await one.time.advanced(5 * FRESH_MS);
		expect(one.rest.asked.length).toBe(asked);
	});
});
