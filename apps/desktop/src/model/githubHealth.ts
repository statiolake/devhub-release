/** How GitHub's polling stands, in the words of the board and `orchestrator status`. */

import type { ProjectSeen } from "./github.js";
import {
  type GitHubPollOutcome,
  apiLimited,
  rateVerdict,
  type GitHubBudgets,
  graphQlRate,
  rateLow,
  ratePercent,
  slowdown,
  GITHUB_API_NAMES,
  type GitHubFirstReading,
} from "./githubBudget.js";
import { grouped } from "./amounts.js";

/** Two rows of the GitHub card that its other rows point at. */
export const LAST_ERROR_ROW = "最後のエラー";
export const LAST_REST_ROW = "最後のポーリング（REST）";
export const SEE_LAST_ERROR = `「${LAST_ERROR_ROW}」を参照`;

/**
 * A round of REST's change detection (`GitHubFreshness`). `problem` is its own
 * or, while it is out, that of the one before.
 */
export interface FreshnessRound {
  readonly at: number;
  readonly outcome: GitHubPollOutcome;
  readonly problem?: string;
}

/**
 * How GitHub stands: DevHub's polling of it, and how each of its APIs answers.
 * Made anew at each reading (`GitHubItemSource.state`, with the APIs' budgets
 * `GitHubStatus.standing` adds) and never kept.
 */
export interface GitHubStanding {
  /** `active` while an orchestrator runs, in every mode. */
  readonly state: "active" | "idle";
  /** When the last request was sent (ms since the epoch). */
  readonly lastAt?: number;
  /** How it went; `problem` says why it failed. */
  readonly lastOutcome?: GitHubPollOutcome;
  /** When the next request is to be sent, while active. */
  readonly nextAt?: number;
  readonly restPoll?: FreshnessRound;
  /** Raw times only: what is stale is judged when it is shown (`rateVerdict`). */
  readonly apis?: GitHubBudgets;
  /**
   * The open Issues and pull requests of the Projects assigned to the
   * viewer (the population), once read in full.
   */
  readonly assigned?: number;
  /**
   * How many more open items assigned to the viewer GitHub's search counted
   * and did not give (`notGivenWords`).
   */
  readonly notGiven?: number;
  /**
   * The registered Projects (`[orchestrator.github] projects`). Always sent:
   * empty is "no Project registered", which every reader says.
   */
  readonly boards: readonly ProjectSeen[];
  /**
   * What went wrong at the last request of the polling (REST's rounds say
   * their own, `restPoll`), each complaint saying where it is
   * from (`Project acme/7: …`, `プルリクエストの詳細: …`) in GitHub's
   * words.
   */
  readonly problem?: string;
  /** Since when `problem` has been so. */
  readonly problemAt?: number;
  /** What is being read while the population is not known. */
  readonly reading?: GitHubFirstReading;
}

/** Before main has said how GitHub stands. */
export const GITHUB_IDLE: GitHubStanding = { state: "idle", boards: [] };

type GitHubHealth = "active" | "idle" | "backing_off";

/** `reason`: why it is backing off, in the person's words. */
export function githubHealth(
  github: Pick<GitHubStanding, "state" | "problem" | "restPoll" | "apis">,
  now: number,
): { readonly health: GitHubHealth; readonly reason?: string } {
  if (github.state !== "active") return { health: github.state };
  if (github.problem !== undefined)
    return { health: "backing_off", reason: SEE_LAST_ERROR };
  if (github.restPoll?.problem !== undefined)
    return {
      health: "backing_off",
      reason: `「${LAST_REST_ROW}」を参照`,
    };
  const apis = github.apis;
  if (apis === undefined) return { health: "active" };
  for (const api of ["graphql", "rest"] as const) {
    const limited = apiLimited(apis[api], now);
    if (limited !== undefined)
      return {
        health: "backing_off",
        reason: `${GITHUB_API_NAMES[api]} のレート制限: ${limited.reason.shown}`,
      };
  }
  const rate = graphQlRate(apis.graphql);
  if (
    rate !== undefined &&
    rateVerdict(apis.graphql, rate, now).kind === "live"
  ) {
    if (rateLow(rate, now))
      return {
        health: "backing_off",
        reason: `レート制限の残りがわずか（残り ${grouped(rate.remaining)}）`,
      };
    if (slowdown(rate) > 1)
      return {
        health: "backing_off",
        reason: `レート制限の残りが ${ratePercent(rate)}。間隔を空けて取得`,
      };
  }
  return { health: "active" };
}

export function notGivenWords(
  github: Pick<GitHubStanding, "notGiven">,
): string | undefined {
  return github.notGiven === undefined
    ? undefined
    : `GitHub の検索が返さなかった項目 ${String(github.notGiven)} 件 (前に読めたものはそのときの内容、ほかは未読。1 回の検索が返すのは 1,000 件まで。タスクにリンクすれば読む)`;
}

type NextPoll =
  | { readonly kind: "at"; readonly at: number }
  | { readonly kind: "atOnce" };

/**
 * The last and the next poll, as the GitHub card and `orchestrator
 * status` say them: the last request's send time and how it went, and when
 * the next is to be sent — never shown before the last: while one is out,
 * or when the next follows it at once, `atOnce`.
 */
export function pollTimes(
  github: Pick<GitHubStanding, "state" | "lastAt" | "lastOutcome" | "nextAt">,
): {
  readonly last?: Omit<FreshnessRound, "problem">;
  readonly next?: NextPoll;
} {
  const { lastAt, lastOutcome, nextAt } = github;
  const last =
    lastAt === undefined
      ? undefined
      : { at: lastAt, outcome: lastOutcome ?? "ok" };
  const next: NextPoll | undefined =
    github.state !== "active"
      ? undefined
      : lastOutcome === "in_flight"
        ? { kind: "atOnce" }
        : nextAt === undefined
          ? undefined
          : lastAt !== undefined && nextAt <= lastAt
            ? { kind: "atOnce" }
            : { kind: "at", at: nextAt };
  return {
    ...(last === undefined ? {} : { last }),
    ...(next === undefined ? {} : { next }),
  };
}
