import type { WorkspaceWire } from "../../../ipc/appShell";
import { workspaceId, type WorkspaceId } from "../../../model/ids";

/**
 * Scratch, as tests draw it: today's daily folder, an ordinary Workspace that
 * the snapshot names in `scratchWorkspaceId`. Every snapshot has one, so every
 * fixture that renders the Sidebar starts its `workspaces` with it. Its id
 * is of the shape the model makes, never the word a person types for it.
 */
export const SCRATCH_ID: WorkspaceId = workspaceId(
  "0f6b1c52-7a3d-4e18-9c40-5d2e8f7a6b31",
);

export function scratchWorkspace(
  overrides: Partial<WorkspaceWire> = {},
): WorkspaceWire {
  return {
    id: SCRATCH_ID,
    label: "Scratch",
    location: { kind: "local" },
    root: "/home/example/junk/20260923",
    displayRoot: "~/junk/20260923",
    key: "/home/example/junk/20260923",
    state: { kind: "available" },
    close: { kind: "idle" },
    canCreateAgent: true,
    pinned: true,
    agents: [],
    ...overrides,
  } as unknown as WorkspaceWire;
}

/** Scratch selected: what `{ kind: "global" }` used to spell. */
export const ON_SCRATCH = {
  kind: "workspace",
  workspaceId: SCRATCH_ID,
} as const;
