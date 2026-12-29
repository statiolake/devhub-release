// @vitest-environment jsdom

/**
 * The Orchestrator's board as a place: a task opened in place and left again,
 * an answer going out through the one door it has (`answerEscalation`), and
 * where the pane is when it is come back to.
 */

import { COMMAND_HELD } from "../../model/keyPress.testKit";
import { lessMotion } from "../motion.testKit";
import { taskId, escalationId } from "../../model/orchestrationIds";
import { regrouped, tasksIn } from "../../ipc/orchestratorBoard.testKit";
import "@testing-library/jest-dom/vitest";
import { join } from "node:path";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { AppSnapshotWire } from "../../ipc/appShell";
import type { OrchestratorBoardWire } from "../../ipc/orchestratorBoard";
import { installHistoryButtons } from "../historyButtons";
import { AgentsValueProvider } from "./AgentsContext";
import { askingTask, questionWire, taskWire } from "./task.fixture";
import { OrchestratorBoard } from "./OrchestratorScreen";
import { motionMs } from "../motion";
import { wearMotion } from "../motion.testKit";
import { agentsValue } from "./agents.fixture";
import {
  BOARD,
  NOW,
  answerEscalation,
  boardSection,
  mount,
  mountScreen,
  mountWithModel,
  movedBy,
  openFull,
  reportFailure,
  toGraph,
} from "./orchestratorBoard.testKit";
import { readSheet } from "../../../test/sheet";

/** What of the left pane could size it: its class, style and attributes. */
function paneShape(element: HTMLElement): string {
  return [...element.attributes]
    .map((attribute) => `${attribute.name}=${attribute.value}`)
    .join(" ");
}

describe("the Orchestrator board", () => {
  it("opens an escalation in place, and answers it through the bridge", async () => {
    mount();
    openFull(screen.getByRole("button", { name: /本番マイグレーション/u }));
    expect(
      document.querySelector(
        ".orchestrator-thread pre, .orchestrator-thread code",
      ),
    ).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "保留" }));
    expect(answerEscalation).toHaveBeenCalledWith(1, "保留", "保留", []);
    await act(async () => {
      await Promise.resolve();
    });
    // Answered: back on the board.
    expect(document.querySelector(".orchestrator-reading")).toBeNull();
    // An answered question is past: there is nothing to answer again.
    toGraph();
    openFull(screen.getByRole("button", { name: /リトライ方針/u }));
    expect(screen.queryByRole("textbox", { name: "!2 への回答" })).toBeNull();
  });

  it("shows only the open question: no past ones, no answers", () => {
    lessMotion();
    mount();
    toGraph();
    openFull(screen.getByRole("button", { name: /リトライ方針/u }));
    const view = document.querySelector(".orchestrator-reading")!;
    // The answered question is kept (the orchestrator reads it), not drawn.
    expect(view).not.toHaveTextContent("A or B?");
    expect(view).not.toHaveTextContent("A で");
    expect(view.querySelector("details")).toBeNull();
    expect(view.querySelectorAll(".orchestrator-question")).toHaveLength(0);
    fireEvent.keyDown(view, { key: "Escape" });
    // Opened from the diagram: the task asking is a node there too, its
    // question over the diagram, and in full a click on.
    openFull(screen.getByRole("button", { name: /本番マイグレーション/u }));
    expect(
      document.querySelectorAll(".orchestrator-reading .orchestrator-question"),
    ).toHaveLength(1);
  });
});

