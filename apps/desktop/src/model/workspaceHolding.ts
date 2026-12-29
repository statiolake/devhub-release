/** The Workspace of `workspaces` the Agent `agentId` is in: an Agent is in one. */

import type { AgentId } from "./ids.js";
export function workspaceHolding<
  One extends { readonly agents: readonly { readonly id: string }[] },
>(workspaces: readonly One[], agentId: AgentId | undefined): One | undefined {
  return workspaces.find((one) =>
    one.agents.some((agent) => agent.id === agentId),
  );
}
