/**
 * The list prices the Tokens view weighs usage by, pinned in this one place.
 *
 * What a request would cost at Anthropic's first-party API list price, per
 * million tokens, for the Claude models DevHub can run. It is an **estimate**:
 * a person on a Claude plan is not billed this — their plan's 5-hour and weekly
 * windows are what limit them — and a key on Bedrock or Vertex is billed at
 * that provider's own prices. It is here to compare agents by what their usage
 * weighs, cache taken into account, not to forecast a bill.
 *
 * Each row: base input, output, and the cache read price, which is not one
 * multiple of input across models (0.1× on most, 0.05× on Opus and Sonnet 5.5
 * and 5.6, 0.025× on Fable 5.1 and 5.2). Cache writes are 1.25× base input for
 * the 5-minute TTL and 2× for the 1-hour one, on every model. Fast mode, where
 * a model has it, is its own row of prices (`fast`), the cache's multiples
 * applied to its input price. Haiku 5.5 has a long-prompt tier: a request
 * whose prompt (input, cache reads and writes together) is over 100K tokens is
 * priced at `longPrompt`.
 *
 * Pinned at `PRICES_AS_OF` from Anthropic's pricing page
 * (platform.claude.com/docs/en/about-claude/pricing). A row is one model and
 * no other: a model not in the table (Codex's, a Claude newer than the table)
 * is shown under its own name, with its tokens and no cost — "unpriced" —
 * never at the price of the version before it.
 *
 * Pure: no I/O.
 */

import { HOUR_MS } from "./clock.js";

/** US dollars per million tokens. */
export interface TokenRates {
  readonly input: number;
  readonly output: number;
  readonly cacheRead: number;
}

export interface ModelPrice extends TokenRates {
  /** The model id as the API names it, without a date or `[1m]`. */
  readonly model: string;
  readonly label: string;
  /** Fast mode's prices, where the model has it. */
  readonly fast?: TokenRates;
  /** Prices over `longPrompt.overTokens` of prompt. */
  readonly longPrompt?: TokenRates & { readonly overTokens: number };
}

/** When the table was taken from Anthropic's published prices. */
export const PRICES_AS_OF = "2026-12-22";

/** Cache writes, as multiples of base input. */
export const CACHE_WRITE_5M = 1.25;
export const CACHE_WRITE_1H = 2;

const rates = (
  input: number,
  output: number,
  cacheRead: number,
): TokenRates => ({ input, output, cacheRead });

export const PRICE_TABLE: readonly ModelPrice[] = [
  {
    model: "claude-fable-5-2",
    label: "Fable 5.2",
    ...rates(8, 40, 0.2),
    fast: rates(16, 80, 0.4),
  },
  {
    model: "claude-mythos-5-2",
    label: "Mythos 5.2",
    ...rates(8, 40, 0.2),
    fast: rates(16, 80, 0.4),
  },
  { model: "claude-fable-5-1", label: "Fable 5.1", ...rates(10, 50, 0.25) },
  { model: "claude-mythos-5-1", label: "Mythos 5.1", ...rates(10, 50, 0.25) },
  { model: "claude-fable-5", label: "Fable 5", ...rates(10, 50, 1) },
  { model: "claude-mythos-5", label: "Mythos 5", ...rates(10, 50, 1) },
  {
    model: "claude-opus-5-6",
    label: "Opus 5.6",
    ...rates(4, 20, 0.2),
    // Published for Claude Models on Google Cloud (Anthropic managed): the
    // Claude API runs this model at standard speed only.
    fast: rates(8, 40, 0.4),
  },
  {
    model: "claude-opus-5-5",
    label: "Opus 5.5",
    ...rates(4, 20, 0.2),
    fast: rates(8, 40, 0.4),
  },
  {
    model: "claude-opus-5",
    label: "Opus 5",
    ...rates(5, 25, 0.5),
    fast: rates(10, 50, 1),
  },
  { model: "claude-opus-4-8", label: "Opus 4.8", ...rates(5, 25, 0.5) },
  { model: "claude-opus-4-7", label: "Opus 4.7", ...rates(5, 25, 0.5) },
  { model: "claude-opus-4-6", label: "Opus 4.6", ...rates(5, 25, 0.5) },
  { model: "claude-opus-4-5", label: "Opus 4.5", ...rates(5, 25, 0.5) },
  { model: "claude-opus-4-1", label: "Opus 4.1", ...rates(15, 75, 1.5) },
  { model: "claude-opus-4", label: "Opus 4", ...rates(15, 75, 1.5) },
  { model: "claude-sonnet-5-6", label: "Sonnet 5.6", ...rates(2, 10, 0.1) },
  { model: "claude-sonnet-5-5", label: "Sonnet 5.5", ...rates(2, 10, 0.1) },
  { model: "claude-sonnet-5", label: "Sonnet 5", ...rates(2, 10, 0.2) },
  { model: "claude-sonnet-4-6", label: "Sonnet 4.6", ...rates(3, 15, 0.3) },
  { model: "claude-sonnet-4-5", label: "Sonnet 4.5", ...rates(3, 15, 0.3) },
  { model: "claude-sonnet-4", label: "Sonnet 4", ...rates(3, 15, 0.3) },
  {
    model: "claude-haiku-5-5",
    label: "Haiku 5.5",
    ...rates(0.1, 0.5, 0.01),
    longPrompt: { ...rates(0.5, 2.5, 0.05), overTokens: 100_000 },
  },
  { model: "claude-haiku-4-5", label: "Haiku 4.5", ...rates(1, 5, 0.1) },
];

