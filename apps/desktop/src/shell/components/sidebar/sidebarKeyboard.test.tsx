// @vitest-environment jsdom

/**
 * The way into the Sidebar with a keyboard, and the way back out.
 *
 * Everything the Sidebar can do with a keyboard was already written — a roving
 * tree, arrows, Home/End, `:focus-visible` row controls — and none of it could
 * be reached: a workbench is a native view that never gives Tab back, and the
 * Agent pane is an xterm that swallows it. So there is one command that puts
 * the keyboard on the selected row and one key that hands it back, and these
 * are the tests that say both are true.
 */

import { aWorkspaceId, anAgentId } from "../../../model/ids.testKit";
import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppSnapshotWire } from "../../../ipc/appShell";
import type { SidebarValue } from "../../sidebar/SidebarContext";
import { SidebarContext } from "../../sidebar/SidebarContext";
import { Sidebar } from "./Sidebar";
import { ON_SCRATCH, SCRATCH_ID, scratchWorkspace } from "./scratch.fixture";
import { fakeOf } from "../../../model/fake.testKit";
import { installRoleKeys } from "../../accessibility/roleKeys";

// As the page's document has them.
installRoleKeys(document);

/** Who hears `focus_sidebar` from main. */
let listeners: (() => void)[] = [];
const focusSurface = vi.fn(() => Promise.resolve());

window.devhub = {
  openModal: vi.fn(() => Promise.resolve("")),
  focusSurface,
  onFocusSidebar: (listener: () => void) => {
    listeners.push(listener);
    return () => {
      listeners = listeners.filter((one) => one !== listener);
    };
  },
  // The Sidebar asks main for its tooltips now rather than drawing them
  // (`RowTooltip.tsx`), so every render of it reaches these three.
  onSidebarArea: () => () => undefined,
  onPromptCaches: () => () => undefined,
  onChordKeys: () => () => undefined,
  showTooltip: () => undefined,
  hideTooltip: () => undefined,
  releaseTooltip: () => undefined,
} as unknown as typeof window.devhub;

function focusSidebar(): void {
  act(() => {
    for (const listener of [...listeners]) listener();
  });
}

afterEach(() => {
  cleanup();
  listeners = [];
  vi.clearAllMocks();
});

function agent(id: string, workspaceId: string, ordinal: number) {
  return {
    id,
    workspaceId,
    ordinal,
    name: id,
    profile: { id: "p", kind: "claude", chosenModel: undefined },
    drawn: { status: "idle", unread: undefined },
    close: { kind: "idle" },
    activity: undefined,
  };
}

function snapshotOn(
  context: AppSnapshotWire["selection"]["context"],
): AppSnapshotWire {
  return {
    schemaVersion: 1,
    revision: 1,
    readiness: "ready",
    selection: { context },
    sidebar: { width: 248 },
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
        agents: [agent("a-1", "w-1", 0)],
      },
    ],
  } as unknown as AppSnapshotWire;
}

function mount(snapshot: AppSnapshotWire) {
  const value = fakeOf<SidebarValue>("SidebarValue", {
    dispatch: vi.fn().mockResolvedValue(undefined),
    openLink: vi.fn(),
    closeWorkspace: vi.fn(),
    reportFailure: vi.fn(),
    agentProfiles: { availability: "available", profiles: [] },
    usageLimits: { clis: [] },
    repositoryStatus: { workspaces: [] },
    appearance: undefined,
    board: undefined,
  });
  render(
    <SidebarContext.Provider value={value}>
      <Sidebar snapshot={snapshot} />
    </SidebarContext.Provider>,
  );
}

describe("focus_sidebar", () => {
  it("puts the keyboard on the workspace row that is selected", () => {
    mount(snapshotOn({ kind: "workspace", workspaceId: aWorkspaceId("w-1") }));
    focusSidebar();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: /widget ワークスペース/ }),
    );
  });

  it("puts it on the Agent row when an Agent is what is selected", () => {
    mount(snapshotOn({ kind: "agent", agentId: anAgentId("a-1") }));
    focusSidebar();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: /^a-1/ }),
    );
  });

  it("lands on Scratch, the tree's first row, when Scratch is selected", () => {
    mount(snapshotOn(ON_SCRATCH));
    focusSidebar();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: /^Scratch ワークスペース/ }),
    );
  });

  it("leaves the tree walkable from there: the arrows move the focus", () => {
    mount(snapshotOn({ kind: "workspace", workspaceId: aWorkspaceId("w-1") }));
    focusSidebar();
    fireEvent.keyDown(document.activeElement as HTMLElement, {
      key: "ArrowDown",
    });
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: /^a-1/ }),
    );
  });
});

describe("Escape in the Sidebar", () => {
  it("asks main to hand the keyboard back, from a row", () => {
    mount(snapshotOn({ kind: "workspace", workspaceId: aWorkspaceId("w-1") }));
    focusSidebar();
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Escape" });
    expect(focusSurface).toHaveBeenCalledTimes(1);
  });

  it("does it from anywhere in the pane, the resize handle included", () => {
    mount(snapshotOn(ON_SCRATCH));
    fireEvent.keyDown(
      screen.getByRole("separator", { name: "サイドバーのサイズを変更" }),
      {
        key: "Escape",
      },
    );
    expect(focusSurface).toHaveBeenCalledTimes(1);
  });

  it("does not do it while a composition is being cancelled", () => {
    mount(snapshotOn(ON_SCRATCH));
    fireEvent.keyDown(
      screen.getByRole("button", { name: /^Scratch ワークスペース/ }),
      {
        key: "Escape",
        isComposing: true,
      },
    );
    expect(focusSurface).not.toHaveBeenCalled();
  });
});
