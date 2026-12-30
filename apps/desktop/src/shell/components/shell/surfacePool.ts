import { agentSurfaceKey } from "../../../ipc/terminal";
import type { AppSnapshotWire } from "../../../ipc/appShell";
import type { AgentPresentation } from "../../../model/agentProfile";
import { beingClosed } from "../../../model/close";
import type { WorkspaceId, AgentId } from "../../../model/ids";

export interface PooledSurface {
  readonly key: string;
  readonly agentId: AgentId;
  readonly workspaceId: WorkspaceId;
  /** Fixed at launch. */
  readonly presentation: AgentPresentation;
}

/**
 * Every Agent pane that exists right now, all of them mounted: an Agent off
 * screen keeps its attachment and its scrollback rather than paying to
 * reconnect when it comes back. One that is no longer running, or whose
 * Workspace is closing, drops out, which releases what its pane held.
 */
export function runningAgentSurfaces(
  snapshot: AppSnapshotWire,
): ReadonlyMap<string, PooledSurface> {
  const surfaces = new Map<string, PooledSurface>();
  for (const workspace of snapshot.workspaces) {
    if (workspace.state.kind === "unavailable") continue;
    for (const agent of workspace.agents) {
      if (beingClosed(agent)) continue;
      const key = agentSurfaceKey(agent.id);
      surfaces.set(key, {
        key,
        agentId: agent.id,
        workspaceId: workspace.id,
        presentation: agent.presentation,
      });
    }
  }
  return surfaces;
}
