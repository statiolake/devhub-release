// @vitest-environment jsdom

import { aTaskId } from "../../../model/ids.testKit.js";
import { nextMoment } from "../../../model/waiting.testKit";
import { bareSnapshot } from "../../snapshot.fixture";
import type { WorkspaceId, AgentId } from "../../../model/ids";
import { anAgentId, aWorkspaceId } from "../../../model/ids.testKit";
import type { TaskStateKind } from "../../../model/taskState";
import "@testing-library/jest-dom/vitest";
import { fileURLToPath } from "node:url";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppSnapshotWire } from "../../../ipc/appShell";
import type { ChordKeysWire } from "../../../ipc/window";
import {
  EMPTY_BOARD,
  type OrchestratorBoardWire,
} from "../../../ipc/orchestratorBoard";
import { askingTask, taskWire } from "../../agents/task.fixture";
import type { SidebarValue } from "../../sidebar/SidebarContext";
import { modelCommitted } from "../../model/model.fixture";
import { POINTER_IDLE_MS, SETTLE_MS } from "./orchestratorGroup";
import { laneOf, orchestratorItems } from "./orchestratorLanes";
import {
  agentRow,
  ON_SCRATCH,
  SCRATCH_ID,
  scratchWorkspace,
} from "../../../ipc/appShell.testKit";
import { readSheet, rulesOf, selectorsOf } from "../../../../test/sheet";
import { installRoleKeys } from "../../accessibility/roleKeys";
import {
  controlsIn,
  sidebarBridge,
  sidebarValue,
  SidebarOf,
} from "./mount.testKit.js";
import { rootedAt } from "../../../ipc/appShell.testKit.js";
import type { AgentWire } from "../../../ipc/appShell.js";
import type { AgentStatus } from "../../../model/agentStatus.js";

// As the page's document has them.
installRoleKeys(document);

let pushKeys: ((keys: ChordKeysWire | undefined) => void) | undefined;

window.devhub = sidebarBridge({
  showContextMenu: vi.fn(() => Promise.resolve(undefined)),
  onChordKeys: (listener: (keys: ChordKeysWire | undefined) => void) => {
    pushKeys = listener;
    return () => undefined;
  },
});

afterEach(async () => {
  cleanup();
  vi.useRealTimers();
  // The Model outlives the render.
  act(() => pushKeys?.(undefined));
  await modelCommitted();
  window.sessionStorage.clear();
});

const ROOT_ID = aWorkspaceId("orch-ws");

function agent(
  id: string,
  workspaceId: WorkspaceId,
  status: AgentStatus = "idle",
  extra: Partial<AgentWire> = {},
) {
  return agentRow(id, workspaceId, {
    named: true,
    drawn: { status: status, unread: undefined },
    ...extra,
  });
}

function workspace(
  id: WorkspaceId,
  agents: readonly AgentWire[],
  managed = false,
) {
  return scratchWorkspace({
    id,
    label: id,
    ...rootedAt(`/src/${id}`),
    agents,
    ...(managed ? { managed: true, pinned: undefined } : {}),
  });
}

/**
 * A helper and five Workspaces the orchestrator manages, across the lanes, and
 * two it does not.
 */
function snapshot(
  options: {
    readonly context?: AppSnapshotWire["selection"]["context"];
    readonly empty?: boolean;
  } = {},
): AppSnapshotWire {
  const managed = options.empty
    ? []
    : [
        workspace(
          aWorkspaceId("rounding"),
          [agent("r1", aWorkspaceId("rounding"), "idle", { managed: true })],
          true,
        ),
        workspace(
          aWorkspaceId("investigate"),
          [
            agent("i1", aWorkspaceId("investigate"), "working", {
              managed: true,
            }),
          ],
          true,
        ),
        workspace(
          aWorkspaceId("invoice"),
          [agent("v1", aWorkspaceId("invoice"), "idle", { managed: true })],
          true,
        ),
        workspace(
          aWorkspaceId("review"),
          [agent("p1", aWorkspaceId("review"), "working", { managed: true })],
          true,
        ),
        workspace(aWorkspaceId("finished"), [], true),
      ];
  return bareSnapshot({
    selection: { context: options.context ?? ON_SCRATCH },
    orchestratorAgentId: anAgentId("orch"),
    orchestratorWorkspaceId: ROOT_ID,
    workspaces: [
      scratchWorkspace({
        agents: [agent("s1", SCRATCH_ID, "working")],
      }),
      workspace(ROOT_ID, [
        agent("orch", ROOT_ID, "working"),
        ...(options.empty ? [] : [agent("research", ROOT_ID)]),
      ]),
      ...managed,
      workspace(aWorkspaceId("dotfiles"), [
        agent("d1", aWorkspaceId("dotfiles"), "working"),
      ]),
      workspace(aWorkspaceId("notes"), []),
    ],
  });
}

/** An agent bound to a task, in the state given: `[agent, task id, state]`. */
type Bound = readonly [string, number, TaskStateKind];

