/**
 * What is asked and said of the tokens used: a report's question, its rows and
 * totals, and the month's API spend (`docs/token-manager.md`). A report carries
 * both views at once, so switching between them asks main for nothing.
 */

import type { AgentId, TaskId, WorkspaceId } from "./ids.js";
import type { TokenGrouping } from "./tokenGroupings.js";
import type { TokenCli } from "./tokenTranscripts.js";
import type { SpendUnread } from "./tokenReport.js";
import type { InputParts, ModelPrice, TokenCounts } from "./tokenPrices.js";
import type { ReportText } from "./tokenReportWords.js";
import type { ReadExtraUsage } from "./usageClis.js";
import type { MachineId } from "./machineId.js";

/** The time a report covers. */
export const TOKEN_RANGE_KINDS = [
  "window5h",
  "today",
  "week",
  "days7",
  "custom",
] as const;
export type TokenRangeKind = (typeof TOKEN_RANGE_KINDS)[number];

/**
 * Who ran a session: the Orchestrator, an Agent it manages, an Agent nobody
 * manages, or no Agent of DevHub's (the CLI run outside it, or before DevHub
 * kept track).
 */
export type TokenRole = "orchestrator" | "worker" | "unmanaged" | "outside";

export interface TokenQuery {
  readonly range: TokenRangeKind;
  /** `custom`: ms since the epoch. */
  readonly from?: number;
  readonly to?: number;
  readonly by: TokenGrouping;
}

export interface TokenTotals extends TokenCounts {
  readonly requests: number;
  /** Cached or not. */
  readonly processedInput: number;
  readonly total: number;
  /** The priced requests' (`weightedParts`). */
  readonly weightedInput: number;
  /**
   * Each part of the priced requests' input as tokens at base input price: at
   * each request's own prices.
   */
  readonly weightedParts: InputParts;
  /** The priced requests' output. */
  readonly weightedOutput: number;
  /** Estimated list-price cost of the priced requests, in US dollars. */
  readonly cost: number;
  /**
   * Tokens (`total`) of requests with no pinned price: not in the priced
   * figures.
   */
  readonly unpricedTokens: number;
  /** What those requests ran on, by name (`unpricedName`, `model/tokenPrices.ts`). */
  readonly unpricedModels: readonly string[];
  readonly hitRate: number | null;
}

export type TokenRowKind =
  | TokenGrouping
  /** Of an Agent's row: its own conversation, and each subagent's. */
  | "main"
  | "subagent"
  | "none";

export interface TokenRow {
  /** Stable across refreshes, so an open row stays open. */
  readonly id: string;
  readonly kind: TokenRowKind;
  readonly label: ReportText;
  /** The profile, machine, folder: what the row is, said more exactly. */
  readonly detail?: readonly ReportText[];
  /** Models used, most used first, as the price table names them. */
  readonly models: readonly string[];
  readonly machines: readonly MachineId[];
  readonly role?: TokenRole;
  readonly agentId?: AgentId;
  readonly workspaceId?: WorkspaceId;
  readonly taskId?: TaskId;
  readonly totals: TokenTotals;
  /** `total` tokens per bucket of the range, oldest first. */
  readonly series: readonly number[];
  readonly costSeries: readonly number[];
  /** Agent rows: the main conversation and each subagent; others: agents. */
  readonly children: readonly TokenRow[];
}

/** What a model's tokens cost, by what each was used for. */
export type TokenPrice = Pick<ModelPrice, "model" | "label"> &
  Readonly<Record<keyof TokenCounts, number>>;

/** One place transcripts are read from, and how that went. */
export interface TokenSourceState {
  readonly machine: MachineId;
  readonly cli: TokenCli;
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
 * The month's API spend as DevHub tracks it (`docs/token-manager.md`, "API this
 * month (DevHub)"): never a balance.
 */
export interface ApiCredit {
  /** The start of the month (UTC), ms. */
  readonly from: number;
  readonly spendUsd: number;
  /** What counts against the limit (`limitRatesFor`). */
  readonly countedUsd: number;
  readonly limitUsd: number;
  readonly remainingUsd: number;
  /**
   * Those of the priceless requests: `spendUsd` is without them. Absent: every
   * request has a price.
   */
  readonly unpricedModels?: readonly string[];
  /** Not all of the month's requests are read. */
  readonly unread?: SpendUnread;
  /** The API refused a request for want of credit, at `at`: unusable until it clears. */
  readonly exhausted?: { readonly at: number };
}

/** The API side of the month (UTC). */
export interface ApiMonthUse {
  readonly credit: ApiCredit;
  /** The requests on the API key this month. */
  readonly devhub: TokenTotals;
}

export interface ResolvedRange {
  readonly kind: TokenRangeKind;
  readonly from: number;
  readonly to: number;
  /** Where its start came from: the plan window's reset, or a fallback. */
  readonly source: ReportText;
  readonly resetsAt?: number;
}

export interface TokenReport {
  readonly takenAt: number;
  readonly range: ResolvedRange;
  readonly by: TokenGrouping;
  readonly bucketMs: number;
  /** Every request in the range, once — not the sum of the rows. */
  readonly totals: TokenTotals;
  readonly rows: readonly TokenRow[];
  /** A request can count toward more than one task (task grouping). */
  readonly overlapping?: true;
  readonly prices: {
    readonly asOf: string;
    readonly rows: readonly TokenPrice[];
  };
  readonly sources: readonly TokenSourceState[];
  /** Absent: not asked. */
  readonly api?: ApiMonthUse;
  /** Claude's extra usage this month, from its usage endpoint (`UsageLimitsWire`). */
  readonly extraUsage?: ReadExtraUsage;
}
