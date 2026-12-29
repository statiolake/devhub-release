/**
 * The figures of the Token Manager, as every table of it writes them.
 */

import { tokenCount, grouped } from "./amounts.js";
import type { TokenView } from "./tokenGroupings.js";
import type { TokenTotals } from "./tokenUsage.js";

/** Dollars DevHub counts, at list price: $0.004 · $1.23 · $1,234, wherever they are shown. */
export function formatCost(dollars: number): string {
  if (dollars === 0) return "$0";
  if (dollars < 0.01) return `$${dollars.toFixed(3)}`;
  if (dollars < 1_000) return `$${dollars.toFixed(2)}`;
  return `$${grouped(Math.round(dollars))}`;
}

/** The currency of a bill that names none. */
export const BILLED_CURRENCY = "USD";

/**
 * Money a provider bills, in minor units of its currency (cents): always to
 * the cent, as its bill has it, where DevHub's own count (`formatCost`) is an
 * estimate.
 */
export function formatBilled(
  minor: number,
  currency = BILLED_CURRENCY,
): string {
  try {
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency,
    }).format(minor / 100);
  } catch {
    return `${(minor / 100).toFixed(2)} ${currency}`;
  }
}

/**
 * A figure that goes by price (the cost, the weighted input), as every table
 * writes it: `none` where no request had a price, and a `+` after a sum some
 * requests are missing from — never a part that reads as the whole.
 */
export function pricedFigure(
  totals: Pick<TokenTotals, "total" | "unpricedTokens">,
  figure: string,
  none: string,
): string {
  if (totals.unpricedTokens === 0) return figure;
  return totals.unpricedTokens === totals.total ? none : `${figure}+`;
}

/** A rate as a percent: 87%, 4.2%, —. */
export function formatRate(rate: number | null): string {
  if (rate === null) return "—";
  const percent = rate * 100;
  return `${percent.toFixed(percent >= 10 || percent === 0 ? 0 : 1)}%`;
}

export type TokenFigureKey =
  | "input"
  | "cacheRead"
  | "cacheWrite"
  | "output"
  | "total"
  | "weightedInput"
  | "hitRate"
  | "cost";

/** One figure of a row: what it is worth, for the order, and as it is written. */
export interface TokenFigure {
  readonly key: TokenFigureKey;
  readonly value: (totals: TokenTotals) => number;
  /** `none`: the words where no request of it had a price (`pricedFigure`). */
  readonly text: (totals: TokenTotals, none: string) => string;
}

const counted = (
  key: TokenFigureKey,
  value: (totals: TokenTotals) => number,
): TokenFigure => ({ key, value, text: (t) => tokenCount(value(t)) });

/** The figures a table of each view has, in order: the page's and the command line's. */
export const TOKEN_FIGURES: Readonly<
  Record<TokenView, readonly TokenFigure[]>
> = {
  raw: [
    counted("input", (t) => t.input),
    counted("cacheRead", (t) => t.cacheRead),
    counted("cacheWrite", (t) => t.cacheWrite5m + t.cacheWrite1h),
    counted("output", (t) => t.output),
    counted("total", (t) => t.total),
  ],
  weighted: [
    {
      key: "weightedInput",
      value: (t) => t.weightedInput,
      text: (t, none) => pricedFigure(t, tokenCount(t.weightedInput), none),
    },
    counted("output", (t) => t.output),
    {
      key: "hitRate",
      value: (t) => t.hitRate ?? -1,
      text: (t) => formatRate(t.hitRate),
    },
    {
      key: "cost",
      value: (t) => t.cost,
      text: (t, none) => pricedFigure(t, formatCost(t.cost), none),
    },
  ],
};

/** The figure a table of each view is sorted by until another is chosen, most first. */
export const FIRST_SORTED_BY: Readonly<Record<TokenView, TokenFigureKey>> = {
  raw: "total",
  weighted: "cost",
};