/** r1 asked, v1 parked; research is a managed helper with no task. */
const BOUND: readonly Bound[] = [
  ["r1", 1, "answer"],
  ["v1", 2, "waiting"],
];

/** The fixture's board, with these agents bound to their tasks besides. */
function board(
  overrides: Partial<OrchestratorBoardWire> = {},
  ...more: readonly Bound[]
): OrchestratorBoardWire {
  const tasks = new Map([
    [1, askingTask(aTaskId(1))],
    [2, taskWire({ id: aTaskId(2), state: "waiting" })],
    ...more.map(
      ([, id, state]) => [id, taskWire({ id: aTaskId(id), state })] as const,
    ),
  ]);
  return {
    ...EMPTY_BOARD,
    orchestratorAgentId: anAgentId("orch"),
    tasks: [...tasks.values()],
    agentStates: {
      ...Object.fromEntries(
        [...BOUND, ...more].map(([id, task]) => [
          id,
          { taskId: aTaskId(task) },
        ]),
      ),
      [anAgentId("research")]: { needsAction: "agent_untasked" },
    },
    ...overrides,
  };
}

let dispatched = vi.fn().mockResolvedValue(undefined);
let closed = vi.fn();
beforeEach(() => {
  dispatched = vi.fn().mockResolvedValue(undefined);
  closed = vi.fn();
});

function contextValue(value: OrchestratorBoardWire): SidebarValue {
  return sidebarValue({
    dispatch: dispatched,
    closeWorkspace: closed,
    board: value,
  });
}

function mount(
  value: AppSnapshotWire = snapshot(),
  boardValue: OrchestratorBoardWire = board(),
) {
  const view = render(
    <SidebarOf value={contextValue(boardValue)} snapshot={value} />,
  );
  return {
    update(next: AppSnapshotWire, nextBoard: OrchestratorBoardWire) {
      view.rerender(
        <SidebarOf value={contextValue(nextBoard)} snapshot={next} />,
      );
    },
  };
}

const orchestratorItem = () =>
  document.querySelector<HTMLElement>("[data-orchestrator='true']")!;

const drawnItems = () =>
  [
    ...orchestratorItem().querySelectorAll<HTMLElement>(
      "[role=treeitem][aria-level='2'] > .sidebar-row [data-tree-item-id]",
    ),
  ].map((button) => button.dataset["treeItemId"]);

/** The Orchestrator's own row, without the group under it. */
const ownRow = () =>
  orchestratorItem().querySelector<HTMLElement>(".orchestrator-row")!;

const topLabels = () =>
  [
    ...screen
      .getByRole("tree", { name: "開いているワークスペース" })
      .querySelectorAll<HTMLElement>(":scope > [role=treeitem]"),
  ].map((row) => row.querySelector(".row-label")?.textContent);

const button = (id: string) =>
  document.querySelector<HTMLButtonElement>(`[data-tree-item-id="${id}"]`);

const focused = () =>
  (document.activeElement as HTMLElement | null)?.dataset["treeItemId"];

describe("which lane an item is in", () => {
  it("is the first that holds of its tasks: 回答待ち, 処理中, 待機, else 完了", () => {
    const value = board(
      {},
      ["r1", 1, "answer"],
      ["x", 3, "processing"],
      ["c", 6, "checking"],
      ["l", 7, "neglected"],
      ["v1", 2, "waiting"],
      ["u1", 5, "unread"],
    );
    const idle = (id: AgentId) => ({
      id,
      drawn: { status: "idle" as const, unread: undefined },
    });
    expect(laneOf([idle(anAgentId("r1"))], undefined, value)).toBe("ask");
    // A task whose stopped agent ran in the Workspace.
    expect(
      laneOf(
        [],
        aWorkspaceId("ws"),
        board({
          tasks: [
            taskWire({
              id: aTaskId(4),
              state: "answer",
              agents: [
                {
                  agentId: anAgentId("gone"),
                  name: "g",
                  live: false,
                  resumable: true,
                  workspaceId: aWorkspaceId("ws"),
                },
              ],
            }),
          ],
        }),
      ),
    ).toBe("ask");
    expect(laneOf([idle(anAgentId("x"))], undefined, value)).toBe("progress");
    // 確認中 and 放置 are DevHub's to move on.
    expect(laneOf([idle(anAgentId("c"))], undefined, value)).toBe("progress");
    expect(laneOf([idle(anAgentId("l"))], undefined, value)).toBe("progress");
    expect(
      laneOf(
        [
          {
            id: anAgentId("w"),
            drawn: { status: "working", unread: undefined },
          },
        ],
        undefined,
        value,
      ),
    ).toBe("progress");
    expect(laneOf([idle(anAgentId("v1"))], undefined, value)).toBe("waiting");
    // Cards not read yet.
    expect(laneOf([idle(anAgentId("u1"))], undefined, value)).toBe("waiting");
    // Needing a task, stopped.
    expect(laneOf([idle(anAgentId("research"))], undefined, value)).toBe(
      "waiting",
    );
    expect(laneOf([idle(anAgentId("z"))], undefined, value)).toBe("waiting");
    expect(laneOf([], aWorkspaceId("gone"), value)).toBe("waiting");
    // Prepared for a start that waits.
    expect(
      laneOf(
        [],
        aWorkspaceId("ws"),
        board({ startsIn: { [aWorkspaceId("ws")]: aTaskId(1) } }),
      ),
    ).toBe("ask");
    expect(
      laneOf(
        [],
        aWorkspaceId("ws"),
        board({ startsIn: { [aWorkspaceId("ws")]: aTaskId(77) } }),
      ),
    ).toBe("progress");
  });

  it("takes the helpers and the managed Workspaces, never the others", () => {
    const items = orchestratorItems(snapshot(), board());
    expect(items.map((item) => [item.key, item.lane])).toEqual([
      ["agent:research", "waiting"],
      ["workspace:rounding", "ask"],
      ["workspace:investigate", "progress"],
      ["workspace:invoice", "waiting"],
      ["workspace:review", "progress"],
      ["workspace:finished", "waiting"],
    ]);
  });
});

