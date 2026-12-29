// @vitest-environment jsdom

/**
 * A question as the board draws it: by the conversation's renderer, its
 * pictures, its links and what DevHub recorded about it.
 */

import { COMMAND_HELD } from "../../model/keyPress.testKit";
import { lessMotion } from "../motion.testKit";
import type { AgentId } from "../../model/ids";
import { taskId, troubleId, escalationId } from "../../model/orchestrationIds";
import {
  regrouped,
  tasksIn,
  aTaskAgentWire,
} from "../../ipc/orchestratorBoard.testKit";
import "@testing-library/jest-dom/vitest";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { AppSnapshotWire } from "../../ipc/appShell";
import type {
  OrchestratorBoardWire,
  TaskWire,
} from "../../ipc/orchestratorBoard";
import { AgentsValueProvider } from "./AgentsContext";
import { askingTask, questionWire } from "./task.fixture";
import { OrchestratorBoard } from "./OrchestratorScreen";
import { anAgentId, aWorkspaceId } from "../../model/ids.testKit";
import { workspaceRoot } from "../../model/location";
import { taskFolders } from "../../ipc/taskPlaces";
import { agentsValue, mainHasSaid } from "./agents.fixture";
import { NO_VISUAL_SHOWN } from "../../model/escalationVisuals";
import {
  BOARD,
  FILES,
  LOCAL,
  NOW,
  answerEscalation,
  boardSection,
  cardsOf,
  copyText,
  mount,
  mountWithModel,
  openFull,
  openLinkedFile,
  openOrchestratorFile,
  reportFailure,
  resolveEscalationPaths,
  showContextMenu,
} from "./orchestratorBoard.testKit";

describe("a question's pictures", () => {
  it("draws relative and absolute images — in a table too — and an svg block, from its task's workspace", async () => {
    const markdown = [
      "![画面](out/shot.png)",
      "",
      "| 前 | 後 |",
      "|---|---|",
      "| ![前](out/shot.png) | ![図](/abs/flow.svg) |",
      "",
      "```svg",
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 4 4"><rect width="4" height="4"/></svg>',
      "```",
    ].join("\n");
    mount(
      {
        ...BOARD,
        tasks: regrouped(BOARD, {
          answer: [
            {
              ...tasksIn(BOARD, "answer")[0]!,
              escalations: [
                questionWire({
                  id: escalationId(1),
                  taskId: taskId(1),
                  question: { markdown, at: NOW },
                }),
              ],
            },
          ],
        }),
      },
      [
        {
          id: "w-pay",
          root: "/w/payments",
          location: { kind: "local" },
          agents: [{ id: "a1" }],
        },
      ],
    );
    openFull(screen.getByRole("button", { name: /本番マイグレーション/u }));
    const thread = document.querySelector(".orchestrator-thread")!;
    await waitFor(() => {
      expect(
        within(thread as HTMLElement).getByRole("img", { name: "前" }),
      ).toBeInTheDocument();
    });
    expect(resolveEscalationPaths).toHaveBeenCalledWith("/w/payments", [
      "out/shot.png",
    ]);
    expect(
      within(thread as HTMLElement)
        .getByRole("img", { name: "図" })
        .getAttribute("src"),
    ).toMatch(/^data:image\/svg\+xml;base64,/u);
    expect(thread.querySelector('figure[data-kind="svg"] img')).not.toBeNull();
  });

  it("takes relative paths from its latest open agent's workspace on this Mac, else the orchestrator's folder", () => {
    const one = tasksIn(BOARD, "answer")[0]!;
    const workspaces = [
      {
        id: aWorkspaceId("w1"),
        root: workspaceRoot("/w/one"),
        location: LOCAL,
        agents: [{ id: anAgentId("b2") }],
      },
      {
        id: aWorkspaceId("w2"),
        root: workspaceRoot("/w/two"),
        location: LOCAL,
        agents: [{ id: anAgentId("a1") }],
      },
      {
        id: aWorkspaceId("w3"),
        root: workspaceRoot("/srv/three"),
        location: { kind: "ssh" as const },
        agents: [{ id: anAgentId("c3") }],
      },
    ];
    const member = (agentId: AgentId) => ({
      agentId,
      name: agentId,
      live: true,
      resumable: false,
    });
    const first = (agents: TaskWire["agents"]) =>
      taskFolders({ agents }, workspaces, "/orch")[0];
    expect(first(one.agents)).toBe("/w/two");
    expect(first([...one.agents, member(anAgentId("b2"))])).toBe("/w/one");
    expect(first([])).toBe("/orch");
    // Another machine's folder is no folder here.
    expect(first([...one.agents, member(anAgentId("c3"))])).toBe("/w/two");
    expect(first([member(anAgentId("c3"))])).toBe("/orch");
  });
});

