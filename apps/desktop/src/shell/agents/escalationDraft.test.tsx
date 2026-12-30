// @vitest-environment jsdom

import { anAgentId } from "../../model/ids.testKit";
import { aTroubleWire } from "../../ipc/orchestratorBoard.testKit";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  EMPTY_BOARD,
  type OrchestratorBoardWire,
  type TaskWire,
} from "../../ipc/orchestratorBoard";
import { AgentsValueProvider } from "./AgentsContext";
import { draftHere, draftsHere, wordsWritten } from "../draftBook";
import { forgetOrchestratorMemory } from "./orchestratorMemory";
import { askingTask, questionWire, taskWire } from "./task.fixture";
import { OrchestratorBoard } from "./OrchestratorScreen";
import { agentsValue } from "./agents.fixture";
import { seedModel } from "../model/model.fixture";
import { boardBridge } from "./quietBridge.testKit.js";
import { openPopover } from "./orchestratorBoard.testKit";
import { bareSnapshot } from "../snapshot.fixture.js";
import {
  anEscalationId,
  aTaskId,
  aTroubleId,
  aWorkspaceId,
} from "../../model/ids.testKit.js";
import { workspaceRow, agentRow } from "../../ipc/appShell.testKit.js";

const answerEscalation = vi.fn(() => Promise.resolve());
window.devhub = boardBridge({ answerEscalation });

forgetOrchestratorMemory();
afterEach(() => {
  cleanup();
  forgetOrchestratorMemory();
  vi.clearAllMocks();
});

const reportFailure = vi.fn();

const board = (
  revision: number,
  tasks: readonly TaskWire[],
): OrchestratorBoardWire => ({
  ...EMPTY_BOARD,
  revision,
  orchestratorAgentId: anAgentId("orch"),
  tasks: [...tasks],
});

function view(next: OrchestratorBoardWire, page = false): ReactElement {
  return (
    <AgentsValueProvider
      value={agentsValue({
        board: next,
        dispatch: vi.fn().mockResolvedValue(undefined),
        reportFailure,
      })}
    >
      <OrchestratorBoard
        snapshot={bareSnapshot({
          workspaces: [],
          ...(page
            ? {
                orchestratorView: {
                  view: { kind: "task", id: aTaskId(9) },
                  arrived: "open" as const,
                },
              }
            : {}),
        })}
      />
    </AgentsValueProvider>
  );
}

function typing(
  first: OrchestratorBoardWire = board(1, [askingTask(aTaskId(9))]),
) {
  const { rerender } = render(view(first));
  fireEvent.click(
    document.querySelector<HTMLElement>(`[data-task-id="${aTaskId(9)}"]`)!,
  );
  const field = document.querySelector<HTMLTextAreaElement>(
    ".orchestrator-graph-popover textarea",
  )!;
  field.focus();
  fireEvent.change(field, { target: { value: "書きかけの答え" } });
  return { rerender, field };
}

function untouched(field: HTMLTextAreaElement): void {
  expect(document.querySelector(".orchestrator-graph-popover textarea")).toBe(
    field,
  );
  expect(field.value).toBe("書きかけの答え");
  expect(document.activeElement).toBe(field);
  expect(field).toHaveAccessibleName("!9 への回答");
}

const liveRequest = questionWire({
  id: anEscalationId(12),
  taskId: aTaskId(9),
  title: "権限の確認",
});

describe("a question about a secret", () => {
  it("is answered by its button alone: no field to write a value in, and why", () => {
    render(
      view(
        board(1, [
          askingTask(aTaskId(9), {
            escalations: [
              questionWire({
                id: anEscalationId(12),
                taskId: aTaskId(9),
                kind: "credential_question",
                question: {
                  markdown: "シークレットの確認",
                  options: ["断る"],
                  at: 0,
                },
              }),
            ],
          }),
        ]),
      ),
    );
    fireEvent.click(
      document.querySelector<HTMLElement>(`[data-task-id="${aTaskId(9)}"]`)!,
    );
    const popover = openPopover()!;
    expect(popover.querySelector("textarea")).toBeNull();
    expect(popover).toHaveTextContent("ここには文章を書けません");
    fireEvent.click(screen.getByRole("button", { name: "断る" }));
    expect(answerEscalation).toHaveBeenCalledWith(
      anEscalationId(12),
      "断る",
      "断る",
      [],
    );
  });
});

describe("a question about a secret that stands", () => {
  it("is answered on its task by the card's call, what is typed never in the escalation's answer", () => {
    const answerCredentialQuestion = vi.fn(() => Promise.resolve());
    Object.assign(window.devhub!, { answerCredentialQuestion });
    seedModel({
      snapshot: bareSnapshot({
        workspaces: [
          workspaceRow("w", "app", {
            agents: [
              agentRow("worker", aWorkspaceId("w"), {
                credentialQuestions: [
                  {
                    id: "q7",
                    title: "SSH のパスワード",
                    question: "alice@example.com のパスワード",
                    rows: [
                      { word: "send", label: "渡す" },
                      { word: "no", label: "渡さない", refuses: true },
                    ],
                    input: { row: "send", label: "パスワード" },
                  },
                ],
              }),
            ],
          }),
        ],
      }),
    });
    answerEscalation.mockClear();
    render(
      view(
        board(1, [
          askingTask(aTaskId(9), {
            escalations: [
              questionWire({
                id: anEscalationId(12),
                taskId: aTaskId(9),
                kind: "credential_question",
                agentId: anAgentId("worker"),
                credentialQuestion: "q7",
              }),
            ],
          }),
        ]),
      ),
    );
    fireEvent.click(
      document.querySelector<HTMLElement>(`[data-task-id="${aTaskId(9)}"]`)!,
    );
    fireEvent.change(screen.getByLabelText("パスワード"), {
      target: { value: "typed-for-tests-only" },
    });
    // What is typed is not taken away by Escape.
    fireEvent.keyDown(screen.getByLabelText("パスワード"), { key: "Escape" });
    fireEvent.click(screen.getByRole("button", { name: "渡す" }));
    expect(answerCredentialQuestion).toHaveBeenCalledWith("q7", {
      word: "send",
      text: "typed-for-tests-only",
      remember: false,
    });
    expect(answerEscalation).not.toHaveBeenCalled();
  });
});

