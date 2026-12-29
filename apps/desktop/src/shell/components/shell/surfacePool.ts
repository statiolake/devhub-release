import { agentSurfaceKey } from "../../../ipc/terminal";
import type { AppSnapshotWire } from "../../../ipc/appShell";
import type { AgentPresentation } from "../../../model/agentProfile";
import { beingClosed } from "../../../model/close";
import type { WorkspaceId, AgentId } from "../../../model/ids";

/** One mounted Agent pane: what the pool needs to keep it, and its label. */
export interface PooledSurface {
  readonly key: string;
  readonly agentId: AgentId;
  /** The Workspace the Agent is in. */
  readonly workspaceId: WorkspaceId;
  readonly label: string;
  /** Which surface the pane is: a terminal, or a conversation. Fixed at launch. */
  readonly presentation: AgentPresentation;
}

/**
 * Every Agent pane that exists right now.
 *
 * All of them are mounted, and the selection decides which one is on screen.
 * There is no cheaper set to keep: these are the Agents the person started, and
 * an Agent parked off screen keeps its attachment and its scrollback rather
 * than paying to reconnect when it comes back.
 *
 * A pane outlives the selection but not its subject: an Agent that is no longer
 * running, or whose Workspace is closing, drops out of this map and so out of
 * the pool, which releases what it held instead of parking it.
 *
 * Neither the Editor nor a terminal pane is here: each is a region of the
 * window's document of its own (`window/ShellDocument.tsx`), so an Agent's
 * pane is the only Surface this pool keeps.
 */
export function runningAgentSurfaces(
  snapshot: AppSnapshotWire,
): ReadonlyMap<string, PooledSurface> {
  const surfaces = new Map<string, PooledSurface>();
  for (const workspace of snapshot.workspaces) {
    // One that is not open has its Agents' panes: each waits there for it.
    if (workspace.state.kind === "unavailable") continue;
    for (const agent of workspace.agents) {
      if (beingClosed(agent)) continue;
      const key = agentSurfaceKey(agent.id);
      surfaces.set(key, {
        key,
        agentId: agent.id,
        workspaceId: workspace.id,
        label: agent.name,
        presentation: agent.presentation,
      });
    }
  }
  return surfaces;
}
