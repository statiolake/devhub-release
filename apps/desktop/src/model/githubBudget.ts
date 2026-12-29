/**
 * GitHub's budget: what its answers said of one of its APIs, and every rule
 * on it — whether DevHub is held from asking, when what is left is low, how
 * much slower to go, and what a reading is worth. Made and kept in
 * `main/shell/githubHttp.ts`; the clients ask it before they send, the poller
 * paces itself by it, and the GitHub card and `orchestrator status` are sent
 * it as it is and judge it at the time they say it, never by a verdict made
 * when it was sent.
 *
 * **A reading is only as good as the last request.** GitHub says where a
 * budget stands in the headers of each answer (`x-ratelimit-*`); a request
 * that got no answer (the network, a limit DevHub waits out before sending)
 * says nothing, and a reading kept from the last success is then old news.
 * So a reading is:
 * - **refused** while the API's last requests failed for a rate limit (and
 *   none succeeded since), or a limit is being waited out (`holdOn`):
 *   whatever the headers last said, there is no budget to claim;
 * - **stale** when its reset has gone by (the window it counted is over,
 *   and nothing has read the new one), or a request failed after it was
 *   read;
 * - **live** otherwise.
 */

import { grouped } from "./amounts.js";
import type { Reason } from "./refusal.js";

/** Which of GitHub's APIs a request went to: each has its own budget. */
export type GitHubApi = "rest" | "graphql";

export const GITHUB_API_NAMES: Readonly<Record<GitHubApi, string>> = {
  rest: "REST",
  graphql: "GraphQL",
};

/** One resource's own budget (`core`, `search`, `graphql` …), as of the last answer that said it. */
export interface GitHubRate {
  readonly resource: string;
  readonly limit: number;
  readonly remaining: number;
  readonly used: number;
  /** ms since the epoch. */
  readonly resetAt: number;
  /** When the answer saying it came (ms since the epoch). */
  readonly readAt: number;
  /** GraphQL's: the points the last query that asked its cost took. */
  readonly cost?: number;
}

/** A limit being waited out: nothing is sent before `until`. */
export interface GitHubHold {
  readonly until: number;
  readonly reason: Reason;
}

/** A request GitHub gave nothing for: why, and whether a rate limit said so. */
export interface GitHubFailure {
  readonly reason: Reason;
  readonly rateLimited: boolean;
}

/** One of GitHub's APIs, as DevHub's requests of it left it. */
export interface GitHubBudget {
  /** When a request last ended, either way (ms since the epoch). */
  readonly lastAt?: number;
  /** When one last got an answer DevHub could read. */
  readonly lastOkAt?: number;
  /** The last request that did not: when, why, and whether a rate limit said so. */
  readonly lastFailure?: GitHubFailure & { readonly at: number };
  readonly rates: readonly GitHubRate[];
  /** The last limit GitHub said to wait out (`holdOn` says whether it still is). */
  readonly hold?: GitHubHold;
}

/** Each API's budget. */
export type GitHubBudgets = Readonly<Record<GitHubApi, GitHubBudget>>;

/** GraphQL's one resource. */
export function graphQlRate(graphql: GitHubBudget): GitHubRate | undefined {
  return graphql.rates.find((rate) => rate.resource === "graphql");
}

/**
 * The limit DevHub waits out now, if any: one GitHub said to, or GraphQL's
 * points used up until they reset. REST's used up holds nothing until a
 * request is refused for it: a 304 spends none, and most of what DevHub asks
 * of REST is one.
 */
export function holdOn(
  { hold, rates }: GitHubBudget,
  now: number,
): GitHubHold | undefined {
  if (hold !== undefined && hold.until > now) return hold;
  const spent = rates.find(
    (rate) => rate.resource === "graphql" && rateSpent(rate, now),
  );
  return spent && usedUp("graphql", spent.resetAt);
}

/** Whether nothing of a rate is left until it resets. */
export function rateSpent(
  { remaining, resetAt }: Pick<GitHubRate, "remaining" | "resetAt">,
  now: number,
): boolean {
  return remaining === 0 && resetAt > now;
}