describe("an Agent shown in the orchestrator's conversation", () => {
  it("has no row under the Orchestrator's", () => {
    const value = snapshot();
    const items = orchestratorItems(
      {
        ...value,
        workspaces: value.workspaces.map((workspace) =>
          workspace.id === ROOT_ID
            ? {
                ...workspace,
                agents: [
                  ...workspace.agents,
                  agent("fork", ROOT_ID, "working", {
                    parentId: anAgentId("orch"),
                  }),
                ],
              }
            : workspace,
        ),
      } as AppSnapshotWire,
      board(),
    );
    expect(items.map((item) => item.key)).not.toContain("agent:fork");
    expect(items.map((item) => item.key)).toContain("agent:research");
  });
});

describe("the Orchestrator row's group", () => {
  it("draws the tasks' statuses in the board's order, with no 完了 lane, the person's Workspaces where they were", () => {
    mount();
    expect(drawnItems()).toEqual([
      "workspace:rounding",
      "workspace:investigate",
      "workspace:review",
      "agent:research",
      "workspace:invoice",
      "workspace:finished",
    ]);
    // Nothing between the items: no heading of a lane, no button for all of one.
    const group = within(orchestratorItem()).getByRole("group", {
      name: "Orchestrator の作業",
    });
    expect([...group.children].map((one) => one.getAttribute("role"))).toEqual(
      drawnItems().map(() => "treeitem"),
    );
    expect(
      button("agent:research")!
        .closest(".agent-row")!
        .querySelector(".row-agent-mark.is-needs-action"),
    ).not.toBeNull();
    expect(topLabels()).toEqual([
      "Orchestrator",
      "Scratch",
      "dotfiles",
      "notes",
    ]);
    // The place says "managed".
    expect(button("agent:i1")!.closest(".agent-row")).not.toHaveClass(
      "is-managed",
    );
  });

  it("marks an Agent the person talks with directly with the direct-talk mark in the accent's state, first", () => {
    mount(
      snapshot(),
      ((value) => ({
        ...value,
        agentStates: {
          ...value.agentStates,
          i1: { taskId: aTaskId(5), direct: true },
        },
      }))(board({}, ["i1", 5, "direct"])),
    );
    const marks = button("agent:i1")!
      .closest(".agent-row")!
      .querySelector(".row-agent-marks");
    expect(marks?.firstElementChild).toHaveAttribute("data-status", "direct");
    expect(marks?.firstElementChild).toHaveAttribute(
      "aria-label",
      "直接会話中",
    );
    expect(
      button("agent:research")!
        .closest(".agent-row")!
        .querySelector('[data-status="direct"]'),
    ).toBeNull();
  });

  it("draws an agent of the orchestrator's in Scratch under the Orchestrator row, and Scratch's own row with the person's only", () => {
    const value = snapshot();
    mount(
      bareSnapshot({
        ...value,
        workspaces: value.workspaces.map((one) =>
          one.id === SCRATCH_ID
            ? {
                ...one,
                agents: [
                  agent("s1", SCRATCH_ID, "working"),
                  agent("s2", SCRATCH_ID, "working", { managed: true }),
                ],
              }
            : one,
        ),
      }),
    );
    expect(drawnItems()).toContain(`workspace:${SCRATCH_ID}`);
    const managedRow = button(`workspace:${SCRATCH_ID}`)!.closest(
      "[role=treeitem]",
    )!;
    expect(managedRow).toContainElement(button("agent:s2"));
    const ownRow = button(`own:${SCRATCH_ID}`)!.closest("[role=treeitem]")!;
    expect(ownRow).toHaveAttribute("aria-level", "1");
    expect(ownRow).toContainElement(button("agent:s1"));
    expect(ownRow).not.toContainElement(button("agent:s2"));
  });

  it("draws every Workspace as its own row, one Agent in it or none, always open: it does not fold", () => {
    mount();
    expect(drawnItems()).toContain("workspace:finished");
    const row = () =>
      button("workspace:investigate")!.closest<HTMLElement>("[role=treeitem]")!;
    expect(row()).toHaveAttribute("aria-level", "2");
    expect(row()).toHaveAttribute("aria-expanded", "true");
    expect(controlsIn(row().querySelector(".workspace-row"))).toEqual([
      "investigate ワークスペース",
      "investigate にエージェントを作成",
      "investigate を閉じる",
    ]);
    expect(button("agent:i1")!.closest("[role=treeitem]")).toHaveAttribute(
      "aria-level",
      "3",
    );
    expect(
      button("workspace:finished")!.closest("[role=treeitem]"),
    ).not.toHaveAttribute("aria-expanded");
  });

  it("says on a Workspace prepared for a start that the start waits for a slot, while it does", () => {
    const task = taskWire({
      id: aTaskId(7),
      state: "processing",
      queued: true,
    });
    const startsIn = { finished: aTaskId(7) };
    const { update } = mount(snapshot(), board({ tasks: [task], startsIn }));
    expect(button("workspace:finished")).toHaveTextContent("キュー待ち");
    expect(button("workspace:finished")).toHaveAccessibleName(
      /キュー待ち: %7/u,
    );
    const { queued: _queued, ...started } = task;
    void _queued;
    update(snapshot(), board({ tasks: [started], startsIn }));
    expect(button("workspace:finished")).not.toHaveTextContent("キュー待ち");
  });

  it("keeps the person's own Workspaces open, with no fold", () => {
    mount();
    const dotfiles = [
      ...document.querySelectorAll<HTMLElement>("[role=treeitem]"),
    ].find(
      (one) =>
        one.querySelector(":scope > .sidebar-row .row-label")?.textContent ===
        "dotfiles",
    )!;
    expect(dotfiles).toHaveAttribute("aria-expanded", "true");
    expect(controlsIn(dotfiles.querySelector(".workspace-row"))).toEqual([
      "dotfiles ワークスペース",
      "dotfiles にエージェントを作成",
      "dotfiles を閉じる",
    ]);
    expect(button("agent:d1")).not.toBeNull();
  });

  it("draws a Workspace holding managed and the person's own agents in both places, each with its own", () => {
    const value = snapshot();
    const mixed = (context?: AppSnapshotWire["selection"]["context"]) =>
      bareSnapshot({
        ...value,
        ...(context === undefined
          ? {}
          : { selection: { ...value.selection, context } }),
        workspaces: value.workspaces.map((one) =>
          one.id === "review"
            ? {
                ...one,
                agents: [...one.agents, agent("mine", aWorkspaceId("review"))],
              }
            : one,
        ),
      });
    mount(mixed());
    expect(topLabels()).toEqual([
      "Orchestrator",
      "Scratch",
      "review",
      "dotfiles",
      "notes",
    ]);
    const agentsOf = (row: HTMLElement) =>
      [
        ...row.querySelectorAll<HTMLElement>(
          ":scope > [role=group] [data-tree-item-id]",
        ),
      ].map((one) => one.dataset["treeItemId"]);
    const managedRow = () =>
      button("workspace:review")!.closest<HTMLElement>("[role=treeitem]")!;
    const ownRow = () =>
      button("own:review")!.closest<HTMLElement>("[role=treeitem]")!;
    expect(managedRow()).toHaveAttribute("aria-level", "2");
    expect(agentsOf(managedRow())).toEqual(["agent:p1"]);
    expect(ownRow()).toHaveAttribute("aria-level", "1");
    expect(agentsOf(ownRow())).toEqual(["agent:mine"]);
    expect(drawnItems()).toContain("workspace:review");
    fireEvent.click(button("own:review")!);
    expect(dispatched).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "select_context",
        context: { kind: "workspace", workspaceId: "review" },
      }),
    );
    cleanup();
    mount(mixed({ kind: "workspace", workspaceId: aWorkspaceId("review") }));
    for (const one of [managedRow(), ownRow()]) {
      expect(one).toHaveAttribute("aria-selected", "true");
      expect(one.querySelector(":scope > .workspace-row")).toHaveClass(
        "mac-list-row",
      );
    }
    cleanup();
    mount(mixed({ kind: "agent", agentId: anAgentId("mine") }));
    expect(button("agent:mine")).toHaveAttribute("aria-current", "page");
    expect(ownRow()).toContainElement(button("agent:mine"));
    expect(managedRow()).not.toContainElement(button("agent:mine"));
    const walked: string[] = [];
    button("orchestrator")!.focus();
    for (let step = 0; step < 30; step += 1) {
      walked.push(focused()!);
      fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    }
    expect(walked).toEqual(
      expect.arrayContaining(["workspace:review", "own:review", "agent:mine"]),
    );
  });

  it("draws a managed Workspace with only managed agents under the Orchestrator row only, and the person's only among theirs", () => {
    mount();
    expect(button("workspace:review")).not.toBeNull();
    expect(button("own:review")).toBeNull();
    expect(button("own:dotfiles")).toBeNull();
    expect(
      button("workspace:dotfiles")!.closest("[role=treeitem]"),
    ).toHaveAttribute("aria-level", "1");
  });

  it("draws a managed Workspace left with only the person's agents in both places, none under the Orchestrator row", () => {
    const value = snapshot();
    mount(
      bareSnapshot({
        ...value,
        workspaces: value.workspaces.map((one) =>
          one.id === "review"
            ? { ...one, agents: [agent("mine", aWorkspaceId("review"))] }
            : one,
        ),
      }),
    );
    // No managed agent in it and no task open.
    const managedRow =
      button("workspace:review")!.closest<HTMLElement>("[role=treeitem]")!;
    expect(managedRow).not.toHaveAttribute("aria-expanded");
    expect(managedRow.querySelector("[role=group]")).toBeNull();
    expect(button("own:review")).not.toBeNull();
  });

  it("draws an agent the person is in direct talk with among the person's rows, selected and focused across the move, and back when it ends", () => {
    const value = snapshot({
      context: { kind: "agent", agentId: anAgentId("p1") },
    });
    const direct = (on: boolean) =>
      bareSnapshot({
        ...value,
        workspaces: value.workspaces.map((one) =>
          one.id === "review"
            ? {
                ...one,
                agents: one.agents.map((each) =>
                  on ? { ...each, direct: true } : each,
                ),
              }
            : one,
        ),
      });
    const view = mount(direct(false));
    const rowOf = (id: string) =>
      button(id)!.closest<HTMLElement>("[role=treeitem]")!;
    const ownerOf = (id: string) =>
      rowOf(id).parentElement!.closest<HTMLElement>("[role=treeitem]")!;
    expect(button("own:review")).toBeNull();
    button("agent:p1")!.focus();

    view.update(direct(true), board());
    expect(ownerOf("agent:p1")).toBe(rowOf("own:review"));
    expect(ownerOf("agent:p1")).toHaveAttribute("aria-level", "1");
    expect(orchestratorItem()).not.toContainElement(button("agent:p1"));
    expect(rowOf("agent:p1")).toHaveAttribute("aria-selected", "true");
    expect(rowOf("agent:p1").querySelector(".agent-row")).toHaveClass(
      "mac-list-row",
    );
    expect(focused()).toBe("agent:p1");

    view.update(direct(false), board());
    expect(button("own:review")).toBeNull();
    expect(orchestratorItem()).toContainElement(button("agent:p1"));
    expect(rowOf("agent:p1")).toHaveAttribute("aria-selected", "true");
    expect(rowOf("agent:p1").querySelector(".agent-row")).toHaveClass(
      "mac-list-row",
    );
    expect(focused()).toBe("agent:p1");
  });

  it("with nothing under it is today's one row: no disclosure, no count, not expandable", () => {
    mount(snapshot({ empty: true }), {
      ...EMPTY_BOARD,
      orchestratorAgentId: anAgentId("orch"),
    });
    const item = orchestratorItem();
    expect(item).not.toHaveAttribute("aria-expanded");
    expect(within(item).queryByRole("group")).toBeNull();
    expect(ownRow().textContent).toBe("Orchestrator");
    expect(controlsIn(ownRow())).toEqual([
      "Orchestrator",
      "Orchestrator にエージェントを作成",
    ]);
    expect(
      item.querySelector(".row-glyph [data-glyph='orchestrator']"),
    ).not.toBeNull();
    expect(topLabels()).toEqual([
      "Orchestrator",
      "Scratch",
      "dotfiles",
      "notes",
    ]);
  });

  it("always shows its items: no disclosure, no fold, nothing remembered", () => {
    // One where an older DevHub kept the group folded.
    window.sessionStorage.setItem(
      "devhub.sidebar.orchestratorFolds",
      JSON.stringify({ group: true }),
    );
    mount();
    expect(orchestratorItem()).toHaveAttribute("aria-expanded", "true");
    expect(drawnItems()).toContain("workspace:investigate");
    expect(button("agent:i1")).not.toBeNull();
    expect(
      orchestratorItem().querySelector(
        ".row-glyph [data-glyph='orchestrator']",
      ),
    ).not.toBeNull();
    expect(orchestratorItem().querySelector(".mac-badge")).toHaveTextContent(
      "1",
    );
    expect(ownRow().textContent).toBe("Orchestrator1");
    expect(controlsIn(ownRow())).toEqual([
      "Orchestrator",
      "Orchestrator にエージェントを作成",
    ]);
    button("orchestrator")!.focus();
    fireEvent.keyDown(document.activeElement!, { key: "ArrowLeft" });
    expect(orchestratorItem()).toHaveAttribute("aria-expanded", "true");
    expect(focused()).toBe("orchestrator");
  });

  it("is drawn on the rail as well, the Orchestrator's mark carrying the badge", () => {
    mount();
    const expanded = drawnItems();
    cleanup();
    mount(railed(snapshot()));
    expect(drawnItems()).toEqual(expanded);
    expect(
      orchestratorItem().querySelector(".mac-badge.is-rail"),
    ).toHaveTextContent("1");
  });

  it("gives the digits to the person's Workspaces only", async () => {
    mount();
    act(() => {
      pushKeys?.({ keys: "⌘Q", digits: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9] });
    });
    await modelCommitted();
    await act(() => nextMoment());
    const digits = [
      ...document.querySelectorAll<HTMLElement>("[data-chord-digit]"),
    ].map((one) => [
      one.closest("[role=treeitem]")?.querySelector(".row-label")?.textContent,
      one.dataset["chordDigit"],
    ]);
    expect(digits).toEqual([
      ["Scratch", "0"],
      ["dotfiles", "1"],
      ["notes", "2"],
    ]);
  });
});

