import { addRunningAgent, claude } from "./agents.testKit.js";
import {
  AppModel,
  type AgentSnapshot,
  type AppSnapshot,
  type WorkspaceSnapshot,
} from "./appModel.js";
import type { AgentId, WorkspaceId } from "./ids.js";
import { localWorkspace } from "./workspaces.testKit.js";

/** Idle. */
export function anAgentSnapshot(
  id: AgentId,
  workspaceId: WorkspaceId,
  over: Partial<AgentSnapshot> = {},
): AgentSnapshot {
  const model = new AppModel(localWorkspace("/w", workspaceId));
  addRunningAgent(model, workspaceId, id, claude);
  return { ...model.snapshot().workspaces[0]!.agents[0]!, ...over };
}

/** On this machine, with no Agents. */
export const aWorkspaceSnapshot = (
  id: WorkspaceId,
  path: string,
  over: Partial<WorkspaceSnapshot> = {},
): WorkspaceSnapshot => ({
  ...new AppModel(localWorkspace(path, id)).snapshot().workspaces[0]!,
  ...over,
});

/** The first of `workspaces` is its Scratch. */
export const anAppSnapshot = (
  workspaces: readonly WorkspaceSnapshot[],
  over: Partial<AppSnapshot> = {},
): AppSnapshot => ({
  ...new AppModel(localWorkspace("/w", workspaces[0]!.id)).snapshot(),
  workspaces,
  ...over,
});
