/** What the tests of the actions on an Agent's branch are given. */

import type { SmartButtonRepository } from "./agentActions.js";

/** A repository on a feature branch with nothing to do: a test names what its case is about. */
export const aCleanBranch = (
  over: Partial<SmartButtonRepository> = {},
): SmartButtonRepository => ({
  branch: "feature/128-tidy",
  defaultBranch: "main",
  dirty: false,
  ahead: 0,
  ...over,
});
