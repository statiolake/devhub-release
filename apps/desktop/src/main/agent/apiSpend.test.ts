import { describe, expect, it } from "vitest";
import type { IndexedRecord } from "../../model/tokenIndex.js";
import { apiBilledTotals } from "../../model/tokenReport.js";
import {
	ApiSpend,
	CREDIT_RECHECK_MS,
	SPEND_KEPT_MS,
	apiAllowance,
} from "./apiSpend.js";
import { billingChoice } from "./claudeBilling.js";

const NOW = Date.UTC(2026, 10, 21, 12);
const MONTH = Date.UTC(2026, 10, 1);

function tracked(usd: { value: number }, limit = 100) {
	const asked: [number, number][] = [];
	const clock = { now: NOW };
	const spend = new ApiSpend({
		limit: () => limit,
		spend: (from, now) => {
			asked.push([from, now]);
			return usd.value;
		},
		now: () => clock.now,
	});
	return { spend, asked, clock };
}

describe("DevHub's tracked API spend", () => {
	it("sums the calendar month (UTC) and keeps it briefly", () => {
		const usd = { value: 4.1 };
		const { spend, asked, clock } = tracked(usd);
		expect(spend.current()).toEqual({
			from: MONTH,
			spendUsd: 4.1,
			limitUsd: 100,
			remainingUsd: 95.9,
		});
		expect(asked).toEqual([[MONTH, NOW]]);
		usd.value = 5;
		expect(spend.current().spendUsd).toBe(4.1);
		clock.now += SPEND_KEPT_MS;
		expect(spend.current().spendUsd).toBe(5);
	});

	it("sums only the requests of Agents on API (the periods)", () => {
		const record = (session: string, at: number): IndexedRecord => ({
			key: `${session}:${String(at)}`,
			at,
			model: "claude-opus-5",
			counts: {
				input: 1_000_000,
				output: 0,
				cacheRead: 0,
				cacheWrite5m: 0,
				cacheWrite1h: 0,
			},
			file: {
				machine: "local",
				cli: "claude",
				path: `/s/${session}`,
				session,
			} as never,
		});
		const periods = [
			{ session: { machine: "local", id: "s1" }, from: MONTH, to: NOW },
		];
		const totals = apiBilledTotals({
			records: [
				record("s1", NOW - 1000), // s1 on API: counted
				record("s2", NOW - 1000), // s2 on the subscription: not
				record("s1", MONTH - 1000), // last month: not
			],
			billed: (machine, session, at) =>
				periods.some(
					(one) =>
						one.session.machine === machine &&
						one.session.id === session &&
						one.from <= at &&
						at <= one.to,
				),
			from: MONTH,
			to: NOW,
		});
		expect(totals.requests).toBe(1);
		expect(totals.cost).toBeCloseTo(5);
	});
});

describe("the allowance from the tracked spend", () => {
	const facts = {
		windowFull: true,
		keyed: true,
		apiBeforeExtraUsage: true,
		extraUsageRemains: false,
	};

	it("allows the API below the limit and not at it; never at a limit of 0", () => {
		const below = tracked({ value: 99.99 }).spend.current();
		expect(apiAllowance(100, below)).toEqual({ allowed: true });
		expect(
			billingChoice({
				...facts,
				apiAllowed: apiAllowance(100, below).allowed,
			}),
		).toBe("api");
		const at = tracked({ value: 100 }).spend.current();
		expect(apiAllowance(100, at)).toMatchObject({
			allowed: false,
			why: "reached",
		});
		expect(
			billingChoice({ ...facts, apiAllowed: apiAllowance(100, at).allowed }),
		).toBe("subscription");
		expect(apiAllowance(0, below)).toMatchObject({ why: "limit-zero" });
	});
});

describe("no credit left", () => {
	it("blocks the API until the tracked spend rises, the re-check time passes, the month rolls over, or a re-check", () => {
		const usd = { value: 3 };
		const { spend, clock } = tracked(usd);
		spend.creditExhausted();
		expect(spend.current().exhausted).toEqual({ at: NOW });
		expect(apiAllowance(100, spend.current())).toMatchObject({
			allowed: false,
			why: "credit",
		});
		// A request on the API succeeded again: its cost shows in the tracking.
		usd.value = 3.5;
		clock.now += SPEND_KEPT_MS;
		expect(spend.current().exhausted).toBeUndefined();

		spend.creditExhausted();
		expect(spend.exhausted).toBe(true);
		clock.now += CREDIT_RECHECK_MS;
		expect(spend.exhausted).toBe(false);

		spend.creditExhausted();
		expect(spend.exhausted).toBe(true);
		spend.recheck();
		expect(spend.exhausted).toBe(false);
		expect(apiAllowance(100, spend.current())).toEqual({ allowed: true });
	});
});
