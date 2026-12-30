// @vitest-environment jsdom

/**
 * Dragging a row in the Sidebar: the part that is only true on screen. Where a
 * row may go is tested in `model/workspaceOrder.test.ts`.
 */

import { aNumberedWorkspaceId } from "../../../model/ids.testKit";
import type { WorkspaceId } from "../../../model/ids";
import { bareSnapshot } from "../../snapshot.fixture";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PageIntent, AppSnapshotWire } from "../../../ipc/appShell";
import {
  agentRow,
  workspaceRow,
  scratchWorkspace,
} from "../../../ipc/appShell.testKit";
import { edgeScroll } from "./reorder";
import { installRoleKeys } from "../../accessibility/roleKeys";
import { sidebarBridge, sidebarValue, SidebarOf } from "./mount.testKit.js";

// As the page's document has them.
installRoleKeys(document);

window.devhub = sidebarBridge();

const ALPHA_ID = aNumberedWorkspaceId(1);
const WIDGET_ID = aNumberedWorkspaceId(2);
const WT_A_ID = aNumberedWorkspaceId(3);
const WT_B_ID = aNumberedWorkspaceId(4);
const ZEBRA_ID = aNumberedWorkspaceId(5);
const FIRST = "00000000-0000-4000-8000-0000000000a1";
const SECOND = "00000000-0000-4000-8000-0000000000a2";

/** Every row is twenty pixels tall, so 5 is its top half and 15 its bottom. */
const ROW_HEIGHT = 20;

