// @vitest-environment jsdom

/**
 * What typing an answer, and updates that are not about what is on screen,
 * draw again: neither the diagram's layout nor any question's Markdown. The
 * board drawn again whole for each keystroke's neighbour — every app
 * snapshot while agents run — is what made answering an escalation stutter
 * while the orchestrator was on screen.
 */

import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppSnapshot } from "../../ipc/appShell";
import { EMPTY_BOARD, type OrchestratorBoardWire } from "../../ipc/contract";
import { AgentsValueProvider, type AgentsValue } from "./AgentsContext";
import { forgetOrchestratorMemory } from "./orchestratorMemory";
import { forgetEntryStates } from "./orchestratorHistory";
import { askingTask, questionWire } from "./taskFixture";
import { OrchestratorBoard } from "./OrchestratorScreen";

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

const drawn = vi.hoisted(() => ({ markdown: 0, layout: 0 }));

vi.mock("../conversation/Markdown", async (original) => {
  const real = await original<typeof import("../conversation/Markdown")>();
  return {
    ...real,
    Markdown: (props: Parameters<typeof real.Markdown>[0]) => {
      drawn.markdown += 1;
      return real.Markdown(props);
    },
  };
});

vi.mock("./planGraph", async (original) => {
  const real = await original<typeof import("./planGraph")>();
  return {
    ...real,
    planGraph: (...args: Parameters<typeof real.planGraph>) => {
      drawn.layout += 1;
      return real.planGraph(...args);
    },
  };
});

window.devhub = {
  onFocusOrchestratorHalf: () => () => undefined,
  reportOrchestratorView: vi.fn(),
  previewLayout: vi.fn(() => Promise.resolve()),
  setEscalationDrafts: vi.fn(() => Promise.resolve()),
  conversation: { resolvePaths: () => Promise.resolve([]) },
  resolveEscalationPaths: () => Promise.resolve([]),
  readEscalationEmbed: () => Promise.resolve(null),
  escalationEmbedSignature: () => Promise.resolve(null),
} as unknown as typeof window.devhub;

const TASKS = Array.from({ length: 12 }, (_, index) => {
  const id = index + 1;
  return askingTask(id, {
    title: `task ${String(id)}`,
    escalations: [
      questionWire({
        id,
        taskId: id,
        title: `task ${String(id)}`,
        question: {
          markdown: "## 背景\n\n本文 `x`\n\n```sql\nSELECT 1;\n```",
          at: 0,
          options: ["実行する"],
        },
      }),
    ],
  });
});

const BOARD: OrchestratorBoardWire = {
  ...EMPTY_BOARD,
  revision: 1,
  orchestratorAgentId: "orch",
  answer: TASKS,
};

const WORKSPACES = [
  { id: "w1", path: "/w/one", agents: [], location: { kind: "local" } },
] as const;

/** A new app snapshot, saying the same of the Workspaces. */
function snapshot(): AppSnapshot {
  return {
    workspaces: JSON.parse(JSON.stringify(WORKSPACES)) as unknown,
  } as unknown as AppSnapshot;
}

const base = {
  board: BOARD,
  dispatch: vi.fn().mockResolvedValue(undefined),
  reportFailure: vi.fn(),
} as unknown as AgentsValue;

function page(value: AgentsValue, shot: AppSnapshot) {
  return (
    <AgentsValueProvider value={value}>
      <OrchestratorBoard snapshot={shot} />
    </AgentsValueProvider>
  );
}

function reset() {
  drawn.markdown = 0;
  drawn.layout = 0;
}

function type(field: HTMLElement, count: number) {
  for (let index = 1; index <= count; index += 1)
    fireEvent.change(field, { target: { value: "あ".repeat(index) } });
}

beforeEach(() => {
  window.matchMedia = ((query: string) => ({
    matches: query.includes("prefers-reduced-motion: reduce"),
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  })) as unknown as typeof window.matchMedia;
});

afterEach(() => {
  cleanup();
  forgetEntryStates();
  forgetOrchestratorMemory();
  window.sessionStorage.clear();
  delete (window as { matchMedia?: unknown }).matchMedia;
});