describe("the keyboard in the group", () => {
  it("walks it as a tree: → enters, ← goes to the parent, nothing folds", () => {
    mount(snapshot({ context: { kind: "orchestrator" } }));
    const press = (key: string) => {
      fireEvent.keyDown(document.activeElement!, { key });
    };
    button("orchestrator")!.focus();
    press("ArrowRight");
    expect(focused()).toBe("workspace:rounding");
    press("ArrowRight");
    expect(focused()).toBe("agent:r1");
    press("ArrowLeft");
    expect(focused()).toBe("workspace:rounding");
    press("ArrowLeft");
    expect(focused()).toBe("orchestrator");
    press("ArrowRight");
    for (
      let step = 0;
      step < 30 && focused() !== "workspace:finished";
      step += 1
    )
      press("ArrowDown");
    expect(focused()).toBe("workspace:finished");
    press("ArrowLeft");
    expect(focused()).toBe("orchestrator");
    press("ArrowLeft");
    expect(orchestratorItem()).toHaveAttribute("aria-expanded", "true");
    expect(focused()).toBe("orchestrator");
    press("ArrowDown");
    expect(focused()).toBe("workspace:rounding");
  });

  it("keeps the keyboard on a row whose status changed", () => {
    const view = mount();
    button("workspace:investigate")!.focus();
    expect(focused()).toBe("workspace:investigate");
    // i1's work now waits for the person.
    view.update(snapshot(), board({}, ["i1", 5, "answer"]));
    expect(focused()).toBe("workspace:investigate");
    expect(button("workspace:investigate")).toHaveAttribute("tabindex", "0");
  });
});

