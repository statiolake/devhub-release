import { describe, expect, it } from "vitest";
import { GitHubUnavailable } from "../shell/githubHttp.js";
import type { RestAnswer } from "../shell/githubRest.js";
import {
	FRESH_MS,
	GitHubFreshness,
	REQUESTS_PER_MINUTE,
	subjectKey,
	type TrackedItem,
} from "./githubFreshness.js";
import {
	GitHubItemSource,
	MIN_PASS_GAP_MS,
	PASS_FLOOR_MS,
} from "./githubItems.js";

const START = Date.parse("2026-11-05T00:00:00Z");

/**
 * GitHub's REST API as the client answers it: each path's body and version;
 * a path not listed is a 404, and `refuse` makes one fail with a status.
 */
function fakeRest(world: {
	bodies: Record<string, { v: number; body: unknown }>;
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
		get(path: string): Promise<RestAnswer> {
			asked.push(path);
			const status = Object.entries(world.refuse ?? {}).find(([prefix]) =>
				path.startsWith(prefix),
			)?.[1];
			if (status !== undefined)
				return Promise.reject(
					new GitHubUnavailable(`GitHub answered ${String(status)}.`, status),
				);
			const key = Object.keys(world.bodies).find((one) => path.startsWith(one));
			if (key === undefined)
				return Promise.reject(
					new GitHubUnavailable("GitHub answered 404.", 404),
				);
			const one = world.bodies[key]!;
			const before = seen.get(path);
			seen.set(path, one.v);
			return Promise.resolve({
				body: one.body,
				changed: before !== one.v,
				known: before !== undefined,
				stamp: `"${key}@${String(one.v)}"`,
			});
		},
	};
}

/** Timers the test runs: several at once (the source's and the watch's). */
function clock() {
	const state = { now: START };
	let timers: { at: number; run: () => void }[] = [];
	const flush = async () => {
		for (let index = 0; index < 20; index += 1)
			await new Promise((resolve) => {
				setImmediate(resolve);
			});
	};
	return {
		state,
		setTimer(ms: number, run: () => void) {
			const timer = { at: state.now + ms, run };
			timers.push(timer);
			return {
				cancel: () => {
					timers = timers.filter((one) => one !== timer);
				},
			};
		},
		/** Run every timer due by `now + ms`, in order, letting each settle. */
		async advance(ms: number) {
			const until = state.now + ms;
			for (;;) {
				const due = timers
					.filter((one) => one.at <= until)
					.sort((a, b) => a.at - b.at)[0];
				if (due === undefined) break;
				timers = timers.filter((one) => one !== due);
				state.now = Math.max(state.now, due.at);
				due.run();
				await flush();
			}
			state.now = until;
			await flush();
		},
		flush,
	};
}

const ISSUE: TrackedItem = {
	kind: "issue",
	url: "https://github.com/acme/app/issues/5",
	repo: "acme/app",
	number: 5,
	open: true,
};
const PULL: TrackedItem = {
	kind: "pr",
	url: "https://github.com/acme/app/pull/9",
	repo: "acme/app",
	number: 9,
	open: true,
};

