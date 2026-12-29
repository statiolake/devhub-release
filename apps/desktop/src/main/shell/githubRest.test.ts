/**
 * The REST client against a fake GitHub: a real HTTP server on a local port
 * that answers as GitHub does — ETags and 304s, `Link` pages, the rate-limit
 * headers, `X-Poll-Interval`, and both kinds of secondary limit refusal.
 */

import { listenOnLoopback } from "../loopback.js";
import {
	createServer,
	type IncomingMessage,
	type Server,
	type ServerResponse,
} from "node:http";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	GitHubUnavailable,
	gitHubBudgets,
	resetGitHubBudgets,
} from "./githubHttp.js";
import {
	GitHubRest,
	nextLink,
	SECONDARY_BACKOFF_MS,
	WRITE_GAP_MS,
} from "./githubRest.js";

interface Route {
	(
		request: IncomingMessage,
		base: string,
	): {
		status: number;
		body?: unknown;
		headers?: Record<string, string>;
	};
}

let server: Server;
let base: string;
let route: Route;
/** Every request the fake GitHub got: its path and conditional headers. */
let seen: {
	path: string;
	ifNoneMatch?: string;
	ifModifiedSince?: string;
	auth?: string;
	method?: string;
	body?: string;
}[];
let inFlight = 0;
let mostInFlight = 0;
let delayMs = 0;

beforeEach(async () => {
	seen = [];
	inFlight = 0;
	mostInFlight = 0;
	delayMs = 0;
	resetGitHubBudgets();
	server = createServer((request, response) => {
		let sent = "";
		request.on("data", (chunk: Buffer) => {
			sent += chunk.toString("utf8");
		});
		request.on("end", () => {
			answerRequest(request, response, sent);
		});
	});
	base = `http://127.0.0.1:${String(await listenOnLoopback(server))}`;
});

function answerRequest(
	request: IncomingMessage,
	response: ServerResponse,
	sent: string,
): void {
	inFlight += 1;
	mostInFlight = Math.max(mostInFlight, inFlight);
	seen.push({
		...(request.method === "GET" ? {} : { method: request.method ?? "" }),
		...(sent === "" ? {} : { body: sent }),
		path: request.url ?? "",
		...(request.headers["if-none-match"] === undefined
			? {}
			: { ifNoneMatch: String(request.headers["if-none-match"]) }),
		...(request.headers["if-modified-since"] === undefined
			? {}
			: { ifModifiedSince: String(request.headers["if-modified-since"]) }),
		...(request.headers.authorization === undefined
			? {}
			: { auth: request.headers.authorization }),
	});
	const answer = route(request, base);
	setTimeout(() => {
		inFlight -= 1;
		response.writeHead(answer.status, {
			"content-type": "application/json",
			...answer.headers,
		});
		response.end(answer.body === undefined ? "" : JSON.stringify(answer.body));
	}, delayMs);
}

afterEach(async () => {
	resetGitHubBudgets();
	await new Promise<void>((resolve) => {
		server.close(() => {
			resolve();
		});
	});
});

/** A resource that answers 304 to its own ETag, and counts like GitHub does. */
function etagged(versions: () => { etag: string; body: unknown }): Route {
	let used = 0;
	return (request) => {
		const now = versions();
		const rate = (count: boolean) => {
			if (count) used += 1;
			return {
				"x-ratelimit-limit": "5000",
				"x-ratelimit-remaining": String(5000 - used),
				"x-ratelimit-used": String(used),
				"x-ratelimit-reset": "4102444800",
				"x-ratelimit-resource": "core",
			};
		};
		if (request.headers["if-none-match"] === now.etag)
			return { status: 304, headers: { etag: now.etag, ...rate(false) } };
		return {
			status: 200,
			body: now.body,
			headers: { etag: now.etag, ...rate(true) },
		};
	};
}