describe("an answer being written while the board updates", () => {
  it("stays when its question is held behind a stronger one, and says so; put aside, it waits for the question's return", () => {
    const { rerender, field } = typing();
    // A member's live request outranks it: !9 is held, not on the board at all.
    rerender(
      view(board(2, [askingTask(aTaskId(9), { escalations: [liveRequest] })])),
    );
    untouched(field);
    expect(screen.getByRole("status")).toHaveTextContent("!9 はいま保留中です");
    expect(
      screen.getByRole("button", { name: "!9 に回答を送信" }),
    ).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "あとで続ける" }));
    expect(screen.getByRole("textbox", { name: "!12 への回答" })).toHaveValue(
      "",
    );
    expect(
      draftHere({
        kind: "escalation",
        escalationId: anEscalationId(9),
        taskId: aTaskId(9),
      }).words,
    ).toBe("書きかけの答え");
    // !12 answered, !9 stands again.
    rerender(view(board(3, [askingTask(aTaskId(9))])));
    expect(screen.getByRole("textbox", { name: "!9 への回答" })).toHaveValue(
      "書きかけの答え",
    );
  });

  it("stays when a trouble arrives on its task", () => {
    const { rerender, field } = typing();
    rerender(
      view(
        board(2, [
          askingTask(aTaskId(9), {
            escalations: [],
            troubles: [
              aTroubleWire({
                id: aTroubleId(3),
                blocking: true,
                origin: "member",
                markdown: "本文",
              }),
            ],
          }),
        ]),
      ),
    );
    untouched(field);
    expect(screen.getByRole("status")).toHaveTextContent("!9 はいま保留中です");
  });

  it("stays when its question is withdrawn, says so, and goes only when discarded", () => {
    const { rerender, field } = typing();
    rerender(
      view(
        board(2, [
          taskWire({
            id: aTaskId(9),
            state: "processing",
            escalations: [
              questionWire({
                id: anEscalationId(9),
                taskId: aTaskId(9),
                state: "withdrawn",
              }),
            ],
          }),
        ]),
      ),
    );
    untouched(field);
    expect(screen.getByRole("status")).toHaveTextContent(
      "!9 は取り下げられました。この回答は送られていません。",
    );
    fireEvent.click(
      screen.getByRole("button", { name: "書きかけの回答を破棄" }),
    );
    expect(
      draftHere({
        kind: "escalation",
        escalationId: anEscalationId(9),
        taskId: aTaskId(9),
      }).words,
    ).toBe("");
    expect(
      screen.getByRole("textbox", { name: "%9 についての指示" }),
    ).toHaveValue("");
  });

  it("stays when its question was answered elsewhere, and says so", () => {
    const { rerender, field } = typing();
    rerender(
      view(
        board(2, [
          taskWire({
            id: aTaskId(9),
            escalations: [
              questionWire({
                id: anEscalationId(9),
                taskId: aTaskId(9),
                state: "answered",
              }),
            ],
          }),
        ]),
      ),
    );
    untouched(field);
    expect(screen.getByRole("status")).toHaveTextContent(
      "!9 はほかで回答されました",
    );
  });

  it("says nothing of its own send: the popover closes, and the answer is no draft", async () => {
    const { field } = typing();
    fireEvent.click(screen.getByRole("button", { name: "!9 に回答を送信" }));
    expect(answerEscalation).toHaveBeenCalledOnce();
    expect(
      draftHere({
        kind: "escalation",
        escalationId: anEscalationId(9),
        taskId: aTaskId(9),
      }).words,
    ).toBe("");
    expect(field.isConnected).toBe(false);
    await Promise.resolve();
  });

  it("goes from the page with its task, which main tells the person of", () => {
    const { rerender } = typing(
      board(1, [askingTask(aTaskId(9)), askingTask(aTaskId(3))]),
    );
    wordsWritten({ kind: "instruction", taskId: aTaskId(9) }, "先にこれ");
    rerender(view(board(2, [askingTask(aTaskId(3))])));
    expect(draftsHere()).toEqual([]);
    expect(reportFailure).not.toHaveBeenCalled();
  });

  it("stays on the task's page too", () => {
    const { rerender } = render(view(board(1, [askingTask(aTaskId(9))]), true));
    const field = screen.getByRole<HTMLTextAreaElement>("textbox", {
      name: "!9 への回答",
    });
    field.focus();
    fireEvent.change(field, { target: { value: "書きかけの答え" } });
    rerender(
      view(
        board(2, [askingTask(aTaskId(9), { escalations: [liveRequest] })]),
        true,
      ),
    );
    expect(screen.getByRole("textbox", { name: "!9 への回答" })).toBe(field);
    expect(field.value).toBe("書きかけの答え");
    expect(document.activeElement).toBe(field);
    expect(screen.getByRole("status")).toHaveTextContent("!9 はいま保留中です");
  });
});
