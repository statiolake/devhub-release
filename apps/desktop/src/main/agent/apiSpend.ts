/**
 * This month's API spend, as DevHub tracks it (`docs/claude-billing.md`).
 *
 * The figure is DevHub's own: the requests its Claude Agents ran on the API
 * key this month, side questions among them, as each is kept
 * (`main/tokenUsage/usageStore.ts`), priced at list price
 * (`model/tokenPrices.ts`), on this machine and on the SSH hosts alike. An
 * Agent's request is kept as it is answered, and the spend summed again then
 * (`used`). Each sum also has the transcripts read on, which say what an answer
 * came to where its CLI did not: once they are, it is summed again, and said if
 * it moved. It counts only DevHub's own use of the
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
import { formatCost } from "../../model/tokenFigures.js";
import { CREDIT_RECHECK_MS } from "../../model/tokenPrices.js";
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

/** A sum: of the month from `from`, made at `at`. */
interface Kept {
	readonly from: number;
	readonly at: number;
	readonly billed: Summed;
}

export interface SpendOptions {
	/** `[claude] api_monthly_limit_usd`. */
	readonly limit: () => number;
	/** DevHub's API-billed cost from `from` to `now`, in USD. */
	readonly spend: (from: number, now: number) => Summed;
	/** Read the transcripts on: over once that reading is. */
	readonly refresh: () => Promise<void>;
	/** The sum is another one since its transcripts were read on. */
	readonly moved: () => void;
	/** Over once that is whole, or cannot be. */
	readonly read: () => Promise<void>;
	readonly now?: () => number;
}

/** The month's tracked spend against the limit, summed at most every `SPEND_KEPT_MS`. */
export class ApiSpend {
	readonly #options: SpendOptions;
	#kept: Kept | undefined;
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
		) {
			this.#kept = {
				from,
				at: now,
				billed: this.#options.spend(from, now),
			};
			void this.#readOn(this.#kept);
		}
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

	/**
	 * Sum `kept` again once the transcripts are read on, so what is shown is
	 * not what stood before the reading until something else redraws it. It is
	 * kept no longer for that: a reading starts no sooner than it would have.
	 */
	async #readOn(kept: Kept): Promise<void> {
		await this.#options.refresh();
		this.#again(kept);
	}

	/** The API key paid for a request just now. */
	used(): void {
		if (this.#kept !== undefined) this.#again(this.#kept);
	}

	#again(kept: Kept): void {
		if (this.#kept?.at !== kept.at) return;
		const billed = this.#options.spend(
			kept.from,
			(this.#options.now ?? Date.now)(),
		);
		this.#kept = { ...kept, billed };
		if (
			billed.countedCost !== kept.billed.countedCost ||
			billed.unread?.kind !== kept.billed.unread?.kind
		)
			this.#options.moved();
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
		const reached = `DevHub が数えた今月の API の支出が、月間の上限 ${formatCost(limit)} に達しました`;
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
