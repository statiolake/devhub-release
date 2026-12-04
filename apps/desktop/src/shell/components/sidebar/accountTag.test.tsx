// @vitest-environment jsdom

/**
 * An Agent row's line keeps only what fits whole (`.row-text`), so the order
 * is what is lost first: the account and API tags go before the model.
 */

import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppSnapshot } from "../../../ipc/appShell";
import type { SidebarValue } from "../../sidebar/SidebarContext";
import { SidebarContext } from "../../sidebar/SidebarContext";
import { Sidebar } from "./Sidebar";
import { ON_SCRATCH, SCRATCH_ID, scratchWorkspace } from "./scratchFixture";

window.devhub = {
  openModal: () => Promise.resolve(""),
  focusSurface: () => Promise.resolve(),
  onMenuCommand: () => () => undefined,
  onSidebarArea: () => () => undefined,
  onChordArmed: () => () => undefined,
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
      editorHost: { status: "ready" },
      layout: { kind: "unavailable" },
      selection: { context: ON_SCRATCH, presentation: "full" },
      sidebar: { width: 248 },
      splitRatio: 0.55,
      smartButtons: {},
      scratchWorkspaceId: SCRATCH_ID,
      workspaces: [
        {
          ...scratch,
          agents: [
            {
              id: "a-1",
              workspaceId: SCRATCH_ID,
              profileId: "claude",
              displayName: "Fixer",
              named: true,
              ordinal: 1,
              model: "opus",
              chosenModel: "opus",
              billing: "api",
              account: "Claude (B)",
              status: "idle",
              runtimeHealth: "healthy",
              controlState: { kind: "running" },
              injection: { queued: 0, waitingFor: "nothing_queued" },
            },
          ],
        },
      ],
    } as unknown as AppSnapshot;
    const value = {
      snapshot,
      agentStates: {},
      dispatch: vi.fn(),
      repositoryStatus: { sequence: 1, workspaces: [] },
      agentProfiles: { sequence: 1, availability: "available", profiles: [] },
      usageLimits: { clis: [] },
    } as unknown as SidebarValue;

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
      editorHost: { status: "ready" },
      layout: { kind: "unavailable" },
      selection: { context: ON_SCRATCH, presentation: "full" },
      sidebar: { width: 248 },
      splitRatio: 0.55,
      smartButtons: {},
      scratchWorkspaceId: SCRATCH_ID,
      workspaces: [
        {
          ...scratch,
          agents: [
            {
              id: "a-1",
              workspaceId: SCRATCH_ID,
              profileId: "claude",
              displayName: "Claude 1",
              ordinal: 1,
              // `[agents.claude] model` put it on its command line.
              model: "opus",
              status: "idle",
              runtimeHealth: "healthy",
              controlState: { kind: "running" },
              injection: { queued: 0, waitingFor: "nothing_queued" },
            },
          ],
        },
      ],
    } as unknown as AppSnapshot;
    const value = {
      snapshot,
      agentStates: {},
      dispatch: vi.fn(),
      repositoryStatus: { sequence: 1, workspaces: [] },
      agentProfiles: { sequence: 1, availability: "available", profiles: [] },
      usageLimits: { clis: [] },
    } as unknown as SidebarValue;
    const { container } = render(
      <SidebarContext.Provider value={value}>
        <Sidebar snapshot={snapshot} />
      </SidebarContext.Provider>,
    );
    expect(container.querySelectorAll(".row-text .row-model")).toHaveLength(0);
  });
});
