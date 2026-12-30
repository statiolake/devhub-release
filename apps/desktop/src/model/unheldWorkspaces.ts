/**
 * What holds a Workspace open (`docs/window-and-pages.md`, "What holds a
 * Workspace open"). Being the orchestrator's (`managed`) does not.
 *
 * One nothing holds is closed by `main/shell/unheldWorkspaces.ts`.
 */

import {
  sidebarWorkspaces,
  type SidedAgent,
  type SidedWorkspace,
  type SidebarPlaces,
} from "./sidebarOrder.js";

export interface HeldWorkspace extends SidedWorkspace {
  readonly agents: readonly SidedAgent[];
}

export function unheldWorkspaces<W extends HeldWorkspace>(
  places: SidebarPlaces<W>,
): readonly W[] {
  const sides = sidebarWorkspaces(places);
  const held = new Set<W>([sides.scratch, ...sides.rows]);
  if (sides.orchestrator !== undefined) held.add(sides.orchestrator);
  return places.workspaces.filter(
    (workspace) => !held.has(workspace) && workspace.agents.length === 0,
  );
}
