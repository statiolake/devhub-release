/**
 * The order the Sidebar draws the Workspaces in, for whoever goes by it:
 * the snapshot the pages are sent, the chords, and where a close lands.
 */

import type { AgentId, WorkspaceId } from "./ids.js";
import type { AppSnapshot, WorkspaceSnapshot } from "./appModel.js";
import { orderWorkspaces } from "./workspaceOrder.js";
import {
  sidebarOrder,
  sidebarWorkspaces,
  type SidebarSections,
} from "./sidebarOrder.js";

/**
 * Which repository a workspace is a checkout of, as its main worktree's path:
 * git's answer, so main hands it in. Undefined for a folder that is not a
 * repository or one whose git has not been read yet.
 */
export type RepositoryOf = (workspaceId: WorkspaceId) => string | undefined;

/**
 * Whether the person is in direct talk with an Agent: the orchestrator's to
 * know, not the model's, so main hands it in, as `repositoryOf` is.
 */
export type DirectOf = (agentId: AgentId) => boolean;

/** The person's arrangement over the automatic rule (`model/workspaceOrder.ts`). */
export function drawnWorkspaces(
  snapshot: AppSnapshot,
  repositoryOf: RepositoryOf,
): readonly WorkspaceSnapshot[] {
  return orderWorkspaces(
    snapshot.workspaces,
    (workspace) => repositoryOf(workspace.id),
    snapshot.workspaceOrder,
  );
}

/** What the chords walk (`main/shell/chords.ts`) and what a close lands by. */
export function drawnSidebar(
  snapshot: AppSnapshot,
  repositoryOf: RepositoryOf,
  directOf: DirectOf,
): SidebarSections<WorkspaceId> {
  const { scratch, orchestrator, managed, rows } = sidebarWorkspaces({
    workspaces: drawnWorkspaces(snapshot, repositoryOf).map((workspace) => ({
      ...workspace,
      agents: workspace.agents.map((agent) => ({
        managed: agent.managed,
        direct: directOf(agent.id),
      })),
    })),
    scratchWorkspaceId: snapshot.scratchWorkspaceId,
    orchestratorWorkspaceId: snapshot.orchestratorWorkspaceId,
  });
  return {
    scratch: scratch.id,
    orchestrator: orchestrator?.id,
    managed: managed.map(({ id }) => id),
    rows: rows.map(({ id }) => id),
  };
}

/** Every Workspace, for where a close lands (`DrawnOrder` in `coordinator.ts`). */
export function drawnWorkspaceOrder(
  snapshot: AppSnapshot,
  repositoryOf: RepositoryOf,
  directOf: DirectOf,
): readonly WorkspaceId[] {
  const listed = sidebarOrder(drawnSidebar(snapshot, repositoryOf, directOf));
  // The order names every open Workspace (`AppModel.tabs`): one nobody listed
  // — the orchestrator opened it by itself — stands last, after the rows.
  const shown = new Set(listed);
  return [
    ...listed,
    ...drawnWorkspaces(snapshot, repositoryOf)
      .map((workspace) => workspace.id)
      .filter((id) => !shown.has(id)),
  ];
}
