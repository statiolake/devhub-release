// @vitest-environment jsdom

/**
 * The header's +: a request to the orchestrator, its composer (opened by a
 * click or the keyboard command, sent with ⌘Return, closed with Esc), and
 * the 待機 task it makes on the board.
 */

import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppSnapshot } from "../../ipc/appShell";
import { EMPTY_BOARD, type OrchestratorBoardWire } from "../../ipc/contract";
import { AgentsValueProvider, type AgentsValue } from "./AgentsContext";
import { OrchestratorBoard } from "./OrchestratorScreen";
import { InstructionButton } from "./OrchestratorRequest";
import { forgetOrchestratorMemory } from "./orchestratorMemory";
import { taskWire } from "./taskFixture";
import { popupOpen } from "../popups";

// jsdom lays nothing out, so there is nothing for a node's popover to watch
// its pane's size by.
vi.stubGlobal(
  "ResizeObserver",
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
);

const setOrchestratorMode = vi.fn(() => Promise.resolve());
const sendOrchestratorRequest = vi.fn(() => Promise.resolve());
const sendOrchestratorInstruction = vi.fn(() => Promise.resolve());
let openComposer: (() => void) | undefined;
window.devhub = {
  openLink: vi.fn(() => Promise.resolve()),
  setOrchestratorMode,
  sendOrchestratorRequest,
  sendOrchestratorInstruction,
  onOpenOrchestratorRequest: (listener: () => void) => {
    openComposer = listener;
    return () => {
      openComposer = undefined;
    };
  },
  conversation: { resolvePaths: () => Promise.resolve([]) },
} as unknown as typeof window.devhub;

afterEach(() => {
  cleanup();
  forgetOrchestratorMemory();
  vi.clearAllMocks();
  vi.useRealTimers();
});

function mount(board: Partial<OrchestratorBoardWire>) {
  render(
    <AgentsValueProvider
      value={
        {
          board: { ...EMPTY_BOARD, orchestratorAgentId: "orch", ...board },
          dispatch: vi.fn().mockResolvedValue(undefined),
          reportFailure: vi.fn(),
        } as unknown as AgentsValue
      }
    >
      <OrchestratorBoard
        snapshot={
          {
            workspaces: [
              {
                id: "o",
                label: "orchestrator",
                root: "/o",
                location: { kind: "local" },
                agents: [{ id: "orch" }],
              },
            ],
          } as unknown as AppSnapshot
        }
      />
    </AgentsValueProvider>,
  );
}

describe("the header's +", () => {
  it("opens a composer that sends with ⌘Return, and gives the keyboard back to + on Esc", async () => {
    mount({});
    const plus = screen.getByRole("button", {
      name: "New request to the orchestrator",
    });
    expect(popupOpen()).toBe(false);
    fireEvent.click(plus);
    const field = screen.getByRole("textbox", { name: "Request" });
    expect(field).toHaveFocus();
    // A popup over the board's body: the board's view goes over the
    // Terminal tab's terminal while it is open (`popups.ts`).
    expect(popupOpen()).toBe(true);
    fireEvent.change(field, { target: { value: "  CSV を直して  " } });
    await act(async () => {
      fireEvent.keyDown(field, { key: "Enter", metaKey: true });
      await Promise.resolve();
    });
    expect(sendOrchestratorRequest).toHaveBeenCalledWith("CSV を直して");
    expect(screen.queryByRole("dialog", { name: "New request" })).toBeNull();
    fireEvent.click(plus);
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Request" }), {
      key: "Escape",
    });
    expect(screen.queryByRole("dialog", { name: "New request" })).toBeNull();
    expect(plus).toHaveFocus();
    expect(popupOpen()).toBe(false);
  });

  it("opens from the keyboard command too, and sends nothing empty", () => {
    mount({});
    act(() => {
      openComposer?.();
    });
    const send = screen.getByRole("button", { name: "送信" });
    expect(send).toBeDisabled();
    fireEvent.click(send);
    expect(sendOrchestratorRequest).not.toHaveBeenCalled();
  });
});

describe("a request on the board", () => {
  it("is a task in the plan carrying the person's words: waiting to send until it is delivered", () => {
    mount({
      inProgress: [
        taskWire({
          id: 4,
          title: "ログを調べる",
          request: { text: "ログを調べる", at: Date.now() },
        }),
        taskWire({
          id: 5,
          title: "CSV を直す",
          request: { text: "CSV を直す", at: Date.now(), sentAt: Date.now() },
        }),
      ],
    });
    fireEvent.click(screen.getByRole("tab", { name: "Graph" }));
    expect(screen.getByRole("button", { name: /ログを調べる/u })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: /ログを調べる/u }));
    fireEvent.click(screen.getByRole("button", { name: /^Open/u }));
    expect(document.querySelector(".orchestrator-reading")).toHaveTextContent(
      "waiting to send",
    );
    // There is no lane of requests apart from the tasks.
    expect(screen.queryByRole("region", { name: "Requests" })).toBeNull();
  });
});

describe("an instruction about a task, from its popover", () => {
  it("opens in place, sends with ⌘Return, and closes with Esc alone, the keyboard back on its button", async () => {
    const outer = vi.fn();
    render(
      <div onKeyDown={outer}>
        <InstructionButton taskId={7} />
      </div>,
    );
    const button = screen.getByRole("button", { name: "Instruct…" });
    fireEvent.click(button);
    const field = screen.getByRole("textbox", { name: "Instruction about %7" });
    expect(field).toHaveFocus();
    // Esc closes the composer, not the popover around it.
    fireEvent.keyDown(field, { key: "Escape" });
    expect(outer).not.toHaveBeenCalled();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(button).toHaveFocus();
    fireEvent.keyDown(button, { key: "Enter" });
    fireEvent.click(button);
    const again = screen.getByRole("textbox", { name: "Instruction about %7" });
    fireEvent.change(again, {
      target: { value: "  このタスクはもう要らない " },
    });
    await act(async () => {
      fireEvent.keyDown(again, { key: "Enter", metaKey: true });
      await Promise.resolve();
    });
    expect(sendOrchestratorInstruction).toHaveBeenCalledWith(
      7,
      "このタスクはもう要らない",
    );
    expect(screen.getByRole("status")).toHaveTextContent("Sent to the leader");
    expect(button).toHaveFocus();
  });
});
