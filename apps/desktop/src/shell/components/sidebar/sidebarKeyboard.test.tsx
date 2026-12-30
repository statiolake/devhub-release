// @vitest-environment jsdom

/** The way into the Sidebar with a keyboard, and the way back out. */

import type { WorkspaceId } from "../../../model/ids";
import { bareSnapshot } from "../../snapshot.fixture";
import { aWorkspaceId, anAgentId } from "../../../model/ids.testKit";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppSnapshotWire } from "../../../ipc/appShell";
import {
  agentRow,
  workspaceRow,
  ON_SCRATCH,
  scratchWorkspace,
} from "../../../ipc/appShell.testKit";
import { installRoleKeys } from "../../accessibility/roleKeys";
import { mount } from "./mount.testKit";
import { sidebarBridge } from "./mount.testKit.js";

// As the page's document has them.
installRoleKeys(document);

let listeners: (() => void)[] = [];
const focusSurface = vi.fn(() => Promise.resolve());

window.devhub = sidebarBridge({
  focusSurface,
  onFocusSidebar: (listener: () => void) => {
    listeners.push(listener);
    return () => {
      listeners = listeners.filter((one) => one !== listener);
    };
  },
});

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

function agent(id: string, workspaceId: WorkspaceId, ordinal: number) {
  return agentRow(id, workspaceId, {
    ordinal,
  });
}

function snapshotOn(
  context: AppSnapshotWire["selection"]["context"],
): AppSnapshotWire {
  return bareSnapshot({
    selection: { context },
    workspaces: [
      scratchWorkspace(),
      workspaceRow("w-1", "widget", {
        agents: [agent("a-1", aWorkspaceId("w-1"), 0)],
      }),
    ],
  });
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
