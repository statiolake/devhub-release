// @vitest-environment jsdom

/**
 * An answer being written to an escalation survives every update of the
 * board (statiolake/project-items#110): its question held behind something
 * stronger, withdrawn, answered elsewhere, a trouble arriving — the same
 * field stays, with its words and the keys, and says what became of the
 * question. Only the person moves the composer off it. A task that ends
 * with an answer unsent says so, its words with it.
 */

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppSnapshot } from "../../ipc/appShell";
import {
  EMPTY_BOARD,
  type OrchestratorBoardWire,
  type TaskWire,
} from "../../ipc/contract";
import { AgentsValueProvider } from "./AgentsContext";
import { forgetOrchestratorMemory, memory } from "./orchestratorMemory";
import { askingTask, questionWire, taskWire } from "./taskFixture";
import { OrchestratorBoard } from "./OrchestratorScreen";
import { agentsValue } from "./agentsFixture";

vi.stubGlobal(
  "ResizeObserver",
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
);
const answerEscalation = vi.fn(() => Promise.resolve());
window.devhub = {
  answerEscalation,
  setEscalationDrafts: vi.fn(() => Promise.resolve()),
  previewLayout: vi.fn(() => Promise.resolve()),
  conversation: { resolvePaths: () => Promise.resolve([]) },
  resolveEscalationPaths: () => Promise.resolve([]),
  readEscalationEmbed: () => Promise.resolve(null),
  escalationEmbedSignature: () => Promise.resolve(null),
} as unknown as typeof window.devhub;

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
  orchestratorAgentId: "orch",
  answer: tasks,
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
        snapshot={
          {
            workspaces: [],
            ...(page
              ? {
                  orchestratorView: {
                    view: { kind: "task", id: 9 },
                    seq: 1,
                    arrived: "open",
                  },
                }
              : {}),
          } as unknown as AppSnapshot
        }
      />
    </AgentsValueProvider>
  );
}

/** Task 9's popover opened and half an answer typed in it. */
function typing(first: OrchestratorBoardWire = board(1, [askingTask(9)])) {
  const { rerender } = render(view(first));
  fireEvent.click(document.querySelector<HTMLElement>('[data-task-id="9"]')!);
  const field = document.querySelector<HTMLTextAreaElement>(
    ".orchestrator-graph-popover textarea",
  )!;
  field.focus();
  fireEvent.change(field, { target: { value: "書きかけの答え" } });
  return { rerender, field };
}

/** The field still the one typed in, its words and the keys on it. */
function untouched(field: HTMLTextAreaElement): void {
  expect(document.querySelector(".orchestrator-graph-popover textarea")).toBe(
    field,
  );
  expect(field.value).toBe("書きかけの答え");
  expect(document.activeElement).toBe(field);
  expect(field).toHaveAccessibleName("!9 への回答");
}

const liveRequest = questionWire({
  id: 12,
  taskId: 9,
  title: "権限の確認",
});

describe("an answer being written while the board updates", () => {
  it("stays when its question is held behind a stronger one, and says so; put aside, it waits for the question's return", () => {
    const { rerender, field } = typing();
    // A member's live request outranks it: the board shows !12, and !9 is
    // held (not on the board at all).
    rerender(view(board(2, [askingTask(9, { escalations: [liveRequest] })])));
    untouched(field);
    expect(screen.getByRole("status")).toHaveTextContent("!9 はいま保留中です");
    expect(
      screen.getByRole("button", { name: "!9 に回答を送信" }),
    ).toBeDisabled();
    // Put aside: the popover answers what stands now; the words are kept.
    fireEvent.click(screen.getByRole("button", { name: "あとで続ける" }));
    expect(screen.getByRole("textbox", { name: "!12 への回答" })).toHaveValue(
      "",
    );
    expect(memory.drafts.get(9)?.text).toBe("書きかけの答え");
    // !12 answered; !9 stands again, with the words written to it.
    rerender(view(board(3, [askingTask(9)])));
    expect(screen.getByRole("textbox", { name: "!9 への回答" })).toHaveValue(
      "書きかけの答え",
    );
  });

  it("stays when a trouble arrives on its task", () => {
    const { rerender, field } = typing();
    rerender(
      view(
        board(2, [
          askingTask(9, {
            escalations: [],
            troubles: [
              {
                id: 3,
                blocking: true,
                origin: "agent",
                title: "不具合",
                markdown: "本文",
                at: 0,
              },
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
            id: 9,
            state: "processing",
            escalations: [
              questionWire({ id: 9, taskId: 9, state: "withdrawn" }),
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
    expect(memory.drafts.has(9)).toBe(false);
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
            id: 9,
            escalations: [
              questionWire({ id: 9, taskId: 9, state: "answered" }),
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
    expect(memory.drafts.has(9)).toBe(false);
    expect(field.isConnected).toBe(false);
    await Promise.resolve();
  });

  it("is said, its words with it, when its task ends", () => {
    const { rerender } = typing(board(1, [askingTask(9), askingTask(3)]));
    rerender(view(board(2, [askingTask(3)])));
    expect(reportFailure).toHaveBeenCalledOnce();
    expect(String(reportFailure.mock.calls[0]![0])).toContain(
      "%9 が終わったため、!9 への書きかけの回答は送られていません: 書きかけの答え",
    );
    expect(memory.drafts.size).toBe(0);
  });

  it("stays on the task's page too", () => {
    const { rerender } = render(view(board(1, [askingTask(9)]), true));
    const field = screen.getByRole<HTMLTextAreaElement>("textbox", {
      name: "!9 への回答",
    });
    field.focus();
    fireEvent.change(field, { target: { value: "書きかけの答え" } });
    rerender(
      view(board(2, [askingTask(9, { escalations: [liveRequest] })]), true),
    );
    expect(screen.getByRole("textbox", { name: "!9 への回答" })).toBe(field);
    expect(field.value).toBe("書きかけの答え");
    expect(document.activeElement).toBe(field);
    expect(screen.getByRole("status")).toHaveTextContent("!9 はいま保留中です");
  });
});