describe("conditional requests", () => {
	it("sends the ETag back, and a 304 answers with the body it had", async () => {
		route = etagged(() => ({ etag: '"v1"', body: { title: "Tidy" } }));
		const rest = new GitHubRest({ base });
		const first = await rest.get("/repos/o/r/issues/1", "token");
		expect(first).toMatchObject({
			body: { title: "Tidy" },
			changed: true,
			known: false,
		});
		const second = await rest.get("/repos/o/r/issues/1", "token");
		expect(second).toMatchObject({
			body: { title: "Tidy" },
			changed: false,
			known: true,
		});
		expect(second.stamp).toBe(first.stamp);
		expect(seen.map((one) => one.ifNoneMatch)).toEqual([undefined, '"v1"']);
		expect(rest.state()).toMatchObject({ sent: 2, notModified: 1 });
	});

	it("stamps an answer GitHub gave no ETag by what it says: kept or read again the same, another another", async () => {
		let title = "one";
		let poll = "60";
		let now = 1_000_000;
		route = () => ({
			status: 200,
			body: { title },
			headers: { "x-poll-interval": poll },
		});
		const rest = new GitHubRest({ base, now: () => now });
		const read = () => rest.get("/x", "t");
		const first = await read();
		const kept = await read();
		expect(seen).toHaveLength(1);
		expect(kept.stamp).toBe(first.stamp);
		now += 61_000;
		poll = "0";
		const again = await read();
		expect(again).toMatchObject({ changed: false, stamp: first.stamp });
		// As long as the last: only its text says it moved.
		title = "two";
		const moved = await read();
		expect(moved.changed).toBe(true);
		expect(moved.stamp).not.toBe(first.stamp);
	});

	it("says it changed when GitHub's ETag moves", async () => {
		let version = 1;
		route = etagged(() => ({
			etag: `"v${String(version)}"`,
			body: { title: `Tidy ${String(version)}` },
		}));
		const rest = new GitHubRest({ base });
		await rest.get("/x", "t");
		version = 2;
		const moved = await rest.get("/x", "t");
		expect(moved).toMatchObject({
			changed: true,
			known: true,
			body: { title: "Tidy 2" },
		});
	});

	it("uses Last-Modified where there is no ETag", async () => {
		route = (request) =>
			request.headers["if-modified-since"] === "Wed, 01 Jan 2026 00:00:00 GMT"
				? { status: 304 }
				: {
						status: 200,
						body: [],
						headers: { "last-modified": "Wed, 01 Jan 2026 00:00:00 GMT" },
					};
		const rest = new GitHubRest({ base });
		await rest.get("/notifications", "t");
		expect((await rest.get("/notifications", "t")).changed).toBe(false);
		expect(seen[1]?.ifModifiedSince).toBe("Wed, 01 Jan 2026 00:00:00 GMT");
	});

	it("feeds the core resource's headers to what the board shows; a 304 uses none", async () => {
		route = etagged(() => ({ etag: '"v1"', body: {} }));
		const rest = new GitHubRest({ base });
		await rest.get("/x", "t");
		await rest.get("/x", "t");
		await rest.get("/x", "t");
		expect(gitHubBudgets().rest.rates).toEqual([
			{
				resource: "core",
				limit: 5000,
				remaining: 4999,
				used: 1,
				resetAt: 4_102_444_800_000,
				readAt: expect.any(Number) as number,
			},
		]);
		expect(gitHubBudgets().graphql.rates).toEqual([]);
	});

	it("leaves a URL alone for its X-Poll-Interval, answering with what it has", async () => {
		route = () => ({
			status: 200,
			body: [],
			headers: { "last-modified": "x", "x-poll-interval": "60" },
		});
		let now = 1_000;
		const rest = new GitHubRest({ base, now: () => now });
		await rest.get("/notifications", "t");
		now += 30_000;
		expect(await rest.get("/notifications", "t")).toMatchObject({
			changed: false,
			known: true,
		});
		expect(seen).toHaveLength(1);
		now += 31_000;
		await rest.get("/notifications", "t");
		expect(seen).toHaveLength(2);
	});

	it("never puts the token anywhere but the authorization header", async () => {
		route = () => ({ status: 500, body: { message: "Server Error" } });
		const rest = new GitHubRest({ base });
		const failure = await rest
			.get("/x", "secret-token")
			.catch((error: unknown) => error);
		expect(failure).toBeInstanceOf(GitHubUnavailable);
		expect(String((failure as Error).message)).not.toContain("secret-token");
		expect(JSON.stringify(failure)).not.toContain("secret-token");
		expect(seen[0]?.auth).toBe("bearer secret-token");
	});
});