/** `api`'s budget is spent until `until`. */
export function usedUp(api: GitHubApi, until: number): GitHubHold {
  const name = GITHUB_API_NAMES[api];
  return {
    until,
    reason: {
      message: `GitHub's ${name} rate limit is used up until it resets`,
      shown: `GitHub の ${name} の利用枠を使い切りました`,
    },
  };
}

/** So little is left that polling waits for the reset: a hundred, or twenty more of the last query. */
export function rateLow(rate: GitHubRate, now: number): boolean {
  return (
    rate.remaining <= Math.max(100, (rate.cost ?? 0) * 20) && rate.resetAt > now
  );
}

/** What is left of a rate, as a share of the whole. */
export function rateShare(rate: GitHubRate): number {
  return rate.limit > 0 ? rate.remaining / rate.limit : 1;
}

/** The same as a whole percent, as it is read. */
export const ratePercent = (rate: GitHubRate): string =>
  `${String(Math.round(rateShare(rate) * 100))}%`;

/** How many times slower to poll as a rate runs down: 1 while at least half is left. */
export function slowdown(rate: GitHubRate): number {
  const share = rateShare(rate);
  return share < 0.1 ? 4 : share < 0.25 ? 2 : share < 0.5 ? 1.5 : 1;
}

/** Why an API has no budget to claim now. */
export interface GitHubLimited {
  readonly reason: Reason;
  /** When the failure that said so came. */
  readonly at?: number;
  /** Until when DevHub waits (`holdOn`). */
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
  api: GitHubBudget,
  now: number,
): GitHubLimited | undefined {
  const hold = holdOn(api, now);
  if (hold !== undefined) return hold;
  const failure = api.lastFailure;
  if (failure?.rateLimited === true && apiFailing(api))
    return { reason: failure.reason, at: failure.at };
  return undefined;
}

/** What one resource's reading is worth now. */
export function rateVerdict(
  api: GitHubBudget,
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
export function apiFailing(api: GitHubBudget): boolean {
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
  const reading = `${grouped(rate.remaining)} / ${grouped(rate.limit)} left, ${grouped(rate.used)} used, resets ${time(rate.resetAt)}`;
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
    limited.reason.message,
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
  const reading = `残り ${grouped(rate.remaining)} / ${grouped(rate.limit)}、使用 ${grouped(rate.used)}、${time(rate.resetAt)} にリセット`;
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
    limited.reason.shown,
    limited.until === undefined ? undefined : `${time(limited.until)} まで待機`,
  ]
    .filter((one) => one !== undefined)
    .join(": ");
}

/**
 * What GitHub is asked for first, until its answer is in: the cards the tasks
 * link, with no Project registered (nothing is searched), else a page of the
 * search for the open items assigned to the viewer.
 */
export type GitHubFirstReading =
  | { readonly of: "linked" }
  | { readonly of: "assigned"; readonly page: number };

/** `GitHubFirstReading` as `devhub --tell` says it. */
export function firstReadingWords(reading: GitHubFirstReading): string {
  return reading.of === "linked"
    ? "the cards the tasks link (no Project registered: nothing is searched; the first pass is not done: card events wait for it)"
    : `searching the open items assigned to me, page ${String(reading.page)} (the first full pass is not done: card events wait for it)`;
}

/** `firstReadingWords` as the orchestrator screen says it, in Japanese. */
export function firstReadingScreenWords(reading: GitHubFirstReading): string {
  return reading.of === "linked"
    ? "タスクがリンクするカード（Project が登録されていないため検索はしない）。読み終わるまで、カードの変化は届かない"
    : `自分に割り当てられたオープンな項目を検索中、${String(reading.page)} ページ目。読み終わるまで、カードの変化は届かない`;
}

/** How a request of a poll went: answered, failed, or still out. */
export type GitHubPollOutcome = "ok" | "failed" | "in_flight";
