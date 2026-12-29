import { describe, expect, it } from "vitest";
import type { TokenCounts } from "../../../../model/tokenPrices.js";
import { PromptCacheTracker } from "./promptCache.js";

/** A response's counts; one that wrote says its TTL, as Claude's do. */
function said(over: Partial<TokenCounts>): [TokenCounts, boolean] {
	const counts = {
		input: 10,
		output: 100,
		cacheRead: 0,
		cacheWrite5m: 0,
		cacheWrite1h: 0,
		...over,
	};
	return [counts, counts.cacheWrite5m + counts.cacheWrite1h > 0];
}

describe("PromptCacheTracker", () => {
	it("says nothing before a response", () => {
		expect(new PromptCacheTracker().state()).toBeUndefined();
	});

	it("takes the TTL from the write's split and expires that long after", () => {
		const tracker = new PromptCacheTracker();
		const state = tracker.record(...said({ cacheWrite1h: 20_000 }), 1_000);
		expect(state).toMatchObject({
			ttlSeconds: 3600,
			ttlKnown: true,
			expiresAt: 1_000 + 3_600_000,
			requests: 1,
			misses: 0,
			recacheTokens: 20_110,
		});
		expect(state.hitRatio).toBeCloseTo(0);
	});

	it("assumes 5 minutes until a write says, and keeps a TTL across reads", () => {
		const tracker = new PromptCacheTracker();
		expect(tracker.record(...said({ cacheRead: 5000 }), 0)).toMatchObject({
			ttlSeconds: 300,
			ttlKnown: false,
			expiresAt: 300_000,
		});
		tracker.record(...said({ cacheWrite1h: 100 }), 10);
		expect(tracker.record(...said({ cacheRead: 5300 }), 20)).toMatchObject({
			ttlSeconds: 3600,
			ttlKnown: true,
			expiresAt: 3_600_020,
		});
	});

	it("learns no TTL from a write whose response gave no split", () => {
		const [counts] = said({ cacheWrite5m: 1000 });
		expect(new PromptCacheTracker().record(counts, false, 0)).toMatchObject({
			ttlSeconds: 300,
			ttlKnown: false,
			expiresAt: 300_000,
		});
	});

	it("is cold when the last response reported no cache tokens", () => {
		const tracker = new PromptCacheTracker();
		tracker.record(...said({ cacheWrite5m: 1000 }), 0);
		expect(tracker.record(...said({}), 1).expiresAt).toBeUndefined();
	});

	it("counts a warm prefix written again as a miss, a compaction's rebuild not", () => {
		const tracker = new PromptCacheTracker();
		tracker.record(...said({ cacheWrite5m: 50_000 }), 0);
		// Read what was cached: a hit.
		expect(
			tracker.record(...said({ cacheRead: 50_000, cacheWrite5m: 200 }), 1000)
				.misses,
		).toBe(0);
		// Wrote it all again while warm: a miss.
		expect(tracker.record(...said({ cacheWrite5m: 50_500 }), 2000).misses).toBe(
			1,
		);
		tracker.compacted();
		const after = tracker.record(...said({ cacheWrite5m: 9000 }), 3000);
		expect(after.misses).toBe(1);
		// Cold by then: a rebuild is expected, not a miss.
		expect(
			tracker.record(...said({ cacheWrite5m: 9500 }), 3000 + 400_000).misses,
		).toBe(1);
	});

	it("divides reads by every input token", () => {
		const tracker = new PromptCacheTracker();
		tracker.record(...said({ input: 0, cacheWrite5m: 1000 }), 0);
		const state = tracker.record(...said({ input: 0, cacheRead: 3000 }), 1);
		expect(state.hitRatio).toBeCloseTo(0.75);
	});
});
