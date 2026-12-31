// @vitest-environment jsdom

import { anEscalationId, aTaskId, aNode } from "../../model/ids.testKit";
import { COMMAND_HELD } from "../../model/keyPress.testKit";
import { lessMotion, wearMotion } from "../motion.testKit";
import {
  withQuestions,
  regrouped,
  tasksIn,
} from "../../ipc/orchestratorBoard.testKit";
import "@testing-library/jest-dom/vitest";
import { join } from "node:path";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { OrchestratorBoardWire } from "../../ipc/orchestratorBoard";
import { installHistoryButtons } from "../historyButtons";
import { AgentsValueProvider } from "./AgentsContext";
import { askingTask, questionWire, taskWire } from "./task.fixture";
import { OrchestratorBoard } from "./OrchestratorScreen";
import { motionMs } from "../motion";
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
} from "./orchestratorBoard.testKit";
import { readSheet, rulesOf } from "../../../test/sheet";
import { bareSnapshot } from "../snapshot.fixture";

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
    expect(answerEscalation).toHaveBeenCalledWith(
      anEscalationId(1),
      "保留",
      "保留",
      [],
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(document.querySelector(".orchestrator-reading")).toBeNull();
    openFull(screen.getByRole("button", { name: /リトライ方針/u }));
    expect(screen.queryByRole("textbox", { name: "!2 への回答" })).toBeNull();
  });

  it("shows only the open question: no past ones, no answers", () => {
    lessMotion();
    mount();
    openFull(screen.getByRole("button", { name: /リトライ方針/u }));
    const view = document.querySelector(".orchestrator-reading")!;
    expect(view).not.toHaveTextContent("A or B?");
    expect(view).not.toHaveTextContent("A で");
    expect(view.querySelector("details")).toBeNull();
    expect(view.querySelectorAll(".orchestrator-question")).toHaveLength(0);
    fireEvent.keyDown(view, { key: "Escape" });
    openFull(screen.getByRole("button", { name: /本番マイグレーション/u }));
    expect(
      document.querySelectorAll(".orchestrator-reading .orchestrator-question"),
    ).toHaveLength(1);
  });
});