describe("a lane change under the pointer", () => {
  it("waits while the pointer is in use in the group, and lands when it leaves", () => {
    const view = mount();
    const group = orchestratorItem();
    fireEvent.pointerMove(group);
    view.update(snapshot(), board({}, ["p1", 1, "answer"]));
    expect(drawnItems()).toContain("workspace:review");
    fireEvent.pointerLeave(group);
    expect(drawnItems().slice(0, 2)).toEqual([
      "workspace:rounding",
      "workspace:review",
    ]);
  });

  it("lands after the pointer has rested, and never while a button is held", () => {
    vi.useFakeTimers();
    const view = mount();
    const group = orchestratorItem();
    fireEvent.pointerDown(group);
    view.update(snapshot(), board({}, ["p1", 1, "answer"]));
    act(() => {
      vi.advanceTimersByTime(POINTER_IDLE_MS * 2);
    });
    expect(drawnItems()[1]).not.toBe("workspace:review");
    fireEvent.pointerUp(group);
    act(() => {
      vi.advanceTimersByTime(POINTER_IDLE_MS - 1);
    });
    expect(drawnItems()[1]).not.toBe("workspace:review");
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(drawnItems().slice(0, 2)).toEqual([
      "workspace:rounding",
      "workspace:review",
    ]);
  });

  it("holds back a new item too, and never one that has gone", () => {
    const view = mount();
    const group = orchestratorItem();
    fireEvent.pointerMove(group);
    const value = snapshot();
    view.update(
      bareSnapshot({
        ...value,
        workspaces: [
          ...value.workspaces.filter((one) => one.id !== "rounding"),
          workspace(
            aWorkspaceId("arrived"),
            [
              agent("n1", aWorkspaceId("arrived"), "working", {
                managed: true,
              }),
            ],
            true,
          ),
        ],
      }),
      board(),
    );
    expect(button("workspace:rounding")).toBeNull();
    expect(button("workspace:arrived")).toBeNull();
    fireEvent.pointerLeave(group);
    expect(button("workspace:arrived")).not.toBeNull();
  });
});

