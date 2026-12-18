// @vitest-environment jsdom

/**
 * The board header, calmer: the mode control says Full · Saving · Off, and
 * GitHub polling is a `GitHub` pill with a dot, whose card (on hover or
 * focus) holds the boards, the state and why, the polls and the rate limit.
 */

import "@testing-library/jest-dom/vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppSnapshot } from "../../ipc/appShell";
import { EMPTY_BOARD, type OrchestratorBoardWire } from "../../ipc/contract";
import { AgentsValueProvider } from "./AgentsContext";
import { clockTime } from "./OrchestratorGitHub";
import { StatusBar } from "../statusBar/StatusBar";
import { resetStatus, StatusPage } from "../statusBar/registry";
import { OrchestratorBoard } from "./OrchestratorScreen";
import { forgetOrchestratorMemory } from "./orchestratorMemory";
import { agentsValue } from "./agentsFixture";

const openLink = vi.fn(() => Promise.resolve());
window.devhub = {
  openLink,
  setOrchestratorMode: vi.fn(() => Promise.resolve()),
  conversation: { resolvePaths: () => Promise.resolve([]) },
} as unknown as typeof window.devhub;

// jsdom lays nothing out, so there is nothing for the board to watch its
// controls' width by.
vi.stubGlobal(
  "ResizeObserver",
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
);
// The status bar's card is drawn in the float layer over the bar
// (`window/floats.ts`), placed only where its bar is seen.
Element.prototype.checkVisibility = () => true;

afterEach(() => {
  cleanup();
  forgetOrchestratorMemory();
  resetStatus();
  vi.clearAllMocks();
  vi.useRealTimers();
});

function mount(board: Partial<OrchestratorBoardWire>) {
  render(
    <StatusPage.Provider value="agents">
      <StatusBar
        rect={{ x: 0, y: 0, width: 800, height: 24 }}
        page="agents"
        back={() => {}}
      />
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
                  agents: [{ id: "orch" }],
                },
              ],
            } as unknown as AppSnapshot
          }
        />
      </AgentsValueProvider>
    </StatusPage.Provider>,
  );
}

function pill(): HTMLElement {
  return screen.getByRole("button", { name: /^GitHub/u });
}

/** The item's own card, opened by a press (`StatusBar`). */
function card(): HTMLElement {
  if (pill().getAttribute("aria-expanded") !== "true") fireEvent.click(pill());
  return screen.getByRole("dialog", { name: /^GitHub/u });
}

const LAST = Date.UTC(2026, 10, 5, 3, 0, 0);
const NEXT = LAST + 90_000;