describe("pagination", () => {
	const PAGES: Record<string, unknown[]> = {
		"1": [{ n: 1 }, { n: 2 }],
		"2": [{ n: 3 }],
	};

	function paged(etags: Record<string, string>): Route {
		return (request, at) => {
			const page =
				new URL(request.url ?? "", at).searchParams.get("page") ?? "1";
			const etag = etags[page] ?? `"p${page}"`;
			const link: Record<string, string> =
				page === "1"
					? {
							link: `<${at}/items?page=2>; rel="next", <${at}/items?page=2>; rel="last"`,
						}
					: {};
			if (request.headers["if-none-match"] === etag)
				return { status: 304, headers: { etag } };
			return { status: 200, body: PAGES[page], headers: { etag, ...link } };
		};
	}

	it("follows rel=next, each page conditional, and joins the pages", async () => {
		route = paged({});
		const rest = new GitHubRest({ base });
		const first = await rest.get("/items?page=1", "t", { more: () => true });
		expect(first.body).toEqual([{ n: 1 }, { n: 2 }, { n: 3 }]);
		const again = await rest.get("/items?page=1", "t", { more: () => true });
		expect(again).toMatchObject({
			changed: false,
			body: [{ n: 1 }, { n: 2 }, { n: 3 }],
		});
		// The second round's first page is a 304 without `Link`: the next page
		// is followed from what was kept.
		expect(seen.map((one) => [one.path, one.ifNoneMatch])).toEqual([
			["/items?page=1", undefined],
			["/items?page=2", undefined],
			["/items?page=1", '"p1"'],
			["/items?page=2", '"p2"'],
		]);
	});

	it("is changed when any one page is", async () => {
		const etags: Record<string, string> = {};
		route = paged(etags);
		const rest = new GitHubRest({ base });
		await rest.get("/items?page=1", "t", { more: () => true });
		etags["2"] = '"p2-moved"';
		expect(
			(await rest.get("/items?page=1", "t", { more: () => true })).changed,
		).toBe(true);
	});

	it("reads on only past a page it is told to", async () => {
		route = paged({});
		const rest = new GitHubRest({ base });
		const pages: unknown[] = [];
		const answer = await rest.get("/items?page=1", "t", {
			more: (page) => {
				pages.push(page);
				return false;
			},
		});
		expect(answer).toMatchObject({ body: [{ n: 1 }, { n: 2 }], pages: 1 });
		expect(pages).toEqual([[{ n: 1 }, { n: 2 }]]);
		expect(seen).toHaveLength(1);
	});

	it("reads GitHub's Link header", () => {
		expect(
			nextLink(
				'<https://api.github.com/x?page=3>; rel="next", <https://api.github.com/x?page=9>; rel="last"',
			),
		).toBe("https://api.github.com/x?page=3");
		expect(
			nextLink('<https://api.github.com/x?page=1>; rel="prev"'),
		).toBeUndefined();
		expect(nextLink(null)).toBeUndefined();
	});
});

describe("limits", () => {
	it("waits out retry-after, refusing at once meanwhile without sending", async () => {
		let limited = true;
		route = () =>
			limited
				? {
						status: 403,
						body: { message: "You have exceeded a secondary rate limit." },
						headers: { "retry-after": "30" },
					}
				: { status: 200, body: {} };
		let now = 0;
		const rest = new GitHubRest({ base, now: () => now });
		await expect(rest.get("/x", "t")).rejects.toThrow(/secondary rate limit/u);
		limited = false;
		now = 10_000;
		await expect(rest.get("/x", "t")).rejects.toThrow(/retry after 30 s/u);
		expect(seen).toHaveLength(1);
		expect(gitHubBudgets().rest.hold?.until).toBe(30_000);
		// Refused unsent, and said as a rate limit's failure all the same:
		// the board never shows the last good reading as budget meanwhile.
		expect(gitHubBudgets().rest.lastFailure).toMatchObject({
			at: 10_000,
			rateLimited: true,
			reason: {
				message: expect.stringMatching(/not asking again before/u) as string,
				shown: expect.stringContaining("読み込みを止めています") as string,
			},
		});
		now = 30_001;
		await expect(rest.get("/x", "t")).resolves.toMatchObject({ changed: true });
		expect(gitHubBudgets().rest.lastOkAt).toBe(30_001);
	});

	it("says a 404 as GitHub's answer, not as a failure of the API", async () => {
		route = () => ({ status: 404, body: { message: "Not Found" } });
		const rest = new GitHubRest({ base, now: () => 5 });
		await expect(rest.get("/x", "t")).rejects.toThrow(/404/u);
		expect(gitHubBudgets().rest.lastFailure).toBeUndefined();
	});

	it("backs off a secondary limit said without retry-after: a minute, then doubling", async () => {
		route = () => ({
			status: 403,
			body: { message: "You have exceeded a secondary rate limit" },
		});
		let now = 0;
		const rest = new GitHubRest({ base, now: () => now });
		await expect(rest.get("/x", "t")).rejects.toThrow(GitHubUnavailable);
		expect(gitHubBudgets().rest.hold?.until).toBe(SECONDARY_BACKOFF_MS);
		now = SECONDARY_BACKOFF_MS + 1;
		await expect(rest.get("/x", "t")).rejects.toThrow(GitHubUnavailable);
		expect(gitHubBudgets().rest.hold?.until).toBe(
			now + 2 * SECONDARY_BACKOFF_MS,
		);
	});

	it("waits for the reset when the primary limit is used up", async () => {
		route = () => ({
			status: 403,
			body: { message: "API rate limit exceeded" },
			headers: {
				"x-ratelimit-remaining": "0",
				"x-ratelimit-limit": "5000",
				"x-ratelimit-reset": "100",
				"x-ratelimit-resource": "core",
			},
		});
		const rest = new GitHubRest({ base, now: () => 0 });
		await expect(rest.get("/x", "t")).rejects.toThrow(
			/API rate limit exceeded/u,
		);
		expect(gitHubBudgets().rest.hold?.until).toBe(100_000);
		expect(gitHubBudgets().rest.rates[0]).toMatchObject({
			resource: "core",
			remaining: 0,
		});
	});

	it("treats a 429 as a secondary limit", async () => {
		route = () => ({ status: 429, body: { message: "Too Many Requests" } });
		const rest = new GitHubRest({ base, now: () => 0 });
		await expect(rest.get("/x", "t")).rejects.toThrow(GitHubUnavailable);
		expect(gitHubBudgets().rest.hold?.until).toBe(SECONDARY_BACKOFF_MS);
	});

	it("says a 404 with its status, so a reader can tell no such thing from a refusal", async () => {
		route = () => ({ status: 404, body: { message: "Not Found" } });
		const rest = new GitHubRest({ base });
		const failure = await rest
			.get("/repos/o/r/issues/9", "t")
			.catch((error: unknown) => error);
		expect((failure as GitHubUnavailable).status).toBe(404);
		expect(gitHubBudgets().rest.hold?.until).toBeUndefined();
	});

	it("keeps at most maxConcurrent requests in flight", async () => {
		delayMs = 20;
		route = () => ({ status: 200, body: {} });
		const rest = new GitHubRest({ base, maxConcurrent: 2 });
		await Promise.all(
			Array.from({ length: 8 }, (_, index) =>
				rest.get(`/x/${String(index)}`, "t"),
			),
		);
		expect(seen).toHaveLength(8);
		expect(mostInFlight).toBe(2);
	});

	it("sends no more than perMinute in a minute, waiting for the oldest to age out", async () => {
		route = () => ({ status: 200, body: {} });
		let now = 0;
		const slept: number[] = [];
		const rest = new GitHubRest({
			base,
			now: () => now,
			perMinute: 3,
			sleep: (ms) => {
				slept.push(ms);
				now += ms;
				return Promise.resolve();
			},
		});
		for (let index = 0; index < 4; index += 1) {
			await rest.get(`/x/${String(index)}`, "t");
			now += 1_000;
		}
		expect(slept).toEqual([57_000]);
		expect(seen).toHaveLength(4);
	});
});