describe("after an answer", () => {
  const TWO: OrchestratorBoardWire = {
    ...BOARD,
    tasks: regrouped(BOARD, {
      answer: [
        ...tasksIn(BOARD, "answer"),
        askingTask(taskId(3), {
          title: "ステージングの再作成",
          escalations: [
            questionWire({
              id: escalationId(3),
              taskId: taskId(3),
              question: { markdown: "作り直してよい?", at: NOW },
            }),
          ],
        }),
      ],
    }),
  };

  async function sent() {
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
  }

  it("goes back to the diagram once answered, as Esc goes", async () => {
    lessMotion(false);
    vi.useFakeTimers();
    wearMotion("--motion-slow");
    mount(TWO);
    openFull(screen.getByRole("button", { name: /本番マイグレーション/u }));
    const field = screen.getByRole("textbox", { name: "!1 への回答" });
    fireEvent.change(field, { target: { value: "実行して" } });
    fireEvent.keyDown(field, { key: "Enter", ...COMMAND_HELD });
    await sent();
    // The same slide as Esc.
    expect(document.querySelector(".orchestrator-stage")).toHaveAttribute(
      "data-nav",
      "pop",
    );
    act(() => {
      vi.advanceTimersByTime(motionMs("--motion-slow"));
    });
    expect(document.querySelector(".orchestrator-reading")).toBeNull();
    expect(
      screen.getByRole("button", { name: /%3 ステージングの再作成/u }),
    ).toBeVisible();
  });

  it("moves on at the click, never waiting on the answer's round trip", () => {
    lessMotion(false);
    wearMotion("--motion-slow");
    // Main has not come back on the answer yet.
    answerEscalation.mockImplementationOnce(
      () => new Promise<void>(() => undefined),
    );
    mount(TWO);
    openFull(screen.getByRole("button", { name: /本番マイグレーション/u }));
    const field = screen.getByRole("textbox", { name: "!1 への回答" });
    fireEvent.change(field, { target: { value: "実行して" } });
    fireEvent.keyDown(field, { key: "Enter", ...COMMAND_HELD });
    expect(answerEscalation).toHaveBeenCalledTimes(1);
    expect(document.querySelector(".orchestrator-stage")).toHaveAttribute(
      "data-nav",
      "pop",
    );
  });

  it("a send that fails is said, and its words wait for the question's return", async () => {
    lessMotion();
    answerEscalation.mockImplementationOnce(() =>
      Promise.reject(new Error("the orchestrator is gone")),
    );
    mount();
    openFull(screen.getByRole("button", { name: /本番マイグレーション/u }));
    const field = screen.getByRole("textbox", { name: "!1 への回答" });
    fireEvent.change(field, { target: { value: "実行して" } });
    fireEvent.keyDown(field, { key: "Enter", ...COMMAND_HELD });
    await sent();
    expect(reportFailure).toHaveBeenCalledWith(
      expect.objectContaining({ message: "the orchestrator is gone" }),
    );
    openFull(screen.getByRole("button", { name: /本番マイグレーション/u }));
    expect(screen.getByRole("textbox", { name: "!1 への回答" })).toHaveValue(
      "実行して",
    );
  });
});

describe("a start waiting on the person's trust answer", () => {
  it("says so on its task, with the folder", () => {
    mount({
      ...BOARD,
      tasks: regrouped(BOARD, {
        moving: [
          taskWire({ id: taskId(3), title: "掃除", trustWait: "/w/alpha" }),
        ],
      }),
    });
    openFull(screen.getByRole("button", { name: /掃除/u }));
    expect(document.querySelector("[data-trust-wait]")).toHaveTextContent(
      "開始は /w/alpha についての信頼の回答待ち",
    );
  });
});

describe("DevHub's escalation on its tracking task, answered", () => {
  it("sends the answer like any task's: nothing thrown, no error shown, back to the diagram", async () => {
    const alarm = questionWire({
      id: escalationId(40),
      taskId: taskId(40),
      origin: "devhub",
      kind: "question",
      title: "タスクがリンクする 1 枚のカードを GitHub から読めていない",
      question: { markdown: "- 理由: 上限", at: NOW },
    });
    lessMotion(false);
    wearMotion("--motion-slow");
    mount({
      ...BOARD,
      tasks: regrouped(BOARD, {
        answer: [
          askingTask(taskId(40), {
            title:
              "タスクがリンクする 1 枚のカードを GitHub から読めていない を追跡",
            escalations: [alarm],
          }),
        ],
      }),
    });
    // A node of the graph like any task: opened, its question answered.
    openFull(screen.getByRole("button", { name: /を追跡/u }));
    const field = screen.getByRole("textbox", { name: "!40 への回答" });
    fireEvent.change(field, { target: { value: "あとで見る" } });
    fireEvent.keyDown(field, { key: "Enter", ...COMMAND_HELD });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(answerEscalation).toHaveBeenCalledWith(
      40,
      "あとで見る",
      undefined,
      [],
    );
    expect(reportFailure).not.toHaveBeenCalled();
    expect(screen.queryByRole("alert")).toBeNull();
    // Like any task's answer: back to the diagram.
    expect(document.querySelector(".orchestrator-stage")).toHaveAttribute(
      "data-nav",
      "pop",
    );
  });
});

