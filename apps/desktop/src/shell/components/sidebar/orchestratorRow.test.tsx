// @vitest-environment jsdom

import {
  anEscalationId,
  aTaskId,
  aTroubleId,
  aTroubleNumber,
} from "../../../model/ids.testKit.js";
import { anAgentId } from "../../../model/ids.testKit";
import { aTroubleWire } from "../../../ipc/orchestratorBoard.testKit";
import { bareSnapshot } from "../../snapshot.fixture";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppSnapshotWire } from "../../../ipc/appShell";
import { EMPTY_BOARD } from "../../../ipc/orchestratorBoard";
import { askingTask, questionWire, taskWire } from "../../agents/task.fixture";
import {
  agentRow,
  SCRATCH_ID,
  scratchWorkspace,
} from "../../../ipc/appShell.testKit";
import { mount } from "./mount.testKit";
import { sidebarBridge } from "./mount.testKit.js";

window.devhub = sidebarBridge();

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function snapshot(orchestrator: boolean): AppSnapshotWire {
  return bareSnapshot({
    ...(orchestrator ? { orchestratorAgentId: anAgentId("orch") } : {}),
    workspaces: [
      scratchWorkspace({
        agents: [agentRow("orch", SCRATCH_ID), agentRow("worker", SCRATCH_ID)],
      }),
    ],
  });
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

  it("wears the number waiting for an answer, and no other count", () => {
    mount(snapshot(true), {
      ...EMPTY_BOARD,
      orchestratorAgentId: anAgentId("orch"),
      tasks: [askingTask(aTaskId(1)), askingTask(aTaskId(2))],
    });
    const row = treeItems()[0]!;
    expect(row.querySelector(".mac-badge")).toHaveTextContent("2");
    expect(row.querySelector(".orchestrator-row")!.textContent).toBe(
      "Orchestrator2",
    );
    const button = within(row).getByRole("button", {
      name: /回答待ち 2 件/u,
    });
    expect(button.getAttribute("aria-label")!.match(/[^,]* 件/gu)).toEqual([
      " 回答待ち 2 件",
    ]);
  });

  it("says how many of the tasks in progress are queued for a run slot", () => {
    mount(snapshot(true), {
      ...EMPTY_BOARD,
      orchestratorAgentId: anAgentId("orch"),
      tasks: [
        taskWire({ id: aTaskId(1), state: "processing" }),
        taskWire({ id: aTaskId(2), state: "processing", queued: true }),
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
      orchestratorAgentId: anAgentId("orch"),
      tasks: [
        taskWire({ id: aTaskId(1), state: "processing" }),
        taskWire({ id: aTaskId(2), state: "checking" }),
        taskWire({ id: aTaskId(3), state: "neglected" }),
        taskWire({ id: aTaskId(4), state: "waiting" }),
        taskWire({ id: aTaskId(5), state: "waiting" }),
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
      id: anEscalationId(40),
      taskId: aTaskId(30),
      origin: "devhub",
      kind: "question",
    });
    mount(snapshot(true), {
      ...EMPTY_BOARD,
      orchestratorAgentId: anAgentId("orch"),
      tasks: [
        askingTask(aTaskId(1)),
        askingTask(aTaskId(30), {
          escalations: [
            alarm,
            {
              ...alarm,
              id: anEscalationId(41),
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
      orchestratorAgentId: anAgentId("orch"),
      tasks: [
        askingTask(aTaskId(1)),
        taskWire({
          id: aTaskId(2),
          state: "answer",
          troubles: [
            aTroubleWire({
              id: aTroubleId(1),
              number: aTroubleNumber(1),
              blocking: true,
              origin: "devhub",
              ranOut: true,
              title: "誰も解消できなかった: ci_failing",
              markdown: "x",
            }),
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
      id: aTroubleId(1),
      number: aTroubleNumber(1),
      blocking: true,
      origin: "devhub" as const,
      title: "GitHub を読めないので、タスクが止まっている",
      markdown: "x",
      tasks: [aTaskId(2), aTaskId(3)],
      at: 0,
    };
    mount(snapshot(true), {
      ...EMPTY_BOARD,
      orchestratorAgentId: anAgentId("orch"),
      tasks: [
        ...[2, 3].map((id) =>
          taskWire({ id: aTaskId(id), state: "answer", troubles: [shared] }),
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
      kind: "select_context",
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
      kind: "select_context",
      context: { kind: "orchestrator" },
      reason: "explicit",
    });
  });
});
