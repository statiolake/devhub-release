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
 * Which repository a workspace is a checkout of, as its main worktree's path.
 *
 * git's answer, and the only thing the order needs from outside the model —
 * `undefined` for a folder that is not a repository or one whose git has not
 * been read yet. Main hands it in: see `workspaceOrder.ts`.
 */
export type RepositoryOf = (workspaceId: WorkspaceId) => string | undefined;

/**
 * Whether the person is in direct talk with an Agent (`AgentWire.direct`).
 * The orchestrator's to know, not the model's, so main hands it in, as
 * `repositoryOf` is: what the Sidebar draws and the order a close lands in
 * both read it.
 */
export type DirectOf = (agentId: AgentId) => boolean;

/**
 * The Workspaces in the order the Sidebar draws them.
 *
 * The person's arrangement over the automatic rule (`model/workspaceOrder.ts`),
 * read with git's answer about which folders are checkouts of one repository.
 * The model carries the arrangement and does not know git, so the order is
 * worked out here, where the two meet, and nowhere else: the projection is put
 * in it, and so is what a Workspace's close lands on (`drawnWorkspaceOrder`).
 */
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

/**
 * The Sidebar's sections (`sidebarWorkspaces`) of the Workspaces as drawn,
 * each by its id: what the chords walk (`main/shell/chords.ts`) and what a
 * close lands by, over the order the projection is sent in.
 */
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

/**
 * Every Workspace as the Sidebar lists it: the Orchestrator row's, when
 * there is one, then Scratch, then the rows as drawn.
 *
 * What the model is told when it has to repair the selection after a
 * Workspace's removal (`DrawnOrder` in `coordinator.ts`), so that the row the
 * close lands on is the row `Cmd+Q N` would have stepped to: the chords walk
 * the same sections (`drawnSidebar`).
 */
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
