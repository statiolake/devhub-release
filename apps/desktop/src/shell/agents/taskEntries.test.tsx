// @vitest-environment jsdom

/**
 * The extensions' entries on a task: offered, pressed and run by their keys.
 */

import { lessMotion } from "../motion.testKit";
import { aWorkspaceId, anAgentId } from "../../model/ids.testKit";
import type { WorkspaceId } from "../../model/ids";
import {
  regrouped,
  tasksIn,
  aTaskAgentWire,
} from "../../ipc/orchestratorBoard.testKit";
import "@testing-library/jest-dom/vitest";
import { fireEvent, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { AppSnapshotWire } from "../../ipc/appShell";
import {
  BOARD,
  mount,
  runTaskCommand,
  toGraph,
} from "./orchestratorBoard.testKit";
import { openPopover } from "./orchestratorBoard.testKit";
import { openAt } from "../../ipc/appShell.testKit";

describe("a task's entries", () => {
  const REVIEW: AppSnapshotWire["taskCommands"] = [
    {
      repository: "o/review",
      entries: [
        {
          id: "open",
          title: "差分を開く",
          key: "d",
          when: { taskHas: "workspace" },
        },
      ],
    },
  ];
  const withAgent = (workspaceId: WorkspaceId | undefined) => ({
    ...BOARD,
    tasks: regrouped(BOARD, {
      moving: [
        {
          ...tasksIn(BOARD, "moving")[0]!,
          agents: [
            aTaskAgentWire({
              agentId: anAgentId("m1"),
              name: "member",
              live: true,
              ...(workspaceId === undefined ? {} : { workspaceId }),
            }),
          ],
        },
      ],
    }),
  });
  const workspaces = [openAt("w1", "/w/app", "m1")];

  it("offers an extension's entry in the row of the task's quick replies, and runs it by a click or its key", () => {
    runTaskCommand.mockClear();
    lessMotion();
    mount(withAgent(aWorkspaceId("w1")), workspaces, REVIEW);
    toGraph();
    fireEvent.click(document.querySelector<HTMLElement>('[data-task-id="2"]')!);
    const popover = openPopover()!;
    const buttons = [
      ...popover.querySelectorAll<HTMLElement>(
        ".orchestrator-popover-foot .orchestrator-options [data-task-entry]",
      ),
    ].map((one) => [one.textContent, one.title]);
    // The face is the name; the key is in the tooltip.
    expect(buttons).toEqual([["差分を開く", "差分を開く（d）"]]);
    fireEvent.click(
      within(popover).getByRole("button", { name: /差分を開く/u }),
    );
    fireEvent.keyDown(
      popover.querySelector<HTMLElement>(".orchestrator-popover-body")!,
      { key: "d" },
    );
    expect(runTaskCommand.mock.calls).toEqual([
      [2, "o/review", "open"],
      [2, "o/review", "open"],
    ]);
  });

  it("hides the entry, not greys it, on a task its when does not hold for", () => {
    runTaskCommand.mockClear();
    lessMotion();
    mount(withAgent(undefined), [], REVIEW);
    toGraph();
    fireEvent.click(document.querySelector<HTMLElement>('[data-task-id="2"]')!);
    expect(screen.queryByRole("button", { name: /差分を開く/u })).toBeNull();
    expect(document.querySelector("[data-task-entry]")).toBeNull();
    fireEvent.keyDown(
      document.querySelector<HTMLElement>(".orchestrator-popover-body")!,
      { key: "d" },
    );
    expect(runTaskCommand).not.toHaveBeenCalled();
  });
});
