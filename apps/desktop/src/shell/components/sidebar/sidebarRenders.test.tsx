// @vitest-environment jsdom

/**
 * A snapshot draws again only the rows it changed. Every snapshot arrives as
 * a new tree (structured clone, as over IPC), 2.5–3 a second while an Agent
 * streams; the rows are memoised on what each one reads, and the tree is
 * shared with the last one where it is equal (`sharedStructure.ts`), so an
 * Agent's status moving draws that Agent's row and its Workspace's, not the
 * other nineteen Workspaces and their Agents.
 *
 * Counted by what each row computes once per draw: a Workspace row its facts
 * (`workspaceRowFacts`), an Agent row its note (`agentNote`).
 */

import { aWorkspaceId } from "../../../model/ids.testKit";
import type { WorkspaceId } from "../../../model/ids";
import { bareSnapshot } from "../../snapshot.fixture";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppSnapshotWire } from "../../../ipc/appShell";
import type { SidebarValue } from "../../sidebar/SidebarContext";
import {
  agentRow,
  workspaceRow,
  SCRATCH_ID,
  scratchWorkspace,
} from "../../../ipc/appShell.testKit";
import { sidebarBridge, sidebarValue, SidebarOf } from "./mount.testKit.js";
import { rootedAt } from "../../../ipc/appShell.testKit.js";
import type { AgentStatus } from "../../../model/agentStatus.js";

const drawn = vi.hoisted(() => ({
  workspaces: [] as string[],
  agents: [] as string[],
}));

vi.mock("./rowDescription", async (original) => {
  const actual = await original<typeof import("./rowDescription")>();
  return {
    ...actual,
    workspaceRowFacts: (
      ...args: Parameters<typeof actual.workspaceRowFacts>
    ) => {
      drawn.workspaces.push(args[0].id);
      return actual.workspaceRowFacts(...args);
    },
    agentNote: (...args: Parameters<typeof actual.agentNote>) => {
      drawn.agents.push(args[0].id);
      return actual.agentNote(...args);
    },
  };
});

window.devhub = sidebarBridge();

beforeEach(() => {
  drawn.workspaces.length = 0;
  drawn.agents.length = 0;
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const WORKSPACES = 20;

function agent(
  id: string,
  workspaceId: WorkspaceId,
  status: AgentStatus = "idle",
) {
  return agentRow(id, workspaceId, {
    drawn: { status: status, unread: undefined },
  });
}

function workspace(n: number, status: AgentStatus = "idle") {
  const id = aWorkspaceId(`w-${String(n)}`);
  return workspaceRow(id, `project-${String(n)}`, {
    ...rootedAt(`/home/example/project-${String(n)}`, `~/project-${String(n)}`),
    agents: [agent(`a-${String(n)}`, id, status)],
  });
}

/** The projection, with Workspace `working`'s Agent working. */
function snapshot(working?: number, revision = 1): AppSnapshotWire {
  return structuredClone(
    bareSnapshot({
      revision,
      workspaces: [
        scratchWorkspace({ agents: [] }),
        ...Array.from({ length: WORKSPACES }, (_, index) =>
          workspace(index + 1, index + 1 === working ? "working" : "idle"),
        ),
      ],
    }),
  );
}

const context = sidebarValue({
  openCliInTerminal: vi.fn(),
  attachContainer: vi.fn(),
});

function mount(first: AppSnapshotWire) {
  const view = render(<SidebarOf value={context} snapshot={first} />);
  return (next: AppSnapshotWire, value: SidebarValue = context) => {
    act(() => {
      view.rerender(<SidebarOf value={value} snapshot={next} />);
    });
  };
}

function forget() {
  drawn.workspaces.length = 0;
  drawn.agents.length = 0;
}

describe("a snapshot", () => {
  it("draws every row the first time", () => {
    mount(snapshot());
    expect(new Set(drawn.workspaces).size).toBe(WORKSPACES + 1);
    expect(new Set(drawn.agents).size).toBe(WORKSPACES);
  });

  it("that changed nothing a row shows draws no row again", () => {
    const next = mount(snapshot());
    drawn.workspaces.length = 0;
    drawn.agents.length = 0;
    next(snapshot(undefined, 2));
    next(snapshot(undefined, 3));
    expect(drawn.workspaces).toEqual([]);
    expect(drawn.agents).toEqual([]);
  });

  it("with one Agent's status moved draws that Agent's row and its Workspace's alone", () => {
    const next = mount(snapshot());
    drawn.workspaces.length = 0;
    drawn.agents.length = 0;
    next(snapshot(7, 2));
    expect(new Set(drawn.workspaces)).toEqual(new Set(["w-7"]));
    expect(new Set(drawn.agents)).toEqual(new Set(["a-7"]));
  });

  it("selecting a Workspace draws the rows that were and are selected", () => {
    const next = mount(snapshot());
    drawn.workspaces.length = 0;
    drawn.agents.length = 0;
    const selected = snapshot(undefined, 2);
    (selected as { selection: unknown }).selection = {
      context: { kind: "workspace", workspaceId: "w-3" },
    };
    next(selected);
    expect(new Set(drawn.workspaces)).toEqual(new Set([SCRATCH_ID, "w-3"]));
  });
});

describe("the column", () => {
  it("draws no row again when what it reads besides the rows moves", () => {
    const first = snapshot();
    const next = mount(first);
    forget();
    // The usage limits and the repository status come and go on their own
    // clocks; neither is a row's (the status reaches a row as its entry).
    next(first, sidebarValue({ ...context }));
    expect(drawn.workspaces).toEqual([]);
    expect(drawn.agents).toEqual([]);
  });

  it("taking the keys draws only the row that holds the selection", () => {
    const view = render(<SidebarOf value={context} snapshot={snapshot()} />);
    forget();
    act(() => {
      view.container
        .querySelector<HTMLElement>(
          '[role="treeitem"][aria-selected="true"] button',
        )!
        .focus();
    });
    expect(new Set(drawn.workspaces)).toEqual(new Set([SCRATCH_ID]));
    expect(drawn.agents).toEqual([]);
    expect(view.container.querySelectorAll("[data-current]")).toHaveLength(1);
  });
});