describe("may be stale", () => {
  it("says DevHub's reasons in the task's own view", () => {
    lessMotion();
    mount({
      ...BOARD,
      tasks: regrouped(BOARD, {
        moving: [
          {
            ...tasksIn(BOARD, "moving")[0]!,
            mayBeStale: {
              since: NOW - 60_000,
              reasons: ["PR acme/pay#12 はマージ済み"],
            },
          },
        ],
      }),
    });
    toGraph();
    openFull(screen.getByRole("button", { name: /リトライ方針/u }));
    expect(document.querySelector(".orchestrator-reading")).toHaveTextContent(
      "PR acme/pay#12 はマージ済み",
    );
  });
});

describe("opening an escalation and going back", () => {
  it("keeps the left pane's width: nothing about the pane changes", () => {
    lessMotion();
    mount();
    const before = paneShape(boardSection());
    openFull(screen.getByRole("button", { name: /本番マイグレーション/u }));
    expect(document.querySelector(".orchestrator-reading")).not.toBeNull();
    expect(paneShape(boardSection())).toBe(before);
    fireEvent.click(screen.getByRole("button", { name: "グラフ に戻る" }));
    expect(paneShape(boardSection())).toBe(before);
  });

  it("sizes the pane in one rule, keyed on nothing it shows", () => {
    const css = readSheet("src/shell/agents/orchestrator.css").replace(
      /\/\*[\s\S]*?\*\//gu,
      "",
    );
    const sizing = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/gu)]
      .filter(([, selector]) =>
        /orchestrator-board(?![\w-])/u.test(selector ?? ""),
      )
      .filter(([, , body]) =>
        /(?:^|[;\s])(?:min-|max-)?width\s*:/u.test(body ?? ""),
      )
      .map(([, selector]) => (selector ?? "").trim());
    // Its own width, and the one it takes beside the Start screen where
    // the Workspace is not there yet.
    expect(sizing).toEqual([
      ".orchestrator-board",
      ".orchestrator-board:not(:only-child)",
    ]);
  });

  it("slides: the view stays while it goes back, then leaves", () => {
    lessMotion(false);
    vi.useFakeTimers();
    wearMotion("--motion-slow");
    mount();
    openFull(screen.getByRole("button", { name: /本番マイグレーション/u }));
    const stage = document.querySelector(".orchestrator-stage");
    expect(stage).toHaveAttribute("data-nav", "push");
    expect(document.querySelector(".orchestrator-graph")).toHaveAttribute(
      "aria-hidden",
      "true",
    );
    fireEvent.keyDown(screen.getByRole("button", { name: "グラフ に戻る" }), {
      key: "Escape",
    });
    expect(stage).toHaveAttribute("data-nav", "pop");
    const leaving = document.querySelector(".orchestrator-reading");
    expect(leaving).toHaveAttribute("aria-hidden", "true");
    expect(leaving).toHaveAttribute("inert");
    act(() => {
      vi.advanceTimersByTime(motionMs("--motion-slow"));
    });
    expect(stage).toHaveAttribute("data-nav", "idle");
    expect(document.querySelector(".orchestrator-reading")).toBeNull();
  });

  it("fades in its place under Reduce Motion, for as long as it slides without it", () => {
    lessMotion();
    vi.useFakeTimers();
    wearMotion();
    mount();
    openFull(screen.getByRole("button", { name: /本番マイグレーション/u }));
    fireEvent.keyDown(screen.getByRole("button", { name: "グラフ に戻る" }), {
      key: "Escape",
    });
    const stage = document.querySelector(".orchestrator-stage");
    expect(stage).toHaveAttribute("data-nav", "pop");
    act(() => {
      vi.advanceTimersByTime(motionMs("--motion-slow"));
    });
    expect(stage).toHaveAttribute("data-nav", "idle");
    expect(document.querySelector(".orchestrator-reading")).toBeNull();
    const css = readSheet(join(__dirname, "orchestrator.css"));
    for (const [name, far] of [
      ["orchestrator-reading-in", "from"],
      ["orchestrator-reading-in-back", "from"],
      ["orchestrator-reading-out", "to"],
      ["orchestrator-reading-out-forward", "to"],
    ] as const)
      expect(css, name).toMatch(
        new RegExp(
          `@keyframes ${name} \\{[\\s\\S]*?${far} \\{\\s*opacity: var\\(--motion-travel\\);\\s*transform: translateX\\(calc\\(-?100% \\* var\\(--motion-travel\\)\\)\\);`,
          "u",
        ),
      );
  });

  it("focuses the answer on open, and the popover it came from on return", () => {
    lessMotion(false);
    vi.useFakeTimers();
    wearMotion("--motion-slow");
    mount();
    const node = screen.getByRole("button", { name: /本番マイグレーション/u });
    node.focus();
    openFull(node);
    const field = screen.getByRole("textbox", { name: "!1 への回答" });
    expect(field).toHaveFocus();
    // Esc in the empty composer goes back, to the diagram and its popover.
    fireEvent.keyDown(field, { key: "Escape" });
    act(() => {
      vi.advanceTimersByTime(motionMs("--motion-slow"));
    });
    expect(document.querySelector(".orchestrator-reading")).toBeNull();
    // The keys are back where it was opened: the node, or its popover.
    const at = document.activeElement;
    expect(
      at === node || (screen.queryByRole("dialog")?.contains(at) ?? false),
    ).toBe(true);
  });

  it("focuses the view when nothing is asked, and keeps a draft on Esc", () => {
    lessMotion();
    mount();
    toGraph();
    openFull(screen.getByRole("button", { name: /リトライ方針/u }));
    expect(document.querySelector(".orchestrator-thread")).toHaveFocus();
    fireEvent.click(screen.getByRole("button", { name: "グラフ に戻る" }));
    openFull(screen.getByRole("button", { name: /本番マイグレーション/u }));
    const field = screen.getByRole("textbox", { name: "!1 への回答" });
    fireEvent.change(field, { target: { value: "やはり B" } });
    fireEvent.keyDown(field, { key: "Escape" });
    expect(document.querySelector(".orchestrator-reading")).not.toBeNull();
  });

  it("takes no focus from outside the board", () => {
    lessMotion();
    const outside = document.createElement("input");
    document.body.append(outside);
    const model = mountWithModel();
    outside.focus();
    // A link elsewhere opens the task's page.
    model.move({ kind: "task", id: taskId(1) }, "open", 2);
    expect(document.querySelector(".orchestrator-reading")).not.toBeNull();
    expect(outside).toHaveFocus();
    outside.remove();
  });
});

