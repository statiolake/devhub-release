/** How much of GitHub one pass reads, and how fast the passes follow each other. */

import { GITHUB_MAX_BACKOFF_MS } from "../shell/githubRest.js";
import {
	type GitHubRate,
	rateLow,
	ratePercent,
	slowdown,
} from "../../model/githubBudget.js";

export const MAX_LINKED_ITEMS = 20;

/**
 * A pass's, while the rate limit is healthy (`linkedBatches`). A batch costs
 * about one point (GitHub's cost: one request per connection asked per parent —
 * assignees, closing references, timeline, projectItems: 4 an item, 80 a batch,
 * /100), so five batches cost a pass about 4 points more.
 */
export const MAX_LINKED_BATCHES = 5;

/**
 * The ones never read first, then the least recently read; ties broken by
 * `random`.
 */
export function fairPick<Id extends string>(
	candidates: readonly Id[],
	readAt: ReadonlyMap<Id, number>,
	n: number,
	random: () => number,
): Id[] {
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

export function linkedBatches(
	uncovered: number,
	rate: GitHubRate | undefined,
): number {
	const wanted = Math.max(1, Math.ceil(uncovered / MAX_LINKED_ITEMS));
	if (rate === undefined || rate.limit <= 0) return 1;
	if (slowdown(rate) > 1) return 1;
	return Math.min(MAX_LINKED_BATCHES, wanted);
}

/** How long until the next tick; at once mid-pass while the rate limit is healthy and nothing failed. */
export function nextDelay(
	baseMs: number,
	rate: GitHubRate | undefined,
	now: number,
	failures = 0,
	midPass = false,
): { readonly ms: number; readonly why: string } {
	if (failures > 0)
		return {
			ms: Math.min(GITHUB_MAX_BACKOFF_MS, baseMs * 2 ** Math.min(failures, 10)),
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
				: `rate limit at ${ratePercent(rate)}: ${String(factor)}× slower`,
	};
}
