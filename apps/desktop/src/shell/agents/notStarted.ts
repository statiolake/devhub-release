import type { WorkspaceId } from "../../model/ids";
import { workspaceById } from "../../ipc/snapshotReading";
import type { AgentWire, AppSnapshotWire } from "../../ipc/appShell";
import { launchWait } from "../../model/agentLaunchWords";
import { openingWait } from "../../model/workspaceOpeningWords";
import type { NotStarted } from "../conversation/ConversationSurface";

const LAUNCH_FAILED: NotStarted = {};

/** What an Agent's pane shows before it has started; undefined: it has. */
export function notStartedOf(
  agent: AgentWire,
  snapshot: AppSnapshotWire,
  workspaceId: WorkspaceId,
): NotStarted | undefined {
  switch (agent.launch?.kind) {
    case "under_way": {
      const workspace = workspaceById(snapshot, workspaceId);
      const { blank } = agent.launch;
      // It starts once its Workspace is open, so that is what it waits for.
      if (workspace?.state.kind === "under_way")
        return {
          wait: openingWait(workspace.label, workspace.state.step),
          blank,
        };
      const location = workspace?.location;
      return {
        wait: launchWait(
          agent.launch.step,
          agent.name,
          location?.kind === "ssh" ? location.host : undefined,
        ),
        blank,
      };
    }
    case "failed":
      return LAUNCH_FAILED;
    case undefined:
      return undefined;
  }
}