describe("a lane change once the board is read", () => {
  it("moves a row only once the change has stood, and not for a flicker", () => {
    vi.useFakeTimers();
    const read = (...more: readonly Bound[]) => board({ revision: 1 }, ...more);
    const view = mount(snapshot(), read());
    const asked = read(["p1", 1, "answer"]);
    // A flicker.
    view.update(snapshot(), asked);
    act(() => {
      vi.advanceTimersByTime(SETTLE_MS / 2);
    });
    view.update(snapshot(), read());
    act(() => {
      vi.advanceTimersByTime(SETTLE_MS * 2);
    });
    expect(drawnItems()[1]).not.toBe("workspace:review");
    view.update(snapshot(), asked);
    act(() => {
      vi.advanceTimersByTime(SETTLE_MS - 1);
    });
    expect(drawnItems()[1]).not.toBe("workspace:review");
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(drawnItems().slice(0, 2)).toEqual([
      "workspace:rounding",
      "workspace:review",
    ]);
  });
});

const railed = (value: AppSnapshotWire): AppSnapshotWire =>
  ({
    ...value,
    sidebar: { ...value.sidebar, collapsed: true },
  }) as AppSnapshotWire;

/**
 * The rail stands every row where the Sidebar does (`docs/orchestrator.md`, "In
 * the rail"). jsdom lays nothing out, so the layout is taken in its two halves:
 * the rows (the same, in the same order, in the same boxes, with the same
 * classes), and the stylesheets (what they say only of the rail,
 * `data-collapsed`, or only of the tree growing, `data-tree`, sets nothing
 * vertical on a box a row's y depends on).
 */
