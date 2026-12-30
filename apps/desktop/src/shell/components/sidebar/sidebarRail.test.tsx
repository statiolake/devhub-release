// @vitest-environment jsdom

/**
 * The Sidebar collapsed to its icon rail: the markup is the same, what a rail
 * cannot honour is gone, and the state survives a restart.
 */

import { tooltipLinesOf } from "../../tooltip/lines.testKit";
import { aWorkspaceId } from "../../../model/ids.testKit";
import { bareSnapshot } from "../../snapshot.fixture";
import { knownItem, pullState } from "../../../model/github.testKit";
import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppSnapshotWire } from "../../../ipc/appShell";
import { scratchModel } from "../../../model/workspaces.testKit";
import {
  agentRow,
  workspaceRow,
  scratchWorkspace,
} from "../../../ipc/appShell.testKit";
import {
  resetTooltipForTests,
  tooltipRequest,
} from "../../tooltip/tooltipState";
import { readSheet } from "../../../../test/sheet";
import { dragOver, liftAt, pressAt } from "../../pointer.testKit.js";
import {
  controlsIn,
  sidebarBridge,
  sidebarValue,
  SidebarOf,
} from "./mount.testKit.js";

window.devhub = sidebarBridge();

afterEach(() => {
  cleanup();
  resetTooltipForTests();
  vi.clearAllMocks();
});

function snapshot(
  collapsed: boolean,
  agent: Record<string, unknown> = {},
): AppSnapshotWire {
  return bareSnapshot({
    selection: {
      context: { kind: "workspace", workspaceId: aWorkspaceId("w-1") },
    },
    sidebar: { width: 248, collapsed },
    workspaces: [
      scratchWorkspace(),
      workspaceRow("w-1", "widget", {
        agents: [
          agentRow("a-1", aWorkspaceId("w-1"), {
            name: "Codex",
            drawn: { status: "idle", unread: "idle" },
            ...agent,
          }),
        ],
      }),
    ],
  });
}

/** With every line the expanded Sidebar can draw. */
const REPOSITORY = {
  workspaceId: "w-1",
  branch: "feature/128-tidy",
  worktree: "/projects/widget",
  mainWorktree: "/projects/widget",
  repositoryUrl: "https://github.com/example/widget",
  issue: knownItem("https://github.com/example/widget/issues/128", {
    title: "Tidy the rail",
  }),
  pullRequest: knownItem("https://github.com/example/widget/pull/131", {
    state: "draft",
    title: "Tidy the rail",
    pull: pullState(),
  }),
} as const;

function mount(
  collapsed: boolean,
  repository?: typeof REPOSITORY,
  openLink = vi.fn(),
  agent: Record<string, unknown> = {},
) {
  const dispatch = vi.fn().mockResolvedValue(undefined);
  const value = sidebarValue({
    dispatch,
    openLink,
    repositoryStatus: {
      workspaces: repository ? [repository] : [],
    },
  });
  render(<SidebarOf value={value} snapshot={snapshot(collapsed, agent)} />);
  return Object.assign(
    screen.getByRole("complementary", {
      name: "ワークスペースのナビゲーション",
    }),
    { dispatch, openLink },
  );
}

describe("the collapsed rail", () => {
  it("says it is collapsed, and says nothing when it is not", () => {
    expect(mount(true)).toHaveAttribute("data-collapsed", "true");
    cleanup();
    expect(mount(false)).not.toHaveAttribute("data-collapsed");
  });

  it("keeps every row, in the same order, as the same buttons", () => {
    mount(true);
    expect(
      screen.getByRole("button", { name: /^Scratch ワークスペース/ }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /widget ワークスペース/ }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Codex/ })).toBeInTheDocument();
  });

  it("keeps the tree, so the keyboard is unchanged", () => {
    mount(true);
    const tree = screen.getByRole("tree", { name: "開いているワークスペース" });
    // The workspaces' rows and the Orchestrator's, above them.
    expect(tree.querySelectorAll("[data-tree-item-id]")).toHaveLength(4);
    expect(
      screen.getByRole("button", { name: /widget ワークスペース/ }),
    ).toHaveAttribute("tabindex", "0");
  });

  it("keeps the unread mark, which is the status mark itself", () => {
    mount(true);
    expect(document.querySelector(".agent-row .mac-status")).toHaveAttribute(
      "data-status",
      "unread",
    );
  });

  it("names each row in a tooltip, since the words are off", () => {
    mount(true);
    const lines = tooltipLinesOf(
      screen
        .getByRole("button", { name: /^Scratch ワークスペース/ })
        .closest(".sidebar-row"),
    ) as { text: string }[];
    expect(lines.map((line) => line.text).slice(0, 2)).toEqual([
      "Scratch",
      "~/junk/20260923",
    ]);
  });

  it("takes away the resize handle, because a rail has no width to set", () => {
    mount(true);
    expect(
      screen.queryByRole("separator", { name: "サイドバーのサイズを変更" }),
    ).toBeNull();
    cleanup();
    mount(false);
    expect(
      screen.getByRole("separator", { name: "サイドバーのサイズを変更" }),
    ).toBeInTheDocument();
  });
});

