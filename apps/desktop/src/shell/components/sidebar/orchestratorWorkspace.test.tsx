// @vitest-environment jsdom

/**
 * The Orchestrator row is its Workspace's row, as Scratch's is Scratch's:
 * the orchestrator's folder is not an ordinary row, and the agents there
 * other than the orchestrator are drawn under the Orchestrator row.
 */

import { workspaceRoot } from "../../../model/location";
import { aWorkspaceId, anAgentId } from "../../../model/ids.testKit";
import "@testing-library/jest-dom/vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppSnapshotWire } from "../../../ipc/appShell";
import { EMPTY_BOARD } from "../../../ipc/orchestratorBoard";
import type { SidebarValue } from "../../sidebar/SidebarContext";
import { SidebarContext } from "../../sidebar/SidebarContext";
import { Sidebar } from "./Sidebar";
import { ON_SCRATCH, SCRATCH_ID, scratchWorkspace } from "./scratch.fixture";
import { fakeOf } from "../../../model/fake.testKit";

const showContextMenu = vi.fn(() => Promise.resolve("show-editor"));

window.devhub = {
  openModal: vi.fn(() => Promise.resolve("")),
  focusSurface: vi.fn(() => Promise.resolve()),
  showContextMenu,
  onFocusSidebar: () => () => undefined,
  onSidebarArea: () => () => undefined,
  onPromptCaches: () => () => undefined,
  onChordKeys: () => () => undefined,
  showTooltip: () => undefined,
  hideTooltip: () => undefined,
  releaseTooltip: () => undefined,
} as unknown as typeof window.devhub;

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const ROOT_ID = aWorkspaceId("orchestrator-ws");

function agent(id: string, workspaceId: string, status = "idle") {
  return {
    id,
    workspaceId,
    ordinal: 0,
    name: id,
    profile: { id: "p", kind: "claude", chosenModel: undefined },
    drawn: { status: status, unread: undefined },
    close: { kind: "idle" },
    activity: undefined,
  };
}

function snapshot(
  context: AppSnapshotWire["selection"]["context"] = ON_SCRATCH,
): AppSnapshotWire {
  return {
    schemaVersion: 1,
    revision: 1,
    readiness: "ready",
    selection: { context },
    sidebar: { width: 248 },
    smartButtons: {},
    scratchWorkspaceId: SCRATCH_ID,
    orchestratorAgentId: "orch",
    orchestratorWorkspaceId: ROOT_ID,
    workspaces: [
      scratchWorkspace({
        agents: [agent("scratch-helper", SCRATCH_ID)] as never,
      }),
      scratchWorkspace({
        id: ROOT_ID,
        label: "Orchestrator",
        root: workspaceRoot("/home/example/orchestrator"),
        key: "/home/example/orchestrator",
        agents: [
          agent("orch", ROOT_ID, "working"),
          agent("researcher", ROOT_ID, "working"),
          agent("reviewer", ROOT_ID),
        ] as never,
      }),
      scratchWorkspace({
        id: aWorkspaceId("app"),
        label: "app",
        root: workspaceRoot("/src/app"),
        key: "/src/app",
      }),
    ],
  } as unknown as AppSnapshotWire;
}

function mount(value: AppSnapshotWire) {
  const dispatch = vi.fn().mockResolvedValue(undefined);
  render(
    <SidebarContext.Provider
      value={fakeOf<SidebarValue>("SidebarValue", {
        dispatch,
        openLink: vi.fn(),
        closeWorkspace: vi.fn(),
        reportFailure: vi.fn(),
        agentProfiles: {
          availability: "available",
          profiles: [],
        },
        usageLimits: { clis: [] },
        repositoryStatus: { workspaces: [] },
        board: { ...EMPTY_BOARD, orchestratorAgentId: "orch" },
        appearance: undefined,
      })}
    >
      <Sidebar snapshot={value} />
    </SidebarContext.Provider>,
  );
  return dispatch;
}

const topRows = () =>
  [
    ...screen
      .getByRole("tree", { name: "開いているワークスペース" })
      .querySelectorAll<HTMLElement>("[role=treeitem][aria-level='1']"),
  ].filter((row) => !row.classList.contains("is-exiting"));

describe("the Orchestrator row's Workspace", () => {
  it("is not listed as an ordinary row", () => {
    mount(snapshot());
    const labels = topRows().map(
      (row) => row.querySelector(".row-label")?.textContent,
    );
    expect(labels).toEqual(["Orchestrator", "Scratch", "app"]);
    expect(
      document.querySelector(`[data-workspace-id="${ROOT_ID}"]`),
    ).toBeNull();
  });

  it("lists its agents under the Orchestrator row in one column, the orchestrator itself being the row", () => {
    mount(snapshot());
    const row = topRows()[0]!;
    expect(row).toHaveAttribute("aria-expanded", "true");
    const group = within(row).getByRole("group", {
      name: "Orchestrator の作業",
    });
    // Both helpers stand in one column, with no headings by status.
    expect(group.querySelector("[data-lane]")).toBeNull();
    const children = [
      ...group.querySelectorAll<HTMLElement>("[role=treeitem][aria-level='2']"),
    ];
    expect(children).toHaveLength(2);
    expect(children[0]!.querySelector(".row-glyph")).not.toBeNull();
    expect(
      within(group).queryByRole("button", { name: /^orch\b/u }),
    ).toBeNull();
    expect(
      within(group).getByRole("button", { name: /^researcher/u }),
    ).toBeVisible();
    expect(
      within(group).getByRole("button", { name: /^reviewer/u }),
    ).toBeVisible();
    // Scratch still lists its own.
    expect(
      within(
        screen.getByRole("group", { name: "Scratch のエージェント" }),
      ).getByRole("button", { name: /^scratch-helper/u }),
    ).toBeVisible();
  });

  it("selects a child agent's pane", () => {
    const dispatch = mount(snapshot());
    const group = screen.getByRole("group", {
      name: "Orchestrator の作業",
    });
    fireEvent.click(
      within(group).getByRole("button", { name: /^researcher/u }),
    );
    expect(dispatch).toHaveBeenCalledWith({
      type: "select_context",
      context: { kind: "agent", agentId: "researcher" },
    });
  });

  it("highlights the Orchestrator row while its child is selected, on the child", () => {
    mount(snapshot({ kind: "agent", agentId: anAgentId("researcher") }));
    const group = screen.getByRole("group", {
      name: "Orchestrator の作業",
    });
    expect(
      within(group).getByRole("button", { name: /^researcher/u }),
    ).toHaveAttribute("aria-current", "page");
  });

  it("offers the restarts on the row's menu, and no Show Editor: its Workspace's Editor is an ordinary tab", () => {
    const dispatch = mount(snapshot({ kind: "orchestrator" }));
    fireEvent.contextMenu(topRows()[0]!.querySelector(".orchestrator-row")!);
    expect(showContextMenu).toHaveBeenCalledWith(
      expect.objectContaining({
        items: [
          { id: "orchestrator_restart", label: "Orchestrator を再起動" },
          {
            id: "orchestrator_clean_restart",
            label: "Orchestrator をクリーン再起動…",
            separatorBefore: true,
          },
        ],
      }),
    );
    expect(dispatch).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "show_orchestrator_view" }),
    );
  });

  it("starts a helper in the orchestrator's folder from its +", () => {
    mount(snapshot());
    expect(
      within(topRows()[0]!).getByRole("button", {
        name: /^Orchestrator にエージェントを作成/u,
      }),
    ).toBeInTheDocument();
  });
});
