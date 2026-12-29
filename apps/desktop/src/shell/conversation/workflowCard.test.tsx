/** @vitest-environment jsdom */
/**
 * A workflow's card: its progress, its phases with their counts, and each
 * agent's row, from the run its adapter folded.
 */

import "@testing-library/jest-dom/vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { WorkflowAgent, WorkflowRun } from "../../model/conversation";
import { WorkflowCard } from "./WorkflowCard";

afterEach(cleanup);

function agent(
  index: number,
  phase: number,
  state: WorkflowAgent["state"],
  more: Partial<WorkflowAgent> = {},
): WorkflowAgent {
  return {
    index,
    label: `agent-${index}`,
    phase,
    state,
    subagentId: undefined,
    model: undefined,
    tokens: undefined,
    toolCalls: undefined,
    durationMs: undefined,
    startedAt: undefined,
    lastProgressAt: undefined,
    activity: undefined,
    prompt: undefined,
    result: undefined,
    error: undefined,
    ...more,
  };
}

const RUN: WorkflowRun = {
  name: "review",
  description: "Review every package",
  state: "running",
  phases: [
    { index: 1, title: "Draft" },
    { index: 2, title: "Pick" },
  ],
  agents: [
    agent(1, 1, "done", { durationMs: 2000, result: "a haiku" }),
    agent(2, 1, "running", { activity: "Grep: TODO" }),
    agent(3, 1, "failed", { error: "stalled\nmore" }),
    agent(4, 2, "queued"),
  ],
  summary: undefined,
  tokens: 28168,
  durationMs: 3000,
  startedAt: undefined,
};

describe("a workflow's card", () => {
  it("says its name, how many agents finished, and its progress", () => {
    render(<WorkflowCard run={RUN} />);
    expect(screen.getByText("review")).toBeInTheDocument();
    expect(screen.getByText("Review every package")).toBeInTheDocument();
    expect(screen.getByText(/エージェント 2\/4/)).toBeInTheDocument();
    expect(screen.getByRole("progressbar")).toHaveAttribute(
      "aria-valuenow",
      "2",
    );
  });

  it("folds a phase once its agents are done, though the page opened it, and leaves one the person opened", () => {
    const done = RUN.agents.map((one) => ({ ...one, state: "done" as const }));
    const { container, rerender } = render(<WorkflowCard run={RUN} />);
    const [draft, pick] = container.querySelectorAll("details");
    // The browser says every opening, the page's own too.
    fireEvent(draft!, new Event("toggle"));
    pick!.open = true;
    fireEvent(pick!, new Event("toggle"));
    rerender(<WorkflowCard run={{ ...RUN, agents: done }} />);
    expect(draft).not.toHaveAttribute("open");
    expect(pick).toHaveAttribute("open");
  });

  it("counts each phase's agents, and opens a phase with work going or failed", () => {
    const { container } = render(<WorkflowCard run={RUN} />);
    const [draft, pick] = container.querySelectorAll(
      ".conversation-workflow-phase",
    );
    expect(
      within(draft as HTMLElement).getByText("実行中 1 · 完了 1 · 失敗 1"),
    ).toBeInTheDocument();
    expect(draft).toHaveAttribute("open");
    expect(pick).not.toHaveAttribute("open");
    expect(
      within(pick as HTMLElement).getByText("待機中 1"),
    ).toBeInTheDocument();
  });

  it("marks a phase passed over whole as skipped, not done", () => {
    const agents = [
      agent(1, 1, "done"),
      agent(2, 1, "skipped"),
      agent(3, 2, "skipped"),
    ];
    const { container } = render(<WorkflowCard run={{ ...RUN, agents }} />);
    expect(
      [
        ...container.querySelectorAll(
          ".conversation-workflow-phase-summary > .mac-status",
        ),
      ].map((one) => one.getAttribute("data-status")),
    ).toEqual(["done", "interrupted"]);
  });

  it("says that how it ended is not known, and counts no time, once its CLI ended with it running", () => {
    const { container } = render(
      <WorkflowCard
        run={{
          ...RUN,
          state: "unknown",
          startedAt: 0,
          agents: [agent(1, 1, "done"), agent(2, 1, "unknown")],
        }}
      />,
    );
    const facts = container.querySelector(".conversation-workflow-facts");
    expect(facts).toHaveTextContent(/^不明 · エージェント 1\/2 · 3 秒 · /);
    expect(screen.getByText("完了 1 · 不明 1")).toBeInTheDocument();
    expect(container.querySelector('[data-state="running"]')).toBeNull();
  });

  it("says of a stopped run one word, on its mark and beside it", () => {
    const { container } = render(
      <WorkflowCard run={{ ...RUN, state: "interrupted" }} />,
    );
    const head = container.querySelector(".conversation-workflow-head")!;
    expect(within(head as HTMLElement).getByRole("img")).toHaveAccessibleName(
      "中断",
    );
    expect(
      head.querySelector(".conversation-workflow-facts"),
    ).toHaveTextContent(/^中断 · /);
  });

  it("draws each agent's last activity, or its error's first line", () => {
    render(<WorkflowCard run={RUN} />);
    expect(screen.getByText("Grep: TODO")).toBeInTheDocument();
    expect(screen.getByText("stalled")).toBeInTheDocument();
    expect(screen.getByText("待機中")).toBeInTheDocument();
  });

  it("ends with the CLI's summary once the run has ended", () => {
    render(
      <WorkflowCard
        run={{ ...RUN, state: "succeeded", summary: "Workflow completed" }}
      />,
    );
    expect(screen.getByText("Workflow completed")).toBeInTheDocument();
    expect(screen.getByText(/^完了/)).toBeInTheDocument();
  });
});
