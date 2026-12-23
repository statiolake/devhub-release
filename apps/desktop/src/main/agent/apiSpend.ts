/**
 * This month's API spend, as DevHub tracks it (`docs/claude-billing.md`).
 *
 * The figure is DevHub's own: the requests its Claude Agents ran on the API
 * (Agent SDK) backend this month — each request of a session at a time a
 * period in `api-periods.json` ran that session on API (`claudeBilling.ts`
 * `billedAt`), and each side question answered on it (`apiAsides.ts`) —
 * priced at list price (`model/tokenPrices.ts`). Each sum reads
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
import { Refusal } from "../../model/refusal.js";
import { countedAtDearest } from "../../model/tokenPrices.js";
import {
	startOfMonthUtc,
	type BilledCost,
	type SpendUnread,
} from "../../model/tokenReport.js";

/** How long a summed figure is kept before it is summed again. */
export const SPEND_KEPT_MS = 30_000;
/** The same of one that is not whole: what it lacks is being read. */
export const UNREAD_KEPT_MS = 1_000;
/** How long a start that wants the API waits for the spend to be read. */
export const SPEND_READ_MS = 20_000;

type Summed = BilledCost & { readonly unread?: SpendUnread };

/**
 * How long "no credit left" holds before one trial is allowed: the next
 * choice of the API tries again, and a refusal sets it again.
 */
export const CREDIT_RECHECK_MS = 6 * 60 * 60 * 1000;

export interface SpendOptions {
	/** `[claude] api_monthly_limit_usd`. */
	readonly limit: () => number;
	/** DevHub's API-billed cost from `from` to `now`, in USD. */
	readonly spend: (from: number, now: number) => Summed;
	/** Over once that is whole, or cannot be. */
	readonly read: () => Promise<void>;
	readonly now?: () => number;
}

/** The month's tracked spend against the limit, summed at most every `SPEND_KEPT_MS`. */
export class ApiSpend {
	readonly #options: SpendOptions;
	#kept:
		| {
				readonly from: number;
				readonly at: number;
				readonly billed: Summed;
		  }
		| undefined;
	/** The API refused for want of credit: when, and what the month counted then, or once that was whole. */
	#exhausted:
		| { readonly at: number; readonly countedUsd: number | undefined }
		| undefined;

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
			now - kept.at >=
				(kept.billed.unread === undefined ? SPEND_KEPT_MS : UNREAD_KEPT_MS)
		)
			this.#kept = {
				from,
				at: now,
				billed: this.#options.spend(from, now),
			};
		const limit = this.#options.limit();
		const {
			cost: spendUsd,
			countedCost: countedUsd,
			unpricedModels,
			unread,
		} = this.#kept!.billed;
		// A sum that is not whole rises by being read, not by a request.
		if (this.#exhausted?.countedUsd === undefined && unread === undefined)
			this.#exhausted &&= { ...this.#exhausted, countedUsd };
		const out = this.#exhausted;
		// "No credit left" holds until the month rolls over, a request on the
		// API succeeds again (the tracked spend rises), the re-check time
		// passes (one trial), or the person re-checks.
		if (
			out !== undefined &&
			(out.at < from ||
				(out.countedUsd !== undefined && countedUsd > out.countedUsd + 1e-9) ||
				now - out.at >= CREDIT_RECHECK_MS)
		)
			this.#exhausted = undefined;
		return {
			from,
			spendUsd,
			countedUsd,
			limitUsd: limit,
			remainingUsd: limit - countedUsd,
			...(unpricedModels.length === 0 ? {} : { unpricedModels }),
			...(unread === undefined ? {} : { unread }),
			...(this.#exhausted === undefined
				? {}
				: { exhausted: { at: this.#exhausted.at } }),
		};
	}

	/** The month's spend has been read whole, or cannot be, or `SPEND_READ_MS` have passed: `current()` says which. */
	async read(): Promise<void> {
		let timer: ReturnType<typeof setTimeout> | undefined;
		await Promise.race([
			this.#options.read(),
			new Promise<void>((resolve) => {
				timer = setTimeout(resolve, SPEND_READ_MS);
			}),
		]).finally(() => clearTimeout(timer));
		if (this.#kept?.billed.unread !== undefined) this.#kept = undefined;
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
		const { countedUsd, unread } = this.current();
		this.#exhausted = {
			at: now,
			countedUsd: unread === undefined ? countedUsd : undefined,
		};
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
 * tracked spend reaches it, a request with no price counted at the dearest
 * (`countedUsd`), so that a model the price table does not have neither
 * passes under the limit nor stops the API by itself; and never on a sum that
 * is not whole (`unread`), which may be past the limit already. Such a sum
 * says nothing of an Agent on the API but that it is given nothing now: it is
 * not taken off it. `blocked` says why, as
 * a part of a sentence: for a notice, an answer that wanted the API, the log.
 */
export type ApiAllowance =
	| { readonly allowed: true }
	| {
			readonly allowed: false;
			readonly why:
				| "limit-zero"
				| "unknown"
				| "reached"
				| "credit"
				| "unread"
				| "unreadable";
			readonly blocked: Refusal;
	  };

export function apiAllowance(
	limit: number,
	credit: ApiCreditWire,
): ApiAllowance {
	if (!(limit > 0))
		return {
			allowed: false,
			why: "limit-zero",
			blocked: new Refusal(
				"月間の API 上限が $0 です（[claude] api_monthly_limit_usd）",
				"月間の API 上限が $0 です（設定の「月間の API 上限」で変えられます）",
			),
		};
	if (credit.exhausted !== undefined)
		return {
			allowed: false,
			why: "credit",
			blocked: new Refusal(
				"組織のクレジット残高が足りず、API がリクエストを断りました",
			),
		};
	if (credit.countedUsd >= limit) {
		const reached = `DevHub が数えた今月の API の支出が、月間の上限 $${limit.toFixed(2)} に達しました`;
		return {
			allowed: false,
			why: "reached",
			blocked: new Refusal(
				credit.unpricedModels === undefined
					? reached
					: `${reached}（${countedAtDearest(credit.unpricedModels)}）`,
			),
		};
	}
	if (credit.unread !== undefined)
		return {
			allowed: false,
			why: credit.unread.kind === "reading" ? "unread" : "unreadable",
			blocked: new Refusal(
				credit.unread.kind === "reading"
					? "DevHub が今月の API の支出をまだ読み終えていないため、月間の上限を超えていないか分かりません。読み終わると、自動で API を使えるようになります"
					: `DevHub が今月の API の支出を読めないため、月間の上限を超えていないか分かりません（${credit.unread.why}）。読めるようになると、自動で API を使えるようになります`,
			),
		};
	return { allowed: true };
}
