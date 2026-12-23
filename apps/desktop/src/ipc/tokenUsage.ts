/**
 * The Tokens view's wire: who used how many tokens, as main adds them up
 * (`model/tokenReport.ts`) for the Token Manager window and for
 * `devhub --tell usage --by …`. See `docs/token-manager.md`.
 *
 * A report carries both views at once — the raw counts and the cache-aware,
 * price-weighted ones — so switching between them asks main for nothing. Its
 * own words are keys (`model/tokenReportWords.ts`), said by who draws it.
 */

import type { TokenCli } from "../model/tokenTranscripts.js";
import type { SpendUnread } from "../model/tokenReport.js";
import type { TokenCounts } from "../model/tokenPrices.js";
import type { ReportText } from "../model/tokenReportWords.js";
import type { TaskId } from "../model/orchestrationIds.js";
import type { ReadExtraUsage } from "../model/usageClis.js";
import type { MachineId } from "../model/machineId.js";

/** The time a report covers. */
export const TOKEN_RANGE_KINDS = [
	"window5h",
	"today",
	"week",
	"days7",
	"custom",
] as const;
export type TokenRangeKind = (typeof TOKEN_RANGE_KINDS)[number];

/** What a report's rows are. */
export const TOKEN_GROUPINGS = [
	"agent",
	"task",
	"workspace",
	"role",
	"model",
] as const;
export type TokenGrouping = (typeof TOKEN_GROUPINGS)[number];

/** Raw counts, or weighted by list price with the cache taken into account. */
export const TOKEN_VIEWS = ["raw", "weighted"] as const;
export type TokenView = (typeof TOKEN_VIEWS)[number];

/**
 * Who ran a session: the Orchestrator, an Agent it manages (a managed agent), an
 * Agent nobody manages, or no Agent of DevHub's (the CLI run outside it, or
 * before DevHub kept track).
 */
export type TokenRole = "orchestrator" | "worker" | "unmanaged" | "outside";

export interface TokenQueryWire {
	readonly range: TokenRangeKind;
	/** `custom`: ms since the epoch. */
	readonly from?: number;
	readonly to?: number;
	readonly by: TokenGrouping;
}

export interface TokenTotalsWire {
	/** Requests, once each. */
	readonly requests: number;
	/** Input neither read from the cache nor written to it. */
	readonly input: number;
	readonly output: number;
	readonly cacheRead: number;
	readonly cacheWrite5m: number;
	readonly cacheWrite1h: number;
	/** All the input processed: input + cache reads + cache writes. */
	readonly processedInput: number;
	/** processedInput + output. */
	readonly total: number;
	/**
	 * The priced requests' input as tokens at base input price (cache reads
	 * at the model's read price, writes at 1.25× and 2×).
	 */
	readonly weightedInput: number;
	/**
	 * weightedInput by part: uncached at 1, cache reads at each request's own
	 * read price over its input price, writes at 1.25× and 2×.
	 */
	readonly weightedParts: {
		readonly input: number;
		readonly cacheRead: number;
		readonly cacheWrite5m: number;
		readonly cacheWrite1h: number;
	};
	/** The priced requests' output. */
	readonly weightedOutput: number;
	/** Estimated list-price cost of the priced requests, in US dollars. */
	readonly cost: number;
	/** Tokens (`total`) of requests with no pinned price: not in the priced figures. */
	readonly unpricedTokens: number;
	/** What those requests ran on, by name (`unpricedName`, `model/tokenPrices.ts`). */
	readonly unpricedModels: readonly string[];
	/** cacheRead / processedInput; null with no input. */
	readonly hitRate: number | null;
}

export type TokenRowKind =
	| "agent"
	| "task"
	| "workspace"
	| "role"
	| "model"
	| "main"
	| "subagent"
	| "none";

