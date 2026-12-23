/**
 * What a sheet about one Agent is drawn over (`PickerProvider`): a Workspace
 * with that Agent in it, and the window's bridge as the preload puts it there.
 */

import { agentProfileId } from "../../model/ids";
import { workspaceRoot } from "../../model/location";
import { anAgentId, aWorkspaceId } from "../../model/ids.testKit";
import type {
  AgentWire,
  AppOutcomeWire,
  AppSnapshotWire,
} from "../../ipc/appShell";
import { EMPTY_BOARD } from "../../ipc/orchestratorBoard";
import type { ShellBridge } from "../../ipc/contract";
import {
  SCRATCH_ID,
  scratchWorkspace,
} from "../components/sidebar/scratch.fixture";
import { stands } from "../state.fixture";

export const AGENT_ID = anAgentId("5d7fd0e2-2a0e-4a2b-9f3e-9a1a0a0b1c2d");
export const WORKSPACE_ID = aWorkspaceId(
  "63752e9f-c93d-4d49-87f0-70f352eea8b0",
);

/** The Agent a sheet is about: Claude at work, with what a case says of it. */
export function agentWire(given: Partial<AgentWire> = {}): AgentWire {
  return {
    id: AGENT_ID,
    workspaceId: WORKSPACE_ID,
    name: "claude 1",
    profile: {
      id: agentProfileId("claude"),
      kind: "claude",
      chosenModel: undefined,
    },
    presentation: "gui",
    ordinal: 1,
    drawn: { status: "working", unread: undefined },
    named: false,
    meta: {},
    managed: false,
    failure: undefined,
    draftEnds: undefined,
    launch: undefined,
    activity: undefined,
    close: { kind: "idle" },
    automaticActions: [],
    ...given,
  };
}

/** The Workspace on screen, with `agents` in it. */
export function snapshotOf(agents: readonly AgentWire[]): AppSnapshotWire {
  return {
    schemaVersion: 1,
    revision: 7,
    readiness: "ready",
    showing: WORKSPACE_ID,
    selection: { context: { kind: "agent", agentId: AGENT_ID } },
    sidebar: { width: 240, collapsed: false },
    smartButtons: {},
    scratchWorkspaceId: SCRATCH_ID,
    workspaces: [
      scratchWorkspace(),
      {
        id: WORKSPACE_ID,
        label: "folderA",
        location: { kind: "local" },
        root: workspaceRoot("/tmp/folderA"),
        displayRoot: "/tmp/folderA",
        key: "/tmp/folderA",
        groupKey: "/tmp/folderA",
        state: { kind: "available" },
        close: { kind: "idle" },
        canCreateAgent: true,
        agents,
      },
    ],
  };
}

/** Main's answer to an act that was carried out. */
export function updated(snapshot: AppSnapshotWire): AppOutcomeWire {
  return { kind: "updated", snapshot };
}

/**
 * Put the bridge in the window: what every sheet hears, and the calls `given`.
 * The projections arrive after the first render, which is the only way they
 * ever do.
 */
export function installBridge(
  snapshot: AppSnapshotWire,
  given: Partial<ShellBridge>,
): void {
  const bridge: Partial<ShellBridge> = {
    onSnapshot: stands(snapshot),
    onAgentProfiles: stands({ availability: "available", profiles: [] }),
    onOrchestratorBoard: stands(EMPTY_BOARD),
    onWorkspacePicker: () => () => undefined,
    raiseFailure: () => undefined,
    ...given,
  };
  window.devhub = bridge;
}