function baseWorld() {
	return {
		bodies: {
			"/issues?filter=assigned": {
				v: 1,
				body: [{ html_url: ISSUE.url }, { html_url: PULL.url }],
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
		} as Record<string, { v: number; body: unknown }>,
		refuse: {} as Record<string, number>,
	};
}

function watch(world = baseWorld()) {
	const time = clock();
	const rest = fakeRest(world);
	const refreshed: string[][] = [];
	let wakes = 0;
	const logged: string[] = [];
	const freshness = new GitHubFreshness({
		rest,
		token: () => Promise.resolve({ token: "t" }),
		tracked: () => [ISSUE, PULL],
		boards: () => ["acme/7"],
		refresh: (urls) => {
			refreshed.push([...urls]);
			return Promise.resolve();
		},
		wake: () => {
			wakes += 1;
		},
		setTimer: (ms, run) => time.setTimer(ms, run),
		now: () => time.state.now,
		log: (line) => logged.push(line),
	});
	return {
		world,
		rest,
		time,
		freshness,
		refreshed,
		logged,
		get wakes() {
			return wakes;
		},
	};
}

describe("REST's change detection", () => {
	it("takes its first round as the baseline: nothing is news, and it is quiet", async () => {
		const one = watch();
		one.freshness.start();
		await one.time.advance(0);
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
		expect(one.freshness.signals("acme/app", 9)).toEqual({});
		one.world.bodies["/repos/acme/app/pulls/9"]!.body = {
			head: { sha: "abc" },
			mergeable_state: "dirty",
		};
		one.freshness.start();
		await one.time.advance(0);
		// Read: in conflict; the notifications read (the baseline), none asks.
		expect(one.freshness.signals("acme/app", 9)).toEqual({
			conflict: true,
			asked: null,
		});
		expect(one.freshness.signals("Acme/App", 5)).toEqual({ asked: null });
		// An item REST never read: neither, not read is not false.
		expect(one.freshness.signals("acme/app", 77)).toEqual({ asked: null });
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
		await one.time.advance(FRESH_MS);
		expect(one.freshness.signals("acme/app", 5)).toEqual({
			asked: { reason: "mention", at: "2026-11-05T00:01:00Z" },
		});
		expect(one.freshness.signals("acme/app", 9)).toEqual({
			conflict: false,
			asked: null,
		});
	});

	it("reads an item again when its own REST answer moves, without a pass", async () => {
		const one = watch();
		one.freshness.start();
		await one.time.advance(0);
		one.world.bodies["/repos/acme/app/commits/abc/check-runs"]!.v = 2;
		await one.time.advance(FRESH_MS);
		expect(one.refreshed).toEqual([[PULL.url]]);
		expect(one.wakes).toBe(0);
		expect(one.freshness.quiet(START)).toBe(true);
	});

	it("wakes a pass when which items are assigned changes, not when one's content does", async () => {
		const one = watch();
		one.freshness.start();
		await one.time.advance(0);
		const assigned = one.world.bodies["/issues?filter=assigned"]!;
		assigned.v = 2;
		assigned.body = [{ html_url: ISSUE.url }, { html_url: PULL.url }];
		await one.time.advance(FRESH_MS);
		expect(one.wakes).toBe(0);
		assigned.v = 3;
		assigned.body = [{ html_url: ISSUE.url }];
		const before = one.time.state.now;
		await one.time.advance(FRESH_MS);
		expect(one.wakes).toBe(1);
		// A pass begun before the change is not the latest word.
		expect(one.freshness.quiet(before)).toBe(false);
	});

	it("wakes a pass when a card moves on a registered Project", async () => {
		const one = watch();
		one.freshness.start();
		await one.time.advance(0);
		one.world.bodies["/orgs/acme/projectsV2/7/items"] = {
			v: 2,
			body: [{ id: 1, updated_at: "b" }],
		};
		await one.time.advance(FRESH_MS);
		expect(one.wakes).toBe(1);
	});

	it("finds a user's Project after the organisation's 404, and remembers which it is", async () => {
		const world = baseWorld();
		world.bodies["/users/acme/projectsV2/7/items"] =
			world.bodies["/orgs/acme/projectsV2/7/items"]!;
		delete world.bodies["/orgs/acme/projectsV2/7/items"];
		const one = watch(world);
		one.freshness.start();
		await one.time.advance(0);
		await one.time.advance(FRESH_MS);
		const boards = one.rest.asked.filter((path) => path.includes("projectsV2"));
		expect(boards.map((path) => path.split("/")[1])).toEqual([
			"orgs",
			"users",
			"users",
		]);
		expect(one.freshness.problem()).toBeUndefined();
	});

	it("is not quiet, and says why, when a watch fails", async () => {
		const world = baseWorld();
		world.refuse["/issues?filter=assigned"] = 502;
		const one = watch(world);
		one.freshness.start();
		await one.time.advance(0);
		expect(one.freshness.quiet(START)).toBe(false);
		expect(one.freshness.problem()).toMatch(
			/REST change detection: .*GitHub answered 502/u,
		);
		expect(one.logged).toHaveLength(1);
	});

	it("is not quiet when a registered Project is not one REST knows", async () => {
		const world = baseWorld();
		delete world.bodies["/orgs/acme/projectsV2/7/items"];
		const one = watch(world);
		one.freshness.start();
		await one.time.advance(0);
		expect(one.freshness.problem()).toMatch(
			/Project acme\/7: REST answered no such Project/u,
		);
		expect(one.freshness.quiet(START)).toBe(false);
	});

	it("takes notifications as a wake-up: a tracked item's is read, another asking something wakes a pass", async () => {
		const one = watch();
		one.freshness.start();
		await one.time.advance(0);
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
		await one.time.advance(FRESH_MS);
		expect(one.refreshed).toEqual([[ISSUE.url]]);
		expect(one.wakes).toBe(1);
	});

	it("does without notifications when the token may not read them, and stays healthy", async () => {
		const world = baseWorld();
		world.refuse["/notifications"] = 403;
		const one = watch(world);
		one.freshness.start();
		await one.time.advance(0);
		await one.time.advance(FRESH_MS);
		expect(one.freshness.notificationsProblem()).toMatch(
			/notifications are not read/u,
		);
		expect(one.freshness.problem()).toBeUndefined();
		expect(
			one.rest.asked.filter((path) => path.startsWith("/notifications")),
		).toHaveLength(1);
	});

	it("reads a closed item only every few rounds", async () => {
		const one = watch();
		const closed = { ...ISSUE, open: false };
		const freshness = new GitHubFreshness({
			rest: one.rest,
			token: () => Promise.resolve({ token: "t" }),
			tracked: () => [closed],
			boards: () => [],
			refresh: () => Promise.resolve(),
			wake: () => undefined,
			setTimer: (ms, run) => one.time.setTimer(ms, run),
			now: () => one.time.state.now,
		});
		freshness.start();
		await one.time.advance(0);
		for (let round = 0; round < 6; round += 1) await one.time.advance(FRESH_MS);
		expect(
			one.rest.asked.filter((path) => path === "/repos/acme/app/issues/5"),
		).toHaveLength(2);
	});

	it("spaces its rounds out to stay within its share of the secondary limit", async () => {
		const one = watch();
		const many = Array.from({ length: 100 }, (_, index) => ({
			...ISSUE,
			number: index + 1,
			url: `https://github.com/acme/app/issues/${String(index + 1)}`,
		}));
		const delays: number[] = [];
		const freshness = new GitHubFreshness({
			rest: one.rest,
			token: () => Promise.resolve({ token: "t" }),
			tracked: () => many,
			boards: () => ["acme/7"],
			refresh: () => Promise.resolve(),
			wake: () => undefined,
			setTimer: (ms, run) => {
				delays.push(ms);
				return one.time.setTimer(ms, run);
			},
			now: () => one.time.state.now,
		});
		freshness.start();
		await one.time.advance(0);
		// 3 pages of the assigned items, 5 of the Project's cards,
		// notifications, 100 Issues.
		expect(delays.at(-1)).toBe(
			Math.ceil(((3 + 5 + 1 + 100) * 60_000) / REQUESTS_PER_MINUTE),
		);
	});

	it("lists no items assigned to me with no Project registered: nothing is searched, so their membership wakes nothing", async () => {
		const one = watch();
		let wakes = 0;
		const freshness = new GitHubFreshness({
			rest: one.rest,
			token: () => Promise.resolve({ token: "t" }),
			tracked: () => [ISSUE],
			boards: () => [],
			refresh: () => Promise.resolve(),
			wake: () => {
				wakes += 1;
			},
			setTimer: (ms, run) => one.time.setTimer(ms, run),
			now: () => one.time.state.now,
		});
		freshness.start();
		await one.time.advance(0);
		one.world.bodies["/issues?filter=assigned"] = {
			v: 2,
			body: [{ html_url: ISSUE.url }],
		};
		await one.time.advance(FRESH_MS);
		expect(
			one.rest.asked.filter((path) => path.startsWith("/issues?")),
		).toEqual([]);
		expect(one.rest.asked).toContain("/repos/acme/app/issues/5");
		expect(wakes).toBe(0);
		expect(freshness.quiet(START)).toBe(true);
	});

	it("names a notification's subject by repository and number", () => {
		expect(subjectKey("https://api.github.com/repos/Acme/App/pulls/12")).toBe(
			"acme/app#12",
		);
		expect(
			subjectKey("https://api.github.com/repos/acme/app/commits/abc"),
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
	const time = clock();
	const rest = fakeRest(world);
	const posted: { query: string; variables: Record<string, unknown> }[] = [];
	const github = { state: "OPEN" };
	const source = new GitHubItemSource({
		settings: () => ({ projects: ["acme/7"], interval: "90s" }),
		linked: () => linked.urls,
		token: () => Promise.resolve({ token: "t" }),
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
		setTimer: (ms, run) => time.setTimer(ms, run),
		now: () => time.state.now,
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
		await one.time.advance(0);
		expect(passes(one.posted)).toBe(1);
		await one.time.advance(5 * 60_000);
		expect(passes(one.posted)).toBe(1);
		await one.time.advance(PASS_FLOOR_MS);
		expect(passes(one.posted)).toBe(2);
		expect(one.source.state().problem).toBeUndefined();
	});

	it("reads an item REST saw move at once, by URL, and gives its new state", async () => {
		const one = sourceWorld();
		one.source.follow(true);
		await one.time.advance(0);
		expect(one.source.items()?.[0]?.state).toBe("open");
		// The round after the pass takes the item's baseline.
		await one.time.advance(FRESH_MS);
		one.github.state = "CLOSED";
		one.world.bodies["/repos/acme/app/issues/5"]!.v = 2;
		await one.time.advance(FRESH_MS);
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
		await one.time.advance(0);
		one.world.bodies["/issues?filter=assigned"] = {
			v: 2,
			body: [{ html_url: "https://github.com/acme/app/issues/6" }],
		};
		await one.time.advance(FRESH_MS + MIN_PASS_GAP_MS);
		expect(passes(one.posted)).toBe(2);
	});

	it("reads passes at the interval, as without it, while a watch fails — and says why", async () => {
		const world = baseWorld();
		world.refuse["/issues?filter=assigned"] = 502;
		const one = sourceWorld(world);
		one.source.follow(true);
		await one.time.advance(0);
		await one.time.advance(90_000);
		expect(passes(one.posted)).toBe(2);
		expect(one.source.state().problem).toMatch(/REST change detection/u);
	});

	it("does not skip a pass while a task links an item no pass has read", async () => {
		const one = sourceWorld();
		one.source.follow(true);
		await one.time.advance(0);
		one.linked.urls = ["https://github.com/acme/app/issues/40"];
		await one.time.advance(90_000);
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
		await one.time.advance(0);
		one.world.bodies["/repos/acme/lib/issues/6"] = {
			v: 1,
			body: { id: 606 },
		};
		await expect(
			one.source.writeBlockedBy([
				{
					kind: "add",
					blocked: "https://github.com/acme/app/issues/5",
					blocker: "https://github.com/acme/lib/issues/6",
				},
				{
					kind: "remove",
					blocked: "https://github.com/acme/app/issues/5",
					blocker: "https://github.com/acme/lib/issues/6",
				},
				{
					kind: "add",
					blocked: "https://github.com/acme/app/issues/5",
					blocker: "https://github.com/acme/lib/issues/404",
				},
			]),
		).resolves.toEqual([
			{ at: 2, reason: expect.stringMatching(/404/u) as string },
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
		await one.time.advance(MIN_PASS_GAP_MS);
		expect(passes(one.posted)).toBe(2);
	});

	it("says REST's last round on the state: when, and why it failed", async () => {
		const world = baseWorld();
		const one = sourceWorld(world);
		one.source.follow(true);
		await one.time.advance(0);
		expect(one.source.state().restPoll).toMatchObject({ outcome: "ok" });
		world.refuse = { "/issues?filter=assigned": 403 };
		const at = one.time.state.now + FRESH_MS;
		await one.time.advance(FRESH_MS);
		expect(one.source.state().restPoll).toEqual({
			at,
			outcome: "failed",
			problem:
				"REST change detection: DevHub could not get this from GitHub. GitHub answered 403.",
		});
	});

	it("stops watching while suspended", async () => {
		const one = sourceWorld();
		one.source.follow(true);
		await one.time.advance(0);
		const asked = one.rest.asked.length;
		one.source.follow(true, true);
		await one.time.advance(5 * FRESH_MS);
		expect(one.rest.asked.length).toBe(asked);
	});
});