describe("the board in Back and Forward", () => {
  function press(target: Element, button: number): MouseEvent {
    fireEvent.pointerDown(target, { button });
    const up = new MouseEvent("mouseup", {
      button,
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      target.dispatchEvent(up);
    });
    return up;
  }

  it("opens a card as a navigation of its own, drawn at once", () => {
    lessMotion();
    const model = mountWithModel();
    openFull(screen.getByRole("button", { name: /本番マイグレーション/u }));
    expect(screen.getByRole("textbox", { name: "!1 への回答" })).toBeVisible();
    // Its popover is opened (the model told, not a place of its own); its
    // page is reached by a link, which the model moves the pane to (not
    // the pane's word).
    expect(model.said()).toEqual([
      {
        type: "show_orchestrator_view",
        view: { kind: "graph", popover: "t1" },
        reason: "explicit",
      },
      // The popover closed as the link opened the page.
      { type: "leave_orchestrator_view" },
    ]);
  });

  it('closes with its own ‹ as "up to the board", which the model decides', () => {
    lessMotion();
    const model = mountWithModel();
    openFull(screen.getByRole("button", { name: /本番マイグレーション/u }));
    // Named for the tab it goes back to.
    expect(
      screen.getByRole("button", { name: "グラフ に戻る" }),
    ).toHaveTextContent(/^グラフ$/u);
    fireEvent.click(screen.getByRole("button", { name: "グラフ に戻る" }));
    expect(document.querySelector(".orchestrator-reading")).toBeNull();
    expect(model.said().at(-1)).toEqual({
      type: "leave_orchestrator_view",
    });
  });

  it("leaves the side buttons to the window's history, and follows it", () => {
    lessMotion();
    const app = vi.fn();
    const uninstall = installHistoryButtons(document, app);
    try {
      const model = mountWithModel();
      openFull(screen.getByRole("button", { name: /本番マイグレーション/u }));
      model.settle({ kind: "task", id: taskId(1) }, 2);
      const back = press(thread(), 3);
      expect(back.defaultPrevented).toBe(true);
      expect(app).toHaveBeenCalledWith("back", expect.any(Element));
      // The pane does not go back by itself: the model says where Back led.
      expect(
        screen.getByRole("textbox", { name: "!1 への回答" }),
      ).toBeVisible();
      model.move({ kind: "graph" }, "back", 1);
      expect(document.querySelector(".orchestrator-reading")).toBeNull();
      model.move({ kind: "task", id: taskId(1) }, "forward", 2);
      expect(
        screen.getByRole("textbox", { name: "!1 への回答" }),
      ).toBeVisible();
      // Following the model says nothing back to it: the popover and the
      // page it opened are all it said.
      expect(model.said()).toHaveLength(2);
    } finally {
      uninstall();
    }
  });

  it("opens what a link names, and slides what Back brings in from the leading edge", () => {
    lessMotion(false);
    wearMotion("--motion-slow");
    const model = mountWithModel();
    model.move({ kind: "task", id: taskId(2) }, "open", 2);
    const stage = document.querySelector(".orchestrator-stage");
    expect(stage).toHaveAttribute("data-nav", "push");
    expect(stage).not.toHaveAttribute("data-arrived");
    model.move({ kind: "task", id: taskId(1) }, "open", 3);
    expect(screen.getByRole("textbox", { name: "!1 への回答" })).toBeVisible();
    model.move({ kind: "task", id: taskId(2) }, "back", 2);
    expect(stage).toHaveAttribute("data-arrived", "back");
    model.move({ kind: "graph" }, "back", 1);
    expect(stage).toHaveAttribute("data-nav", "pop");
    expect(stage).not.toHaveAttribute("data-arrived");
    model.move({ kind: "task", id: taskId(2) }, "forward", 2);
    expect(stage).toHaveAttribute("data-nav", "push");
    expect(model.said()).toEqual([]);
  });

  it("writes an escalation that left the board over its entry, rather than adding one", () => {
    lessMotion();
    const dispatch = vi.fn().mockResolvedValue(undefined);
    const value = (board: OrchestratorBoardWire) => (
      <AgentsValueProvider
        value={agentsValue({ board, dispatch, reportFailure: vi.fn() })}
      >
        <OrchestratorBoard
          snapshot={
            {
              workspaces: [],
              orchestratorView: {
                view: { kind: "graph" },
                arrived: "open",
              },
              historyEntry: 1,
            } as unknown as AppSnapshotWire
          }
        />
      </AgentsValueProvider>
    );
    const { rerender } = render(value(BOARD));
    movedBy((id) => {
      rerender(
        <AgentsValueProvider
          value={agentsValue({
            board: BOARD,
            dispatch,
            reportFailure: vi.fn(),
          })}
        >
          <OrchestratorBoard
            snapshot={
              {
                workspaces: [],
                orchestratorView: {
                  view: { kind: "task", id },
                  arrived: "open",
                },
                historyEntry: 2,
              } as unknown as AppSnapshotWire
            }
          />
        </AgentsValueProvider>,
      );
    });
    openFull(screen.getByRole("button", { name: /本番マイグレーション/u }));
    dispatch.mockClear();
    rerender(value({ ...BOARD, tasks: regrouped(BOARD, { answer: [] }) }));
    expect(document.querySelector(".orchestrator-reading")).toBeNull();
    expect(dispatch).toHaveBeenCalledWith({
      type: "show_orchestrator_view",
      view: { kind: "graph" },
    });
  });

  it("puts the board's scroll back as each entry left it", () => {
    lessMotion();
    const model = mountWithModel();
    const lanes = document.querySelector<HTMLElement>(".orchestrator-graph")!;
    lanes.scrollTop = 120;
    fireEvent.scroll(lanes);
    model.move({ kind: "graph" }, "open", 2);
    lanes.scrollTop = 0;
    fireEvent.scroll(lanes);
    model.move({ kind: "graph" }, "back", 1);
    expect(lanes.scrollTop).toBe(120);
  });
});

