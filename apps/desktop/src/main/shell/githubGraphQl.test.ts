/** GitHub's GraphQL client: how a request ends, and what each end says of the limits. */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { postGraphQl } from "./githubGraphQl.js";
import {
	parseRateHeaders,
	gitHubBudgets,
	resetGitHubBudgets,
} from "./githubHttp.js";
import { rateVerdict } from "../../model/githubBudget.js";
import { answers, reply } from "./gitHubAnswers.testKit.js";

beforeEach(() => {
	resetGitHubBudgets();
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

	it("sends nothing more while the limit it was refused by holds, whoever asks", async () => {
		const fetchMock = vi.fn().mockResolvedValue(
			reply(
				403,
				{ message: "You have exceeded a secondary rate limit." },
				{
					"retry-after": "60",
				},
			),
		);
		vi.stubGlobal("fetch", fetchMock);
		const ask = () => postGraphQl({ query: "{}", variables: {} }, "token");
		await expect(ask()).rejects.toThrow();
		await expect(ask()).rejects.toMatchObject({
			until: expect.any(Number) as number,
		});
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});
});

describe("GitHub's rate-limit headers", () => {
	afterEach(() => {
		resetGitHubBudgets();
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
			hold: { until: 61_000, reason: expect.anything() as unknown },
		});
		expect(parseRateHeaders(new Headers({ "retry-after": "30" }), 0)).toEqual({
			hold: { until: 30_000, reason: expect.anything() as unknown },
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
		expect(gitHubBudgets().graphql.rates).toEqual([
			{
				resource: "graphql",
				limit: 5000,
				remaining: 4000,
				used: 1000,
				resetAt: 4_102_444_800_000,
				readAt: expect.any(Number) as number,
			},
		]);
		expect(gitHubBudgets().graphql.lastOkAt).toEqual(expect.any(Number));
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
		const read = gitHubBudgets().graphql;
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
		expect(gitHubBudgets().graphql.lastFailure).toMatchObject({
			reason: {
				message:
					"GitHub answered 403: You have exceeded a secondary rate limit.",
				shown: expect.stringContaining("GitHub の利用上限") as string,
			},
			rateLimited: true,
		});
		// GraphQL's own way: 200, `RATE_LIMITED` in the body.
		answers({
			data: null,
			errors: [{ type: "RATE_LIMITED", message: "API rate limit exceeded" }],
		});
		await postGraphQl({ query: "{}", variables: {} }, "t");
		expect(gitHubBudgets().graphql.lastFailure).toMatchObject({
			reason: { message: "GitHub: API rate limit exceeded" },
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
		expect(gitHubBudgets().graphql.lastFailure).toMatchObject({
			reason: {
				message: "fetch failed",
				shown: expect.stringContaining("接続できません") as string,
			},
			rateLimited: false,
		});
		expect(gitHubBudgets().rest.lastFailure).toBeUndefined();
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
		const api = gitHubBudgets().graphql;
		expect(api.lastFailure?.at).toBe(api.rates[0]?.readAt);
		expect(rateVerdict(api, api.rates[0]!, Date.now()).kind).toBe("live");
	});
});
