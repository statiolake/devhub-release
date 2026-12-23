// @vitest-environment jsdom

/**
 * A Workspace that is on its way out, as the Sidebar draws it.
 *
 * `closing` is a state the model refuses operations in, so the row's job is to
 * stop offering them — before somebody clicks one and is told no. These tests
 * are about that: what a closing row will not let you do, and how it leaves.
 */

import { aWorkspaceId } from "../../../model/ids.testKit";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppSnapshotWire, CloseWire } from "../../../ipc/appShell";
import type { RepositoryStatusWire } from "../../../ipc/repositoryStatus";
import type { SidebarValue } from "../../sidebar/SidebarContext";
import { SidebarContext } from "../../sidebar/SidebarContext";
import { Sidebar } from "./Sidebar";
import { motionMs } from "../../motion";
import { shedMotion, wearMotion } from "../../motion.testKit";
import { mergeExitingRows, rowsThatLeft } from "./closingExit";
import { ON_SCRATCH, SCRATCH_ID, scratchWorkspace } from "./scratch.fixture";
import { fakeOf } from "../../../model/fake.testKit";

window.devhub = {
  openModal: vi.fn(() => Promise.resolve("")),
  onFocusSidebar: () => () => undefined,
  // The Sidebar asks main for its tooltips now rather than drawing them
  // (`RowTooltip.tsx`), so every render of it reaches these three.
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

const IDLE: CloseWire = { kind: "idle" };
const CLOSING: CloseWire = { kind: "running" };

function workspace(close: CloseWire) {
  return {
    id: "w-1",
    label: "widget",
    location: { kind: "local" },
    root: "/projects/widget",
    displayRoot: "/projects/widget",
    key: "/projects/widget",
    state: { kind: "available" },
    pinned: true,
    close,
    // The model says a Workspace whose close is running cannot take a new
    // Agent. The row is given the truthful projection so the test exercises
    // the real pairing.
    canCreateAgent: close.kind !== "running",
    agents: [],
  };
}

function snapshotWith(state: CloseWire): AppSnapshotWire {
  return {
    schemaVersion: 1,
    revision: 1,
    readiness: "ready",
    selection: { context: ON_SCRATCH },
    sidebar: { width: 248 },
    smartButtons: {},
    scratchWorkspaceId: SCRATCH_ID,
    workspaces: [scratchWorkspace(), workspace(state)],
  } as unknown as AppSnapshotWire;
}

const EMPTY: AppSnapshotWire = {
  schemaVersion: 1,
  revision: 2,
  readiness: "ready",
  selection: { context: ON_SCRATCH },
  sidebar: { width: 248 },
  smartButtons: {},
  scratchWorkspaceId: SCRATCH_ID,
  workspaces: [scratchWorkspace()],
} as unknown as AppSnapshotWire;

// A worktree, so the row offers the destructive control that a closing row
// most needs to withdraw.
const WORKTREE: RepositoryStatusWire = {
  scratchWorkspaceId: SCRATCH_ID,
  workspaces: [
    scratchWorkspace(),
    {
      workspaceId: "w-1",
      mainWorktree: "/projects/widget-main",
      worktree: "/projects/widget",
    },
  ],
} as unknown as RepositoryStatusWire;

function mount(snapshot: AppSnapshotWire) {
  const value = fakeOf<SidebarValue>("SidebarValue", {
    dispatch: vi.fn().mockResolvedValue(undefined),
    openLink: vi.fn(),
    closeWorkspace: vi.fn(),
    reportFailure: vi.fn(),
    agentProfiles: { availability: "available", profiles: [] },
    usageLimits: { clis: [] },
    repositoryStatus: WORKTREE,
    appearance: undefined,
    board: undefined,
  });
  const view = render(
    <SidebarContext.Provider value={value}>
      <Sidebar snapshot={snapshot} />
    </SidebarContext.Provider>,
  );
  const rerender = (next: AppSnapshotWire) => {
    view.rerender(
      <SidebarContext.Provider value={value}>
        <Sidebar snapshot={next} />
      </SidebarContext.Provider>,
    );
  };
  return { rerender };
}

describe("a closing workspace row", () => {
  it("is not selectable", () => {
    mount(snapshotWith(CLOSING));
    expect(
      screen.getByRole("button", { name: /widget ワークスペース/ }),
    ).toBeDisabled();
  });

  it("offers no close, no remove and no new agent", () => {
    mount(snapshotWith(CLOSING));
    expect(screen.queryByRole("button", { name: / を閉じる$/ })).toBeNull();
    expect(
      screen.queryByRole("button", { name: /^Remove the worktree/ }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: /^widget にエージェントを作成/ }),
    ).toBeNull();
  });

  it("still offers all of them while it is merely open", () => {
    // The negatives above are only worth anything if the controls are there to
    // be withdrawn in the first place.
    mount(snapshotWith(IDLE));
    expect(
      screen.getByRole("button", { name: / を閉じる$/ }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /^widget にエージェントを作成/ }),
    ).toBeInTheDocument();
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
    // The Workspace is gone from the snapshot; the ghost is what is left.
    const ghost = document.querySelector(".sidebar-tree-item.is-exiting");
    expect(ghost).not.toBeNull();
    expect(ghost).toHaveTextContent("widget");
    // Not a tree item: it answers nothing, so nothing should land on it.
    expect(ghost).toHaveAttribute("aria-hidden", "true");
    // The empty state does not appear underneath it.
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
    // Anything other than a close — a restore, a snapshot replaced wholesale —
    // must not play an exit animation for every row it drops.
    const { rerender } = mount(snapshotWith(IDLE));
    act(() => {
      rerender(EMPTY);
    });
    expect(document.querySelector(".is-exiting")).toBeNull();
  });

  it("survives a further snapshot arriving mid-fade", () => {
    // The regression this is here for: the removal timer used to be cancelled
    // by the next snapshot, and since that snapshot had nothing new leaving,
    // no replacement was scheduled and the ghost stayed for good.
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

describe("where a ghost stands", () => {
  it("goes back into the place it held", () => {
    const rows = mergeExitingRows([{ id: "a" }, { id: "c" }] as never, [
      { id: aWorkspaceId("b"), label: "b", index: 1 },
    ]);
    expect(
      rows.map((entry) =>
        entry.kind === "exiting" ? entry.row.id : entry.workspace.id,
      ),
    ).toEqual(["a", "b", "c"]);
  });

  it("lands at the end when the list it left has shrunk past it", () => {
    const rows = mergeExitingRows(
      [],
      [{ id: aWorkspaceId("b"), label: "b", index: 4 }],
    );
    expect(rows).toHaveLength(1);
  });

  it("counts only the rows that were closing", () => {
    const left = rowsThatLeft(
      [
        { id: aWorkspaceId("a"), label: "a", closing: true },
        { id: aWorkspaceId("b"), label: "b", closing: false },
      ],
      [],
    );
    expect(left.map((row) => row.id)).toEqual(["a"]);
  });
});
