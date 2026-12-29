import { render } from "@testing-library/react";
import { vi } from "vitest";
import type { AppSnapshotWire } from "../../../ipc/appShell";
import type { OrchestratorBoardWire } from "../../../ipc/orchestratorBoard";
import { fakeOf } from "../../../model/fake.testKit";
import {
  SidebarContext,
  type SidebarValue,
} from "../../sidebar/SidebarContext";
import { Sidebar } from "./Sidebar";

/** Draws the Sidebar of `value`, with the Orchestrator's board where it runs; what comes back hears what it dispatches. */
export function mount(value: AppSnapshotWire, board?: OrchestratorBoardWire) {
  const dispatch = vi.fn().mockResolvedValue(undefined);
  render(
    <SidebarContext.Provider
      value={fakeOf<SidebarValue>("SidebarValue", {
        dispatch,
        openLink: vi.fn(),
        closeWorkspace: vi.fn(),
        reportFailure: vi.fn(),
        agentProfiles: { availability: "available", profiles: [] },
        usageLimits: { clis: [] },
        repositoryStatus: { workspaces: [] },
        appearance: undefined,
        board,
      })}
    >
      <Sidebar snapshot={value} />
    </SidebarContext.Provider>,
  );
  return dispatch;
}
