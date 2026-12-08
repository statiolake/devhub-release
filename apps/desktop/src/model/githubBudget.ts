/**
 * What GitHub's rate limits leave DevHub, as the board's GitHub card and
 * `orchestrator status` say it — judged at the time it is said, from the raw
 * times main sends (`GitHubApiWire`), never from a verdict made when the
 * board was last published.
 *
 * **A reading is only as good as the last request.** GitHub says where a
 * budget stands in the headers of each answer (`x-ratelimit-*`); a request
 * that got no answer (the network, a limit DevHub waits out before sending)
 * says nothing, and a reading kept from the last success is then old news.
 * So a reading is:
 * - **refused** while the API's last requests failed for a rate limit (and
 *   none succeeded since), or a limit is being waited out (`retry-after`,
 *   REST's backoff): whatever the headers last said, there is no budget to
 *   claim;
 * - **stale** when its reset has gone by (the window it counted is over,
 *   and nothing has read the new one), or a request failed after it was
 *   read;
 * - **live** otherwise.
 */

import type { GitHubApiWire } from "../ipc/contract.js";

export type GitHubRate = GitHubApiWire["rates"][number];

/** Why an API has no budget to claim now. */
export interface GitHubLimited {
  readonly reason: string;
  /** When the failure that said so came. */
  readonly at?: number;
  /** Until when DevHub waits (`retry-after`, REST's backoff). */
  readonly until?: number;
}

export type RateVerdict =
  | { readonly kind: "live" }
  | {
      readonly kind: "stale";
      /** The reset went by, or a request failed after the reading. */
      readonly why: "reset" | "failed";
      /** The reset, or the failure. */
      readonly at: number;
    }
  | { readonly kind: "refused"; readonly limited: GitHubLimited };

/** Whether `api` has no budget to claim now, and why. */
export function apiLimited(
  api: GitHubApiWire,
  now: number,
): GitHubLimited | undefined {
  if (api.backoffUntil !== undefined && api.backoffUntil > now)
    return {
      reason: api.backoffWhy ?? "DevHub waits out GitHub's limit",
      until: api.backoffUntil,
    };
  if (api.retryAfterUntil !== undefined && api.retryAfterUntil > now)
    return {
      reason: "GitHub's secondary rate limit (retry-after)",
      until: api.retryAfterUntil,
    };
  const failure = api.lastFailure;
  if (
    failure?.rateLimited === true &&
    (api.lastOkAt === undefined || failure.at > api.lastOkAt)
  )
    return { reason: failure.reason, at: failure.at };
  return undefined;
}

/** What one resource's reading is worth now. */
export function rateVerdict(
  api: GitHubApiWire,
  rate: GitHubRate,
  now: number,
): RateVerdict {
  const limited = apiLimited(api, now);
  if (limited !== undefined) return { kind: "refused", limited };
  if (rate.resetAt <= now)
    return { kind: "stale", why: "reset", at: rate.resetAt };
  const failure = api.lastFailure;
  if (failure !== undefined && failure.at > rate.readAt)
    return { kind: "stale", why: "failed", at: failure.at };
  return { kind: "live" };
}

/**
 * Whether the API's requests are failing now: the last one that ended did
 * (its failure no older than its last success).
 */
export function apiFailing(api: GitHubApiWire): boolean {
  const failure = api.lastFailure;
  return (
    failure !== undefined &&
    (api.lastOkAt === undefined || failure.at >= api.lastOkAt)
  );
}

/**
 * One resource's reading in words: `4,321 / 5,000 left, 679 used, resets
 * 14:05`, then why it is not to be believed when it is not. `time` says a
 * time (the card's clock, the CLI's ISO).
 */
export function rateWords(
  rate: GitHubRate,
  verdict: RateVerdict,
  time: (at: number) => string,
): string {
  const reading = `${rate.remaining.toLocaleString()} / ${rate.limit.toLocaleString()} left, ${rate.used.toLocaleString()} used, resets ${time(rate.resetAt)}`;
  switch (verdict.kind) {
    case "live":
      return reading;
    case "stale":
      return verdict.why === "reset"
        ? `stale: reset at ${time(verdict.at)} went by, not read since (was ${reading})`
        : `stale: a request failed at ${time(verdict.at)}, after it was read (was ${reading})`;
    case "refused":
      return `none to claim: ${limitedWords(verdict.limited, time)} (headers had said ${reading})`;
  }
}

/** Why there is no budget, and until when. */
export function limitedWords(
  limited: GitHubLimited,
  time: (at: number) => string,
): string {
  return [
    limited.at === undefined ? undefined : `refused at ${time(limited.at)}`,
    limited.reason,
    limited.until === undefined
      ? undefined
      : `waiting until ${time(limited.until)}`,
  ]
    .filter((one) => one !== undefined)
    .join(": ");
}

/**
 * `rateWords` as the orchestrator screen says it, in Japanese. The words above
 * are `devhub --tell`'s, which stays English.
 */
export function rateScreenWords(
  rate: GitHubRate,
  verdict: RateVerdict,
  time: (at: number) => string,
): string {
  const reading = `残り ${rate.remaining.toLocaleString()} / ${rate.limit.toLocaleString()}、使用 ${rate.used.toLocaleString()}、${time(rate.resetAt)} にリセット`;
  switch (verdict.kind) {
    case "live":
      return reading;
    case "stale":
      return verdict.why === "reset"
        ? `古い値: ${time(verdict.at)} のリセットを過ぎ、以降未取得（以前は ${reading}）`
        : `古い値: 取得後の ${time(verdict.at)} にリクエストが失敗（以前は ${reading}）`;
    case "refused":
      return `要求できる枠なし: ${limitedScreenWords(verdict.limited, time)}（ヘッダーでは ${reading}）`;
  }
}

/** `limitedWords` as the orchestrator screen says it, in Japanese. */
export function limitedScreenWords(
  limited: GitHubLimited,
  time: (at: number) => string,
): string {
  return [
    limited.at === undefined ? undefined : `${time(limited.at)} に拒否`,
    limited.reason,
    limited.until === undefined ? undefined : `${time(limited.until)} まで待機`,
  ]
    .filter((one) => one !== undefined)
    .join(": ");
}
