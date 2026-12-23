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

import "@testing-library/jest-dom/vitest";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppSnapshotWire } from "../../../ipc/appShell";
import type { SidebarValue } from "../../sidebar/SidebarContext";
import { SidebarContext } from "../../sidebar/SidebarContext";
import { Sidebar } from "./Sidebar";
import { ON_SCRATCH, SCRATCH_ID, scratchWorkspace } from "./scratch.fixture";
import { fakeOf } from "../../../model/fake.testKit";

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

beforeEach(() => {
  drawn.workspaces.length = 0;
  drawn.agents.length = 0;
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const WORKSPACES = 20;

function agent(id: string, workspaceId: string, status = "idle") {
  return {
    id,
    workspaceId,
    ordinal: 0,
    name: id,
    profile: { id: "p", kind: "claude", chosenModel: undefined },
    drawn: { status: status, unread: undefined },
    close: { kind: "idle" },
    activity: undefined,
  };
}

function workspace(n: number, status = "idle") {
  const id = `w-${String(n)}`;
  return {
    id,
    label: `project-${String(n)}`,
    location: { kind: "local" },
    root: `/home/example/project-${String(n)}`,
    displayRoot: `~/project-${String(n)}`,
    key: `/home/example/project-${String(n)}`,
    state: { kind: "available" },
    pinned: true,
    close: { kind: "idle" },
    canCreateAgent: true,
    agents: [agent(`a-${String(n)}`, id, status)],
  };
}

/** The projection, with Workspace `working`'s Agent working. */
function snapshot(working?: number, revision = 1): AppSnapshotWire {
  return structuredClone({
    schemaVersion: 1,
    revision,
    readiness: "ready",
    selection: { context: ON_SCRATCH },
    sidebar: { width: 248 },
    smartButtons: {},
    scratchWorkspaceId: SCRATCH_ID,
    workspaces: [
      scratchWorkspace({ agents: [] as never }),
      ...Array.from({ length: WORKSPACES }, (_, index) =>
        workspace(index + 1, index + 1 === working ? "working" : "idle"),
      ),
    ],
  }) as unknown as AppSnapshotWire;
}

const context = fakeOf<SidebarValue>("SidebarValue", {
  dispatch: vi.fn().mockResolvedValue(undefined),
  openLink: vi.fn(),
  closeWorkspace: vi.fn(),
  openCliInTerminal: vi.fn(),
  attachContainer: vi.fn(),
  reportFailure: vi.fn(),
  agentProfiles: { availability: "available", profiles: [] },
  usageLimits: { clis: [] },
  repositoryStatus: { workspaces: [] },
  appearance: undefined,
  board: undefined,
});

function mount(first: AppSnapshotWire) {
  const view = render(
    <SidebarContext.Provider value={context}>
      <Sidebar snapshot={first} />
    </SidebarContext.Provider>,
  );
  return (next: AppSnapshotWire, value: SidebarValue = context) => {
    act(() => {
      view.rerender(
        <SidebarContext.Provider value={value}>
          <Sidebar snapshot={next} />
        </SidebarContext.Provider>,
      );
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
    next(
      first,
      fakeOf<SidebarValue>("SidebarValue", {
        ...context,
        usageLimits: { clis: [] },
        repositoryStatus: { workspaces: [] },
      }),
    );
    expect(drawn.workspaces).toEqual([]);
    expect(drawn.agents).toEqual([]);
  });

  it("taking the keys draws only the row that holds the selection", () => {
    const view = render(
      <SidebarContext.Provider value={context}>
        <Sidebar snapshot={snapshot()} />
      </SidebarContext.Provider>,
    );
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
