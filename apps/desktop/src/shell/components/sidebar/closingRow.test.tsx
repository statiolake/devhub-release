// @vitest-environment jsdom

import { bareSnapshot } from "../../snapshot.fixture";
import type { WorkspaceRepositories } from "../../../model/workspaceRepository";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppSnapshotWire, CloseWire } from "../../../ipc/appShell";
import { motionMs } from "../../motion";
import { shedMotion, wearMotion } from "../../motion.testKit";
import { workspaceRow, scratchWorkspace } from "../../../ipc/appShell.testKit";
import {
  controlsIn,
  sidebarBridge,
  sidebarValue,
  SidebarOf,
} from "./mount.testKit.js";
import { aWorkspaceId } from "../../../model/ids.testKit.js";

window.devhub = sidebarBridge();

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const IDLE: CloseWire = { kind: "idle" };
const CLOSING: CloseWire = { kind: "running" };

function workspace(close: CloseWire) {
  return workspaceRow("w-1", "widget", {
    close,
    // The truthful projection: a Workspace whose close is running cannot take a
    // new Agent.
    canCreateAgent: close.kind !== "running",
  });
}

function snapshotWith(state: CloseWire): AppSnapshotWire {
  return bareSnapshot({ workspaces: [scratchWorkspace(), workspace(state)] });
}

const EMPTY: AppSnapshotWire = bareSnapshot({ revision: 2 });

// A worktree, so the row offers the destructive control that a closing row most
// needs to withdraw.
const WORKTREE: WorkspaceRepositories = {
  workspaces: [
    {
      workspaceId: aWorkspaceId("w-1"),
      mainWorktree: "/projects/widget-main",
      worktree: "/projects/widget",
    },
  ],
};

function mount(snapshot: AppSnapshotWire) {
  const value = sidebarValue({ repositoryStatus: WORKTREE });
  const view = render(<SidebarOf value={value} snapshot={snapshot} />);
  const rerender = (next: AppSnapshotWire) => {
    view.rerender(<SidebarOf value={value} snapshot={next} />);
  };
  return { rerender };
}

describe("a closing workspace row", () => {
  const controls = () =>
    controlsIn(document.querySelector(".workspace-row:not(.is-scratch)"));

  it("is not selectable", () => {
    mount(snapshotWith(CLOSING));
    expect(
      screen.getByRole("button", { name: /widget ワークスペース/ }),
    ).toBeDisabled();
  });

  it("offers no close, no remove and no new agent", () => {
    mount(snapshotWith(CLOSING));
    expect(controls()).toEqual(["widget ワークスペース"]);
  });

  it("still offers all of them while it is merely open", () => {
    mount(snapshotWith(IDLE));
    expect(controls()).toEqual([
      "widget ワークスペース",
      "widget にエージェントを作成",
      "ワークツリー widget を閉じる",
    ]);
  });

  it("says it is busy, and is not italic about it", () => {
    mount(snapshotWith(CLOSING));
    const item = screen
      .getByRole("button", { name: /widget ワークスペース/ })
      .closest(".sidebar-tree-item");
    expect(item).toHaveAttribute("aria-busy", "true");
    expect(item).toHaveClass("is-closing");
  });
});

describe("the row's exit", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    wearMotion("--motion-exit");
  });

  afterEach(() => {
    vi.useRealTimers();
    shedMotion();
  });

  it("keeps a closed row on screen while it fades, then drops it", () => {
    const { rerender } = mount(snapshotWith(CLOSING));
    act(() => {
      rerender(EMPTY);
    });
    const ghost = document.querySelector(".sidebar-tree-item.is-exiting");
    expect(ghost).not.toBeNull();
    expect(ghost).toHaveTextContent("widget");
    expect(ghost).toHaveAttribute("aria-hidden", "true");
    expect(
      screen.queryByText("開いているワークスペースはありません"),
    ).toBeNull();

    act(() => {
      vi.advanceTimersByTime(motionMs("--motion-exit"));
    });
    expect(document.querySelector(".is-exiting")).toBeNull();
    expect(
      screen.getByText("開いているワークスペースはありません"),
    ).toBeInTheDocument();
  });

  it("does not haunt a row that left without closing", () => {
    const { rerender } = mount(snapshotWith(IDLE));
    act(() => {
      rerender(EMPTY);
    });
    expect(document.querySelector(".is-exiting")).toBeNull();
  });

  it("survives a further snapshot arriving mid-fade", () => {
    // The next snapshot has nothing new leaving.
    const { rerender } = mount(snapshotWith(CLOSING));
    act(() => {
      rerender(EMPTY);
    });
    act(() => {
      rerender({ ...EMPTY, revision: 3 } as AppSnapshotWire);
    });
    act(() => {
      vi.advanceTimersByTime(motionMs("--motion-exit"));
    });
    expect(document.querySelector(".is-exiting")).toBeNull();
  });
});
