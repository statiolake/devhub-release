/**
 * What a sheet about one Agent is drawn over (`PickerProvider`): a Workspace
 * with that Agent in it, and the window's bridge as the preload puts it there.
 */

import { bareSnapshot } from "../snapshot.fixture";
import { anAgentId, aWorkspaceId } from "../../model/ids.testKit";
import type {
  AgentWire,
  AppOutcomeWire,
  AppSnapshotWire,
} from "../../ipc/appShell";
import { EMPTY_BOARD } from "../../ipc/orchestratorBoard";
import type { ShellBridge } from "../../ipc/contract";
import {
  agentRow,
  scratchWorkspace,
  workspaceRow,
  rootedAt,
} from "../../ipc/appShell.testKit";
import { standing } from "../../ipc/standing";

export const AGENT_ID = anAgentId("5d7fd0e2-2a0e-4a2b-9f3e-9a1a0a0b1c2d");
export const WORKSPACE_ID = aWorkspaceId(
  "63752e9f-c93d-4d49-87f0-70f352eea8b0",
);

/** The Agent a sheet is about: Claude at work, with what a case says of it. */
export function agentWire(given: Partial<AgentWire> = {}): AgentWire {
  return agentRow(AGENT_ID, WORKSPACE_ID, {
    name: "claude 1",
    ordinal: 1,
    drawn: { status: "working", unread: undefined },
    ...given,
  });
}

/** The Workspace on screen, with `agents` in it. */
export function snapshotOf(agents: readonly AgentWire[]): AppSnapshotWire {
  return bareSnapshot({
    revision: 7,
    showing: WORKSPACE_ID,
    selection: { context: { kind: "agent", agentId: AGENT_ID } },
    sidebar: { width: 240, collapsed: false },
    workspaces: [
      scratchWorkspace(),
      workspaceRow(WORKSPACE_ID, "folderA", {
        ...rootedAt("/tmp/folderA"),
        groupKey: "/tmp/folderA",
        agents,
      }),
    ],
  });
}

/** The same, by how the Agent the sheet is about stands. */
export function snapshotWith(
  agent: "idle" | "running" | "gone",
): AppSnapshotWire {
  return snapshotOf(
    agent === "gone" ? [] : [agentWire({ close: { kind: agent } })],
  );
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
    onSnapshot: standing(snapshot),
    onAgentProfiles: standing({ availability: "available", profiles: [] }),
    onOrchestratorBoard: standing(EMPTY_BOARD),
    onWorkspacePicker: () => () => undefined,
    raiseFailure: () => undefined,
    ...given,
  };
  window.devhub = bridge;
}
