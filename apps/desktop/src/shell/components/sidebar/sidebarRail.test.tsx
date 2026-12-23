// @vitest-environment jsdom

/**
 * The Sidebar collapsed to its icon rail.
 *
 * The property worth pinning is that collapsing is *drawn* and never rendered
 * differently: the same rows in the same order, same buttons, same labels, same
 * roving tab stop. So the tree the arrows walk and the sentence a screen reader
 * reads are one set of markup in both states, and what CSS takes away is only
 * what needs width to be read. These tests say the markup is the same, that
 * what a rail cannot honour is gone, and that the state survives a restart.
 */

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
import type { SidebarValue } from "../../sidebar/SidebarContext";
import { SidebarContext } from "../../sidebar/SidebarContext";
import { Sidebar } from "./Sidebar";
import { SCRATCH_ID, scratchWorkspace } from "./scratch.fixture";
import {
  resetTooltipForTests,
  tooltipRequest,
} from "../../tooltip/tooltipState";
import { fakeOf } from "../../../model/fake.testKit";
import { readSheet } from "../../../../test/sheet";

window.devhub = {
  openModal: vi.fn(() => Promise.resolve("")),
  focusSurface: vi.fn(() => Promise.resolve()),
  onFocusSidebar: () => () => undefined,
  onPromptCaches: () => () => undefined,
  onChordKeys: () => () => undefined,
} as unknown as typeof window.devhub;

afterEach(() => {
  cleanup();
  resetTooltipForTests();
  vi.clearAllMocks();
});

function snapshot(
  collapsed: boolean,
  agent: Record<string, unknown> = {},
): AppSnapshotWire {
  return {
    schemaVersion: 1,
    revision: 1,
    readiness: "ready",
    selection: {
      context: { kind: "workspace", workspaceId: "w-1" },
    },
    sidebar: { width: 248, collapsed },
    smartButtons: {},
    scratchWorkspaceId: SCRATCH_ID,
    workspaces: [
      scratchWorkspace(),
      {
        id: "w-1",
        label: "widget",
        location: { kind: "local" },
        root: "/projects/widget",
        displayRoot: "/projects/widget",
        key: "/projects/widget",
        state: { kind: "available" },
        pinned: true,
        close: { kind: "idle" },
        canCreateAgent: true,
        agents: [
          {
            id: "a-1",
            workspaceId: "w-1",
            ordinal: 0,
            name: "Codex",
            profile: { id: "p", kind: "claude", chosenModel: undefined },
            drawn: { status: "idle", unread: "idle" },
            close: { kind: "idle" },
            activity: undefined,
            ...agent,
          },
        ],
      },
    ],
  } as unknown as AppSnapshotWire;
}

