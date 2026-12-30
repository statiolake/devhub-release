/**
 * GitHub's budget: what its answers said of one of its APIs, and every rule on
 * it. Made and kept in `main/shell/githubHttp.ts`; the clients ask it before
 * they send, the poller paces itself by it, and the GitHub card and
 * `orchestrator status` judge it as they say it (`docs/orchestrator.md`,
 * "What DevHub reads from GitHub").
 *
 * **A reading is only as good as the last request.** GitHub says where a budget
 * stands in the headers of each answer (`x-ratelimit-*`); a request that got no
 * answer (the network, a limit waited out) says nothing, and a reading kept
 * from the last success is then old news (`rateVerdict`).
 */

import { grouped } from "./amounts.js";
import { resetsAtWords } from "./clockTime.js";
import type { Reason } from "./refusal.js";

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

/** A request GitHub gave nothing for. */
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
  readonly lastFailure?: GitHubFailure & { readonly at: number };
  readonly rates: readonly GitHubRate[];
  /** The last limit GitHub said to wait out (`holdOn` says whether it still is). */
  readonly hold?: GitHubHold;
}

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

export function rateSpent(
  { remaining, resetAt }: Pick<GitHubRate, "remaining" | "resetAt">,
  now: number,
): boolean {
  return remaining === 0 && resetAt > now;
}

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

/** So little is left that polling waits for the reset. */
export function rateLow(rate: GitHubRate, now: number): boolean {
  return (
    rate.remaining <= Math.max(100, (rate.cost ?? 0) * 20) && rate.resetAt > now
  );
}

export function rateShare(rate: GitHubRate): number {
  return rate.limit > 0 ? rate.remaining / rate.limit : 1;
}

export const ratePercent = (rate: GitHubRate): string =>
  `${String(Math.round(rateShare(rate) * 100))}%`;

/** How many times slower to poll as a rate runs down. */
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
      readonly why: "reset" | "failed";
      readonly at: number;
    }
  | { readonly kind: "refused"; readonly limited: GitHubLimited };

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

export function apiFailing(api: GitHubBudget): boolean {
  const failure = api.lastFailure;
  return (
    failure !== undefined &&
    (api.lastOkAt === undefined || failure.at >= api.lastOkAt)
  );
}

/** `time` says a time (the card's clock, the CLI's ISO). */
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
  const reading = `残り ${grouped(rate.remaining)} / ${grouped(rate.limit)}、使用 ${grouped(rate.used)}、${resetsAtWords(time(rate.resetAt))}`;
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

/** What GitHub is asked for first, until its answer is in. */
export type GitHubFirstReading =
  | { readonly kind: "linked" }
  | { readonly kind: "assigned"; readonly page: number };

export function firstReadingWords(reading: GitHubFirstReading): string {
  return reading.kind === "linked"
    ? "the cards the tasks link (no Project registered: nothing is searched; the first pass is not done: card events wait for it)"
    : `searching the open items assigned to me, page ${String(reading.page)} (the first full pass is not done: card events wait for it)`;
}

/** What is read with no Project registered. */
export const LINKED_ARE_READ = "タスクがリンクするカードは読む";

export function firstReadingScreenWords(reading: GitHubFirstReading): string {
  const what =
    reading.kind === "linked"
      ? "タスクがリンクするカード（Project が登録されていないため検索はしない）"
      : `自分に割り当てられたオープンな項目を検索中、${String(reading.page)} ページ目`;
  return `${what}。読み終わるまで、カードの変化は届かない`;
}

export type GitHubPollOutcome = "ok" | "failed" | "in_flight";