beforeEach(() => {
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue({
    top: 0,
    bottom: ROW_HEIGHT,
    height: ROW_HEIGHT,
    left: 0,
    right: 100,
    width: 100,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  } as DOMRect);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function agent(id: string, workspaceId: WorkspaceId, ordinal: number) {
  return agentRow(id, workspaceId, {
    name: `a-${String(ordinal + 1)}`,
    ordinal,
  });
}

function workspace(
  id: string,
  label: string,
  groupKey: string,
  agents: ReturnType<typeof agent>[] = [],
) {
  return workspaceRow(id, label, {
    groupKey,
    agents,
  });
}

/** `alpha` with two Agents, `widget` with two worktrees under it, then `zebra`. */
function snapshot(): AppSnapshotWire {
  return bareSnapshot({
    workspaces: [
      scratchWorkspace(),
      workspace(ALPHA_ID, "alpha", "/projects/alpha", [
        agent(FIRST, ALPHA_ID, 0),
        agent(SECOND, ALPHA_ID, 1),
      ]),
      workspace(WIDGET_ID, "widget", "/projects/widget"),
      workspace(WT_A_ID, "widget_a", "/projects/widget"),
      workspace(WT_B_ID, "widget_b", "/projects/widget"),
      workspace(ZEBRA_ID, "zebra", "/projects/zebra"),
    ],
  });
}

function mount(dispatch: (intent: PageIntent) => void) {
  const value = sidebarValue({ dispatch });
  render(<SidebarOf value={value} snapshot={snapshot()} />);
}

/** The `treeitem` a row's own button sits in — the element that is dragged. */
function row(name: RegExp): HTMLElement {
  const button = screen.getByRole("button", { name });
  const item = button.closest<HTMLElement>("[role=treeitem]");
  if (!item) throw new Error("row has no tree item");
  return item;
}

const WIDGET = /widget ワークスペース/;
const WT_A = /widget_a ワークスペース/;
const WT_B = /widget_b ワークスペース/;
const ALPHA = /alpha ワークスペース/;
const ZEBRA = /zebra ワークスペース/;

/** `dataTransfer` as jsdom does not supply it; the payload is never read. */
const transfer = () => ({
  setData: vi.fn(),
  effectAllowed: "",
  dropEffect: "",
});

/**
 * `dragover` at a point in the row.
 *
 * Built by hand rather than through `fireEvent.dragOver`: jsdom has no
 * `DragEvent`, so the coordinates a synthetic one is given never reach the
 * handler.
 */
function dragOver(target: HTMLElement, half: "top" | "bottom") {
  fireEvent(
    target,
    new MouseEvent("dragover", {
      bubbles: true,
      cancelable: true,
      clientY: half === "top" ? 5 : 15,
    }),
  );
}

describe("picking a row up", () => {
  it("dims the rows it may not land among, and lights the ones it may", () => {
    mount(vi.fn());
    fireEvent.dragStart(row(WT_A), { dataTransfer: transfer() });

    expect(row(WT_A)).toHaveAttribute("data-reorder-target", "true");
    expect(row(WT_B)).toHaveAttribute("data-reorder-target", "true");
    expect(row(WIDGET)).toHaveAttribute("data-reorder-target", "false");
    expect(row(ALPHA)).toHaveAttribute("data-reorder-target", "false");
    expect(row(ZEBRA)).toHaveAttribute("data-reorder-target", "false");
  });

  it("says which row is in the air, and the pane says a drag is on", () => {
    mount(vi.fn());
    fireEvent.dragStart(row(ZEBRA), { dataTransfer: transfer() });
    expect(row(ZEBRA)).toHaveAttribute("data-dragging", "true");
    expect(row(ALPHA)).not.toHaveAttribute("data-dragging");
    expect(
      screen.getByRole("complementary", {
        name: "ワークスペースのナビゲーション",
      }),
    ).toHaveAttribute("data-reordering", "true");
  });

  it("lets a repository move among the other repositories", () => {
    mount(vi.fn());
    fireEvent.dragStart(row(WIDGET), { dataTransfer: transfer() });
    expect(row(ALPHA)).toHaveAttribute("data-reorder-target", "true");
    expect(row(ZEBRA)).toHaveAttribute("data-reorder-target", "true");
    expect(row(WT_A)).toHaveAttribute("data-reorder-target", "false");
  });

  it("says nothing about range when nothing is being dragged", () => {
    mount(vi.fn());
    expect(row(ALPHA)).not.toHaveAttribute("data-reorder-target");
    expect(
      screen.getByRole("complementary", {
        name: "ワークスペースのナビゲーション",
      }),
    ).not.toHaveAttribute("data-reordering");
  });
});

describe("the line that says where it will land", () => {
  it("is above the row when the pointer is in its top half", () => {
    mount(vi.fn());
    fireEvent.dragStart(row(ZEBRA), { dataTransfer: transfer() });
    dragOver(row(ALPHA), "top");
    expect(row(ALPHA)).toHaveAttribute("data-drop-before", "true");
    expect(row(ALPHA)).not.toHaveAttribute("data-drop-after");
  });

  it("moves to the next gap when the pointer crosses into the bottom half", () => {
    mount(vi.fn());
    fireEvent.dragStart(row(ZEBRA), { dataTransfer: transfer() });
    dragOver(row(ALPHA), "bottom");
    expect(row(WIDGET)).toHaveAttribute("data-drop-before", "true");
    expect(row(ALPHA)).not.toHaveAttribute("data-drop-before");
  });

  it("is drawn below the last row for the one gap no row can name", () => {
    mount(vi.fn());
    fireEvent.dragStart(row(ALPHA), { dataTransfer: transfer() });
    dragOver(row(ZEBRA), "bottom");
    expect(row(ZEBRA)).toHaveAttribute("data-drop-after", "true");
  });

  it("is nowhere while the pointer is over a row out of range", () => {
    mount(vi.fn());
    fireEvent.dragStart(row(WT_A), { dataTransfer: transfer() });
    dragOver(row(ALPHA), "top");
    expect(row(ALPHA)).not.toHaveAttribute("data-drop-before");
    expect(row(WIDGET)).not.toHaveAttribute("data-drop-before");
  });

  it("goes away when the row is put down", () => {
    mount(vi.fn());
    fireEvent.dragStart(row(ZEBRA), { dataTransfer: transfer() });
    dragOver(row(ALPHA), "top");
    fireEvent.dragEnd(row(ZEBRA));
    expect(row(ALPHA)).not.toHaveAttribute("data-drop-before");
    expect(
      screen.getByRole("complementary", {
        name: "ワークスペースのナビゲーション",
      }),
    ).not.toHaveAttribute("data-reordering");
  });
});

describe("letting go", () => {
  it("asks for the whole order the drop comes to", () => {
    const dispatch = vi.fn().mockResolvedValue(undefined);
    mount(dispatch);
    fireEvent.dragStart(row(ZEBRA), { dataTransfer: transfer() });
    dragOver(row(ALPHA), "top");
    fireEvent.drop(row(ALPHA), { dataTransfer: transfer() });

    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch).toHaveBeenCalledWith({
      kind: "reorder_workspaces",
      order: [ZEBRA_ID, ALPHA_ID, WIDGET_ID, WT_A_ID, WT_B_ID],
    });
  });

  it("moves a worktree within its group and takes nothing else with it", () => {
    const dispatch = vi.fn().mockResolvedValue(undefined);
    mount(dispatch);
    fireEvent.dragStart(row(WT_B), { dataTransfer: transfer() });
    dragOver(row(WT_A), "top");
    fireEvent.drop(row(WT_A), { dataTransfer: transfer() });

    expect(dispatch).toHaveBeenCalledWith({
      kind: "reorder_workspaces",
      order: [ALPHA_ID, WIDGET_ID, WT_B_ID, WT_A_ID, ZEBRA_ID],
    });
  });

  it("asks for nothing when the row is let go where it already was", () => {
    const dispatch = vi.fn().mockResolvedValue(undefined);
    mount(dispatch);
    fireEvent.dragStart(row(WT_A), { dataTransfer: transfer() });
    dragOver(row(WT_A), "top");
    fireEvent.drop(row(WT_A), { dataTransfer: transfer() });
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("moves an Agent within its own workspace", () => {
    const dispatch = vi.fn().mockResolvedValue(undefined);
    mount(dispatch);
    const second = row(/^a-2/);
    fireEvent.dragStart(second, { dataTransfer: transfer() });
    dragOver(row(/^a-1/), "top");
    fireEvent.drop(row(/^a-1/), { dataTransfer: transfer() });

    expect(dispatch).toHaveBeenCalledWith({
      kind: "reorder_agents",
      workspaceId: ALPHA_ID,
      order: [SECOND, FIRST],
    });
  });

  it("keeps an Agent out of another workspace's list", () => {
    mount(vi.fn());
    fireEvent.dragStart(row(/^a-1/), { dataTransfer: transfer() });
    expect(row(ZEBRA)).toHaveAttribute("data-reorder-target", "false");
    expect(row(/^a-2/)).toHaveAttribute("data-reorder-target", "true");
  });

  it("asks for nothing when the row is let go outside the range", () => {
    const dispatch = vi.fn().mockResolvedValue(undefined);
    mount(dispatch);
    fireEvent.dragStart(row(WT_A), { dataTransfer: transfer() });
    dragOver(row(ZEBRA), "top");
    fireEvent.drop(row(ZEBRA), { dataTransfer: transfer() });
    expect(dispatch).not.toHaveBeenCalled();
  });
});

describe("what does not move", () => {
  it("leaves Scratch out of it: it is the first row by definition", () => {
    mount(vi.fn());
    const scratch = screen.getByRole("button", {
      name: /^Scratch ワークスペース/,
    });
    expect(scratch.closest("[role=treeitem]")).toHaveAttribute(
      "draggable",
      "false",
    );
  });
});

describe("moving a row with the keyboard", () => {
  function focus(name: RegExp): HTMLElement {
    const button = screen.getByRole("button", { name });
    button.focus();
    return button;
  }

  const arrow = (on: HTMLElement, key: "ArrowUp" | "ArrowDown") =>
    fireEvent.keyDown(on, { key, altKey: true });

  it("moves a repository past the group below it, worktrees and all", () => {
    const dispatch = vi.fn().mockResolvedValue(undefined);
    mount(dispatch);
    arrow(focus(WIDGET), "ArrowDown");
    expect(dispatch).toHaveBeenCalledWith({
      kind: "reorder_workspaces",
      order: [ALPHA_ID, ZEBRA_ID, WIDGET_ID, WT_A_ID, WT_B_ID],
    });
  });

  it("moves an Agent within its own workspace", () => {
    const dispatch = vi.fn().mockResolvedValue(undefined);
    mount(dispatch);
    arrow(focus(/^a-1/), "ArrowDown");
    expect(dispatch).toHaveBeenCalledWith({
      kind: "reorder_agents",
      workspaceId: ALPHA_ID,
      order: [SECOND, FIRST],
    });
  });

  it("will not lift a worktree over its own repository", () => {
    const dispatch = vi.fn().mockResolvedValue(undefined);
    mount(dispatch);
    arrow(focus(WT_A), "ArrowUp");
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("is a no-op at the ends, and moves the focus nowhere doing it", () => {
    const dispatch = vi.fn().mockResolvedValue(undefined);
    mount(dispatch);
    const top = focus(ALPHA);
    arrow(top, "ArrowUp");
    expect(dispatch).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(top);
  });

  it("leaves the plain arrows walking the tree", () => {
    const dispatch = vi.fn().mockResolvedValue(undefined);
    mount(dispatch);
    fireEvent.keyDown(focus(ALPHA), { key: "ArrowDown" });
    expect(dispatch).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: /^a-1/ }),
    );
  });
});

describe("dropping at the ends of the list", () => {
  const DRAWN = [
    ALPHA_ID,
    FIRST,
    SECOND,
    WIDGET_ID,
    WT_A_ID,
    WT_B_ID,
    ZEBRA_ID,
  ];

  beforeEach(() => {
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
      function (this: Element) {
        const at = DRAWN.indexOf(this.getAttribute("data-reorder-id") ?? "");
        const top = at < 0 ? 0 : at * ROW_HEIGHT;
        return {
          top,
          bottom: top + ROW_HEIGHT,
          height: ROW_HEIGHT,
          left: 0,
          right: 100,
          width: 100,
          x: 0,
          y: top,
          toJSON: () => ({}),
        } as DOMRect;
      },
    );
  });

  const region = () => {
    const element = document.querySelector<HTMLElement>(
      ".sidebar-scroll-region",
    );
    if (!element) throw new Error("no list area");
    return element;
  };
  const overArea = (clientY: number) =>
    fireEvent(
      region(),
      new MouseEvent("dragover", { bubbles: true, cancelable: true, clientY }),
    );

  it("moves a row to the end from anywhere in the empty space under the list", () => {
    const dispatch = vi.fn().mockResolvedValue(undefined);
    mount(dispatch);
    fireEvent.dragStart(row(ALPHA), { dataTransfer: transfer() });
    overArea(600);
    expect(row(ZEBRA)).toHaveAttribute("data-drop-after", "true");
    fireEvent.drop(region(), { dataTransfer: transfer() });
    expect(dispatch).toHaveBeenCalledWith({
      kind: "reorder_workspaces",
      order: [WIDGET_ID, WT_A_ID, WT_B_ID, ZEBRA_ID, ALPHA_ID],
    });
  });

  it("moves a row to the start from the space above the first", () => {
    const dispatch = vi.fn().mockResolvedValue(undefined);
    mount(dispatch);
    fireEvent.dragStart(row(ZEBRA), { dataTransfer: transfer() });
    overArea(-40);
    expect(row(ALPHA)).toHaveAttribute("data-drop-before", "true");
    fireEvent.drop(region(), { dataTransfer: transfer() });
    expect(dispatch).toHaveBeenCalledWith({
      kind: "reorder_workspaces",
      order: [ZEBRA_ID, ALPHA_ID, WIDGET_ID, WT_A_ID, WT_B_ID],
    });
  });

  it("takes the start from Scratch, the row above every other", () => {
    mount(vi.fn());
    fireEvent.dragStart(row(ZEBRA), { dataTransfer: transfer() });
    dragOver(row(/^Scratch ワークスペース/), "bottom");
    expect(row(ALPHA)).toHaveAttribute("data-drop-before", "true");
  });

  it("reads a worktree row as its repository's group, for a repository in the air", () => {
    const dispatch = vi.fn().mockResolvedValue(undefined);
    mount(dispatch);
    fireEvent.dragStart(row(ALPHA), { dataTransfer: transfer() });
    dragOver(row(WT_B), "top");
    expect(row(ZEBRA)).toHaveAttribute("data-drop-before", "true");
    fireEvent.drop(row(WT_B), { dataTransfer: transfer() });
    expect(dispatch).toHaveBeenCalledWith({
      kind: "reorder_workspaces",
      order: [WIDGET_ID, WT_A_ID, WT_B_ID, ALPHA_ID, ZEBRA_ID],
    });
  });

  it("reads a repository's own row as the start of its worktrees", () => {
    mount(vi.fn());
    fireEvent.dragStart(row(WT_B), { dataTransfer: transfer() });
    dragOver(row(WIDGET), "bottom");
    expect(row(WT_A)).toHaveAttribute("data-drop-before", "true");
  });

  it("reads an Agent row as its Workspace's, for a Workspace in the air", () => {
    mount(vi.fn());
    fireEvent.dragStart(row(ZEBRA), { dataTransfer: transfer() });
    dragOver(row(/^a-1/), "top");
    expect(row(ALPHA)).toHaveAttribute("data-drop-before", "true");
  });

  it("reads an Agent's own Workspace row as the start of its Agents", () => {
    mount(vi.fn());
    fireEvent.dragStart(row(/^a-2/), { dataTransfer: transfer() });
    dragOver(row(ALPHA), "top");
    expect(row(/^a-1/)).toHaveAttribute("data-drop-before", "true");
  });

  it("puts an Agent at the end of its own Workspace's from the space under the list", () => {
    mount(vi.fn());
    fireEvent.dragStart(row(/^a-1/), { dataTransfer: transfer() });
    overArea(600);
    expect(row(/^a-2/)).toHaveAttribute("data-drop-after", "true");
  });

  it("still splits no group and takes no Agent out of its Workspace", () => {
    mount(vi.fn());
    fireEvent.dragStart(row(WT_A), { dataTransfer: transfer() });
    dragOver(row(ZEBRA), "bottom");
    expect(row(WT_B)).not.toHaveAttribute("data-drop-after");
    expect(row(ZEBRA)).not.toHaveAttribute("data-drop-after");
    cleanup();
    mount(vi.fn());
    fireEvent.dragStart(row(/^a-1/), { dataTransfer: transfer() });
    dragOver(row(ZEBRA), "top");
    expect(row(/^a-1/)).not.toHaveAttribute("data-drop-before");
  });
});

describe("scrolling while dragging", () => {
  const area = { top: 100, bottom: 500 };

  it("scrolls towards the edge the pointer is near, faster the nearer", () => {
    expect(edgeScroll(area, 300)).toBe(0);
    expect(edgeScroll(area, 120)).toBeLessThan(0);
    expect(edgeScroll(area, 101)).toBeLessThan(edgeScroll(area, 120));
    expect(edgeScroll(area, 480)).toBeGreaterThan(0);
    expect(edgeScroll(area, 499)).toBeGreaterThan(edgeScroll(area, 480));
    expect(edgeScroll(area, 900)).toBe(12);
    expect(edgeScroll(area, -50)).toBe(-12);
  });
});
