import type { TaskAgent } from "./taskAgents.js";

export const aTaskAgent = (
  over: Pick<TaskAgent, "agentId"> & Partial<TaskAgent>,
): TaskAgent => ({
  name: "a",
  sessions: [],
  boundAt: 0,
  ...over,
});
