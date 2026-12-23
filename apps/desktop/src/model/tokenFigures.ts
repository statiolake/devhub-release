/**
 * The figures of the Token Manager, as every table of it writes them.
 */

import type { TokenTotalsWire } from "../ipc/tokenUsage.js";

/** Dollars as the view writes them: $0.004 · $1.23 · $1,234. */
export function formatCost(dollars: number): string {
  if (dollars === 0) return "$0";
  if (dollars < 0.01) return `$${dollars.toFixed(3)}`;
  if (dollars < 1_000) return `$${dollars.toFixed(2)}`;
  return `$${Math.round(dollars).toLocaleString("en-US")}`;
}

/**
 * A figure that goes by price (the cost, the weighted input), as every table
 * writes it: `none` where no request had a price, and a `+` after a sum some
 * requests are missing from — never a part that reads as the whole.
 */
export function pricedFigure(
  totals: Pick<TokenTotalsWire, "total" | "unpricedTokens">,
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
