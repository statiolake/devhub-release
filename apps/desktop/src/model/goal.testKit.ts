/** A whole one of what `model/goal.ts` declares, for the tests that make them. */

import type { AgentGoal } from "./goal.js";

/** A whole `AgentGoal`: a test names what its case is about. */
export const anAgentGoal = (over: Partial<AgentGoal> = {}): AgentGoal => ({
  objective: "ship it",
  status: "active",
  tokensUsed: undefined,
  tokenBudget: undefined,
  timeUsedSeconds: undefined,
  checks: undefined,
  lastReason: undefined,
  ...over,
});
