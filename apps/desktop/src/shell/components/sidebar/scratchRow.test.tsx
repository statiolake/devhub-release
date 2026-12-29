// @vitest-environment jsdom

/**
 * Scratch is today's daily folder, and the Sidebar draws it as the Workspace
 * it is: the first row of the tree, under the name "Scratch" and the terminal
 * mark, with its Agents under it and its folder in its tooltip. Yesterday's
 * folder is not Scratch any more, and is drawn like any other Workspace.
 */

import { bareSnapshot } from "../../snapshot.fixture";
import { aWorkspaceId } from "../../../model/ids.testKit";
import "@testing-library/jest-dom/vitest";
import { cleanup, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppSnapshotWire } from "../../../ipc/appShell";
import {
  agentRow,
  workspaceRow,
  SCRATCH_ID,
  scratchWorkspace,
} from "../../../ipc/appShell.testKit";
import { mount } from "./mount.testKit";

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

/** Yesterday's folder: the Workspace Scratch was until midnight. */
const YESTERDAY = workspaceRow("w-yesterday", "20260922", {
  root: "/home/example/junk/20260922",
  displayRoot: "~/junk/20260922",
  key: "/home/example/junk/20260922",
  agents: [agentRow("a-old", aWorkspaceId("w-yesterday"))],
});

function snapshot(scratchWorkspaceId = SCRATCH_ID): AppSnapshotWire {
  return bareSnapshot({
    scratchWorkspaceId,
    workspaces: [
      scratchWorkspace({
        agents: [agentRow("a-today", SCRATCH_ID)] as never,
      }),
      YESTERDAY,
    ],
  });
}

function tooltipOf(button: HTMLElement): string[] {
  const lines = JSON.parse(
    button.closest(".sidebar-row")?.getAttribute("data-tooltip-lines") ?? "[]",
  ) as { text: string }[];
  return lines.map((line) => line.text);
}

const treeItems = () =>
  screen
    .getByRole("tree", { name: "開いているワークスペース" })
    .querySelectorAll<HTMLElement>(
      "[role=treeitem][aria-level='1']:not([data-orchestrator])",
    );

describe("the Scratch row", () => {
  it("is the tree's first workspace row, named Scratch, with the terminal mark", () => {
    mount(snapshot());
    const first = treeItems()[0];
    expect(first.querySelector(".row-label")).toHaveTextContent(/^Scratch$/);
    expect(first.querySelector(".row-head .row-glyph svg")).toHaveAttribute(
      "data-glyph",
      "terminal",
    );
    expect(
      within(first).getByRole("button", { name: /^Scratch ワークスペース/ }),
    ).toHaveAttribute("aria-current", "page");
  });

  it("says in its tooltip which folder Scratch is today", () => {
    mount(snapshot());
    expect(
      tooltipOf(
        screen.getByRole("button", { name: /^Scratch ワークスペース/ }),
      ),
    ).toEqual(["Scratch", "~/junk/20260923"]);
  });

  it("keeps its Agents under it, like any Workspace", () => {
    mount(snapshot());
    const group = screen.getByRole("group", { name: "Scratch のエージェント" });
    expect(
      within(group).getByRole("button", { name: /^a-today/ }),
    ).toBeVisible();
  });

  it("is neither closed nor dragged", () => {
    mount(snapshot());
    const first = treeItems()[0];
    expect(first).toHaveAttribute("draggable", "false");
    expect(
      within(first).queryByRole("button", { name: / を閉じる$/ }),
    ).not.toBeInTheDocument();
  });

  it("refuses a snapshot whose Scratch is not among its Workspaces", () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(() => {
      mount(snapshot(aWorkspaceId("w-missing")));
    }).toThrow(/Scratch w-missing is not one of the snapshot's workspaces/);
  });
});

describe("yesterday's folder", () => {
  it("is an ordinary row, named by its folder", () => {
    mount(snapshot());
    const rows = treeItems();
    expect(rows).toHaveLength(2);
    const yesterday = rows[1];
    expect(yesterday.querySelector(".row-label")).toHaveTextContent(
      /^20260922$/,
    );
    expect(yesterday.querySelector(".row-head .row-glyph svg")).toHaveAttribute(
      "data-glyph",
      "folder",
    );
    expect(yesterday).toHaveAttribute("draggable", "true");
    expect(
      within(yesterday).getByRole("button", { name: "20260922 を閉じる" }),
    ).toBeInTheDocument();
    expect(
      tooltipOf(
        within(yesterday).getByRole("button", {
          name: /^20260922 ワークスペース/,
        }),
      ),
    ).toEqual(["20260922", "~/junk/20260922"]);
    expect(
      within(yesterday).getByRole("button", { name: /^a-old/ }),
    ).toBeInTheDocument();
  });

  it("stops being Scratch the moment the snapshot names another", () => {
    mount(snapshot(aWorkspaceId("w-yesterday")));
    const rows = treeItems();
    // First, with the terminal, and without a close — whatever it is called.
    expect(rows[0].querySelector(".row-label")).toHaveTextContent(/^20260922$/);
    expect(rows[0].querySelector(".row-head .row-glyph svg")).toHaveAttribute(
      "data-glyph",
      "terminal",
    );
    expect(
      within(rows[0]).queryByRole("button", { name: / を閉じる$/ }),
    ).not.toBeInTheDocument();
    expect(rows[1].querySelector(".row-head .row-glyph svg")).toHaveAttribute(
      "data-glyph",
      "folder",
    );
  });
});
