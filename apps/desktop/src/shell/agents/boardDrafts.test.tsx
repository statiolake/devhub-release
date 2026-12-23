// @vitest-environment jsdom
/** The board's unsent words over a restart (`boardDrafts.ts`, `docs/drafts.md`). */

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
import type { BoardDraft, BoardDraftFor } from "../../model/draft";
import { AgentsValueProvider } from "./AgentsContext";
import { agentsValue } from "./agents.fixture";
import { OrchestratorBoard } from "./OrchestratorScreen";
import { forgetOrchestratorMemory } from "./orchestratorMemory";

vi.stubGlobal(
  "ResizeObserver",
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
);

const saveDraft = vi.fn(() => Promise.resolve(true));
const saveOrchestratorMemory = vi.fn(() => Promise.resolve());
const sendOrchestratorRequest = vi.fn(() => Promise.resolve());
const dropDraftPicture = vi.fn(() => Promise.resolve());
const elsewhere = new Set<
  (went: { of: BoardDraftFor; words: string }) => void
>();
let openRequest: (() => void) | undefined;
let openMemory: (() => void) | undefined;
window.devhub = {
  // No projection comes: what reads it (a key's name) has none.
  onSnapshot: () => () => undefined,
  saveDraft,
  getBoardDrafts: () => Promise.resolve([]),
  onDraftElsewhere: (
    listener: (went: { of: BoardDraftFor; words: string }) => void,
  ) => {
    elsewhere.add(listener);
    return () => elsewhere.delete(listener);
  },
  onDraftPictures: () => () => undefined,
  dropDraftPicture,
  saveOrchestratorMemory,
  sendOrchestratorRequest,
  onOpenOrchestratorRequest: (listener: () => void) => {
    openRequest = listener;
    return () => undefined;
  },
  onOpenOrchestratorMemory: (listener: () => void) => {
    openMemory = listener;
    return () => undefined;
  },
  conversation: { resolvePaths: () => Promise.resolve([]) },
} as unknown as typeof window.devhub;

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const reportFailure = vi.fn();

/** The board of a page started where main had kept `kept`. */
function started(
  kept: readonly BoardDraft[],
  board: Partial<OrchestratorBoardWire> = {},
) {
  forgetOrchestratorMemory(kept);
  return render(
    <AgentsValueProvider
      value={agentsValue({
        board: { ...EMPTY_BOARD, orchestratorAgentId: "orch", ...board },
        dispatch: vi.fn().mockResolvedValue(undefined),
        reportFailure,
      })}
    >
      <OrchestratorBoard
        snapshot={{ workspaces: [] } as unknown as AppSnapshotWire}
      />
    </AgentsValueProvider>,
  );
}

describe("a new request", () => {
  const of = { kind: "newRequest" } as const;

  it("is in the field as it was left, by a restart or by Esc, and told to main", () => {
    started([{ of, words: "CSV を", pictures: [] }]);
    act(() => openRequest?.());
    const field = screen.getByRole("textbox", { name: "リクエスト" });
    expect(field).toHaveValue("CSV を");
    fireEvent.change(field, { target: { value: "CSV を直して" } });
    fireEvent.keyDown(field, { key: "Escape" });
    expect(saveDraft).toHaveBeenLastCalledWith(of, "CSV を直して");
    act(() => openRequest?.());
    expect(screen.getByRole("textbox", { name: "リクエスト" })).toHaveValue(
      "CSV を直して",
    );
  });

  it("gone on with on a phone is in the field", () => {
    started([{ of, words: "CSV を", pictures: [] }]);
    act(() => openRequest?.());
    act(() => {
      for (const listener of elsewhere) listener({ of, words: "CSV を直して" });
    });
    expect(screen.getByRole("textbox", { name: "リクエスト" })).toHaveValue(
      "CSV を直して",
    );
  });

  it("is over once it is sent, even one sent before main was told of it", async () => {
    started([]);
    act(() => openRequest?.());
    fireEvent.change(screen.getByRole("textbox", { name: "リクエスト" }), {
      target: { value: "CSV を直して" },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "送信" }));
      await Promise.resolve();
    });
    expect(sendOrchestratorRequest).toHaveBeenCalledWith("CSV を直して");
    expect(saveDraft).toHaveBeenLastCalledWith(of, "");
  });
});

describe("the leader's memory being changed", () => {
  it("comes back on the memory it was made on, and says when that is another by now", () => {
    started(
      [
        {
          of: { kind: "leaderMemory", digest: "old" },
          words: "一行目",
          pictures: [],
        },
      ],
      { memory: { text: "今の記憶", digest: "new" } },
    );
    act(() => openMemory?.());
    expect(screen.getByRole("textbox", { name: "リーダーの記憶" })).toHaveValue(
      "一行目",
    );
    expect(screen.getByRole("button", { name: "保存" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "今の記憶に戻す" }));
    expect(screen.getByRole("textbox", { name: "リーダーの記憶" })).toHaveValue(
      "今の記憶",
    );
    expect(screen.getByRole("button", { name: "保存" })).toBeEnabled();
    expect(saveDraft).toHaveBeenLastCalledWith(
      { kind: "leaderMemory", digest: "old" },
      "",
    );
  });
});
