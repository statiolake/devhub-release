import type { GitHubRate } from "./githubBudget.js";

export const aGitHubRate = (over: Partial<GitHubRate> = {}): GitHubRate => ({
  resource: "core",
  limit: 5000,
  remaining: 0,
  used: 1,
  resetAt: 0,
  readAt: 0,
  ...over,
});