function thread(): HTMLElement {
  return document.querySelector<HTMLElement>(".orchestrator-thread")!;
}

describe("leaving the Orchestrator screen and coming back", () => {
  // Back (prefix+h), a click on the Sidebar's Orchestrator row and
  // `devhub --tell focus orchestrator` all select the row, and the page
  // draws the pane again: each lands on what was left.
  it.each(["prefix+h", "a Sidebar click", "focus orchestrator"])(
    "via %s, is back on the open escalation, scrolled as it was, with the draft",
    (_path) => {
      lessMotion(false);
      wearMotion("--motion-slow");
      const screenNow = mountScreen();
      openFull(screen.getByRole("button", { name: /本番マイグレーション/u }));
      fireEvent.change(screen.getByRole("textbox", { name: "!1 への回答" }), {
        target: { value: "書きかけ" },
      });
      thread().scrollTop = 120;
      fireEvent.scroll(thread());
      screenNow.leave();
      expect(document.querySelector(".orchestrator-board")).toBeNull();
      screenNow.back();
      expect(document.querySelector(".orchestrator-reading")).not.toBeNull();
      // Shown where it was, not slid in again.
      const stage = document.querySelector(".orchestrator-stage");
      expect(stage).toHaveAttribute("data-nav", "push");
      expect(stage).toHaveAttribute("data-restored", "true");
      expect(screen.getByRole("textbox", { name: "!1 への回答" })).toHaveValue(
        "書きかけ",
      );
      expect(thread().scrollTop).toBe(120);
      // And Esc still goes back to the board, as from any reading.
      fireEvent.keyDown(thread(), { key: "Escape" });
      expect(stage).toHaveAttribute("data-nav", "pop");
    },
  );

  it("lands on the board when it was left there", () => {
    lessMotion();
    const screenNow = mountScreen();
    openFull(screen.getByRole("button", { name: /本番マイグレーション/u }));
    fireEvent.click(screen.getByRole("button", { name: "グラフ に戻る" }));
    screenNow.leave();
    screenNow.back();
    expect(document.querySelector(".orchestrator-reading")).toBeNull();
  });

  it("reads a question that came while it was away from the top", () => {
    lessMotion();
    const screenNow = mountScreen();
    toGraph();
    openFull(screen.getByRole("button", { name: /リトライ方針/u }));
    thread().scrollTop = 7;
    fireEvent.scroll(thread());
    screenNow.leave();
    const more: OrchestratorBoardWire = {
      ...BOARD,
      tasks: regrouped(BOARD, {
        moving: [],
        answer: [
          ...tasksIn(BOARD, "answer"),
          {
            ...tasksIn(BOARD, "moving")[0]!,
            state: { kind: "answer" },
            escalations: [
              ...tasksIn(BOARD, "moving")[0]!.escalations,
              questionWire({
                id: escalationId(9),
                taskId: taskId(2),
                question: { markdown: "B も試す?", at: NOW },
              }),
            ],
          },
        ],
      }),
    };
    screenNow.back(more);
    expect(within(thread()).getByText("B も試す?")).toBeInTheDocument();
    expect(thread().scrollTop).toBe(0);
  });

  it("falls back to the board when the task was done meanwhile", () => {
    lessMotion();
    const screenNow = mountScreen();
    openFull(screen.getByRole("button", { name: /本番マイグレーション/u }));
    screenNow.leave();
    const closed: OrchestratorBoardWire = {
      ...BOARD,
      tasks: regrouped(BOARD, { answer: [] }),
    };
    screenNow.back(closed);
    expect(document.querySelector(".orchestrator-reading")).toBeNull();
    expect(document.querySelector(".orchestrator-graph")).not.toBeNull();
  });

  it("falls back to the board when the task is gone", () => {
    lessMotion();
    const screenNow = mountScreen();
    toGraph();
    openFull(screen.getByRole("button", { name: /リトライ方針/u }));
    screenNow.leave();
    screenNow.back({ ...BOARD, tasks: regrouped(BOARD, { moving: [] }) });
    expect(document.querySelector(".orchestrator-reading")).toBeNull();
  });
});