describe("writes", () => {
	it("sends the method and JSON body, gives GitHub's answer, and keeps nothing for the reads", async () => {
		route = () => ({ status: 201, body: { id: 77 } });
		const rest = new GitHubRest({ base });
		await expect(
			rest.write("POST", "/repos/o/r/issues/1/assignees", "t", {
				assignees: ["me"],
			}),
		).resolves.toEqual({ id: 77 });
		expect(seen[0]).toMatchObject({
			method: "POST",
			path: "/repos/o/r/issues/1/assignees",
			body: '{"assignees":["me"]}',
			auth: "bearer t",
		});
		expect(gitHubBudgets().rest.lastOkAt).toEqual(expect.any(Number));
	});

	it("answers an empty 2xx with nothing", async () => {
		route = () => ({ status: 204 });
		const rest = new GitHubRest({ base });
		await expect(rest.write("DELETE", "/x/1", "t")).resolves.toBeUndefined();
		expect(seen[0]).toMatchObject({ method: "DELETE", path: "/x/1" });
	});

	it("spaces writes a second apart, one after another", async () => {
		route = () => ({ status: 200, body: {} });
		let now = 0;
		const slept: number[] = [];
		const rest = new GitHubRest({
			base,
			now: () => now,
			sleep: (ms) => {
				slept.push(ms);
				now += ms;
				return Promise.resolve();
			},
		});
		await Promise.all([
			rest.write("PATCH", "/a", "t", {}),
			rest.write("PATCH", "/b", "t", {}),
		]);
		expect(seen.map((one) => one.path)).toEqual(["/a", "/b"]);
		expect(slept).toEqual([WRITE_GAP_MS]);
	});

	it("throws a refusal with GitHub's status and words, never retrying", async () => {
		route = () => ({ status: 422, body: { message: "Validation Failed" } });
		const rest = new GitHubRest({ base });
		await expect(rest.write("POST", "/x", "t", {})).rejects.toMatchObject({
			status: 422,
		});
		expect(seen).toHaveLength(1);
	});

	it("is refused unsent while a limit is waited out", async () => {
		route = () => ({ status: 429, body: { message: "Too Many Requests" } });
		const rest = new GitHubRest({ base, now: () => 0 });
		await expect(rest.get("/x", "t")).rejects.toThrow(GitHubUnavailable);
		await expect(rest.write("POST", "/y", "t", {})).rejects.toThrow(
			/not asking again/u,
		);
		expect(seen.map((one) => one.path)).toEqual(["/x"]);
	});
});