describe("the rail and the expanded Sidebar", () => {
  const rowBoxes = () =>
    [
      ...screen
        .getByRole("tree", { name: "開いているワークスペース" })
        .querySelectorAll<HTMLElement>(
          ".sidebar-row, .sidebar-section-heading, .sidebar-empty",
        ),
    ].map((row) => {
      const path: string[] = [];
      for (
        let node: HTMLElement | null = row;
        node !== null && node.getAttribute("role") !== "tree";
        node = node.parentElement
      ) {
        path.unshift(
          `${node.tagName.toLowerCase()}.${[...node.classList].sort().join(".")}`,
        );
      }
      const id = row.querySelector<HTMLElement>("[data-tree-item-id]")?.dataset[
        "treeItemId"
      ];
      return `${id ?? "-"} ${path.join(" > ")}`;
    });

  const both = (value: AppSnapshotWire, boardValue: OrchestratorBoardWire) => {
    mount(value, boardValue);
    const expanded = rowBoxes();
    cleanup();
    mount(railed(value), boardValue);
    const rail = rowBoxes();
    cleanup();
    return { expanded, rail };
  };

  it("draws the same rows in the same boxes", () => {
    const { expanded, rail } = both(snapshot(), board());
    expect(rail).toEqual(expanded);
    expect(expanded.some((row) => row.startsWith("lane:"))).toBe(false);
  });

  it("draws the same rows with nothing under the Orchestrator, and with one item", () => {
    const none = both(snapshot({ empty: true }), board());
    expect(none.rail).toEqual(none.expanded);
    expect(none.expanded.some((row) => row.startsWith("lane:"))).toBe(false);
    const value = snapshot();
    const one = {
      ...value,
      workspaces: value.workspaces.filter(
        (each) =>
          ![
            "rounding",
            "investigate",
            "invoice",
            "review",
            "finished",
          ].includes(each.id),
      ),
    } as AppSnapshotWire;
    const single = both(one, board());
    expect(single.rail).toEqual(single.expanded);
    expect(single.expanded.some((row) => row.startsWith("lane:"))).toBe(false);
  });

  const stylesheet = (path: string) =>
    readSheet(fileURLToPath(new URL(path, import.meta.url)));

  /** Each rule, once for each selector of its list. */
  const rules = (css: string) =>
    rulesOf(css).flatMap(({ selector, body }) =>
      selectorsOf(selector).map((one) => ({ selector: one, body })),
    );

  it("says nothing vertical of a row's boxes only in the rail, or as the tree grows", () => {
    const css = [
      "../../styles/tokens.css",
      "../../styles/shell.css",
      "../../styles/reorder.css",
      "../../sidebar/sidebarPage.css",
    ]
      .map(stylesheet)
      .join("\n");
    const modal = rules(css).filter(
      (rule) =>
        /\[data-(collapsed|tree)[=\]]/.test(rule.selector) &&
        // Not the pane itself (its width), nor the usage rows at its foot,
        // below every row.
        /\]\s+\S/.test(rule.selector) &&
        !/\.sidebar-usage/.test(rule.selector),
    );
    expect(modal.length).toBeGreaterThan(10);
    // What a row's y is made of.
    const box =
      /(\.sidebar-row|\.sidebar-tree-item|\.row-head|\.agent-tree|\.orchestrator-lanes|\.workspace-tree|\.sidebar-section-heading|\.sidebar-scroll-region|\[role=treeitem\]|\.(workspace|agent|lane|orchestrator)-row)(:[a-z-]+)?$/;
    const vertical =
      /(^|;)\s*(height|min-height|max-height|margin(-top|-bottom|-block)?|padding(-top|-bottom|-block)?|top|bottom|line-height|font(-size)?|display|position|flex-direction|flex-wrap|inset|border(-top|-bottom|-block)?(-width)?|box-sizing|align-self|transform|translate|animation(-name)?)\s*:/g;
    const faults: string[] = [];
    for (const rule of modal) {
      const subject = rule.selector.split(/\s+/).at(-1)!;
      const declarations = [...rule.body.matchAll(vertical)].map(
        (match) => match[2]!,
      );
      if (box.test(subject)) {
        const moved = declarations.filter(
          (name) =>
            // Checked below.
            !(rule.selector.includes("[data-tree]") && name === "transform"),
        );
        if (moved.length > 0) faults.push(`${rule.selector}: ${moved.join()}`);
        continue;
      }
      // Inside a row's first line: words and marks taken off, and marks drawn
      // at a size, none taller than a row's glyph.
      for (const match of rule.body.matchAll(
        /(^|;)\s*(height|min-height|line-height|font-size)\s*:\s*([^;]+)/g,
      )) {
        const px = /^(\d+(?:\.\d+)?)px$/.exec(match[3]!.trim());
        if (px === null || Number(px[1]) > 16)
          faults.push(`${rule.selector}: ${match[2]!}: ${match[3]!.trim()}`);
      }
      for (const match of rule.body.matchAll(
        /(^|;)\s*(display|position)\s*:\s*([^;]+)/g,
      )) {
        if (!/^(none|absolute)$/.test(match[3]!.trim()))
          faults.push(`${rule.selector}: ${match[2]!}: ${match[3]!.trim()}`);
      }
    }
    expect(faults).toEqual([]);
    const growth = rules(css).find(
      (rule) => rule.selector === ".sidebar[data-tree] .agent-row .row-head",
    );
    expect(growth?.body).toMatch(/^\s*transform:\s*translateX\([^;]*;\s*$/);
  });
});

