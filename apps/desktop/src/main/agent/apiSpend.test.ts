import { describe, expect, it } from "vitest";
import { ApiSpend, monthSpend, sumAmounts } from "./apiSpend.js";

const ADMIN = "sk-ant-admin01-SECRET";
const NOW = Date.UTC(2026, 10, 21, 12);

function fakeFetch(
	answers: readonly { status: number; body?: unknown }[],
	seen: { url: string; headers: Record<string, string> }[],
): typeof fetch {
	let index = 0;
	return (async (url: string, init?: { headers?: Record<string, string> }) => {
		seen.push({ url: String(url), headers: init?.headers ?? {} });
		const answer = answers[Math.min(index, answers.length - 1)]!;
		index += 1;
		return {
			ok: answer.status >= 200 && answer.status < 300,
			status: answer.status,
			json: async () => answer.body,
		};
	}) as unknown as typeof fetch;
}

describe("this month's API spend", () => {
	it("sums the cost report's amounts (cents) from the start of the month, page by page", async () => {
		const seen: { url: string; headers: Record<string, string> }[] = [];
		const credit = await monthSpend(
			fakeFetch(
				[
					{
						status: 200,
						body: {
							data: [{ amount: "1050.5", list_amount: "9999" }],
							has_more: true,
							next_page: "p2",
						},
					},
					{
						status: 200,
						body: {
							data: [{ amount: "200" }],
							has_more: false,
							data_refreshed_at: "2026-11-21T08:00:00Z",
						},
					},
				],
				seen,
			),
			ADMIN,
			NOW,
		);
		expect(credit).toEqual({
			kind: "spend",
			spendUsd: 12.505,
			through: Date.parse("2026-11-21T08:00:00Z"),
			readAt: NOW,
		});
		expect(seen[0]!.url).toContain("analytics/cost");
		expect(seen[0]!.url).toContain(
			encodeURIComponent("2026-11-01T00:00:00.000Z"),
		);
		expect(seen[1]!.url).toContain("page=p2");
		expect(seen[0]!.headers["x-api-key"]).toBe(ADMIN);
	});

	it("falls back to the legacy cost report", async () => {
		const seen: { url: string; headers: Record<string, string> }[] = [];
		const credit = await monthSpend(
			fakeFetch(
				[
					{ status: 404 },
					{ status: 200, body: { data: [{ results: [{ amount: "300" }] }] } },
				],
				seen,
			),
			ADMIN,
			NOW,
		);
		expect(credit).toMatchObject({ kind: "spend", spendUsd: 3 });
		expect(seen[1]!.url).toContain("cost_report");
	});

	it("subtracts the spend from a budget, and says when there is no figure", async () => {
		const spend = new ApiSpend({
			source: () => ({ kind: "keychain", service: "svc" }),
			limit: () => 50,
			read: async () => ADMIN,
			fetch: fakeFetch(
				[{ status: 200, body: { data: [{ amount: "1000" }] } }],
				[],
			),
			now: () => NOW,
		});
		await spend.refresh();
		expect(spend.current()).toMatchObject({
			kind: "spend",
			spendUsd: 10,
			limitUsd: 50,
			remainingUsd: 40,
		});
		expect(JSON.stringify(spend.current())).not.toContain(ADMIN);

		const none = new ApiSpend({
			source: () => undefined,
			limit: () => 0,
			now: () => NOW,
		});
		expect(none.current()).toMatchObject({ kind: "unavailable" });

		const refused = new ApiSpend({
			source: () => ({ kind: "env", name: "X" }),
			limit: () => 0,
			read: async () => ADMIN,
			fetch: fakeFetch([{ status: 401 }], []),
			now: () => NOW,
			log: () => undefined,
		});
		await refused.refresh();
		const said = refused.current();
		expect(said).toMatchObject({ kind: "unavailable" });
		expect(JSON.stringify(said)).not.toContain(ADMIN);

		const unreadable = new ApiSpend({
			source: () => ({ kind: "keychain", service: "svc" }),
			limit: () => 0,
			read: async () => undefined,
			now: () => NOW,
		});
		await unreadable.refresh();
		expect(unreadable.current()).toMatchObject({
			kind: "unavailable",
			why: expect.stringMatching(/could not be read/u),
		});
	});

	it("reads amounts wherever the report nests them", () => {
		expect(sumAmounts([{ results: [{ amount: "5" }, { amount: 7 }] }])).toBe(
			12,
		);
	});
});
