/** A whole one of what `model/taskAgents.ts` declares, for the tests that make them. */

import type { TaskAgent } from "./taskAgents.js";

/** A whole `TaskAgent`: a test names what its case is about. */
export const aTaskAgent = (
  over: Pick<TaskAgent, "agentId"> & Partial<TaskAgent>,
): TaskAgent => ({
  name: "a",
  sessions: [],
  boundAt: 0,
  ...over,
});
