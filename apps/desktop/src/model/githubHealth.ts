/** How GitHub's polling stands, in the words of the board and `orchestrator status`. */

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

/** Two rows of the GitHub card that its other rows point at. */
export const LAST_ERROR_ROW = "最後のエラー";
export const LAST_REST_ROW = "最後のポーリング（REST）";
export const SEE_LAST_ERROR = `「${LAST_ERROR_ROW}」を参照`;

/** A round of REST's change detection: when it began, how it ended, and what stands wrong (`problem`), from it or, while it is out, from the one before. */
export interface FreshnessRound {
  readonly at: number;
  readonly outcome: GitHubPollOutcome;
  readonly problem?: string;
}

/** A registered Project (`OWNER/NUMBER`), with the title GitHub gave it. */
export interface ProjectSeen {
  readonly ref: string;
  readonly title?: string;
}

/**
 * How GitHub stands: DevHub's polling of it, and how each of its APIs answers.
 * Made anew at each reading (`GitHubItemSource.state`, with the APIs' budgets
 * `GitHubStatus.standing` adds) and never kept. A state of its own, not a part
 * of the board: its times and counts move with every request, and the board is
 * the same as before when only they moved.
 */
export interface GitHubStanding {
  /**
   * Polling: `active` while an orchestrator runs, in every mode (off pauses
   * what DevHub does, not what it reads); `idle` with no orchestrator.
   */
  readonly state: "active" | "idle";
  /** When the last request was sent (ms since the epoch). */
  readonly lastAt?: number;
  /** How it went: answered, failed (`problem` says why), or still out. */
  readonly lastOutcome?: GitHubPollOutcome;
  /**
   * When the next request is to be sent, while active; never before
   * `lastAt` (`pollTimes` says both).
   */
  readonly nextAt?: number;
  /**
   * REST's last round of change detection (`GitHubFreshness`): when it
   * began, how it ended, and what stands wrong with it (`problem`), which a
   * round still out keeps from the one before.
   */
  readonly restPoll?: FreshnessRound;
  /**
   * How each of GitHub's APIs stands, as DevHub's requests of it left it
   * (every caller's: the Workspace watcher's too). Raw times only: what
   * is stale is judged when it is shown (`model/githubBudget.ts`).
   */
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
   * The registered Projects (`[orchestrator.github] projects`,
   * `OWNER/NUMBER`), with their title when DevHub has one. Always
   * sent: empty is "no Project registered", which every reader says.
   */
  readonly boards: readonly ProjectSeen[];
  /**
   * What went wrong at the last request of the polling (REST's rounds say
   * their own, `restPoll`), each complaint saying where it is
   * from (`Project acme/7: …`, `pull request details: …`) in GitHub's
   * words.
   */
  readonly problem?: string;
  /** Since when `problem` has been so. */
  readonly problemAt?: number;
  /**
   * While the population is not known: what is being read, which each
   * reader says in its words (`firstReadingWords`).
   */
  readonly reading?: GitHubFirstReading;
}

/** How GitHub stands before main has said it: nothing is polled. */
export const GITHUB_IDLE: GitHubStanding = { state: "idle", boards: [] };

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
  github: Pick<GitHubStanding, "state" | "problem" | "restPoll" | "apis">,
  now = Date.now(),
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
        reason: `レート制限の残りがわずか（残り ${String(rate.remaining)}）`,
      };
    if (slowdown(rate) > 1)
      return {
        health: "backing_off",
        reason: `レート制限の残りが ${ratePercent(rate)}。間隔を空けて取得`,
      };
  }
  return { health: "active" };
}

/**
 * The open items GitHub counted and its search did not give, as the GitHub
 * card and `orchestrator status` say them; undefined when it gave them all.
 */
export function notGivenWords(
  github: Pick<GitHubStanding, "notGiven">,
): string | undefined {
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
export function pollTimes(
  github: Pick<GitHubStanding, "state" | "lastAt" | "lastOutcome" | "nextAt">,
): {
  readonly last?: {
    readonly at: number;
    readonly outcome: GitHubPollOutcome;
  };
  /** A time, or `"right after this one"`. */
  readonly next?: number | "right after this one";
} {
  const { lastAt, lastOutcome, nextAt } = github;
  const last =
    lastAt === undefined
      ? undefined
      : { at: lastAt, outcome: lastOutcome ?? "ok" };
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
