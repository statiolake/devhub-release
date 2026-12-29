import { loopTurn } from "../../model/waiting.testKit.js";
import { CREDIT_RECHECK_MS } from "../../model/tokenPrices.js";
import { describe, expect, it, vi } from "vitest";
import type { UsedTokens } from "../../model/tokenRequest.js";
import { apiBilledCost, type SpendUnread } from "../../model/tokenReport.js";
import {
	ApiSpend,
	SPEND_KEPT_MS,
	UNREAD_KEPT_MS,
	apiAllowance,
} from "./apiSpend.js";
import { billingChoice } from "./claudeBilling.js";

const NOW = Date.UTC(2026, 10, 21, 12);
const MONTH = Date.UTC(2026, 10, 1);

function tracked(
	usd: {
		value: number;
		/** What the requests with no price count for. */
		unpriced?: number;
		unpricedModels?: readonly string[];
		unread?: SpendUnread | undefined;
	},
	limit = 100,
) {
	const asked: [number, number][] = [];
	const clock = { now: NOW };
	/** What a reading brings, and how often the sum was said to have moved. */
	const reading = { refresh: async () => undefined as void, moved: 0 };
	const spend = new ApiSpend({
		limit: () => limit,
		spend: (from, now) => {
			asked.push([from, now]);
			return {
				cost: usd.value,
				countedCost: usd.value + (usd.unpriced ?? 0),
				unpricedModels: usd.unpricedModels ?? [],
				...(usd.unread === undefined ? {} : { unread: usd.unread }),
			};
		},
		refresh: () => reading.refresh(),
		moved: () => {
			reading.moved += 1;
		},
		read: async () => {
			usd.unread = undefined;
		},
		now: () => clock.now,
	});
	return { spend, asked, clock, reading };
}

describe("DevHub's tracked API spend", () => {
	it("sums the calendar month (UTC) and keeps it briefly", () => {
		const usd = { value: 4.1 };
		const { spend, asked, clock } = tracked(usd);
		expect(spend.current()).toEqual({
			from: MONTH,
			spendUsd: 4.1,
			countedUsd: 4.1,
			limitUsd: 100,
			remainingUsd: 95.9,
		});
		expect(asked).toEqual([[MONTH, NOW]]);
		usd.value = 5;
		expect(spend.current().spendUsd).toBe(4.1);
		clock.now += SPEND_KEPT_MS;
		expect(spend.current().spendUsd).toBe(5);
	});

	it("is summed again once the transcripts are read on, and says so when it moved", async () => {
		const usd = { value: 4 };
		const { spend, clock, reading } = tracked(usd);
		reading.refresh = async () => {
			usd.value = 5;
		};
		expect(spend.current().spendUsd).toBe(4);
		await vi.waitFor(() => {
			expect(reading.moved).toBe(1);
		});
		expect(spend.current().spendUsd).toBe(5);
		// A reading that brought nothing new redraws nothing.
		clock.now += SPEND_KEPT_MS;
		spend.current();
		await loopTurn();
		expect(reading.moved).toBe(1);
	});

	it("is summed again at a request the API key paid for, with no reading of the transcripts", async () => {
		const usd = { value: 4 };
		const { spend, reading } = tracked(usd);
		let readings = 0;
		reading.refresh = async () => {
			readings += 1;
		};
		// Nobody asked for the spend yet: there is none to sum again.
		spend.used();
		expect(reading.moved).toBe(0);
		spend.current();
		usd.value = 5;
		spend.used();
		expect(reading.moved).toBe(1);
		expect(spend.current().spendUsd).toBe(5);
		expect(readings).toBe(1);
	});

	it("keeps a request with no price out of the cost, and counts it at the dearest", () => {
		const record = (model: string): UsedTokens => ({
			at: NOW - 1000,
			model,
			counts: {
				input: 1_000_000,
				output: 1_000_000,
				cacheRead: 1_000_000,
				cacheWrite5m: 1_000_000,
				cacheWrite1h: 1_000_000,
			},
		});
		const billed = apiBilledCost([
			record("claude-opus-5-6"),
			record("claude-opus-5-99"),
			record("unknown"),
		]);
		const priced = 4 + 20 + 0.2 + 5 + 8;
		expect(billed.cost).toBeCloseTo(priced);
		expect(billed.countedCost).toBeCloseTo(
			priced + 2 * (16 + 80 + 1.5 + 20 + 32),
		);
		expect(billed.unpricedModels).toEqual(["claude-opus-5-99", "unknown"]);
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

	it("counts what has no price at the dearest: allowed below the limit, and said where it refuses", () => {
		const usd = {
			value: 3,
			unpriced: 40,
			unpricedModels: ["claude-opus-5-99", "unknown"],
		};
		const below = tracked(usd).spend.current();
		expect(below).toMatchObject({
			spendUsd: 3,
			countedUsd: 43,
			remainingUsd: 57,
			unpricedModels: ["claude-opus-5-99", "unknown"],
		});
		expect(apiAllowance(100, below)).toEqual({ allowed: true });
		usd.unpriced = 97;
		const at = apiAllowance(100, tracked(usd).spend.current());
		expect(at).toMatchObject({ allowed: false, why: "reached" });
		expect(at.allowed ? "" : at.blocked.shown).toBe(
			"DevHub が数えた今月の API の支出が、月間の上限 $100.00 に達しました（価格のない claude-opus-5-99、unknown は最も高い価格で計算）",
		);
	});
});

describe("a sum that is not whole", () => {
	it("allows nothing, whatever it comes to so far, and says why and that it goes on by itself", async () => {
		const usd: Parameters<typeof tracked>[0] = {
			value: 0,
			unread: { kind: "reading" },
		};
		const { spend, clock } = tracked(usd);
		const reading = apiAllowance(100, spend.current());
		expect(reading).toMatchObject({ allowed: false, why: "unread" });
		expect(reading.allowed ? "" : reading.blocked.shown).toMatch(
			/まだ読み終えていない.*自動で/u,
		);
		usd.unread = { kind: "failed", why: "no such machine" };
		clock.now += UNREAD_KEPT_MS;
		const failed = apiAllowance(100, spend.current());
		expect(failed).toMatchObject({ allowed: false, why: "unreadable" });
		expect(failed.allowed ? "" : failed.blocked.shown).toContain(
			"no such machine",
		);
		// Past the limit already, it is past it whole.
		expect(
			apiAllowance(100, { ...spend.current(), countedUsd: 100 }),
		).toMatchObject({ why: "reached" });
		// Read: asked again at once.
		await spend.read();
		expect(apiAllowance(100, spend.current())).toEqual({ allowed: true });
	});

	it("does not take what was read of it since for a request that went through", () => {
		const usd: Parameters<typeof tracked>[0] = {
			value: 1,
			unread: { kind: "reading" },
		};
		const { spend, clock } = tracked(usd);
		spend.creditExhausted();
		usd.value = 5;
		usd.unread = undefined;
		clock.now += UNREAD_KEPT_MS;
		expect(spend.exhausted).toBe(true);
		usd.value = 6;
		clock.now += SPEND_KEPT_MS;
		expect(spend.exhausted).toBe(false);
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
