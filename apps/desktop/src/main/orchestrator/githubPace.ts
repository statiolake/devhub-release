/**
 * How much of GitHub one pass reads, and how fast the passes follow each
 * other: the fair pick under a cap, the batches a healthy rate limit allows, and
 * the wait to the next request.
 */

import {
	type GitHubRate,
	rateLow,
	rateShare,
	slowdown,
} from "../../model/githubBudget.js";

/** How many linked items outside the search are read by URL in a request. */
export const MAX_LINKED_ITEMS = 20;

/**
 * How many batches of `MAX_LINKED_ITEMS` one pass may read at most, while
 * the rate limit is healthy (`linkedBatches`). A batch costs about one
 * point (GitHub's cost: one request per connection asked per parent —
 * assignees, closing references, timeline, projectItems: 4 an item, 80 a
 * batch, /100), so five batches cost a pass about 4 points more.
 */
export const MAX_LINKED_BATCHES = 5;

/**
 * `n` of `candidates`, fairly: the ones never read first, then the least
 * recently read (oldest `readAt`); ties broken by `random`.
 */
export function fairPick(
	candidates: readonly string[],
	readAt: ReadonlyMap<string, number>,
	n: number,
	random: () => number,
): string[] {
	return candidates
		.map((one) => ({ one, at: readAt.get(one), tie: random() }))
		.sort((a, b) =>
			a.at === b.at
				? a.tie - b.tie
				: a.at === undefined
					? -1
					: b.at === undefined
						? 1
						: a.at - b.at,
		)
		.slice(0, Math.max(0, n))
		.map(({ one }) => one);
}

/**
 * How many `MAX_LINKED_ITEMS` batches a pass reads for `uncovered` items:
 * one, and more (up to `MAX_LINKED_BATCHES`) only while the rate limit is
 * known and at least half left — the same share `nextDelay` reads the
 * rest of a pass at once by.
 */
export function linkedBatches(
	uncovered: number,
	rate: GitHubRate | undefined,
): number {
	const wanted = Math.max(1, Math.ceil(uncovered / MAX_LINKED_ITEMS));
	if (rate === undefined || rate.limit <= 0) return 1;
	if (slowdown(rate) > 1) return 1;
	return Math.min(MAX_LINKED_BATCHES, wanted);
}

// --- the interval ----------------------------------------------------------------

/** The most a failed poll backs off to (REST's own, for a refusal: `githubRest.ts`). */
export const POLL_MAX_BACKOFF_MS = 15 * 60_000;

/**
 * How long until the next tick: the base, slower as the rate limit runs
 * down, paused until it resets when it is low; never faster than the base —
 * except mid-pass (`midPass`), when the rest of the pass is asked at once
 * while the rate limit is healthy (at least half left) and nothing failed.
 */
export function nextDelay(
	baseMs: number,
	rate: GitHubRate | undefined,
	now: number,
	failures = 0,
	midPass = false,
): { readonly ms: number; readonly why: string } {
	if (failures > 0)
		return {
			ms: Math.min(POLL_MAX_BACKOFF_MS, baseMs * 2 ** Math.min(failures, 10)),
			why: `backing off after ${String(failures)} failure(s)`,
		};
	const atOnce = { ms: 0, why: "reading the rest of the pass" };
	if (rate === undefined)
		return midPass ? atOnce : { ms: baseMs, why: "base interval" };
	if (rateLow(rate, now))
		return {
			ms: Math.max(baseMs, rate.resetAt - now + 5_000),
			why: `rate limit low (${String(rate.remaining)} left): paused until it resets`,
		};
	const factor = slowdown(rate);
	if (midPass && factor === 1) return atOnce;
	return {
		ms: Math.round(baseMs * factor),
		why:
			factor === 1
				? "base interval"
				: `rate limit at ${String(Math.round(rateShare(rate) * 100))}%: ${String(factor)}× slower`,
	};
}
