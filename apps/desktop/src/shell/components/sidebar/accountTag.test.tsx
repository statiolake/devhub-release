// @vitest-environment jsdom

/**
 * An Agent row's line keeps only what fits whole (`.row-text`), so the order
 * is what is lost first: the account and API tags go before the model.
 */

import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppSnapshotWire } from "../../../ipc/appShell";
import type { SidebarValue } from "../../sidebar/SidebarContext";
import { SidebarContext } from "../../sidebar/SidebarContext";
import { Sidebar } from "./Sidebar";
import { ON_SCRATCH, SCRATCH_ID, scratchWorkspace } from "./scratch.fixture";
import { fakeOf } from "../../../model/fake.testKit";

window.devhub = {
  openModal: () => Promise.resolve(""),
  focusSurface: () => Promise.resolve(),
  onFocusSidebar: () => () => undefined,
  onSidebarArea: () => () => undefined,
  onPromptCaches: () => () => undefined,
  onChordKeys: () => () => undefined,
  showTooltip: () => undefined,
  hideTooltip: () => undefined,
  releaseTooltip: () => undefined,
} as unknown as typeof window.devhub;

afterEach(cleanup);

describe("an Agent moved to another account, on API billing", () => {
  it("has both tags before its model on its row", () => {
    const scratch = scratchWorkspace();
    const snapshot = {
      schemaVersion: 1,
      revision: 1,
      readiness: "ready",
      selection: { context: ON_SCRATCH },
      sidebar: { width: 248 },
      smartButtons: {},
      scratchWorkspaceId: SCRATCH_ID,
      workspaces: [
        {
          ...scratch,
          agents: [
            {
              id: "a-1",
              workspaceId: SCRATCH_ID,
              profile: { id: "claude", kind: "claude", chosenModel: "opus" },
              name: "Fixer",
              named: true,
              ordinal: 1,
              model: "opus",
              billing: "api",
              account: "Claude (B)",
              drawn: { status: "idle", unread: undefined },
              close: { kind: "idle" },
            },
          ],
        },
      ],
    } as unknown as AppSnapshotWire;
    const value = fakeOf<SidebarValue>("SidebarValue", {
      dispatch: vi.fn(),
      repositoryStatus: { workspaces: [] },
      agentProfiles: { availability: "available", profiles: [] },
      usageLimits: { clis: [] },
      appearance: undefined,
      board: undefined,
    });

    const { container } = render(
      <SidebarContext.Provider value={value}>
        <Sidebar snapshot={snapshot} />
      </SidebarContext.Provider>,
    );

    expect(
      [...container.querySelectorAll(".row-text .row-model")].map(
        (tag) => tag.textContent,
      ),
    ).toEqual(["API", "Claude (B)", "opus"]);
  });

  it("has no model badge where its start chose none: DevHub's default is not a choice", () => {
    const scratch = scratchWorkspace();
    const snapshot = {
      schemaVersion: 1,
      revision: 1,
      readiness: "ready",
      selection: { context: ON_SCRATCH },
      sidebar: { width: 248 },
      smartButtons: {},
      scratchWorkspaceId: SCRATCH_ID,
      workspaces: [
        {
          ...scratch,
          agents: [
            {
              id: "a-1",
              workspaceId: SCRATCH_ID,
              profile: { id: "claude", kind: "claude", chosenModel: undefined },
              name: "Claude 1",
              ordinal: 1,
              // `[agents.claude] model` put it on its command line.
              model: "opus",
              drawn: { status: "idle", unread: undefined },
              close: { kind: "idle" },
            },
          ],
        },
      ],
    } as unknown as AppSnapshotWire;
    const value = fakeOf<SidebarValue>("SidebarValue", {
      dispatch: vi.fn(),
      repositoryStatus: { workspaces: [] },
      agentProfiles: { availability: "available", profiles: [] },
      usageLimits: { clis: [] },
      appearance: undefined,
      board: undefined,
    });
    const { container } = render(
      <SidebarContext.Provider value={value}>
        <Sidebar snapshot={snapshot} />
      </SidebarContext.Provider>,
    );
    expect(container.querySelectorAll(".row-text .row-model")).toHaveLength(0);
  });
});