/**
 * The model id as the price table names it: lower case, without what says
 * where or how the same model is served — a provider's prefix (`anthropic.`,
 * `global.anthropic.`, a Bedrock profile's ARN up to it), a context suffix
 * (`[1m]`), a Vertex `@version`, a Bedrock revision (`-v1:0`) and the
 * snapshot's date before it (`-20251001`). A version number is the model's
 * own and stays.
 */
export function canonicalModel(model: string): string {
  return model
    .trim()
    .toLowerCase()
    .replace(/\[[^\]]*\]$/u, "")
    .replace(/^(?:\S*[./])?anthropic\./u, "")
    .replace(/@.*$/u, "")
    .replace(/-v\d+(?::\d+)?$/u, "")
    .replace(/-\d{8}$/u, "");
}

/** Whether two names are one model's, however each is served or dated. */
export function sameModel(a: string, b: string): boolean {
  return canonicalModel(a) === canonicalModel(b);
}

/** The price row of this very model, or undefined: unpriced. */
export function priceOf(model: string): ModelPrice | undefined {
  const id = canonicalModel(model);
  return PRICE_TABLE.find((row) => row.model === id);
}

/** A short name for a model: the table's label, else its id. */
export function modelLabel(model: string): string {
  return priceOf(model)?.label ?? canonicalModel(model);
}

/**
 * What a request with no price ran on, by name: its model, and `Fast` where
 * the model has a price and its fast mode has none.
 */
export function unpricedName(model: string, fast: boolean): string {
  const label = modelLabel(model);
  return fast && priceOf(model) !== undefined ? `${label} Fast` : label;
}

/**
 * How requests on `names` (`unpricedName`) count against a limit
 * (`limitRatesFor`), in the words every place that shows the limit's sum or
 * refuses by it says so with.
 */
export function countedAtDearest(names: readonly string[]): string {
  return `価格のない ${names.join("、")} は最も高い価格で計算`;
}

/** What one request read, wrote and generated. */
export interface TokenCounts {
  /** Input not read from the cache nor written to it. */
  readonly input: number;
  readonly output: number;
  readonly cacheRead: number;
  readonly cacheWrite5m: number;
  readonly cacheWrite1h: number;
}

/**
 * The rates one request is priced at, or undefined: unpriced, as a fast
 * request is on a model with no fast price (never at its standard one).
 */
export function ratesFor(
  model: string,
  counts: TokenCounts,
  fast = false,
): TokenRates | undefined {
  const row = priceOf(model);
  if (row === undefined) return undefined;
  if (fast) return row.fast;
  if (
    row.longPrompt !== undefined &&
    inputTokens(counts) > row.longPrompt.overTokens
  )
    return row.longPrompt;
  return row;
}

/** The table's dearest price for each kind of token, fast mode and long prompts included. */
const DEAREST: TokenRates = (() => {
  const all = PRICE_TABLE.flatMap((row) => [
    row,
    ...(row.fast === undefined ? [] : [row.fast]),
    ...(row.longPrompt === undefined ? [] : [row.longPrompt]),
  ]);
  const most = (kind: keyof TokenRates) =>
    Math.max(...all.map((one) => one[kind]));
  return rates(most("input"), most("output"), most("cacheRead"));
})();

/**
 * The rates one request counts at against a limit: its own, or, where it has
 * no price, the dearest of the table, so that what it cost does not pass
 * under the limit. For the limit alone: a cost is shown as unpriced.
 */
export function limitRatesFor(
  model: string,
  counts: TokenCounts,
  fast = false,
): TokenRates {
  return ratesFor(model, counts, fast) ?? DEAREST;
}

/** A number for each kind of input a request can have. */
export type InputParts = Omit<TokenCounts, "output">;

/** All of a request's input, cached or not. */
export function inputTokens(parts: InputParts): number {
  return (
    parts.input + parts.cacheRead + parts.cacheWrite5m + parts.cacheWrite1h
  );
}

/** All a request read, wrote and generated. */
export function allTokens(counts: TokenCounts): number {
  return inputTokens(counts) + counts.output;
}

/** What each kind of input costs, per million tokens. */
export function inputPrices(at: TokenRates): InputParts {
  return {
    input: at.input,
    cacheRead: at.cacheRead,
    cacheWrite5m: at.input * CACHE_WRITE_5M,
    cacheWrite1h: at.input * CACHE_WRITE_1H,
  };
}

/**
 * The request's input as tokens at base input price, by kind: each at its own
 * price over the input price. What "cache-aware" input means in the view.
 */
export function weightedParts(counts: InputParts, at: TokenRates): InputParts {
  const price = inputPrices(at);
  return {
    input: counts.input,
    cacheRead: (counts.cacheRead * price.cacheRead) / at.input,
    cacheWrite5m: (counts.cacheWrite5m * price.cacheWrite5m) / at.input,
    cacheWrite1h: (counts.cacheWrite1h * price.cacheWrite1h) / at.input,
  };
}

/** Estimated list-price cost of one request, in US dollars. */
export function costOf(counts: TokenCounts, at: TokenRates): number {
  const price = inputPrices(at);
  return (
    (counts.input * price.input +
      counts.cacheRead * price.cacheRead +
      counts.cacheWrite5m * price.cacheWrite5m +
      counts.cacheWrite1h * price.cacheWrite1h +
      counts.output * at.output) /
    1_000_000
  );
}

/**
 * How long "no credit left" holds before one trial is allowed: the next
 * choice of the API tries again, and a refusal sets it again.
 */
export const CREDIT_RECHECK_MS = 6 * HOUR_MS;
