// @vitest-environment jsdom

/**
 * The Orchestrator row is the tree's first, above Scratch. It wears the
 * board's count of questions waiting for the person, and the orchestrator
 * agent is drawn on it rather
 * than under its Workspace.
 */

import {
  taskId,
  troubleId,
  escalationId,
} from "../../../model/orchestrationIds";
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
import {
  EMPTY_BOARD,
  type OrchestratorBoardWire,
} from "../../../ipc/orchestratorBoard";
import { askingTask, questionWire, taskWire } from "../../agents/task.fixture";
import type { SidebarValue } from "../../sidebar/SidebarContext";
import { SidebarContext } from "../../sidebar/SidebarContext";
import { Sidebar } from "./Sidebar";
import { ON_SCRATCH, SCRATCH_ID, scratchWorkspace } from "./scratch.fixture";
import { fakeOf } from "../../../model/fake.testKit";

window.devhub = {
  openModal: vi.fn(() => Promise.resolve("")),
  focusSurface: vi.fn(() => Promise.resolve()),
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

function agent(id: string, workspaceId: string) {
  return {
    id,
    workspaceId,
    ordinal: 0,
    name: id,
    profile: { id: "p", kind: "claude", chosenModel: undefined },
    drawn: { status: "idle", unread: undefined },
    close: { kind: "idle" },
    activity: undefined,
  };
}

function snapshot(orchestrator: boolean): AppSnapshotWire {
  return {
    schemaVersion: 1,
    revision: 1,
    readiness: "ready",
    selection: { context: ON_SCRATCH },
    sidebar: { width: 248 },
    smartButtons: {},
    scratchWorkspaceId: SCRATCH_ID,
    ...(orchestrator ? { orchestratorAgentId: "orch" } : {}),
    workspaces: [
      scratchWorkspace({
        agents: [
          agent("orch", SCRATCH_ID),
          agent("worker", SCRATCH_ID),
        ] as never,
      }),
    ],
  } as unknown as AppSnapshotWire;
}

function mount(value: AppSnapshotWire, board: OrchestratorBoardWire) {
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
        board,
        appearance: undefined,
      })}
    >
      <Sidebar snapshot={value} />
    </SidebarContext.Provider>,
  );
  return dispatch;
}

const treeItems = () =>
  screen
    .getByRole("tree", { name: "開いているワークスペース" })
    .querySelectorAll<HTMLElement>("[role=treeitem][aria-level='1']");

