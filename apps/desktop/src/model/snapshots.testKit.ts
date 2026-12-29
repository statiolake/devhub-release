/** What a model says of itself (`AppModel.snapshot`), for a test of what reads it: whole, made by a model. */

import { addRunningAgent, claude } from "./agents.testKit.js";
import {
  AppModel,
  type AgentSnapshot,
  type AppSnapshot,
  type WorkspaceSnapshot,
} from "./appModel.js";
import type { AgentId, WorkspaceId } from "./ids.js";
import { localWorkspace } from "./workspaces.testKit.js";

/** An idle Claude Agent of `workspace`, but for what is said `over` it. */
export function anAgentSnapshot(
  id: AgentId,
  workspace: WorkspaceId,
  over: Partial<AgentSnapshot> = {},
): AgentSnapshot {
  const model = new AppModel(localWorkspace("/w", workspace));
  addRunningAgent(model, workspace, id, claude);
  return { ...model.snapshot().workspaces[0]!.agents[0]!, ...over };
}

/** A Workspace of no Agents at `path` on this machine, but for what is said `over` it. */
export const aWorkspaceSnapshot = (
  id: WorkspaceId,
  path: string,
  over: Partial<WorkspaceSnapshot> = {},
): WorkspaceSnapshot => ({
  ...new AppModel(localWorkspace(path, id)).snapshot().workspaces[0]!,
  ...over,
});

/** A model of `workspaces`, the first of them its Scratch. */
export const anAppSnapshot = (
  workspaces: readonly WorkspaceSnapshot[],
  over: Partial<AppSnapshot> = {},
): AppSnapshot => ({
  ...new AppModel(localWorkspace("/w", workspaces[0]!.id)).snapshot(),
  workspaces,
  ...over,
});
