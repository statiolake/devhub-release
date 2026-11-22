/**
 * This month's API spend, as DevHub tracks it (`docs/claude-billing.md`).
 *
 * The figure is DevHub's own: the requests its Claude Agents ran on the API
 * (Agent SDK) backend this month — each request of a session at a time a
 * period in `api-periods.json` ran that session on API (`claudeBilling.ts`
 * `billedAt`) — priced at list price (`model/tokenPrices.ts`). Each sum reads
 * the transcripts anew (`TokenUsageService.apiBilledCost`). It counts only DevHub's own use of the
 * key: anything else spending on the same key or organization is not in it.
 *
 * Anthropic's Admin API (the cost report) is not used: it needs an Admin key
 * the organization may not be able to make, and it lands hours late.
 *
 * The month is the calendar month in UTC (`startOfMonthUtc`): the plan's
 * billing cycle is not something DevHub can read, and the Console bills API
 * usage by calendar month.
 */

import type { ApiCreditWire } from "../../ipc/tokenUsage.js";
import { startOfMonthUtc } from "../../model/tokenReport.js";

/** How long a summed figure is kept before it is summed again. */
export const SPEND_KEPT_MS = 30_000;

/**
 * How long "no credit left" holds before one trial is allowed: the next
 * choice of the API tries again, and a refusal sets it again.
 */
export const CREDIT_RECHECK_MS = 6 * 60 * 60 * 1000;

export interface SpendOptions {
	/** `[claude] api_monthly_limit_usd`. */
	readonly limit: () => number;
	/** DevHub's API-billed cost from `from` to `now`, in USD. */
	readonly spend: (from: number, now: number) => number;
	readonly now?: () => number;
}

/** The month's tracked spend against the limit, summed at most every `SPEND_KEPT_MS`. */
export class ApiSpend {
	readonly #options: SpendOptions;
	#kept:
		| { readonly from: number; readonly at: number; readonly usd: number }
		| undefined;
	/** The API refused for want of credit: when, and the tracked spend then. */
	#exhausted: { readonly at: number; readonly spendUsd: number } | undefined;

	constructor(options: SpendOptions) {
		this.#options = options;
	}

	current(): ApiCreditWire {
		const now = (this.#options.now ?? Date.now)();
		const from = startOfMonthUtc(now);
		const kept = this.#kept;
		if (
			kept === undefined ||
			kept.from !== from ||
			now - kept.at >= SPEND_KEPT_MS
		)
			this.#kept = {
				from,
				at: now,
				usd: Math.max(0, this.#options.spend(from, now)),
			};
		const limit = this.#options.limit();
		const spendUsd = this.#kept!.usd;
		const out = this.#exhausted;
		// "No credit left" holds until the month rolls over, a request on the
		// API succeeds again (the tracked spend rises), the re-check time
		// passes (one trial), or the person re-checks.
		if (
			out !== undefined &&
			(out.at < from ||
				spendUsd > out.spendUsd + 1e-9 ||
				now - out.at >= CREDIT_RECHECK_MS)
		)
			this.#exhausted = undefined;
		return {
			from,
			spendUsd,
			limitUsd: limit,
			remainingUsd: limit - spendUsd,
			...(this.#exhausted === undefined
				? {}
				: { exhausted: { at: this.#exhausted.at } }),
		};
	}

	/** Sum again at the next `current()`. */
	invalidate(): void {
		this.#kept = undefined;
	}

	/** The API refused a request: the organization has no credit left. */
	creditExhausted(): void {
		if (this.#exhausted !== undefined) return;
		const now = (this.#options.now ?? Date.now)();
		this.#kept = undefined;
		this.#exhausted = { at: now, spendUsd: this.current().spendUsd };
	}

	/** Whether "no credit left" holds now. */
	get exhausted(): boolean {
		return this.current().exhausted !== undefined;
	}

	/** The person re-checks: the API may be tried again at once. */
	recheck(): void {
		this.#exhausted = undefined;
	}
}

/**
 * Whether the API backend may be chosen now, by the hard monthly limit
 * (`[claude] api_monthly_limit_usd`): never at a limit of 0; never once the
 * tracked spend reaches it. `blocked` says why, for a notice and the log.
 */
export type ApiAllowance =
	| { readonly allowed: true }
	| {
			readonly allowed: false;
			readonly why: "limit-zero" | "unknown" | "reached" | "credit";
			readonly blocked: string;
	  };

export function apiAllowance(
	limit: number,
	credit: ApiCreditWire,
): ApiAllowance {
	if (!(limit > 0))
		return {
			allowed: false,
			why: "limit-zero",
			blocked: "the monthly API limit is $0 ([claude] api_monthly_limit_usd)",
		};
	if (credit.exhausted !== undefined)
		return {
			allowed: false,
			why: "credit",
			blocked:
				"the API refused a request: the organization's credit balance is too low",
		};
	if (credit.spendUsd >= limit)
		return {
			allowed: false,
			why: "reached",
			blocked: `DevHub's tracked API spend this month reached the monthly limit of $${limit.toFixed(2)}`,
		};
	return { allowed: true };
}