describe("the Orchestrator row", () => {
  it("is the tree's first row, above Scratch", () => {
    mount(snapshot(false), EMPTY_BOARD);
    const [first, second] = treeItems();
    expect(first!.querySelector(".row-label")).toHaveTextContent(
      /^Orchestrator$/,
    );
    expect(first!.querySelector(".row-glyph svg")).toHaveAttribute(
      "data-glyph",
      "orchestrator",
    );
    expect(second!.querySelector(".row-label")).toHaveTextContent(/^Scratch$/);
  });

  it("wears the number waiting for an answer, and no 不明 count", () => {
    mount(snapshot(true), {
      ...EMPTY_BOARD,
      orchestratorAgentId: "orch",
      tasks: [askingTask(taskId(1)), askingTask(taskId(2))],
    });
    const row = treeItems()[0]!;
    expect(row.querySelector(".mac-badge")).toHaveTextContent("2");
    expect(row.querySelector(".orchestrator-unaccounted")).toBeNull();
    const button = within(row).getByRole("button", {
      name: /回答待ち 2 件/u,
    });
    expect(button.getAttribute("aria-label")).not.toMatch(/unaccounted/u);
  });

  it("says how many of the tasks in progress are queued for a run slot", () => {
    mount(snapshot(true), {
      ...EMPTY_BOARD,
      orchestratorAgentId: "orch",
      tasks: [
        taskWire({ id: taskId(1), state: "processing" }),
        taskWire({ id: taskId(2), state: "processing", queued: true }),
      ],
    });
    expect(
      within(treeItems()[0]!).getByRole("button", {
        name: /進行中 2 件（1 件キュー待ち）/u,
      }),
    ).toBeVisible();
  });

  it("counts each state as the graph names it: a task checked or left is not one in progress", () => {
    mount(snapshot(true), {
      ...EMPTY_BOARD,
      orchestratorAgentId: "orch",
      tasks: [
        taskWire({ id: taskId(1), state: "processing" }),
        taskWire({ id: taskId(2), state: "checking" }),
        taskWire({ id: taskId(3), state: "neglected" }),
        taskWire({ id: taskId(4), state: "waiting" }),
        taskWire({ id: taskId(5), state: "waiting" }),
      ],
    });
    expect(
      within(treeItems()[0]!).getByRole("button", {
        name: /orch: 待機, 回答待ち 0 件, 放置 1 件, 進行中 1 件, 確認中 1 件, 待機 2 件, モード/u,
      }),
    ).toBeVisible();
  });

  it("counts the open escalation on a tracking task among those waiting for an answer, not the closed", () => {
    const alarm = questionWire({
      id: escalationId(40),
      taskId: taskId(30),
      origin: "devhub",
      kind: "question",
    });
    mount(snapshot(true), {
      ...EMPTY_BOARD,
      orchestratorAgentId: "orch",
      tasks: [
        askingTask(taskId(1)),
        askingTask(taskId(30), {
          escalations: [
            alarm,
            {
              ...alarm,
              id: escalationId(41),
              state: "withdrawn",
              withdrawn: { at: 0, note: "1 時間経過: 状況を再確認" },
            },
          ],
        }),
      ],
    });
    const row = treeItems()[0]!;
    expect(row.querySelector(".mac-badge")).toHaveTextContent("2");
    expect(
      within(row).getByRole("button", { name: /回答待ち 2 件/u }),
    ).toBeVisible();
  });

  it("counts an open trouble among those waiting for an answer, as the board does", () => {
    mount(snapshot(true), {
      ...EMPTY_BOARD,
      orchestratorAgentId: "orch",
      tasks: [
        askingTask(taskId(1)),
        taskWire({
          id: taskId(2),
          state: "answer",
          troubles: [
            {
              id: troubleId(1),
              blocking: true,
              origin: "devhub",
              ranOut: true,
              title: "誰も解消できなかった: ci_failing",
              markdown: "x",
              at: 0,
            },
          ],
        }),
      ],
    });
    const row = treeItems()[0]!;
    expect(row.querySelector(".mac-badge")).toHaveTextContent("2");
    expect(
      within(row).getByRole("button", { name: /回答待ち 2 件/u }),
    ).toBeVisible();
  });

  it("counts a trouble that stands on several tasks once: one to answer", () => {
    const shared = {
      id: troubleId(1),
      blocking: true,
      origin: "devhub" as const,
      title: "GitHub を読めないので、タスクが止まっている",
      markdown: "x",
      tasks: [taskId(2), taskId(3)],
      at: 0,
    };
    mount(snapshot(true), {
      ...EMPTY_BOARD,
      orchestratorAgentId: "orch",
      tasks: [
        ...[2, 3].map((id) =>
          taskWire({ id: taskId(id), state: "answer", troubles: [shared] }),
        ),
      ],
    });
    expect(treeItems()[0]!.querySelector(".mac-badge")).toHaveTextContent("1");
  });

  it("draws the orchestrator agent on its own row, not under its Workspace", () => {
    mount(snapshot(true), EMPTY_BOARD);
    const group = screen.getByRole("group", { name: "Scratch のエージェント" });
    expect(within(group).queryByRole("button", { name: /^orch/u })).toBeNull();
    expect(
      within(group).getByRole("button", { name: /^worker/u }),
    ).toBeVisible();
  });

  it("selects the Orchestrator screen", () => {
    const dispatch = mount(snapshot(false), EMPTY_BOARD);
    fireEvent.click(
      within(treeItems()[0]!).getByRole("button", {
        name: /^Orchestrator/u,
      }),
    );
    expect(dispatch).toHaveBeenCalledWith({
      type: "select_context",
      context: { kind: "orchestrator" },
    });
  });
  it("selects it as a place for Back and Forward when clicked", () => {
    const dispatch = mount(snapshot(false), EMPTY_BOARD);
    fireEvent.click(
      within(treeItems()[0]!).getByRole("button", {
        name: /^Orchestrator/u,
      }),
      { detail: 1 },
    );
    expect(dispatch).toHaveBeenCalledWith({
      type: "select_context",
      context: { kind: "orchestrator" },
      reason: "explicit",
    });
  });
});
