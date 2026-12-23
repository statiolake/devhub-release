/**
 * What is read off the snapshot by more than one part of the window.
 */

import type {
  AgentWire,
  AppSnapshotWire,
  WorkspaceWire,
} from "../ipc/appShell.js";

export function workspaceById(
  snapshot: AppSnapshotWire,
  workspaceId: string,
): WorkspaceWire | undefined {
  return snapshot.workspaces.find((workspace) => workspace.id === workspaceId);
}

/** The Agent with this id, in whichever Workspace it is. */
export function agentById(
  snapshot: AppSnapshotWire,
  agentId: string | undefined,
): AgentWire | undefined {
  for (const workspace of snapshot.workspaces)
    for (const agent of workspace.agents)
      if (agent.id === agentId) return agent;
  return undefined;
}

/**
 * Whether the Orchestrator's row is on screen with no Workspace of its own to
 * show: the board and Start are drawn alone.
 */
export function boardAlone({
  selection,
  showing,
}: Pick<AppSnapshotWire, "selection" | "showing">): boolean {
  return selection.context.kind === "orchestrator" && showing === undefined;
}