describe("a question, drawn as the conversation draws a message", () => {
  const ESC = "/u/devhub/escalations/9";
  const markdown = [
    "## 決めてほしいこと",
    "",
    "`src/auth/login.ts:42` と `src/auth/retry.ts` の retry を3回にするか決める。",
    "",
    "## 添付",
    "",
    "**staging での再試行** — *retry.png*",
    "",
    `![staging での再試行](<${ESC}/a1-retry.png>)`,
    "",
    "*backoff.png*",
    "",
    `![backoff.png](<${ESC}/a2-backoff.png>)`,
  ].join("\n");
  const TASK = askingTask(taskId(9), {
    title: "ログインの retry 方針",
    agents: [
      aTaskAgentWire({
        agentId: anAgentId("a1"),
        name: "login-fix",
        live: true, // Its worktree: a path is looked for there first, then in its
        // Workspace's folder.
        folder: "/w/wt",
      }),
    ],
    escalations: [
      questionWire({
        id: escalationId(9),
        taskId: taskId(9),
        question: { markdown, at: NOW },
      }),
    ],
  });
  const WORKSPACES = [
    {
      id: "w-pay",
      label: "payments",
      root: "/w/payments",
      location: LOCAL,
      agents: [{ id: "a1" }],
    },
  ];

  function open() {
    FILES[`${ESC}/a1-retry.png`] = new Uint8Array([137, 80, 78, 71]);
    FILES[`${ESC}/a2-backoff.png`] = new Uint8Array([137, 80, 78, 71]);
    lessMotion();
    mount(
      { ...BOARD, tasks: regrouped(BOARD, { answer: [TASK] }) },
      WORKSPACES,
    );
    openFull(document.querySelector<HTMLElement>('[data-task-id="9"]')!);
    return document.querySelector<HTMLElement>(".orchestrator-thread")!;
  }

  it("keeps its popover open, on the same node, when a picture opened from it closes by a click", async () => {
    FILES[`${ESC}/a1-retry.png`] = new Uint8Array([137, 80, 78, 71]);
    FILES[`${ESC}/a2-backoff.png`] = new Uint8Array([137, 80, 78, 71]);
    lessMotion();
    const dispatch = mount(
      { ...BOARD, tasks: regrouped(BOARD, { answer: [TASK] }) },
      WORKSPACES,
    );
    const node = document.querySelector<HTMLElement>('[data-task-id="9"]')!;
    fireEvent.click(node);
    const popover = () =>
      document.querySelector<HTMLElement>(".orchestrator-graph-popover");
    const before = popover();
    expect(before).not.toBeNull();
    // A picture placed in the body, drawn in place once its bytes are read.
    const thumbnail = await waitFor(() => {
      const found = before!.querySelector<HTMLElement>(
        ".conversation-diagram-picture",
      );
      expect(found?.querySelector("img[src]")).not.toBeNull();
      return found!;
    });
    const clicked = vi.fn();
    document.addEventListener("click", clicked);
    try {
      for (const close of ["backdrop", "button", "image"] as const) {
        fireEvent.click(thumbnail);
        const dialog = document.querySelector<HTMLElement>(
          ".conversation-lightbox-dialog",
        )!;
        expect(dialog).not.toBeNull();
        dispatch.mockClear();
        clicked.mockClear();
        const target =
          close === "backdrop"
            ? document.querySelector<HTMLElement>(".conversation-lightbox")!
            : close === "button"
              ? within(dialog).getByRole("button", { name: "閉じる" })
              : dialog.querySelector<HTMLElement>("img")!;
        fireEvent.pointerDown(target);
        fireEvent.mouseDown(target);
        fireEvent.mouseUp(target);
        fireEvent.click(target);
        if (close === "image") {
          // A click on the picture sizes it; Esc then closes it.
          expect(
            document.querySelector(".conversation-lightbox-dialog"),
          ).not.toBeNull();
          fireEvent.keyDown(dialog, { key: "Escape" });
        }
        expect(document.querySelector(".conversation-lightbox")).toBeNull();
        // The same popover, on the same node; nothing under it was told.
        expect(popover()).toBe(before);
        expect(before).toBeInTheDocument();
        expect(dispatch).not.toHaveBeenCalled();
        expect(clicked).not.toHaveBeenCalled();
      }
    } finally {
      document.removeEventListener("click", clicked);
    }
    // A press outside it, with no picture open, still closes it.
    fireEvent.pointerDown(boardSection());
    expect(popover()).toBeNull();
  });

  it("emphasizes only the node whose popover is open, among escalated ones", () => {
    lessMotion();
    const rect = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockReturnValue({
        x: 0,
        y: 0,
        left: 0,
        top: 0,
        right: 900,
        bottom: 700,
        width: 900,
        height: 700,
        toJSON: () => ({}),
      });
    try {
      render(
        <AgentsValueProvider
          value={agentsValue({
            board: {
              ...BOARD,
              tasks: regrouped(BOARD, {
                answer: [TASK, askingTask(taskId(2))],
              }),
            },
            dispatch: vi.fn().mockResolvedValue(undefined),
            reportFailure,
          })}
        >
          <OrchestratorBoard
            snapshot={{ workspaces: WORKSPACES } as unknown as AppSnapshotWire}
          />
        </AgentsValueProvider>,
      );
      // The bold edge is drawn for `aria-expanded="true"` (orchestrator.css):
      // an escalated node alone has none.
      const emphasized = () =>
        [...document.querySelectorAll("[data-task-id]")]
          .filter((one) => one.getAttribute("aria-expanded") === "true")
          .map((one) => one.getAttribute("data-task-id"));
      expect(document.querySelector('[data-task-id="2"]')).not.toBeNull();
      expect(emphasized()).toEqual([]);
      fireEvent.click(document.querySelector('[data-task-id="9"]')!);
      expect(emphasized()).toEqual(["9"]);
      fireEvent.click(document.querySelector('[data-task-id="9"]')!);
      expect(emphasized()).toEqual([]);
      fireEvent.click(document.querySelector('[data-task-id="2"]')!);
      expect(emphasized()).toEqual(["2"]);
    } finally {
      rect.mockRestore();
    }
  });

  it("leaves the answer being typed alone when the board changes under its popover", () => {
    lessMotion();
    const view = (board: OrchestratorBoardWire) => (
      <AgentsValueProvider
        value={agentsValue({
          board,
          dispatch: vi.fn().mockResolvedValue(undefined),
          reportFailure,
        })}
      >
        <OrchestratorBoard
          snapshot={{ workspaces: WORKSPACES } as unknown as AppSnapshotWire}
        />
      </AgentsValueProvider>
    );
    // jsdom lays nothing out: give the pane a size, as a window has.
    const rect = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockReturnValue({
        x: 0,
        y: 0,
        left: 0,
        top: 0,
        right: 900,
        bottom: 700,
        width: 900,
        height: 700,
        toJSON: () => ({}),
      });
    const { rerender } = render(
      view({ ...BOARD, tasks: regrouped(BOARD, { answer: [TASK] }) }),
    );
    fireEvent.click(document.querySelector<HTMLElement>('[data-task-id="9"]')!);
    const popover = document.querySelector<HTMLElement>(
      ".orchestrator-graph-popover",
    )!;
    const field = popover.querySelector<HTMLTextAreaElement>("textarea")!;
    field.focus();
    fireEvent.change(field, { target: { value: "途中まで書いた答え" } });
    // New asking tasks arrive (a poll, a new escalation): the diagram grows.
    const more = [2, 3, 4, 5].map((id) =>
      askingTask(taskId(id), { title: `別件 ${String(id)}` }),
    );
    rerender(
      view({ ...BOARD, tasks: regrouped(BOARD, { answer: [...more, TASK] }) }),
    );
    const after = document.querySelector<HTMLElement>(
      ".orchestrator-graph-popover",
    );
    expect(after).toBe(popover);
    expect(after!.querySelector("textarea")).toBe(field);
    expect(field.value).toBe("途中まで書いた答え");
    expect(document.activeElement).toBe(field);
    rect.mockRestore();
  });

  it("keeps the keys in its popover when the button that had them goes, so Escape still closes it", () => {
    lessMotion();
    const view = (task: TaskWire) => (
      <AgentsValueProvider
        value={agentsValue({
          board: { ...BOARD, tasks: regrouped(BOARD, { answer: [task] }) },
          dispatch: vi.fn().mockResolvedValue(undefined),
          reportFailure,
        })}
      >
        <OrchestratorBoard
          snapshot={{ workspaces: WORKSPACES } as unknown as AppSnapshotWire}
        />
      </AgentsValueProvider>
    );
    const { rerender } = render(
      view(
        askingTask(taskId(9), {
          escalations: [],
          troubles: [
            {
              id: troubleId(3),
              title: "止まった",
              markdown: "誰も解消できなかった",
              origin: "devhub",
              ranOut: true,
              blocking: true,
              at: NOW - 60_000,
            },
          ],
        }),
      ),
    );
    const node = () =>
      document.querySelector<HTMLElement>('[data-task-id="9"]')!;
    fireEvent.click(node());
    const popover = document.querySelector<HTMLElement>(
      ".orchestrator-graph-popover",
    )!;
    within(popover).getByRole("button", { name: "再試行" }).focus();
    rerender(view(askingTask(taskId(9), { escalations: [], troubles: [] })));
    expect(
      within(popover).queryByRole("button", { name: "再試行" }),
    ).toBeNull();
    expect(popover).toContainElement(document.activeElement as HTMLElement);
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(document.querySelector(".orchestrator-graph-popover")).toBeNull();
    expect(node()).toHaveFocus();
  });

  it("moves its popover to another node with one word to the model, not a close and then an open", () => {
    lessMotion();
    const model = mountWithModel({
      ...BOARD,
      tasks: regrouped(BOARD, {
        answer: [TASK, askingTask(taskId(2), { title: "別件" })],
      }),
    });
    const rect = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockReturnValue({
        x: 0,
        y: 0,
        left: 0,
        top: 0,
        right: 900,
        bottom: 700,
        width: 900,
        height: 700,
        toJSON: () => ({}),
      });
    const node = (id: number) =>
      document.querySelector<HTMLElement>(`[data-task-id="${String(id)}"]`)!;
    fireEvent.click(node(9));
    // A press on another node, then its click: the press must not close
    // the popover first, or the model's word for that close can come back
    // after the click opened the other one, and close it.
    fireEvent.pointerDown(node(2));
    fireEvent.click(node(2));
    expect(
      document.querySelector(".orchestrator-graph-popover"),
    ).toHaveAccessibleName(/%2/u);
    expect(model.said()).toEqual([
      expect.objectContaining({ view: { kind: "graph", popover: "t9" } }),
      expect.objectContaining({ view: { kind: "graph", popover: "t2" } }),
    ]);
    rect.mockRestore();
  });

  describe("a popover closed and another opened at once", () => {
    const BOARD2 = {
      ...BOARD,
      tasks: regrouped(BOARD, {
        answer: [TASK, askingTask(taskId(2), { title: "別件" })],
      }),
    };
    const mount = () => {
      lessMotion();
      // The model's outcome of a leave arrives only when the test says.
      let settleLeave: (outcome: unknown) => void = () => undefined;
      const dispatch = vi.fn((intent: { type: string }) =>
        intent.type === "leave_orchestrator_view"
          ? new Promise((resolve) => {
              settleLeave = resolve;
            })
          : Promise.resolve(undefined),
      );
      const rect = vi
        .spyOn(HTMLElement.prototype, "getBoundingClientRect")
        .mockReturnValue({
          x: 0,
          y: 0,
          left: 0,
          top: 0,
          right: 900,
          bottom: 700,
          width: 900,
          height: 700,
          toJSON: () => ({}),
        });
      render(
        <AgentsValueProvider
          value={agentsValue({ board: BOARD2, dispatch, reportFailure })}
        >
          <OrchestratorBoard
            snapshot={{ workspaces: WORKSPACES } as unknown as AppSnapshotWire}
          />
        </AgentsValueProvider>,
      );
      const node = (id: number) =>
        document.querySelector<HTMLElement>(`[data-task-id="${String(id)}"]`)!;
      return {
        dispatch,
        rect,
        node,
        leaveAnswered: (popover?: string) =>
          act(async () => {
            settleLeave({
              kind: "updated",
              snapshot: {
                orchestratorView: {
                  view: { kind: "graph", popover },
                  arrived: "open",
                },
              },
            });
            await Promise.resolve();
          }),
      };
    };
    const open = () => document.querySelector(".orchestrator-graph-popover");

    it("keeps the one opened after Esc when the answer to the close comes late", async () => {
      const { node, rect, leaveAnswered } = mount();
      fireEvent.click(node(9));
      fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
      expect(open()).toBeNull();
      fireEvent.click(node(2));
      await leaveAnswered(undefined);
      expect(screen.getByRole("dialog")).toHaveAccessibleName(/%2/u);
      rect.mockRestore();
    });

    // A popover is not a place: closing one
    // is never Back, so nothing the answer to the close says opens one.
    it("stays closed whatever the answer to the close says", async () => {
      const { node, rect, leaveAnswered } = mount();
      fireEvent.click(node(9));
      fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
      await leaveAnswered("t2");
      expect(open()).toBeNull();
      rect.mockRestore();
    });

    it("keeps the one opened right after an answer closed the first", async () => {
      const { node, rect } = mount();
      fireEvent.click(node(9));
      const field = screen.getByRole("dialog").querySelector("textarea")!;
      fireEvent.change(field, { target: { value: "実行して" } });
      fireEvent.keyDown(field, { key: "Enter", ...COMMAND_HELD });
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      fireEvent.click(node(2));
      expect(screen.getByRole("dialog")).toHaveAccessibleName(/%2/u);
      rect.mockRestore();
    });
  });

  describe("one popover at a time", () => {
    const BOARD2 = {
      ...BOARD,
      tasks: regrouped(BOARD, {
        answer: [TASK, askingTask(taskId(2), { title: "別件" })],
      }),
    };
    const mount = () => {
      lessMotion();
      const dispatch = vi.fn().mockResolvedValue(undefined);
      const rect = vi
        .spyOn(HTMLElement.prototype, "getBoundingClientRect")
        .mockReturnValue({
          x: 0,
          y: 0,
          left: 0,
          top: 0,
          right: 900,
          bottom: 700,
          width: 900,
          height: 700,
          toJSON: () => ({}),
        });
      const tree = (popover?: string) => (
        <AgentsValueProvider
          value={agentsValue({ board: BOARD2, dispatch, reportFailure })}
        >
          <OrchestratorBoard
            snapshot={
              {
                workspaces: WORKSPACES,
                orchestratorView: {
                  view: { kind: "graph", popover },
                  arrived: "open",
                },
              } as unknown as AppSnapshotWire
            }
          />
        </AgentsValueProvider>
      );
      const view = render(tree());
      const node = (id: number) =>
        document.querySelector<HTMLElement>(`[data-task-id="${String(id)}"]`)!;
      return { dispatch, rect, node, view, tree };
    };
    const open = () => document.querySelector(".orchestrator-graph-popover");
    const left = (dispatch: ReturnType<typeof vi.fn>) =>
      dispatch.mock.calls.filter(
        ([intent]) =>
          (intent as { type: string }).type === "leave_orchestrator_view",
      );

    it("opens another node's popover in place of the first, and Esc closes it with one word", () => {
      const { dispatch, node, rect } = mount();
      fireEvent.click(node(9));
      fireEvent.click(node(2));
      expect(screen.getAllByRole("dialog")).toHaveLength(1);
      expect(screen.getByRole("dialog")).toHaveAccessibleName(/%2/u);
      expect(
        document.querySelector(".orchestrator-popover-nav button"),
      ).toBeNull();
      fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
      expect(open()).toBeNull();
      expect(left(dispatch)).toHaveLength(1);
      rect.mockRestore();
    });

    // The side buttons are Back and Forward, answered on release; Back
    // closes the popover itself. Closed by the press as well, one press
    // was two steps.
    it("leaves a press of the mouse's side buttons to Back and Forward", () => {
      const { dispatch, node, rect } = mount();
      fireEvent.click(node(9));
      fireEvent.pointerDown(document.body, { button: 3 });
      fireEvent.pointerDown(document.body, { button: 4 });
      expect(open()).not.toBeNull();
      expect(left(dispatch)).toHaveLength(0);
      rect.mockRestore();
    });

    it("closes with a press outside, whole", () => {
      const { dispatch, node, rect } = mount();
      fireEvent.click(node(9));
      fireEvent.pointerDown(document.body);
      expect(open()).toBeNull();
      expect(left(dispatch)).toHaveLength(1);
      rect.mockRestore();
    });

    it("offers Back inside the popover after a link moved it, and the backdrop is not Back", () => {
      const { dispatch, node, rect, view, tree } = mount();
      fireEvent.click(node(9));
      // A link inside it (`%2`) moved the popover: the model says so.
      view.rerender(tree("t9"));
      act(mainHasSaid);
      view.rerender(tree("t2"));
      expect(screen.getAllByRole("dialog")).toHaveLength(1);
      expect(screen.getByRole("dialog")).toHaveAccessibleName(/%2/u);
      const back = document.querySelector<HTMLElement>(
        ".orchestrator-popover-nav button",
      )!;
      expect(back).toHaveAccessibleName(/ に戻る$/u);
      // Alt+Left goes back, as the button does.
      fireEvent.keyDown(screen.getByRole("dialog"), {
        key: "ArrowLeft",
        altKey: true,
      });
      expect(screen.getByRole("dialog")).toHaveAccessibleName(/%9/u);
      expect(dispatch).toHaveBeenLastCalledWith(
        expect.objectContaining({
          type: "show_orchestrator_view",
          view: { kind: "graph", popover: "t9" },
        }),
      );
      expect(
        document.querySelector(".orchestrator-popover-nav button"),
      ).toBeNull();
      // Moved again, then the backdrop: closed whole, no trail.
      view.rerender(tree("t9"));
      act(mainHasSaid);
      view.rerender(tree("t2"));
      expect(
        document.querySelector(".orchestrator-popover-nav button"),
      ).not.toBeNull();
      fireEvent.pointerDown(document.body);
      expect(open()).toBeNull();
      expect(left(dispatch)).toHaveLength(1);
      rect.mockRestore();
    });
  });

  describe("an answer sent from the graph popover", () => {
    const mountPopover = () => {
      lessMotion();
      const dispatch = vi.fn().mockResolvedValue(undefined);
      const rect = vi
        .spyOn(HTMLElement.prototype, "getBoundingClientRect")
        .mockReturnValue({
          x: 0,
          y: 0,
          left: 0,
          top: 0,
          right: 900,
          bottom: 700,
          width: 900,
          height: 700,
          toJSON: () => ({}),
        });
      render(
        <AgentsValueProvider
          value={agentsValue({
            board: { ...BOARD, tasks: regrouped(BOARD, { answer: [TASK] }) },
            dispatch,
            reportFailure,
          })}
        >
          <OrchestratorBoard
            snapshot={{ workspaces: WORKSPACES } as unknown as AppSnapshotWire}
          />
        </AgentsValueProvider>,
      );
      fireEvent.click(
        document.querySelector<HTMLElement>('[data-task-id="9"]')!,
      );
      const popover = () =>
        document.querySelector<HTMLElement>(".orchestrator-graph-popover");
      expect(popover()).not.toBeNull();
      const field = popover()!.querySelector<HTMLTextAreaElement>("textarea")!;
      fireEvent.change(field, { target: { value: "実行して" } });
      return { popover, field, rect, dispatch };
    };
    const settle = () =>
      act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

    it("closes the popover when sent with ⌘Enter", async () => {
      const { popover, field, rect } = mountPopover();
      fireEvent.keyDown(field, { key: "Enter", ...COMMAND_HELD });
      await settle();
      expect(answerEscalation).toHaveBeenCalledWith(
        expect.anything(),
        "実行して",
        undefined,
        [],
      );
      expect(popover()).toBeNull();
      rect.mockRestore();
    });

    it("closes the popover when sent with the button, the same", async () => {
      const { popover, rect } = mountPopover();
      fireEvent.click(
        popover()!.querySelector<HTMLElement>(".conversation-send")!,
      );
      await settle();
      expect(popover()).toBeNull();
      rect.mockRestore();
    });

    it("closes for good, not as Back to the popover before it", async () => {
      const { field, rect, dispatch } = mountPopover();
      fireEvent.keyDown(field, { key: "Enter", ...COMMAND_HELD });
      await settle();
      // Back could land on the popover this one was moved to from.
      expect(dispatch).not.toHaveBeenCalledWith(
        expect.objectContaining({ type: "leave_orchestrator_view" }),
      );
      // Drawn: it never comes back as the model's order, which would close
      // the popover opened next.
      expect(dispatch).toHaveBeenLastCalledWith({
        type: "show_orchestrator_view",
        view: { kind: "graph" },
      });
      rect.mockRestore();
    });

    it("closes at the click, never waiting on the answer's round trip", () => {
      const { popover, field, rect } = mountPopover();
      answerEscalation.mockImplementationOnce(
        () => new Promise<void>(() => undefined),
      );
      fireEvent.keyDown(field, { key: "Enter", ...COMMAND_HELD });
      expect(answerEscalation).toHaveBeenCalledTimes(1);
      expect(popover()).toBeNull();
      rect.mockRestore();
    });

    it("a send that fails is said, and its words wait for the popover's return", async () => {
      const { popover, field, rect } = mountPopover();
      answerEscalation.mockImplementationOnce(() =>
        Promise.reject(new Error("the orchestrator is gone")),
      );
      fireEvent.keyDown(field, { key: "Enter", ...COMMAND_HELD });
      await settle();
      expect(popover()).toBeNull();
      expect(reportFailure).toHaveBeenCalledWith(
        expect.objectContaining({ message: "the orchestrator is gone" }),
      );
      fireEvent.click(
        document.querySelector<HTMLElement>('[data-task-id="9"]')!,
      );
      expect(
        popover()!.querySelector<HTMLTextAreaElement>("textarea")!.value,
      ).toBe("実行して");
      rect.mockRestore();
    });
  });

  it("is typeset as the conversation is: the CJK–Latin spacing on the thread, the quick replies and the answer", () => {
    const thread = open();
    expect(thread).toHaveClass("conversation-typeset");
    expect(thread.querySelector(".orchestrator-options")).not.toBeNull();
    expect(thread.querySelector("textarea")).not.toBeNull();
  });

  it("draws its pictures where the body places them, and lists nothing under it", async () => {
    const thread = open();
    // An escalation from before every attachment had to be placed: its
    // `## 添付` section is ordinary Markdown, its pictures drawn in place.
    expect(
      within(thread).getByRole("heading", { name: "添付" }),
    ).toBeInTheDocument();
    await waitFor(() => {
      expect(
        thread.querySelectorAll(".conversation-diagram-picture"),
      ).toHaveLength(2);
    });
    expect(within(thread).queryByRole("group", { name: "添付" })).toBeNull();
    expect(thread.querySelector(".conversation-image-open")).toBeNull();
  });

  it("says over the body that its raiser judged words enough", () => {
    lessMotion();
    const task = askingTask(taskId(12), {
      title: "設定の既定値",
      escalations: [
        questionWire({
          id: escalationId(12),
          taskId: taskId(12),
          question: { markdown: "既定値を 30 秒にしてよいか", at: NOW },
          noVisualAppropriate: true,
        }),
      ],
    });
    mount({ ...BOARD, tasks: regrouped(BOARD, { answer: [task] }) });
    openFull(document.querySelector<HTMLElement>('[data-task-id="12"]')!);
    expect(
      document.querySelector(".orchestrator-thread .orchestrator-no-visual"),
    ).toHaveTextContent(NO_VISUAL_SHOWN);
  });

  it("links a path found in any of the task's folders, opens it in the Workspace that holds it, and copies it from its menu", async () => {
    const thread = open();
    const inWorktree = await within(thread).findByTitle(
      "/w/wt/src/auth/login.ts:42 をエディタで開く",
    );
    const inWorkspace = await within(thread).findByTitle(
      "/w/payments/src/auth/retry.ts をエディタで開く",
    );
    // Every relative candidate of the body, its 添付 section's file names
    // among them (ordinary Markdown now), asked of each folder.
    expect(resolveEscalationPaths).toHaveBeenCalledWith("/w/wt", [
      "src/auth/login.ts",
      "src/auth/retry.ts",
      "retry.png",
      "backoff.png",
    ]);
    expect(resolveEscalationPaths).toHaveBeenCalledWith("/w/payments", [
      "src/auth/retry.ts",
      "retry.png",
      "backoff.png",
    ]);
    fireEvent.click(inWorkspace);
    expect(openLinkedFile).toHaveBeenCalledWith(
      "w-pay",
      "/w/payments/src/auth/retry.ts",
      undefined,
    );
    showContextMenu.mockResolvedValueOnce("copy-link");
    fireEvent.contextMenu(inWorktree, { clientX: 10, clientY: 20 });
    await waitFor(() => {
      expect(copyText).toHaveBeenCalledWith(
        "devhub:file/w/wt/src/auth/login.ts:42",
      );
    });
    expect(showContextMenu).toHaveBeenCalledWith({
      items: [
        { id: "open", label: "開く" },
        { id: "copy-path", label: "パスをコピー" },
        { id: "copy-link", label: "リンクをコピー" },
      ],
      at: { x: 10, y: 20 },
    });
    // ⌘C on the focused link, nothing selected: its path.
    fireEvent.keyDown(inWorktree, { key: "c", ...COMMAND_HELD });
    await waitFor(() => {
      expect(copyText).toHaveBeenCalledWith("/w/wt/src/auth/login.ts");
    });
  });

  it("opens a path in no open Workspace in the Orchestrator's own Workspace's Editor", async () => {
    lessMotion();
    const task = askingTask(taskId(11), {
      title: "計画の見直し",
      agents: [],
      escalations: [
        questionWire({
          id: escalationId(11),
          taskId: taskId(11),
          question: {
            markdown: "`/elsewhere/notes/plan.md` を読んで決める。",
            at: NOW,
          },
        }),
      ],
    });
    mount(
      { ...BOARD, tasks: regrouped(BOARD, { answer: [task] }) },
      WORKSPACES,
    );
    fireEvent.click(
      document.querySelector<HTMLElement>('[data-task-id="11"]')!,
    );
    fireEvent.click(
      await screen.findByTitle("/elsewhere/notes/plan.md をエディタで開く"),
    );
    expect(openOrchestratorFile).toHaveBeenCalledWith(
      "/elsewhere/notes/plan.md",
      undefined,
    );
    expect(openLinkedFile).not.toHaveBeenCalled();
  });

  it("gives a URL chip the conversation's link menu", async () => {
    lessMotion();
    mount(
      {
        ...BOARD,
        tasks: regrouped(BOARD, {
          answer: [
            { ...TASK, ...cardsOf(["https://github.com/acme/app/pull/12"]) },
          ],
        }),
      },
      WORKSPACES,
    );
    openFull(document.querySelector<HTMLElement>('[data-task-id="9"]')!);
    showContextMenu.mockResolvedValueOnce("copy-link");
    fireEvent.contextMenu(
      screen.getByTitle("https://github.com/acme/app/pull/12"),
    );
    await waitFor(() => {
      expect(copyText).toHaveBeenCalledWith(
        "https://github.com/acme/app/pull/12",
      );
    });
    expect(showContextMenu.mock.calls[0]![0]).toMatchObject({
      items: [
        { id: "open-in-builtin-browser", label: "内蔵ブラウザで開く" },
        { id: "open-in-system-browser", label: "システムブラウザで開く" },
        { id: "copy-link", label: "リンクをコピー" },
      ],
    });
  });
});