/** A repository row with every line the expanded Sidebar can draw. */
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
  const value = fakeOf<SidebarValue>("SidebarValue", {
    dispatch,
    openLink,
    closeWorkspace: vi.fn(),
    reportFailure: vi.fn(),
    agentProfiles: { availability: "available", profiles: [] },
    usageLimits: { clis: [] },
    repositoryStatus: {
      workspaces: repository ? [repository] : [],
    },
    appearance: undefined,
    board: undefined,
  });
  render(
    <SidebarContext.Provider value={value}>
      <Sidebar snapshot={snapshot(collapsed, agent)} />
    </SidebarContext.Provider>,
  );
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
    // The roving tab stop is still on the selected row.
    expect(
      screen.getByRole("button", { name: /widget ワークスペース/ }),
    ).toHaveAttribute("tabindex", "0");
  });

  /**
   * "This one asked for you and you have not been" is the fact a rail is least
   * able to afford to lose, and there is no separate dot to keep any more: the
   * status mark draws it — see `unreadShows` — so the rail keeps it by keeping
   * the one mark it was always going to keep.
   */
  it("keeps the unread mark, which is the status mark itself", () => {
    mount(true);
    expect(document.querySelector(".agent-row .mac-status")).toHaveAttribute(
      "data-status",
      "unread",
    );
  });

  it("names each row in a tooltip, since the words are off", () => {
    mount(true);
    const lines = JSON.parse(
      screen
        .getByRole("button", { name: /^Scratch ワークスペース/ })
        .closest(".sidebar-row")
        ?.getAttribute("data-tooltip-lines") ?? "[]",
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
    // jsdom has no pointer capture, nor pointer events.
    Element.prototype.setPointerCapture = vi.fn();
    Element.prototype.hasPointerCapture = vi.fn(() => false);
    globalThis.PointerEvent ??= class extends MouseEvent {
      readonly pointerId: number;
      constructor(type: string, init: PointerEventInit = {}) {
        super(type, init);
        this.pointerId = init.pointerId ?? 0;
      }
    } as unknown as typeof PointerEvent;
    const { dispatch } = mount(false);
    const edge = screen.getByRole("separator", {
      name: "サイドバーのサイズを変更",
    });
    const width = () => edge.getAttribute("aria-valuenow");
    const move = (clientX: number) =>
      fireEvent.pointerMove(edge, { clientX, buttons: 1, pointerId: 1 });
    fireEvent.pointerDown(edge, { button: 0, clientX: 252, pointerId: 1 });
    move(300);
    expect(width()).toBe("296");
    // The page beside it takes the keys back with the button held.
    fireEvent.blur(window);
    move(272);
    expect(width()).toBe("268");
    move(900);
    expect(width()).toBe("400");
    move(312);
    expect(dispatch).not.toHaveBeenCalled();
    fireEvent.pointerUp(edge, { clientX: 312, pointerId: 1 });
    expect(dispatch.mock.calls).toEqual([
      [{ type: "resize_sidebar", width: 308 }],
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

/**
 * The pointer, in a rail, is in the position a screen reader is always in: the
 * words are off and the glyph is all there is. So it is told the same thing —
 * one composition, handed to `aria-label` when the row is drawn and to `title`
 * when it is not — and the entry it points at selects the row, because in the
 * rail the entry is the whole of what there is to click.
 */
describe("what a rail entry does under the pointer", () => {
  /**
   * The row's own select control, named by the tree item it is.
   *
   * By the attribute and not by its accessible name: the folder glyph is the
   * link to the repository's page and says the same sentence with "open on
   * GitHub" after it, so a name match would find two buttons in the expanded
   * row and one in the rail, which is the difference this file is about.
   */
  function selectButton(item: string): HTMLButtonElement {
    const button = document.querySelector<HTMLButtonElement>(
      `[data-tree-item-id="${item}"]`,
    );
    if (!button) throw new Error(`no tree item ${item}`);
    return button;
  }

  /**
   * The element a tooltip would be raised from for something inside a row.
   *
   * The same walk `RowTooltip` does — `closest()` up from whatever the pointer
   * came to rest on — so this asks the question the pointer asks rather than
   * naming the element the answer happens to be.
   */
  function rowTooltip(inside: Element): HTMLElement {
    const element = inside.closest<HTMLElement>("[data-tooltip-lines]");
    if (!element) throw new Error("nothing here raises a tooltip");
    return element;
  }

  it("selects the row, and does not open the repository", () => {
    const rail = mount(true, REPOSITORY);
    expect(screen.queryByRole("button", { name: /on GitHub$/u })).toBeNull();
    selectButton("workspace:w-1").click();
    expect(rail.openLink).not.toHaveBeenCalled();
    expect(rail.dispatch).toHaveBeenCalledWith({
      type: "select_context",
      context: { kind: "workspace", workspaceId: "w-1" },
    });
  });

  it("leaves the expanded row's folder glyph no link: it is part of the row", () => {
    // The glyph used to open the repository's page, and people pressed it
    // meaning to select the row. It is an inert mark now, under the select
    // button's hit area, so a click on it is a click on the row. The way to
    // GitHub is the row's trailing marks.
    mount(false, REPOSITORY);
    const glyph = document.querySelector(".workspace-row .row-glyph");
    expect(glyph?.tagName).toBe("SPAN");
    expect(glyph).toHaveAttribute("aria-hidden", "true");
    expect(screen.queryByRole("button", { name: /on GitHub$/u })).toBeNull();
    expect(document.querySelector(".row-glyph-button")).toBeNull();
  });

  it("puts no link of any kind in the rail", () => {
    // Not hidden — absent. A link that is merely invisible is still a link the
    // pointer can find.
    mount(true, REPOSITORY);
    expect(document.querySelector(".row-glyph-button")).toBeNull();
    expect(document.querySelector(".row-marks")).toBeNull();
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

  /**
   * The facts, and no label words: the mark in front of each line is what the
   * word "branch" used to be. The words survive in `aria-label`, which is the
   * one reader that has no mark to look at.
   *
   * Three of the facts name pages on GitHub, and none carries a link: the
   * box says them, and the row's Issue and pull request marks are the way
   * there.
   */
  it("carries the branch and the work as facts, each behind its own mark", () => {
    mount(true, REPOSITORY);
    const button = selectButton("workspace:w-1");
    const row = rowTooltip(button);
    // The repository, the Issue and the pull request are the box's links:
    // the folder glyph is inert and the marks have no hover of their own.
    expect(JSON.parse(row.getAttribute("data-tooltip-lines") ?? "[]")).toEqual([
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
    // The spoken sentence stays on the control that is spoken: the facts are
    // the row's and the name is the button's, which is the one reader that has
    // no mark to look at.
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
   * The rail's Agent entry, which had no tooltip at all.
   *
   * The lines were on the select button, and in the rail an Agent's button
   * holds nothing: its mark is the sibling in the icon column and its words
   * are off, so it is a zero-by-zero box. `RowTooltip` clips a row's box to
   * the column and asks for nothing when what comes back is empty — which is
   * every rail Agent, every time. A Workspace's button kept a box because the
   * rail draws its glyph inside it, which is why one kind of entry answered
   * the pointer and the other did not.
   *
   * So the anchor is the row, in both states and for both kinds of entry, and
   * the row is what the tooltip was always about.
   */
  it("raises an Agent's tooltip from the row, which the rail leaves a box", () => {
    mount(true, REPOSITORY);
    const mark = document.querySelector(".agent-row .row-glyph");
    if (!mark) throw new Error("the rail draws no status mark");
    const row = rowTooltip(mark);
    expect(row).toHaveClass("agent-row");
    expect(JSON.parse(row.getAttribute("data-tooltip-lines") ?? "[]")).toEqual([
      { icon: "statusUnread", text: "Codex", tone: "idle" },
    ]);
    // The element it used to be on, and the two rules that leave it without a
    // box: its words come off and it is told to take no width. The markup is
    // the same in both states — the collapse is drawn — so this is a fact
    // about the stylesheet and there is nowhere else for it to be said.
    const shell = readSheet("src/shell/styles/shell.css");
    expect(shell).toContain(
      '.sidebar[data-collapsed="true"] .row-text,\n.sidebar[data-collapsed="true"] .sidebar-empty {\n  display: none;\n}',
    );
    expect(shell).toContain(
      '.sidebar[data-collapsed="true"] .agent-row .sidebar-context-button {\n  flex: 0 0 0;',
    );
  });

  /**
   * An Agent somebody named is asked about by its name on the rail too, and
   * the box is where what it is doing went: the row says that after the name,
   * and the rail has taken the row's words away.
   */
  it("names a named Agent first in its rail tooltip, then what it is doing", () => {
    mount(true, undefined, vi.fn(), {
      name: "Investigator",
      named: true,
      drawn: { status: "working", unread: undefined },
      activity: "Reading the reconciler",
    });
    const row = document.querySelector(".agent-row");
    expect(JSON.parse(row?.getAttribute("data-tooltip-lines") ?? "[]")).toEqual(
      [
        { icon: "statusWorking", text: "Investigator", tone: "working" },
        { text: "Reading the reconciler", style: "muted" },
      ],
    );
  });

  /**
   * And the pointer resting on it raises that tooltip. The attribute being
   * in the markup is half the fact; the other half is that the walk from
   * what the pointer is actually over — the status mark, which is not inside
   * the button — reaches it.
   */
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
        { icon: "statusUnread", text: "Codex", tone: "idle" },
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
