import type { AgentGoal } from "./goal.js";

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