describe("the GitHub pill", () => {
  it.each([
    [{ state: "active", boards: [] } as const, "active"],
    [{ state: "idle", boards: [] } as const, "idle"],
    [
      { state: "active", boards: [], problem: "HTTP 502" } as const,
      "backing_off",
    ],
    [
      {
        state: "active",
        boards: [],
        apis: {
          rest: { rates: [] },
          graphql: {
            rates: [
              {
                resource: "graphql",
                limit: 5000,
                remaining: 40,
                used: 4960,
                resetAt: Date.now() + 3_600_000,
                readAt: Date.now(),
              },
            ],
          },
        },
      } as const,
      "backing_off",
    ],
  ])("draws %o as %s", (github, health) => {
    mount({ github });
    // Spelled as the product is, in what the person reads.
    expect(pill()).toHaveTextContent(/^GitHub$/u);
    expect(pill()).toHaveAccessibleName(/^GitHub: /u);
    expect(pill().querySelector(".orchestrator-github-dot")).toHaveAttribute(
      "data-health",
      health,
    );
    expect(screen.queryByText(/polling/u)).toBeNull();
  });

  it("shows REST and GraphQL apart: each poll, each rate limit with its reset, REST's backoff", () => {
    const now = Date.now();
    const reset = now + 3_600_000;
    mount({
      github: {
        state: "active",
        boards: [],
        lastAt: LAST,
        nextAt: NEXT,
        restPoll: { at: LAST + 1_000, outcome: "ok" },
        apis: {
          rest: {
            lastOkAt: now,
            rates: [
              {
                resource: "core",
                limit: 5000,
                remaining: 4990,
                used: 10,
                resetAt: reset,
                readAt: now,
              },
            ],
          },
          graphql: {
            lastOkAt: now,
            rates: [
              {
                resource: "graphql",
                limit: 5000,
                remaining: 4321,
                used: 679,
                resetAt: reset,
                readAt: now,
              },
            ],
          },
        },
      },
    });
    const box = card();
    expect(box).toHaveTextContent(
      `最後の取得（GraphQL）${clockTime(LAST)}: ok`,
    );
    expect(box).toHaveTextContent(
      `最後のポーリング（REST）${clockTime(LAST + 1_000)}: ok`,
    );
    expect(box).toHaveTextContent(
      `レート制限（GraphQL graphql）残り ${(4321).toLocaleString()} / ${(5000).toLocaleString()}、使用 679、${clockTime(reset)} にリセット`,
    );
    expect(box).toHaveTextContent(
      `レート制限（REST core）残り ${(4990).toLocaleString()} / ${(5000).toLocaleString()}、使用 10`,
    );
    expect(box).not.toHaveTextContent("最後の失敗");
  });

  it("never claims budget once the requests after the reading failed for a rate limit", () => {
    const now = Date.now();
    const reading = {
      resource: "graphql",
      limit: 5000,
      remaining: 4321,
      used: 679,
      resetAt: now + 3_600_000,
      readAt: now - 120_000,
    };
    mount({
      github: {
        state: "active",
        boards: [],
        lastAt: now - 60_000,
        lastOutcome: "failed",
        problem: "searching: GitHub answered 403: secondary rate limit.",
        restPoll: {
          at: now - 30_000,
          outcome: "failed",
          problem: "REST change detection: GitHub's secondary rate limit",
        },
        apis: {
          rest: {
            lastOkAt: now - 200_000,
            lastFailure: {
              at: now - 30_000,
              reason: "GitHub's secondary rate limit: waiting 60 s",
              rateLimited: true,
            },
            rates: [],
            backoffUntil: now + 30_000,
            backoffWhy: "GitHub's secondary rate limit: waiting 60 s",
          },
          graphql: {
            lastOkAt: now - 120_000,
            lastFailure: {
              at: now - 60_000,
              reason: "GitHub answered 403: secondary rate limit.",
              rateLimited: true,
            },
            rates: [reading],
          },
        },
      },
    });
    const box = card();
    expect(box).toHaveTextContent(
      `最後の失敗（GraphQL）${clockTime(now - 60_000)}: GitHub answered 403: secondary rate limit.`,
    );
    expect(box).toHaveTextContent(
      `レート制限（GraphQL graphql）要求できる枠なし: ${clockTime(now - 60_000)} に拒否`,
    );
    expect(box).toHaveTextContent(
      `最後のポーリング（REST）${clockTime(now - 30_000)}: 失敗: REST change detection`,
    );
    expect(box).toHaveTextContent(
      `レート制限（REST）要求できる枠なし: GitHub's secondary rate limit: waiting 60 s: ${clockTime(now + 30_000)} まで待機`,
    );
  });

  it("says a reading past its reset is stale", () => {
    const now = Date.now();
    mount({
      github: {
        state: "active",
        boards: [],
        apis: {
          rest: {
            lastOkAt: now - 7_200_000,
            rates: [
              {
                resource: "core",
                limit: 5000,
                remaining: 0,
                used: 5000,
                resetAt: now - 3_600_000,
                readAt: now - 7_200_000,
              },
            ],
          },
          graphql: { rates: [] },
        },
      },
    });
    expect(card()).toHaveTextContent(
      `レート制限（REST core）古い値: ${clockTime(now - 3_600_000)} のリセットを過ぎ、以降未取得`,
    );
  });

  it("shows, on hover, the boards as links, the state, the polls and the rate limit", () => {
    mount({
      github: {
        state: "active",
        lastAt: LAST,
        nextAt: NEXT,
        boards: [{ ref: "acme/7", title: "Roadmap" }, { ref: "me/2" }],
      },
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    const box = card();
    expect(box).toHaveTextContent("稼働中");
    const boards = within(box).getByRole("list", { name: "プロジェクト" });
    expect(boards).toHaveTextContent("acme/7 Roadmap");
    const link = within(box).getByRole("link", { name: "acme/7" });
    expect(link).toHaveAttribute(
      "href",
      "https://github.com/orgs/acme/projects/7",
    );
    fireEvent.click(link);
    expect(openLink).toHaveBeenCalledWith(
      "https://github.com/orgs/acme/projects/7",
    );
    expect(within(box).getByRole("link", { name: "me/2" })).toBeVisible();
    expect(box).toHaveTextContent(
      `最後の取得（GraphQL）${clockTime(LAST)}: ok`,
    );
    expect(box).toHaveTextContent(`次回の取得${clockTime(NEXT)}`);
  });

  it("says when the last request was sent and how it went, and never a next poll before it", () => {
    mount({
      github: {
        state: "active",
        boards: [],
        lastAt: LAST,
        lastOutcome: "in_flight",
      },
    });
    expect(card()).toHaveTextContent(
      `最後の取得（GraphQL）${clockTime(LAST)}: 実行中`,
    );
    expect(card()).toHaveTextContent("次回の取得この直後");
    cleanup();
    mount({
      github: {
        state: "active",
        boards: [],
        lastAt: LAST,
        lastOutcome: "ok",
        nextAt: LAST - 1_000,
      },
    });
    expect(card()).toHaveTextContent("次回の取得この直後");
    expect(card()).not.toHaveTextContent(clockTime(LAST - 1_000));
    cleanup();
    mount({
      github: {
        state: "active",
        boards: [],
        lastAt: LAST,
        lastOutcome: "failed",
        nextAt: NEXT,
        problem: "GitHub answered 502",
      },
    });
    expect(card()).toHaveTextContent(
      `最後の取得（GraphQL）${clockTime(LAST)}: 失敗、「最後のエラー」を参照`,
    );
  });

  it("says none are assigned with no Project registered, and that the tasks' cards are read all the same", () => {
    mount({ github: { state: "active", boards: [], assigned: 0 } });
    expect(card()).toHaveTextContent(
      "自分にアサインなし: Project が登録されていない（タスクがリンクするカードはそれでも読み込む）",
    );
    expect(
      within(card()).queryByRole("list", { name: "プロジェクト" }),
    ).toBeNull();
  });

  it("counts the open items assigned to me, and lists the lanes' Projects", () => {
    mount({
      github: {
        state: "active",
        assigned: 5,
        boards: [{ ref: "acme/7" }, { ref: "me/2" }],
      },
    });
    expect(card()).toHaveTextContent("自分にアサインオープンな項目 5 件");
    const boards = within(card()).getByRole("list", {
      name: "プロジェクト",
    });
    expect(boards).toHaveTextContent("acme/7");
  });

  it("says why it backs off, and when it polls next", () => {
    mount({
      github: {
        state: "active",
        boards: [],
        lastAt: LAST,
        nextAt: NEXT,
        problem: "GitHub answered 502",
      },
    });
    const box = card();
    expect(box).toHaveTextContent(
      "間隔を空けて再試行中: 「最後のエラー」を参照",
    );
    expect(box).toHaveTextContent("最後のエラーGitHub answered 502");
    expect(box).toHaveTextContent(`次回の取得${clockTime(NEXT)}`);
  });

  it("never says a bare not read yet: what is read, the last error and where, or why it is not polled", () => {
    mount({
      github: {
        state: "active",
        boards: [],
        reading: "searching the open items assigned to me, page 2",
      },
    });
    expect(card()).toHaveTextContent("自分にアサインまだ不明: 読み込み中");
    expect(card()).toHaveTextContent(
      "読み込み中searching the open items assigned to me, page 2",
    );
    expect(card()).not.toHaveTextContent("not read yet");
    cleanup();
    mount({
      github: {
        state: "active",
        boards: [],
        reading: "searching the open items assigned to me, page 1",
        problem:
          "Project acme/7: Your token has not been granted the required scopes",
        problemAt: LAST,
      },
    });
    expect(card()).toHaveTextContent(
      "自分にアサイン不明: 「最後のエラー」を参照",
    );
    expect(card()).toHaveTextContent(
      `最後のエラー${clockTime(LAST)} から: Project acme/7: Your token has not been granted the required scopes`,
    );
    cleanup();
    mount({ github: { state: "idle", boards: [] } });
    expect(card()).toHaveTextContent("自分にアサイン取得しない");
  });

  it("says idle with why", () => {
    mount({ github: { state: "idle", boards: [] } });
    expect(card()).toHaveTextContent("待機: GitHub をまだ追跡していない");
    cleanup();
    mount({
      orchestratorAgentId: undefined,
      github: { state: "idle", boards: [] },
    });
    expect(card()).toHaveTextContent("待機: Orchestrator は停止中");
  });

  it("is its item's own card: a press opens it, a press or Escape closes it", () => {
    mount({ github: { state: "active", boards: [{ ref: "acme/7" }] } });
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(pill());
    expect(screen.getByRole("dialog")).toHaveClass("status-bar-card");
    fireEvent.click(pill());
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(pill());
    fireEvent.keyDown(pill(), { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
