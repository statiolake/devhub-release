/**
 * How a token report may be asked for: what its rows are, and which counts.
 * The Token Manager window and `devhub --tell usage` offer the same. Pure.
 */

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

export function isTokenGrouping(text: string): text is TokenGrouping {
  return (TOKEN_GROUPINGS as readonly string[]).includes(text);
}

export function isTokenView(text: string): text is TokenView {
  return (TOKEN_VIEWS as readonly string[]).includes(text);
}
