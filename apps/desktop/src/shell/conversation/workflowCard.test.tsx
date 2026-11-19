/** @vitest-environment jsdom */
/**
 * A workflow's card: its progress, its phases with their counts, and each
 * agent's row, from the run its adapter folded.
 */

import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { WorkflowAgent, WorkflowRun } from "../../model/conversation";
import { WorkflowCard, duration } from "./WorkflowCard";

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
    agentId: undefined,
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
    expect(screen.getByText(/2\/4 agents/)).toBeInTheDocument();
    expect(screen.getByRole("progressbar")).toHaveAttribute(
      "aria-valuenow",
      "2",
    );
  });

  it("counts each phase's agents, and opens a phase with work going or failed", () => {
    const { container } = render(<WorkflowCard run={RUN} />);
    const [draft, pick] = container.querySelectorAll(
      ".conversation-workflow-phase",
    );
    expect(
      within(draft as HTMLElement).getByText("1 running · 1 done · 1 failed"),
    ).toBeInTheDocument();
    expect(draft).toHaveAttribute("open");
    expect(pick).not.toHaveAttribute("open");
    expect(
      within(pick as HTMLElement).getByText("1 queued"),
    ).toBeInTheDocument();
  });

  it("draws each agent's last activity, or its error's first line", () => {
    render(<WorkflowCard run={RUN} />);
    expect(screen.getByText("Grep: TODO")).toBeInTheDocument();
    expect(screen.getByText("stalled")).toBeInTheDocument();
    expect(screen.getByText("Queued")).toBeInTheDocument();
  });

  it("ends with the CLI's summary once the run has ended", () => {
    render(
      <WorkflowCard
        run={{ ...RUN, state: "completed", summary: "Workflow completed" }}
      />,
    );
    expect(screen.getByText("Workflow completed")).toBeInTheDocument();
    expect(screen.getByText(/^Completed/)).toBeInTheDocument();
  });

  it("writes durations short", () => {
    expect(duration(4_400)).toBe("4s");
    expect(duration(62_000)).toBe("1m 2s");
    expect(duration(3_725_000)).toBe("1h 2m");
  });
});