describe("closing the orchestrator's Workspaces", () => {
  it("closes a done Workspace from its row under the Orchestrator and the person's side of a mixed one, and marks one DevHub keeps 要整理 with why", () => {
    const value = snapshot();
    mount(
      bareSnapshot({
        ...value,
        workspaces: [
          ...value.workspaces.map((one) =>
            one.id === "review"
              ? {
                  ...one,
                  agents: [
                    ...one.agents,
                    agent("mine", aWorkspaceId("review")),
                  ],
                }
              : one,
          ),
          workspace(aWorkspaceId("gone-too"), [], true),
        ],
      }),
    );
    const finished = button("workspace:finished")!.closest("[role=treeitem]")!;
    fireEvent.click(
      within(finished as HTMLElement).getByRole("button", {
        name: "finished を閉じる",
      }),
    );
    expect(closed).toHaveBeenLastCalledWith("finished");
    const own = button("own:review")!.closest("[role=treeitem]")!;
    fireEvent.click(
      within(own as HTMLElement).getByRole("button", {
        name: "review を閉じる",
      }),
    );
    expect(closed).toHaveBeenLastCalledWith("review");
  });

  it("says the stopped member of a task in its Workspace's tooltip: the member, and nobody in its place", () => {
    const at = (member: boolean) => {
      mount(
        snapshot(),
        board({
          tasks: [
            taskWire({
              id: aTaskId(4),
              title: "請求の丸め",
              state: "waiting",
              ...(member ? { memberAgentId: anAgentId("gone") } : {}),
              agents: [
                {
                  agentId: anAgentId("gone"),
                  name: "g",
                  live: false,
                  resumable: true,
                  workspaceId: aWorkspaceId("finished"),
                },
              ],
            }),
          ],
        }),
      );
      const lines =
        button("workspace:finished")!.closest<HTMLElement>(".workspace-row")!
          .dataset["tooltipLines"] ?? "";
      cleanup();
      return lines;
    };
    expect(at(true)).toContain("%4: 請求の丸め");
    expect(at(false)).not.toContain("%4");
  });

  it("marks a done Workspace DevHub keeps 要整理, the reason in its tooltip", () => {
    mount(
      snapshot(),
      board({ tidy: { [aWorkspaceId("finished")]: "人のエージェントあり" } }),
    );
    const row =
      button("workspace:finished")!.closest<HTMLElement>(".workspace-row")!;
    expect(row.querySelector(".row-tidy")).toHaveTextContent("整理が必要");
    expect(row.dataset["tooltipLines"]).toContain(
      "整理が必要: 人のエージェントあり",
    );
    expect(
      button("workspace:invoice")!
        .closest(".workspace-row")!
        .querySelector(".row-tidy"),
    ).toBeNull();
  });
});