export interface TokenRowWire {
	/** Stable across refreshes, so an open row stays open. */
	readonly id: string;
	readonly kind: TokenRowKind;
	readonly label: ReportText;
	/** The profile, machine, folder: what the row is, said more exactly. */
	readonly detail?: readonly ReportText[];
	/** Models used, most used first, as the price table names them. */
	readonly models: readonly string[];
	readonly machines: readonly string[];
	readonly role?: TokenRole;
	readonly agentId?: string;
	readonly workspaceId?: string;
	readonly taskId?: TaskId;
	readonly totals: TokenTotalsWire;
	/** `total` tokens per bucket of the range, oldest first. */
	readonly series: readonly number[];
	/** Estimated cost per bucket. */
	readonly costSeries: readonly number[];
	/** Agent rows: the main conversation and each subagent; others: agents. */
	readonly children: readonly TokenRowWire[];
}

/** What a model's tokens cost, by what each was used for. */
export type TokenPriceWire = {
	readonly model: string;
	readonly label: string;
} & Readonly<Record<keyof TokenCounts, number>>;

/** One place transcripts are read from, and how that went. */
export interface TokenSourceWire {
	readonly machine: MachineId;
	readonly cli: TokenCli;
	/** The CLI's config folder there. */
	readonly root: string;
	readonly files: number;
	/** When it was last read; absent: not yet. */
	readonly readAt?: number;
	/** Why the last reading failed. */
	readonly problem?: string;
	/** Some of its files are not read to their end yet (the first reading). */
	readonly catchingUp?: boolean;
}

/**
 * The month's API spend as DevHub tracks it (`main/agent/apiSpend.ts`): the
 * requests DevHub's own Agents ran on the API backend this calendar month
 * (UTC), at list price. Only DevHub's own use of the key; use elsewhere is
 * not counted. Never a balance.
 */
export interface ApiCreditWire {
	/** The start of the month (UTC), ms. */
	readonly from: number;
	/** The priced requests' cost. */
	readonly spendUsd: number;
	/**
	 * What counts against the limit: `spendUsd`, and the requests with no
	 * pinned price at the table's dearest rates (`limitRatesFor`,
	 * `model/tokenPrices.ts`).
	 */
	readonly countedUsd: number;
	/** `[claude] api_monthly_limit_usd`. */
	readonly limitUsd: number;
	/** limit − counted. */
	readonly remainingUsd: number;
	/**
	 * API-billed requests of the month ran on these, which have no pinned
	 * price: `spendUsd` is without them. Absent: every request has a price.
	 */
	readonly unpricedModels?: readonly string[];
	/** The figures are so far: not all of the month's requests are read. */
	readonly unread?: SpendUnread;
	/** The API refused a request for want of credit, at `at`: unusable until it clears. */
	readonly exhausted?: { readonly at: number };
}

/** The API side of the month: DevHub's tracked spend, and its Agents' API-billed requests. */
export interface ApiMonthWire {
	/** The start of the month (UTC), ms. */
	readonly from: number;
	readonly credit: ApiCreditWire;
	/** The requests DevHub's Agents ran on API billing (`[claude] api_switch`) this month. */
	readonly devhub: TokenTotalsWire;
}

export interface TokenReportWire {
	readonly takenAt: number;
	readonly range: {
		readonly kind: TokenRangeKind;
		readonly from: number;
		readonly to: number;
		/** Where its start came from: the plan window's reset, or a fallback. */
		readonly source: ReportText;
		/** A plan window's: when it resets. */
		readonly resetsAt?: number;
	};
	readonly by: TokenGrouping;
	readonly bucketMs: number;
	/** Every request in the range, once — not the sum of the rows. */
	readonly totals: TokenTotalsWire;
	readonly rows: readonly TokenRowWire[];
	/** A request can count toward more than one task (task grouping). */
	readonly overlapping?: true;
	readonly prices: {
		readonly asOf: string;
		readonly rows: readonly TokenPriceWire[];
	};
	readonly sources: readonly TokenSourceWire[];
	/** How far back the index keeps requests, in ms. */
	readonly retentionMs: number;
	/** This month's API credit and DevHub's API-billed requests; absent: not asked. */
	readonly api?: ApiMonthWire;
	/** Claude's extra usage this month, from its usage endpoint (`UsageLimitsWire`). */
	readonly extraUsage?: ReadExtraUsage;
}