describe("the Sidebar's edge", () => {
  it("is dragged by how far the pointer goes, within its bounds, and tells main once, where it is let go", async () => {
    const { dispatch } = mount(false);
    const edge = screen.getByRole("separator", {
      name: "サイドバーのサイズを変更",
    });
    const width = () => edge.getAttribute("aria-valuenow");
    pressAt(edge, 252, 0);
    dragOver(edge, 300, 0);
    expect(width()).toBe("296");
    // The page beside it takes the keys back with the button held.
    fireEvent.blur(window);
    dragOver(edge, 272, 0);
    expect(width()).toBe("268");
    dragOver(edge, 900, 0);
    expect(width()).toBe("400");
    dragOver(edge, 312, 0);
    expect(dispatch).not.toHaveBeenCalled();
    liftAt(edge, 312, 0);
    expect(dispatch.mock.calls).toEqual([
      [{ kind: "resize_sidebar", width: 308 }],
    ]);
    expect(width()).toBe("308");
    // Main answered: the width is its own again (here it never moved).
    await waitFor(() => {
      expect(width()).toBe("248");
    });
  });
});

describe("what the model remembers about the rail", () => {
  it("keeps the width, so coming back comes back to it", () => {
    const model = scratchModel();
    model.setSidebarWidth(321);
    model.toggleSidebar();
    expect(model.snapshot().sidebar).toEqual({ width: 321, collapsed: true });
    model.toggleSidebar();
    expect(model.snapshot().sidebar).toEqual({ width: 321, collapsed: false });
  });
});

