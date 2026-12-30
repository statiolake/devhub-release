/**
 * The main conversation's prompt cache, worked out from each API response's
 * `usage`.
 *
 * Claude Code hands the same statistics to a status line (`prompt_cache`,
 * v2.1.251+), but the status line is a terminal feature: it never runs in the
 * `-p` stream-json mode a GUI Agent is driven in, and the stream carries no
 * `prompt_cache` of its own. What the stream does carry is every assistant
 * message's `usage` — fresh input, cache writes (split by TTL in
 * `cache_creation`), cache reads — which is what Claude Code computes its
 * statistics from too. So this follows its documented rules:
 *
 * - the prefix stays warm for its TTL after the last response that read or
 *   wrote cache tokens, and is cold when the last response reported none;
 * - the TTL is the one the last write was made with (`ephemeral_1h` or
 *   `ephemeral_5m`), and 5 minutes — the API's default — until one says;
 * - a miss is a request that re-processed more than `MISS_MIN_FRACTION` and at least
 *   `MISS_MIN_TOKENS` of what it could have read from a still-warm cache, unless a
 *   compaction since explains it;
 * - the hit ratio is cache reads over reads, writes and fresh input.
 */

import type { TokenCounts } from "../../../../model/tokenPrices.js";
import type { PromptCache } from "../../../../model/usage.js";

/** How long each kind of cache write lives. */
const TTL_5M_SECONDS = 5 * 60;
const TTL_1H_SECONDS = 60 * 60;
const MISS_MIN_TOKENS = 2000;
const MISS_MIN_FRACTION = 0.05;

export class PromptCacheTracker {
	private ttlSeconds = TTL_5M_SECONDS;
	private ttlKnown = false;
	private expiresAt: number | undefined;
	private requests = 0;
	private misses = 0;
	private reads = 0;
	private all = 0;
	/** What the next request could read from cache: the last prompt and its answer. */
	private cachedPrefix: number | undefined;
	private explained = false;
	private seen = false;

	/**
	 * One main-conversation response, received (or written) at `at`.
	 * `ttlSaid`: it gave its write's split by TTL; without one, `counts` has
	 * the write at five minutes, which says nothing of the TTL.
	 */
	record(counts: TokenCounts, ttlSaid: boolean, at: number): PromptCache {
		this.seen = true;
		this.requests += 1;
		const { cacheRead, cacheWrite5m, cacheWrite1h } = counts;
		const cached = cacheWrite5m + cacheWrite1h + cacheRead;
		const prompt = counts.input + cached;
		if (
			!this.explained &&
			this.cachedPrefix !== undefined &&
			this.expiresAt !== undefined &&
			at <= this.expiresAt
		) {
			const shortfall = Math.min(this.cachedPrefix, prompt) - cacheRead;
			if (
				shortfall >= MISS_MIN_TOKENS &&
				shortfall > this.cachedPrefix * MISS_MIN_FRACTION
			)
				this.misses += 1;
		}
		this.explained = false;
		if (ttlSaid && cacheWrite5m + cacheWrite1h > 0) {
			this.ttlSeconds = cacheWrite1h > 0 ? TTL_1H_SECONDS : TTL_5M_SECONDS;
			this.ttlKnown = true;
		}
		this.expiresAt = cached > 0 ? at + this.ttlSeconds * 1000 : undefined;
		this.reads += cacheRead;
		this.all += prompt;
		this.cachedPrefix = prompt + counts.output;
		return this.state()!;
	}

	/** The conversation was compacted: the next rebuild is expected, and its size unknown. */
	compacted(): void {
		this.explained = true;
		this.cachedPrefix = undefined;
	}

	state(): PromptCache | undefined {
		if (!this.seen) return undefined;
		return {
			ttlSeconds: this.ttlSeconds,
			ttlKnown: this.ttlKnown,
			expiresAt: this.expiresAt,
			hitRatio: this.all === 0 ? undefined : this.reads / this.all,
			requests: this.requests,
			misses: this.misses,
			recacheTokens: this.cachedPrefix,
		};
	}
}