describe("a question that stands on its own", () => {
  const SHOT = "/u/devhub/escalations/5/a1-shot.png";
  const QUESTION = questionWire({
    id: escalationId(5),
    taskId: taskId(5),
    title: "決済リトライのタイムアウト延長をマージしてよいか",
    question: {
      markdown: `## 背景\n\n決済が二重に失敗している。\n\n## 決めてほしいこと\n\n**マージしてよいか**\n\n## マスターに聞く理由\n\n本番の挙動が変わる。\n\n## 添付\n\n**staging** — *shot.png*\n\n![staging](<${SHOT}>)`,
      at: NOW - 60_000,
    },
    links: ["https://github.com/acme/pay/pull/1234"],
    linkLabels: {
      "https://github.com/acme/pay/pull/1234": "タイムアウト延長の PR",
    },
  });
  const ONE = askingTask(taskId(5), {
    title: "決済リトライのタイムアウト延長",
    escalations: [QUESTION],
  });

  it("names a link by its label once, its short form on hover", () => {
    mount({ ...BOARD, tasks: regrouped(BOARD, { answer: [ONE] }) });
    openFull(document.querySelector<HTMLElement>('[data-task-id="5"]')!);
    // The label alone on the chip; its short form and URL on hover.
    const chip = screen.getByTitle(
      "PR pay#1234 — https://github.com/acme/pay/pull/1234",
    );
    expect(chip).toHaveTextContent(/^タイムアウト延長の PR$/u);
  });
});