describe("what a rail entry does under the pointer", () => {
  function selectButton(item: string): HTMLButtonElement {
    const button = document.querySelector<HTMLButtonElement>(
      `[data-tree-item-id="${item}"]`,
    );
    if (!button) throw new Error(`no tree item ${item}`);
    return button;
  }

  /** The same walk `RowTooltip` does, from whatever the pointer came to rest on. */
  function rowTooltip(inside: Element): HTMLElement {
    const element = inside.closest<HTMLElement>("[data-tooltip-lines]");
    if (!element) throw new Error("nothing here raises a tooltip");
    return element;
  }

  it("selects the row, and does not open the repository", () => {
    const rail = mount(true, REPOSITORY);
    selectButton("workspace:w-1").click();
    expect(rail.openLink).not.toHaveBeenCalled();
    expect(rail.dispatch).toHaveBeenCalledWith({
      kind: "select_context",
      context: { kind: "workspace", workspaceId: "w-1" },
    });
  });

  it("leaves the expanded row's folder glyph no link: it is part of the row", () => {
    mount(false, REPOSITORY);
    const glyph = document.querySelector(".workspace-row .row-glyph");
    expect(glyph?.tagName).toBe("SPAN");
    expect(glyph).toHaveAttribute("aria-hidden", "true");
  });

  it("puts no link of any kind in the rail", () => {
    // Not hidden: absent.
    mount(true, REPOSITORY);
    expect(document.querySelector(".row-marks")).toBeNull();
    expect(
      controlsIn(document.querySelector(".workspace-row:not(.is-scratch)")),
    ).toEqual([
      "widget ワークスペース",
      "widget にエージェントを作成",
      "widget を閉じる",
    ]);
  });

  it("says in the tooltip exactly what the expanded row says", () => {
    mount(false, REPOSITORY);
    const expandedWorkspace = rowTooltip(
      selectButton("workspace:w-1"),
    ).getAttribute("data-tooltip-lines");
    const expandedAgent = rowTooltip(
      screen.getByRole("button", { name: /^Codex/u }),
    ).getAttribute("data-tooltip-lines");
    cleanup();
    mount(true, REPOSITORY);
    expect(rowTooltip(selectButton("workspace:w-1"))).toHaveAttribute(
      "data-tooltip-lines",
      expandedWorkspace,
    );
    expect(
      rowTooltip(screen.getByRole("button", { name: /^Codex/ })),
    ).toHaveAttribute("data-tooltip-lines", expandedAgent);
  });

  it("carries the branch and the work as facts, each behind its own mark", () => {
    mount(true, REPOSITORY);
    const button = selectButton("workspace:w-1");
    const row = rowTooltip(button);
    expect(tooltipLinesOf(row)).toEqual([
      { text: "widget", style: "name" },
      {
        icon: "repository",
        text: "github.com/example/widget",
        style: "muted",
        href: "https://github.com/example/widget",
      },
      { text: "/projects/widget", style: "muted", copy: "/projects/widget" },
      { icon: "branch", text: "feature/128-tidy", style: "muted" },
      {
        icon: "issueOpen",
        text: "#128 Tidy the rail",
        style: "muted",
        href: "https://github.com/example/widget/issues/128",
      },
      {
        icon: "pullRequestDraft",
        text: "#131 Tidy the rail",
        style: "muted",
        href: "https://github.com/example/widget/pull/131",
      },
    ]);
    expect(button.getAttribute("aria-label")).toBe(
      [
        "widget ワークスペース",
        "リポジトリ github.com/example/widget",
        "パス /projects/widget",
        "ブランチ feature/128-tidy",
        "Issue #128、オープン: Tidy the rail",
        "プルリクエスト #131、ドラフト: Tidy the rail",
      ].join("\n"),
    );
  });

  /**
   * In the rail the select button is a zero-by-zero box (`AgentRow.tsx` says
   * why), and `RowTooltip` asks for nothing for an empty box: so the lines are
   * on the row.
   */
  it("raises an Agent's tooltip from the row, which the rail leaves a box", () => {
    mount(true, REPOSITORY);
    const mark = document.querySelector(".agent-row .row-glyph");
    if (!mark) throw new Error("the rail draws no status mark");
    const row = rowTooltip(mark);
    expect(row).toHaveClass("agent-row");
    expect(tooltipLinesOf(row)).toEqual([{ status: "unread", text: "Codex" }]);
    // The two rules that leave the button without a box.
    const shell = readSheet("src/shell/styles/shell.css");
    expect(shell).toContain(
      '.sidebar[data-collapsed="true"] .row-text,\n.sidebar[data-collapsed="true"] .sidebar-empty {\n  display: none;\n}',
    );
    expect(shell).toContain(
      '.sidebar[data-collapsed="true"] .agent-row .sidebar-context-button {\n  flex: 0 0 0;',
    );
  });

  it("names a named Agent first in its rail tooltip, then what it is doing", () => {
    mount(true, undefined, vi.fn(), {
      name: "Investigator",
      named: true,
      drawn: { status: "working", unread: undefined },
      activity: "Reading the reconciler",
    });
    const row = document.querySelector(".agent-row");
    expect(tooltipLinesOf(row)).toEqual([
      { status: "working", text: "Investigator" },
      { text: "Reading the reconciler", style: "muted" },
    ]);
  });

  /** The pointer is over the status mark, which is not inside the button. */
  it("raises it when the pointer rests on a rail Agent", () => {
    vi.useFakeTimers();
    try {
      mount(true, REPOSITORY);
      const row = document.querySelector(".agent-row");
      const mark = row?.querySelector(".row-glyph");
      if (!row || !mark) throw new Error("the rail draws no Agent");
      // jsdom lays nothing out, so the row says where it is in the window:
      // on the rail, under the title band.
      row.getBoundingClientRect = () =>
        ({
          left: 0,
          right: 40,
          top: 38 + 60,
          bottom: 38 + 86,
          width: 40,
          height: 26,
        }) as DOMRect;
      fireEvent.pointerOver(mark);
      act(() => {
        vi.advanceTimersByTime(300);
      });
      expect(tooltipRequest()?.lines).toEqual([
        { status: "unread", text: "Codex" },
      ]);
      expect(tooltipRequest()?.anchor).toEqual({
        x: 0,
        y: 38 + 60,
        width: 40,
        height: 26,
      });
    } finally {
      vi.useRealTimers();
    }
  });
});