describe("what typing an answer draws again", () => {
  it("in a node's popover over the diagram: neither the layout nor the Markdown", () => {
    render(page(base, snapshot()));
    fireEvent.click(screen.getByRole("button", { name: /task 1\b/u }));
    const field = screen.getByRole("textbox", { name: "Your answer to !1" });
    reset();
    type(field, 30);
    expect(field).toHaveValue("あ".repeat(30));
    expect(drawn).toEqual({ markdown: 0, layout: 0 });
  });

  it("on a task's full page: neither the layout nor the Markdown", () => {
    render(page(base, snapshot()));
    fireEvent.click(screen.getByRole("button", { name: /task 2\b/u }));
    fireEvent.click(screen.getByRole("button", { name: /^Open/u }));
    const field = screen.getByRole("textbox", { name: "Your answer to !2" });
    reset();
    type(field, 30);
    expect(drawn).toEqual({ markdown: 0, layout: 0 });
  });
});

describe("what updates that are not about the board draw again", () => {
  it("draws nothing of the board again for app snapshots that leave it as it was", () => {
    const view = render(page(base, snapshot()));
    fireEvent.click(screen.getByRole("button", { name: /task 1\b/u }));
    reset();
    for (let tick = 0; tick < 20; tick += 1)
      act(() => {
        view.rerender(
          page(
            { ...base, state: { tick } } as unknown as AgentsValue,
            snapshot(),
          ),
        );
      });
    expect(drawn).toEqual({ markdown: 0, layout: 0 });
  });

  it("lays the diagram out again for a new board, but leaves an unchanged question's Markdown", () => {
    const view = render(page(base, snapshot()));
    fireEvent.click(screen.getByRole("button", { name: /task 1\b/u }));
    reset();
    for (let revision = 2; revision < 12; revision += 1)
      act(() => {
        // Main's board comes as new objects through and through.
        const board = JSON.parse(
          JSON.stringify({ ...BOARD, revision }),
        ) as OrchestratorBoardWire;
        view.rerender(page({ ...base, board }, snapshot()));
      });
    expect(drawn.layout).toBe(10);
    expect(drawn.markdown).toBe(0);
  });
});

describe("escalations about no task", () => {
  it("are over the plan, each with its number, its body and its options", () => {
    const { taskId: _taskId, ...untasked } = questionWire({
      id: 40,
      origin: "devhub",
      kind: "devhub_bug",
      title: "タスクがリンクする 1 枚のカードを GitHub から読めていない",
      question: { markdown: "- 理由: 上限", at: 0, options: ["リトライ"] },
    });
    void _taskId;
    const { container } = render(
      page({ ...base, board: { ...BOARD, untasked: [untasked] } }, snapshot()),
    );
    const article = container.querySelector('[data-escalation-id="40"]');
    expect(article).not.toBeNull();
    expect(article).toHaveTextContent("!40");
    expect(article).toHaveTextContent("- 理由: 上限");
    expect(article).toHaveTextContent("リトライ");
    expect(
      screen.getByRole("region", { name: "Escalations about no task" }),
    ).toBe(article?.parentElement);
  });

  it("keeps one the hour withdrew findable, under its number, with nothing to answer", () => {
    const { taskId: _taskId, ...untasked } = questionWire({
      id: 41,
      origin: "devhub",
      kind: "observed",
      title: "黙ったメンバー: 夜のあいだに起きた",
      state: "withdrawn",
      withdrawn: { at: 0, note: "1 時間経過: 状況を再確認" },
      question: { markdown: "- 理由: 夜", at: 0 },
    });
    void _taskId;
    const { container } = render(
      page({ ...base, board: { ...BOARD, untasked: [untasked] } }, snapshot()),
    );
    const article = container.querySelector('[data-escalation-id="41"]');
    expect(article).toHaveAttribute("data-state", "withdrawn");
    expect(article).toHaveTextContent("!41");
    expect(article).toHaveTextContent("- 理由: 夜");
    expect(container).toHaveTextContent("Closed (1)");
    expect(article?.querySelector("textarea")).toBeNull();
  });
});
