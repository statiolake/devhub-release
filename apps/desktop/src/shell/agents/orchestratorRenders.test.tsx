// @vitest-environment jsdom

/**
 * What typing an answer, and updates that are not about what is on screen,
 * draw again: neither the diagram's layout nor any question's Markdown. The
 * board drawn again whole for each keystroke's neighbour — every app
 * snapshot while agents run — is what made answering an escalation stutter
 * while the orchestrator was on screen.
 */

import { taskId, escalationId } from "../../model/orchestrationIds";
import { regrouped } from "../../ipc/orchestratorBoard.testKit";
import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppSnapshotWire } from "../../ipc/appShell";
import {
  EMPTY_BOARD,
  type OrchestratorBoardWire,
} from "../../ipc/orchestratorBoard";
import { AgentsValueProvider, type AgentsValue } from "./AgentsContext";
import { forgetOrchestratorMemory } from "./orchestratorMemory";
import { forgetEntryStates } from "./orchestratorHistory";
import { askingTask, questionWire } from "./task.fixture";
import { OrchestratorBoard } from "./OrchestratorScreen";
import { agentsValue } from "./agents.fixture";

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

const nodes = vi.hoisted(() => ({ drawn: 0 }));

vi.mock("./NodeState", async (original) => {
  const real = await original<typeof import("./NodeState")>();
  return {
    ...real,
    nodeFlags: (...args: Parameters<typeof real.nodeFlags>) => {
      nodes.drawn += 1;
      return real.nodeFlags(...args);
    },
  };
});

window.devhub = {
  onSnapshot: () => () => undefined,
  saveDraft: () => Promise.resolve(true),
  onDraftElsewhere: () => () => undefined,
  onDraftPictures: () => () => undefined,
  getDraftPictures: () => Promise.resolve([]),
  addDraftPicture: () => Promise.resolve(null),
  dropDraftPicture: () => Promise.resolve(),
  onFocusOrchestratorHalf: () => () => undefined,
  previewLayout: vi.fn(() => Promise.resolve()),
  conversation: { resolvePaths: () => Promise.resolve([]) },
  resolveEscalationPaths: () => Promise.resolve([]),
  readEscalationEmbed: () => Promise.resolve(null),
  escalationEmbedSignature: () => Promise.resolve(null),
} as unknown as typeof window.devhub;

const TASKS = Array.from({ length: 12 }, (_, index) => {
  const id = index + 1;
  return askingTask(taskId(id), {
    title: `task ${String(id)}`,
    escalations: [
      questionWire({
        id: escalationId(id),
        taskId: taskId(id),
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
  tasks: [...TASKS],
};

const WORKSPACES = [
  { id: "w1", path: "/w/one", agents: [], location: { kind: "local" } },
] as const;

/** A new app snapshot, saying the same of the Workspaces. */
function snapshot(): AppSnapshotWire {
  return {
    workspaces: JSON.parse(JSON.stringify(WORKSPACES)) as unknown,
  } as unknown as AppSnapshotWire;
}

const base = agentsValue({
  board: BOARD,
  dispatch: vi.fn().mockResolvedValue(undefined),
  reportFailure: vi.fn(),
});

function page(value: AgentsValue, shot: AppSnapshotWire) {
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

forgetOrchestratorMemory();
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
    const field = screen.getByRole("textbox", { name: "!1 への回答" });
    reset();
    type(field, 30);
    expect(field).toHaveValue("あ".repeat(30));
    expect(drawn).toEqual({ markdown: 0, layout: 0 });
  });

  it("on a task's full page: neither the layout nor the Markdown", () => {
    const { rerender } = render(page(base, snapshot()));
    rerender(
      page(base, {
        ...snapshot(),
        orchestratorView: {
          view: { kind: "task", id: taskId(2) },
          arrived: "open",
        },
      }),
    );
    const field = screen.getByRole("textbox", { name: "!2 への回答" });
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
          page(agentsValue({ ...base, appearance: { tick } }), snapshot()),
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

describe("what pointing at a node draws again", () => {
  it("no node, and nothing of the popover open over them", () => {
    render(page(base, snapshot()));
    fireEvent.click(screen.getByRole("button", { name: /task 1\b/u }));
    expect(nodes.drawn).toBeGreaterThan(0);
    reset();
    nodes.drawn = 0;
    const other = screen.getByRole("button", { name: /task 2\b/u });
    fireEvent.mouseEnter(other);
    fireEvent.mouseLeave(other);
    fireEvent.focus(other);
    fireEvent.blur(other);
    expect(nodes.drawn).toBe(0);
    expect(drawn).toEqual({ markdown: 0, layout: 0 });
  });
});

describe("an escalation that names no task", () => {
  it("is on its tracking task, a node of the graph like any task: no section of escalations about no task over the plan", () => {
    const tracking = askingTask(taskId(40), {
      title: "タスクがリンクする 1 枚のカードを GitHub から読めていない を追跡",
      escalations: [
        questionWire({
          id: escalationId(40),
          taskId: taskId(40),
          origin: "devhub",
          kind: "question",
          title: "タスクがリンクする 1 枚のカードを GitHub から読めていない",
          question: { markdown: "- 理由: 上限", at: 0 },
        }),
      ],
    });
    const { container } = render(
      page(
        {
          ...base,
          board: {
            ...BOARD,
            tasks: regrouped(BOARD, { answer: [...TASKS, tracking] }),
          },
        },
        snapshot(),
      ),
    );
    const titles = [
      ...container.querySelectorAll(".orchestrator-node-title"),
    ].map((one) => one.textContent);
    expect(titles).toContain(
      "タスクがリンクする 1 枚のカードを GitHub から読めていない を追跡",
    );
    expect(
      screen.queryByRole("region", { name: "Escalations about no task" }),
    ).toBeNull();
    expect(container.querySelector(".orchestrator-untasked")).toBeNull();
  });
});