describe("after an answer", () => {
  const TWO: OrchestratorBoardWire = withQuestions(BOARD, [
    ...tasksIn(BOARD, "answer"),
    askingTask(aTaskId(3), {
      title: "ステージングの再作成",
      escalations: [
        questionWire({
          id: anEscalationId(3),
          taskId: aTaskId(3),
          question: { markdown: "作り直してよい?", at: NOW },
        }),
      ],
    }),
  ]);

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
          taskWire({ id: aTaskId(3), title: "掃除", trustWait: "/w/alpha" }),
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
      id: anEscalationId(40),
      taskId: aTaskId(40),
      origin: "devhub",
      kind: "question",
      title: "タスクがリンクする 1 枚のカードを GitHub から読めていない",
      question: { markdown: "- 理由: 上限", at: NOW },
    });
    lessMotion(false);
    wearMotion("--motion-slow");
    mount(
      withQuestions(BOARD, [
        askingTask(aTaskId(40), {
          title:
            "タスクがリンクする 1 枚のカードを GitHub から読めていない を追跡",
          escalations: [alarm],
        }),
      ]),
    );
    openFull(screen.getByRole("button", { name: /を追跡/u }));
    const field = screen.getByRole("textbox", { name: "!40 への回答" });
    fireEvent.change(field, { target: { value: "あとで見る" } });
    fireEvent.keyDown(field, { key: "Enter", ...COMMAND_HELD });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(answerEscalation).toHaveBeenCalledWith(
      anEscalationId(40),
      "あとで見る",
      undefined,
      [],
    );
    expect(reportFailure).not.toHaveBeenCalled();
    expect(screen.queryByRole("alert")).toBeNull();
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
    const sizing = rulesOf(readSheet("src/shell/agents/orchestrator.css"))
      .filter(({ selector }) => /orchestrator-board(?![\w-])/u.test(selector))
      .filter(({ body }) => /(?:^|[;\s])(?:min-|max-)?width\s*:/u.test(body))
      .map(({ selector }) => selector);
    // The second is beside the Start screen, where the Workspace is not there
    // yet.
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
    fireEvent.keyDown(field, { key: "Escape" });
    act(() => {
      vi.advanceTimersByTime(motionMs("--motion-slow"));
    });
    expect(document.querySelector(".orchestrator-reading")).toBeNull();
    const at = document.activeElement;
    expect(
      at === node || (screen.queryByRole("dialog")?.contains(at) ?? false),
    ).toBe(true);
  });

  it("focuses the view when nothing is asked, and keeps a draft on Esc", () => {
    lessMotion();
    mount();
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
    model.move({ kind: "task", id: aTaskId(1) }, "open", 2);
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
    // The popover is no place of its own, and the page is moved to by the
    // model, not by the pane's word.
    expect(model.said()).toEqual([
      {
        kind: "show_orchestrator_view",
        view: { kind: "graph", popover: aNode("t1") },
        reason: "explicit",
      },
      { kind: "leave_orchestrator_view" },
    ]);
  });

  it('closes with its own ‹ as "up to the board", which the model decides', () => {
    lessMotion();
    const model = mountWithModel();
    openFull(screen.getByRole("button", { name: /本番マイグレーション/u }));
    expect(
      screen.getByRole("button", { name: "グラフ に戻る" }),
    ).toHaveTextContent(/^グラフ$/u);
    fireEvent.click(screen.getByRole("button", { name: "グラフ に戻る" }));
    expect(document.querySelector(".orchestrator-reading")).toBeNull();
    expect(model.said().at(-1)).toEqual({
      kind: "leave_orchestrator_view",
    });
  });

  it("leaves the side buttons to the window's history, and follows it", () => {
    lessMotion();
    const app = vi.fn();
    const uninstall = installHistoryButtons(document, app);
    try {
      const model = mountWithModel();
      openFull(screen.getByRole("button", { name: /本番マイグレーション/u }));
      model.settle({ kind: "task", id: aTaskId(1) }, 2);
      const back = press(thread(), 3);
      expect(back.defaultPrevented).toBe(true);
      expect(app).toHaveBeenCalledWith("back", expect.any(Element));
      expect(
        screen.getByRole("textbox", { name: "!1 への回答" }),
      ).toBeVisible();
      model.move({ kind: "graph" }, "back", 1);
      expect(document.querySelector(".orchestrator-reading")).toBeNull();
      model.move({ kind: "task", id: aTaskId(1) }, "forward", 2);
      expect(
        screen.getByRole("textbox", { name: "!1 への回答" }),
      ).toBeVisible();
      // The popover and the page it opened are all it said: nothing for
      // following the model.
      expect(model.said()).toHaveLength(2);
    } finally {
      uninstall();
    }
  });

  it("opens what a link names, and slides what Back brings in from the leading edge", () => {
    lessMotion(false);
    wearMotion("--motion-slow");
    const model = mountWithModel();
    model.move({ kind: "task", id: aTaskId(2) }, "open", 2);
    const stage = document.querySelector(".orchestrator-stage");
    expect(stage).toHaveAttribute("data-nav", "push");
    expect(stage).not.toHaveAttribute("data-arrived");
    model.move({ kind: "task", id: aTaskId(1) }, "open", 3);
    expect(screen.getByRole("textbox", { name: "!1 への回答" })).toBeVisible();
    model.move({ kind: "task", id: aTaskId(2) }, "back", 2);
    expect(stage).toHaveAttribute("data-arrived", "back");
    model.move({ kind: "graph" }, "back", 1);
    expect(stage).toHaveAttribute("data-nav", "pop");
    expect(stage).not.toHaveAttribute("data-arrived");
    model.move({ kind: "task", id: aTaskId(2) }, "forward", 2);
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
          snapshot={bareSnapshot({
            workspaces: [],
            orchestratorView: {
              view: { kind: "graph" },
              arrived: "open",
            },
            historyEntry: 1,
          })}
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
            snapshot={bareSnapshot({
              workspaces: [],
              orchestratorView: {
                view: { kind: "task", id },
                arrived: "open",
              },
              historyEntry: 2,
            })}
          />
        </AgentsValueProvider>,
      );
    });
    openFull(screen.getByRole("button", { name: /本番マイグレーション/u }));
    dispatch.mockClear();
    rerender(value(withQuestions(BOARD, [])));
    expect(document.querySelector(".orchestrator-reading")).toBeNull();
    expect(dispatch).toHaveBeenCalledWith({
      kind: "show_orchestrator_view",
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
  // Each selects the row, and the page draws the pane again.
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
      const stage = document.querySelector(".orchestrator-stage");
      expect(stage).toHaveAttribute("data-nav", "push");
      expect(stage).toHaveAttribute("data-restored", "true");
      expect(screen.getByRole("textbox", { name: "!1 への回答" })).toHaveValue(
        "書きかけ",
      );
      expect(thread().scrollTop).toBe(120);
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
                id: anEscalationId(9),
                taskId: aTaskId(2),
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
    const closed: OrchestratorBoardWire = withQuestions(BOARD, []);
    screenNow.back(closed);
    expect(document.querySelector(".orchestrator-reading")).toBeNull();
    expect(document.querySelector(".orchestrator-graph")).not.toBeNull();
  });

  it("falls back to the board when the task is gone", () => {
    lessMotion();
    const screenNow = mountScreen();
    openFull(screen.getByRole("button", { name: /リトライ方針/u }));
    screenNow.leave();
    screenNow.back({ ...BOARD, tasks: regrouped(BOARD, { moving: [] }) });
    expect(document.querySelector(".orchestrator-reading")).toBeNull();
  });
});
