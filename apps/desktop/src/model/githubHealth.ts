/** How GitHub's polling stands, in the words of the board and `orchestrator status`. */

import {
  type GitHubPollOutcome,
  apiLimited,
  rateVerdict,
  type GitHubBudgets,
  graphQlRate,
  rateLow,
  rateShare,
  slowdown,
} from "./githubBudget.js";

/** How GitHub polling stands, as the board and `orchestrator status` say it. */
type GitHubHealth = "active" | "idle" | "backing_off";

/**
 * The polling's health: its mode, except that an active one which last
 * failed, whose GitHub API refuses for a rate limit (`apiLimited`), or
 * whose live GraphQL budget is low, is backing off — with why, in the
 * person's words (the card draws it). A reading that is not
 * live (`rateVerdict`) is never read as budget.
 */
export function githubHealth(
  github: {
    readonly state: "active" | "idle";
    readonly problem?: string;
    readonly restPoll?: { readonly problem?: string };
    readonly apis?: GitHubBudgets;
  },
  now = Date.now(),
): { readonly health: GitHubHealth; readonly reason?: string } {
  if (github.state !== "active") return { health: github.state };
  if (github.problem !== undefined)
    return { health: "backing_off", reason: "「最後のエラー」を参照" };
  if (github.restPoll?.problem !== undefined)
    return {
      health: "backing_off",
      reason: "「最後のポーリング（REST）」を参照",
    };
  const apis = github.apis;
  if (apis === undefined) return { health: "active" };
  for (const [name, api] of [
    ["GraphQL", apis.graphql],
    ["REST", apis.rest],
  ] as const) {
    const limited = apiLimited(api, now);
    if (limited !== undefined)
      return {
        health: "backing_off",
        reason: `${name} のレート制限: ${limited.reason.shown}`,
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
        reason: `レート制限の残りがわずか（残り ${String(rate.remaining)}）`,
      };
    if (slowdown(rate) > 1)
      return {
        health: "backing_off",
        reason: `レート制限の残りが ${String(Math.round(rateShare(rate) * 100))}%。間隔を空けて取得`,
      };
  }
  return { health: "active" };
}

/**
 * The open items GitHub counted and its search did not give, as the GitHub
 * card and `orchestrator status` say them; undefined when it gave them all.
 */
export function notGivenWords(github: {
  readonly notGiven?: number;
}): string | undefined {
  return github.notGiven === undefined
    ? undefined
    : `GitHub の検索が返さなかった項目 ${String(github.notGiven)} 件 (前に読めたものはそのときの内容、ほかは未読。1 回の検索が返すのは 1,000 件まで。タスクにリンクすれば読む)`;
}

/**
 * The last and the next poll, as the GitHub card and `orchestrator
 * status` say them: the last request's send time and how it went, and when
 * the next is to be sent — never shown before the last: while one is out,
 * or when the next follows it at once, "right after this one".
 */
export function pollTimes(github: {
  readonly state: "active" | "idle";
  readonly lastAt?: number;
  readonly lastOutcome?: GitHubPollOutcome;
  readonly nextAt?: number;
}): {
  readonly last?: {
    readonly at: number;
    readonly outcome: "ok" | "failed" | "in flight";
  };
  /** A time, or `"right after this one"`. */
  readonly next?: number | "right after this one";
} {
  const { lastAt, lastOutcome, nextAt } = github;
  const last =
    lastAt === undefined
      ? undefined
      : {
          at: lastAt,
          outcome:
            lastOutcome === "in_flight"
              ? ("in flight" as const)
              : (lastOutcome ?? "ok"),
        };
  const next =
    github.state !== "active"
      ? undefined
      : lastOutcome === "in_flight"
        ? ("right after this one" as const)
        : nextAt === undefined
          ? undefined
          : lastAt !== undefined && nextAt <= lastAt
            ? ("right after this one" as const)
            : nextAt;
  return {
    ...(last === undefined ? {} : { last }),
    ...(next === undefined ? {} : { next }),
  };
}
