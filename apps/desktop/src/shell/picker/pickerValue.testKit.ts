/**
 * What a sheet of the picker's page is given (`usePicker`): no model yet, no
 * Agent profiles, a search that found nothing, and a machine with no other
 * folders, branches or SSH hosts to offer. A test answers what it is about;
 * anything else a sheet asks is refused (`fakeOf`).
 */

import { vi } from "vitest";
import { fakeOf } from "../../model/fake.testKit";
import type { PickerValue, WorkspaceSearch } from "./PickerContext";
import { aSessionId } from "../../model/ids.testKit";
import type { WorkspaceId } from "../../model/ids";
import type { PastSession } from "../../model/pastSession";

/** A search that asked one source and found nothing. */
export const aWorkspaceSearch = (
  over: Partial<WorkspaceSearch> = {},
): WorkspaceSearch => ({
  candidates: [],
  busy: false,
  sourceCount: 1,
  leftOut: 0,
  unanswered: undefined,
  start: vi.fn().mockResolvedValue(undefined),
  cancel: vi.fn().mockResolvedValue(undefined),
  ...over,
});

export function aPickerValue(
  answers: Parameters<typeof fakeOf<PickerValue>>[1],
): PickerValue {
  return fakeOf<PickerValue>("PickerValue", {
    state: undefined,
    agentProfiles: undefined,
    pendingConfirmation: undefined,
    workspaceSearch: aWorkspaceSearch(),
    selectWorkspacePicker: vi.fn(),
    chooseWorkspaceFolder: vi.fn(),
    listSelectionBranches: vi.fn().mockResolvedValue(undefined),
    listSshHosts: vi.fn().mockResolvedValue([]),
    openSshWorkspace: vi.fn(),
    reportFailure: vi.fn(),
    ...answers,
  });
}

/** `sessions` as `profile`'s, in the order given; no other profile has any. */
export const pastSessions = (
  profile: string,
  ...sessions: readonly (Omit<PastSession, "id" | "resumableHere"> & {
    readonly id: string;
  })[]
) =>
  vi.fn<PickerValue["listAgentSessions"]>((_place, profileId) =>
    Promise.resolve(
      profileId !== profile
        ? []
        : sessions.map((one) => ({
            ...one,
            id: aSessionId(one.id),
            resumableHere: true,
          })),
    ),
  );

/** The page's state with one Workspace open: `root`, on this machine, with no Agent. */
export const oneWorkspaceOpen = (id: WorkspaceId, root: string) => ({
  status: "ready" as const,
  snapshot: {
    workspaces: [
      { id, location: { kind: "local" as const }, root, agents: [] },
    ],
  },
});
