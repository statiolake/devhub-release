// @vitest-environment jsdom

/**
 * A request to the orchestrator: its composer (opened by the command, from
 * the keys or the palette; sent with ⌘Return, closed with Esc), and
 * the 待機 task it makes on the board.
 */

import { taskId, type TaskId } from "../../model/orchestrationIds";
import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppSnapshotWire } from "../../ipc/appShell";
import {
  EMPTY_BOARD,
  type OrchestratorBoardWire,
} from "../../ipc/orchestratorBoard";
import { AgentsValueProvider } from "./AgentsContext";
import { OrchestratorBoard } from "./OrchestratorScreen";
import { forgetOrchestratorMemory } from "./orchestratorMemory";
import { taskWire } from "./task.fixture";
import { agentsValue, mainHasSaid } from "./agents.fixture";
import { hostPlatform } from "../../model/keyNotation";
import { Refusal } from "../../model/refusal";

/** The platform's `field:submit` chord: Command on the Mac, Control off it. */
const SUBMIT = hostPlatform() === "mac" ? { metaKey: true } : { ctrlKey: true };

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
let openComposer: (() => void) | undefined;
let openMemory: (() => void) | undefined;
const saveOrchestratorMemory = vi.fn(() => Promise.resolve());
window.devhub = {
  // No projection comes: what reads it (a key's name) has none.
  onSnapshot: () => () => undefined,
  saveDraft: () => Promise.resolve(true),
  onDraftElsewhere: () => () => undefined,
  onDraftPictures: () => () => undefined,
  getDraftPictures: () => Promise.resolve([]),
  addDraftPicture: () => Promise.resolve(null),
  dropDraftPicture: () => Promise.resolve(),
  saveOrchestratorMemory,
  onOpenOrchestratorMemory: (listener: () => void) => {
    openMemory = listener;
    return () => {
      openMemory = undefined;
    };
  },
  openLink: vi.fn(() => Promise.resolve()),
  setOrchestratorMode,
  sendOrchestratorRequest,
  onOpenOrchestratorRequest: (listener: () => void) => {
    openComposer = listener;
    return () => {
      openComposer = undefined;
    };
  },
  conversation: { resolvePaths: () => Promise.resolve([]) },
} as unknown as typeof window.devhub;

forgetOrchestratorMemory();
afterEach(() => {
  cleanup();
  forgetOrchestratorMemory();
  vi.clearAllMocks();
  vi.useRealTimers();
});

function mount(board: Partial<OrchestratorBoardWire>, task?: TaskId) {
  mainHasSaid();
  render(
    <AgentsValueProvider
      value={agentsValue({
        board: { ...EMPTY_BOARD, orchestratorAgentId: "orch", ...board },
        dispatch: vi.fn().mockResolvedValue(undefined),
        reportFailure: vi.fn(),
      })}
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
            // A task's own view, as 開く leaves it.
            orchestratorView:
              task === undefined
                ? undefined
                : { view: { kind: "task", id: task }, arrived: "open" },
          } as unknown as AppSnapshotWire
        }
      />
    </AgentsValueProvider>,
  );
}

describe("the request composer", () => {
  it("opens from the command, sends with ⌘Return, and gives the keyboard back to the board on Esc", async () => {
    mount({});
    const board = screen.getByRole("region", { name: "Orchestrator のボード" });
    // The board draws no button for it: the command is the way in.
    expect(
      screen.queryByRole("button", {
        name: "Orchestrator への新しいリクエスト",
      }),
    ).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
    act(() => {
      openComposer?.();
    });
    const field = screen.getByRole("textbox", { name: "リクエスト" });
    expect(field).toHaveFocus();
    // A popup at its tier, over the Terminal tab's terminal region while it
    // is open (`stacking.test.ts`).
    expect(screen.getByRole("dialog")).toHaveClass(
      "orchestrator-request-composer",
    );
    fireEvent.change(field, { target: { value: "  CSV を直して  " } });
    await act(async () => {
      fireEvent.keyDown(field, { key: "Enter", ...SUBMIT });
      await Promise.resolve();
    });
    expect(sendOrchestratorRequest).toHaveBeenCalledWith("CSV を直して");
    expect(
      screen.queryByRole("dialog", { name: "新しいリクエスト" }),
    ).toBeNull();
    act(() => {
      openComposer?.();
    });
    fireEvent.keyDown(screen.getByRole("textbox", { name: "リクエスト" }), {
      key: "Escape",
    });
    expect(
      screen.queryByRole("dialog", { name: "新しいリクエスト" }),
    ).toBeNull();
    expect(board).toHaveFocus();
    expect(screen.queryByRole("dialog")).toBeNull();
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
    const board = {
      tasks: [
        taskWire({
          id: taskId(4),
          title: "ログを調べる",
          request: { text: "ログを調べる", at: Date.now() },
        }),
        taskWire({
          id: taskId(5),
          title: "CSV を直す",
          request: { text: "CSV を直す", at: Date.now(), sentAt: Date.now() },
        }),
      ],
    };
    mount(board);
    expect(screen.getByRole("button", { name: /ログを調べる/u })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: /ログを調べる/u }));
    // The popover names the task and keeps no row for the request: its
    // words, whose they are and whether they were sent are on the task's
    // own view.
    expect(screen.getByRole("dialog")).toHaveTextContent("ログを調べる");
    expect(screen.getByRole("dialog")).not.toHaveTextContent("リクエスト");
    // There is no lane of requests apart from the tasks.
    expect(screen.queryByRole("region", { name: "リクエスト" })).toBeNull();
    cleanup();
    mount(board, taskId(4));
    expect(document.querySelector(".orchestrator-reading")).toHaveTextContent(
      /あなた · リクエスト.*送信待ち/u,
    );
    cleanup();
    mount(board, taskId(5));
    expect(
      document.querySelector(".orchestrator-reading"),
    ).not.toHaveTextContent("送信待ち");
  });
});

describe("the leader's memory editor", () => {
  it("opens from the command with the list as text, saves with ⌘Return on the digest it opened on, and shows a refusal", async () => {
    mount({ memory: { text: "本番はマスターに聞く", digest: "d1" } });
    expect(screen.queryByRole("dialog")).toBeNull();
    act(() => {
      openMemory?.();
    });
    const field = screen.getByRole("textbox", { name: "リーダーの記憶" });
    expect(field).toHaveFocus();
    expect(field).toHaveValue("本番はマスターに聞く");
    fireEvent.change(field, { target: { value: "ログは 30 日残す" } });
    saveOrchestratorMemory.mockImplementationOnce(() =>
      Promise.reject(
        new Refusal("開いている間にリーダーの記憶が変わりました。"),
      ),
    );
    await act(async () => {
      fireEvent.keyDown(field, { key: "Enter", ...SUBMIT });
      await Promise.resolve();
    });
    expect(saveOrchestratorMemory).toHaveBeenCalledWith(
      "ログは 30 日残す",
      "d1",
    );
    expect(screen.getByRole("alert")).toHaveTextContent("記憶が変わりました");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "保存" }));
      await Promise.resolve();
    });
    expect(screen.queryByRole("dialog", { name: "リーダーの記憶" })).toBeNull();
  });
});
