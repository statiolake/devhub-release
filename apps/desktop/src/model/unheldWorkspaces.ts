/**
 * What holds a Workspace open (`docs/window-and-pages.md`, "What holds a
 * Workspace open"): it is Scratch or the Orchestrator row's own, it is among
 * the person's rows of the Sidebar, or an Agent is in it. Whether it is among
 * those rows is the Sidebar's own fact (`sidebarWorkspaces`), read here, never
 * restated. Being the orchestrator's (`managed`) does not hold it.
 *
 * One nothing holds is closed by `main/shell/unheldWorkspaces.ts`.
 */

import {
  sidebarWorkspaces,
  type SidedAgent,
  type SidedWorkspace,
  type SidebarPlaces,
} from "./sidebarOrder.js";

/** Of a Workspace, what the rule reads: what the Sidebar draws it by. */
export interface HeldWorkspace extends SidedWorkspace {
  readonly agents: readonly SidedAgent[];
}

/** The Workspaces nothing holds open now, in the order given. */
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
