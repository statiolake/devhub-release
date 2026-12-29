/** A whole one of what `model/githubBudget.ts` declares, for the tests that make them. */

import type { GitHubRate } from "./githubBudget.js";

/** A whole `GitHubRate`: a test names what its case is about. */
export const aGitHubRate = (over: Partial<GitHubRate> = {}): GitHubRate => ({
  resource: "core",
  limit: 5000,
  remaining: 0,
  used: 1,
  resetAt: 0,
  readAt: 0,
  ...over,
});
