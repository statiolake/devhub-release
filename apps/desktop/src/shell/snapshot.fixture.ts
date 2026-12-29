import type { AppSnapshotWire } from "../ipc/appShell";
import {
  ON_SCRATCH,
  SCRATCH_ID,
  scratchWorkspace,
} from "../ipc/appShell.testKit";

/**
 * What main sends a page that has nothing to say of but Scratch, which is
 * selected, and what `given` says instead. A Workspace or an Agent in it may be
 * said by the fields the test reads alone.
 */
export function bareSnapshot(
  given: { readonly [K in keyof AppSnapshotWire]?: unknown } = {},
): AppSnapshotWire {
  return {
    revision: 1,
    readiness: "ready",
    selection: { context: ON_SCRATCH },
    sidebar: { width: 248 },
    smartButtons: {},
    scratchWorkspaceId: SCRATCH_ID,
    workspaces: [scratchWorkspace()],
    ...given,
  } as AppSnapshotWire;
}
