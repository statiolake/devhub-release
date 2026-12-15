// @vitest-environment jsdom

/**
 * What a stopped Agent's pane says about why it stopped.
 *
 * The failure itself, with what can be done about it, is main's toast
 * (`main/shell/agentFailureNotices.ts`, tested there). The pane keeps one
 * line saying why it stopped — the state of that place — and nothing over it
 * to answer: no sheet, no banner, no buttons.
 */

import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentFailureStateWire, AppSnapshot } from "../../../ipc/appShell";
import { AgentPane } from "../../agents/AgentPane";

// The pane mounts a live terminal surface per running Agent, which wants a
// channel to main. The failure is drawn beside that, not by it, so the surface
// stands in as an empty box and what is under test stays what is under test.
vi.mock("../../terminal/TerminalSurface", () => ({
  TerminalSurface: () => <div data-testid="terminal" />,
}));
vi.mock("../../agents/SmartButtons", () => ({
  SmartButtons: () => null,
}));
vi.mock("../../agents/ConversationPane", () => ({
  ConversationPane: () => <div data-testid="conversation" />,
}));
const dispatch = vi.fn(() => Promise.resolve(undefined));
const reportFailure = vi.fn();
vi.mock("../../agents/AgentsContext", () => ({
  useAgents: () => ({
    dispatch,
    reportFailure,
    repositoryStatus: { sequence: 0, workspaces: [] },
    agentActions: [],
    runAgentAction: vi.fn(),
  }),
}));

function snapshotWith(
  failure: AgentFailureStateWire | undefined,
  presentation: "gui" | "tui" = "gui",
): AppSnapshot {
  return {
    smartButtons: {},
    workspaces: [
      {
        id: "workspace-1",
        label: "example",
        root: "/example",
        displayRoot: "/example",
        state: { kind: "available" },
        close: { kind: "idle" },
        agents: [
          {
            id: "agent-1",
            workspaceId: "workspace-1",
            displayName: "Codex 1",
            ordinal: 1,
            profileId: "codex",
            profileKind: "codex",
            presentation,
            status: "error",
            runtimeHealth: "healthy",
            controlState: { kind: "running" },
            unread: undefined,
            activity: undefined,
            injection: { kind: "idle" },
            ...(failure === undefined ? {} : { failure }),
          },
        ],
      },
    ],
  } as unknown as AppSnapshot;
}

function renderPane(
  failure: AgentFailureStateWire | undefined,
  presentation: "gui" | "tui" = "tui",
) {
  return render(
    <AgentPane
      holds={() => true}
      snapshot={snapshotWith(failure, presentation)}
      appearance={undefined}
      activeKey="agent:agent-1"
      presentation={presentation}
    />,
  );
}

describe("a stopped Agent's pane", () => {
  afterEach(cleanup);

  it("says in one line why it stopped, and asks nothing", () => {
    renderPane(
      {
        code: "conversation_not_signed_in",
        detail: "claude said: “Invalid API key · Please run /login”.",
      },
      "gui",
    );
    const note = screen.getByRole("status");
    expect(note).toHaveTextContent("認証に失敗");
    expect(note).toHaveTextContent(
      "このエージェントの CLI はサインアウトしているか",
    );
    // The detail and the buttons are the toast's.
    expect(screen.queryByText(/Invalid API key/)).toBeNull();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("names the runtime rather than blaming it for everything", () => {
    renderPane({ code: "tmux_command_failed" });
    expect(screen.getByRole("status")).toHaveTextContent(
      /操作を受け付けませんでした/,
    );
  });

  it("says nothing when the Agent has no failure, and stops when it clears", () => {
    const { rerender } = renderPane({ code: "agent_runtime_unavailable" });
    expect(screen.getByRole("status")).toBeInTheDocument();
    rerender(
      <AgentPane
        holds={() => true}
        snapshot={snapshotWith(undefined, "tui")}
        appearance={undefined}
        activeKey="agent:agent-1"
        presentation="tui"
      />,
    );
    expect(screen.queryByRole("status")).toBeNull();
  });
});
