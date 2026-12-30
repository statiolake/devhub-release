// @vitest-environment jsdom

/**
 * What a selection means about the keyboard: when the Sidebar asks for the
 * surface (`focusSurface`) and when it does not (`useSelectRow`).
 */

import { aWorkspaceId } from "../../../model/ids.testKit";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { agentRow, workspaceRow } from "../../../ipc/appShell.testKit";
import { installRoleKeys } from "../../accessibility/roleKeys";
import {
  sidebarBridge,
  sidebarValue,
  SidebarOf,
  oneProject,
} from "./mount.testKit.js";

// As the page's document has them.
installRoleKeys(document);

const focusSurface = vi.fn(() => Promise.resolve());

window.devhub = sidebarBridge({ focusSurface });

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const snapshot = (collapsed: boolean) =>
  oneProject(
    collapsed,
    workspaceRow("w-1", "widget", {
      agents: [
        agentRow("a-1", aWorkspaceId("w-1"), {
          name: "Codex",
          drawn: { status: "idle", unread: "idle" },
        }),
      ],
    }),
  );

function mount(
  collapsed = false,
  dispatch = vi.fn().mockResolvedValue(undefined),
) {
  const value = sidebarValue({ dispatch });
  render(<SidebarOf value={value} snapshot={snapshot(collapsed)} />);
  return dispatch;
}

function row(treeItemId: string): HTMLElement {
  const found = document.querySelector<HTMLElement>(
    `[data-tree-item-id="${treeItemId}"]`,
  );
  if (!found) throw new Error(`no row ${treeItemId}`);
  return found;
}

function clickWithPointer(element: HTMLElement): void {
  fireEvent.click(element, { detail: 1 });
}

describe("a pointer selection hands the keyboard to what was selected", () => {
  it("does so from a Workspace row", async () => {
    mount();
    clickWithPointer(row("workspace:w-1"));
    await vi.waitFor(() => {
      expect(focusSurface).toHaveBeenCalledTimes(1);
    });
  });

  it("does so from an Agent row", async () => {
    mount();
    clickWithPointer(row("agent:a-1"));
    await vi.waitFor(() => {
      expect(focusSurface).toHaveBeenCalledTimes(1);
    });
  });

  it("does so from Scratch", async () => {
    mount();
    clickWithPointer(
      screen.getByRole("button", { name: /^Scratch ワークスペース/ }),
    );
    await vi.waitFor(() => {
      expect(focusSurface).toHaveBeenCalledTimes(1);
    });
  });

  it("does so from the rail", async () => {
    mount(true);
    clickWithPointer(row("agent:a-1"));
    await vi.waitFor(() => {
      expect(focusSurface).toHaveBeenCalledTimes(1);
    });
  });

  it("asks only once the selection has been applied", async () => {
    let applied: (() => void) | undefined;
    const dispatch = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          applied = resolve;
        }),
    );
    mount(false, dispatch);
    clickWithPointer(row("agent:a-1"));
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(focusSurface).not.toHaveBeenCalled();
    applied?.();
    await vi.waitFor(() => {
      expect(focusSurface).toHaveBeenCalledTimes(1);
    });
  });
});

describe("a keyboard selection stays in the Sidebar", () => {
  it("selects without asking for the surface", async () => {
    const dispatch = mount();
    const target = row("agent:a-1");
    target.focus();
    fireEvent.click(target, { detail: 0 });
    await vi.waitFor(() => {
      expect(dispatch).toHaveBeenCalledWith(
        expect.objectContaining({ kind: "select_context" }),
      );
    });
    expect(focusSurface).not.toHaveBeenCalled();
  });

  it("keeps the keys in the tree while the arrows walk it", () => {
    mount();
    row("workspace:w-1").focus();
    fireEvent.keyDown(row("workspace:w-1"), { key: "ArrowDown" });
    expect(document.activeElement).toBe(row("agent:a-1"));
    expect(focusSurface).not.toHaveBeenCalled();
  });
});

describe("a pointer selection is a place for Back and Forward", () => {
  const dispatched = async (
    target: () => HTMLElement,
    detail: number,
  ): Promise<{ reason?: string }> => {
    const dispatch = mount();
    fireEvent.click(target(), { detail });
    await vi.waitFor(() => {
      expect(dispatch).toHaveBeenCalledTimes(1);
    });
    return dispatch.mock.calls[0]?.[0] as { reason?: string };
  };

  it("from a Workspace row", async () => {
    expect((await dispatched(() => row("workspace:w-1"), 1)).reason).toBe(
      "explicit",
    );
  });

  it("from an Agent row", async () => {
    expect((await dispatched(() => row("agent:a-1"), 1)).reason).toBe(
      "explicit",
    );
  });

  it("from Scratch", async () => {
    expect(
      (
        await dispatched(
          () => screen.getByRole("button", { name: /^Scratch ワークスペース/ }),
          1,
        )
      ).reason,
    ).toBe("explicit");
  });

  it("but not from Return on a focused row", async () => {
    expect(
      (await dispatched(() => row("agent:a-1"), 0)).reason,
    ).toBeUndefined();
  });
});
