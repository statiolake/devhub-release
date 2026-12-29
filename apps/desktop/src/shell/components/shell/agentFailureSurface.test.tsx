// @vitest-environment jsdom

/**
 * What a stopped Agent's page says about why it stopped.
 *
 * The failure is the trouble of that Agent's page: one page notice
 * (`docs/page-notices.md`), with the failure's words and what can be done
 * about it (`model/agentFailureNotice.ts`, its remedies tested there), each
 * button carried out in main (`answerAgentFailure`). No sheet.
 */

import { aWorkspaceId } from "../../../model/ids.testKit";
import { agentRow } from "../../../ipc/appShell.testKit";
import "@testing-library/jest-dom/vitest";
import type { ReactNode } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  AgentFailureStateWire,
  AppSnapshotWire,
} from "../../../ipc/appShell";
import { agentFailureNotice } from "../../../model/agentFailureNotice";
import { AgentPane } from "../../agents/AgentPane";
import { AgentStopped } from "./AgentStopped";
import { holdingAll } from "../../model/model.fixture";
import { StatusPage } from "../../statusBar/registry";
import { pageNotices, resetPageNotices } from "../../pageNotices/registry";
import { noticeLevelOf } from "../../../model/notice";
import { bothRead } from "../../../model/refusal";
import { bareSnapshot } from "../../snapshot.fixture.js";
import { anAgentProfileId } from "../../../model/ids.testKit.js";
import { workspaceRow } from "../../../ipc/appShell.testKit.js";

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
// Hoisted with the mock below, which reads them.
const { dispatch, reportFailure, answerAgentFailure } = vi.hoisted(() => ({
  dispatch: vi.fn(() => Promise.resolve(undefined)),
  reportFailure: vi.fn(),
  answerAgentFailure: vi.fn(() => Promise.resolve()),
}));
vi.mock("../../agents/AgentsContext", () => {
  const value = {
    dispatch,
    reportFailure,
    answerAgentFailure,
    repositoryStatus: { workspaces: [] },
    agentActions: [],
    runAgentAction: vi.fn(),
  };
  return {
    useAgents: () => value,
    useAgentsPart: (key: keyof typeof value) => value[key],
  };
});

function snapshotWith(
  failure: AgentFailureStateWire | undefined,
  presentation: "gui" | "tui" = "gui",
): AppSnapshotWire {
  return bareSnapshot({
    smartButtons: {},
    workspaces: [
      workspaceRow("workspace-1", "example", {
        agents: [
          agentRow("agent-1", aWorkspaceId("workspace-1"), {
            name: "Codex 1",
            ordinal: 1,
            profile: {
              id: anAgentProfileId("codex"),
              kind: "codex",
              chosenModel: undefined,
            },
            presentation,
            drawn: { status: "error", unread: undefined },
            ...(failure === undefined ? {} : { failure }),
          }),
        ],
      }),
    ],
  });
}

function renderPane(
  failure: AgentFailureStateWire | undefined,
  presentation: "gui" | "tui" = "tui",
) {
  return render(
    <InPage>
      <AgentPane
        holds={holdingAll(snapshotWith(failure, presentation))}
        activeKey="agent:agent-1"
        page="agent:agent-1"
        presentation={presentation}
      />
    </InPage>,
  );
}

const PAGE = "page:workspace-1:agent:agent-1";

/** The Agent's page. */
function InPage({ children }: { readonly children: ReactNode }) {
  return <StatusPage.Provider value={PAGE}>{children}</StatusPage.Provider>;
}

/** The page's one notice, and its button labelled `label` pressed. */
function notice() {
  const all = pageNotices(PAGE);
  expect(all).toHaveLength(1);
  return all[0]!;
}

function press(label: string): void {
  const action = notice().actions?.find((one) => one.label === label);
  expect(action).toBeDefined();
  action?.run();
}

describe("a stopped Agent's pane", () => {
  afterEach(() => {
    cleanup();
    resetPageNotices();
  });

  it("says the person's own no quietly, with what asks again, and raises no notice", () => {
    const answer = vi.fn();
    const failure = {
      code: "declined",
      reason: bothRead("/srv/api を信頼しなかったため、始めませんでした。"),
    } as const;
    for (const one of [failure, { code: "not_started" } as const]) {
      renderPane(one);
      expect(pageNotices(PAGE)).toEqual([]);
      cleanup();
    }
    const stopped = (one: AgentFailureStateWire) => (
      <AgentStopped
        stopped={{
          ...agentFailureNotice(
            agentRow("agent-1", aWorkspaceId("workspace-1"), {
              launch: { kind: "failed" },
              failure: one,
            }),
            one,
          ),
          answer,
        }}
      />
    );
    const page = render(stopped(failure));
    expect(page.getByRole("status")).toHaveTextContent(
      "起動していない/srv/api を信頼しなかったため、始めませんでした。",
    );
    expect(page.queryByRole("alert")).toBeNull();
    page.getByRole("button", { name: "再試行" }).click();
    expect(answer).toHaveBeenCalledWith("start_again");
    // Nor is one an earlier run left: this one has tried nothing.
    page.rerender(stopped({ code: "not_started" }));
    expect(page.getByRole("status")).toHaveTextContent("前回 DevHub を終了");
    page.rerender(stopped({ code: "tmux_command_failed" }));
    expect(page.getByRole("alert")).toHaveAttribute("data-tone", "failure");
  });

  it("says on its page why it stopped, with what can be done about it", () => {
    renderPane(
      {
        code: "conversation_not_signed_in",
        reason: bothRead("claude said: “Invalid API key · Please run /login”."),
      },
      "gui",
    );
    const said = notice();
    expect(said.key).toBe("agent-failure:agent-1");
    expect(noticeLevelOf(said)).toBe("error");
    const words = `${said.summary}\n${said.detail ?? ""}`;
    expect(words).toContain("認証に失敗");
    expect(words).toContain("このエージェントの CLI はサインアウトしているか");
    expect(words).toMatch(/Invalid API key/);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    press("再試行");
    expect(answerAgentFailure).toHaveBeenCalledWith("agent-1", "restart");
    press("ターミナルを開いてサインイン");
    expect(answerAgentFailure).toHaveBeenCalledWith(
      "agent-1",
      "sign_in_terminal",
    );
  });

  it("hands a remedy's own failure to main rather than swallowing it", async () => {
    const failure = new Error("no session");
    answerAgentFailure.mockRejectedValueOnce(failure);
    renderPane({ code: "conversation_failed" }, "gui");
    press("CLI をターミナルで開く");
    await Promise.resolve();
    await Promise.resolve();
    expect(reportFailure).toHaveBeenCalledWith(failure);
  });

  it("names the runtime rather than blaming it for everything", () => {
    renderPane({ code: "tmux_command_failed" });
    const said = notice();
    expect(`${said.summary}\n${said.detail ?? ""}`).toMatch(
      /操作を受け付けませんでした/,
    );
  });

  it("says nothing when the Agent has no failure, and stops when it clears", () => {
    const { rerender } = renderPane({ code: "agent_runtime_unavailable" });
    expect(pageNotices(PAGE)).toHaveLength(1);
    rerender(
      <InPage>
        <AgentPane
          holds={holdingAll(snapshotWith(undefined, "tui"))}
          activeKey="agent:agent-1"
          page="agent:agent-1"
          presentation="tui"
        />
      </InPage>,
    );
    expect(pageNotices(PAGE)).toEqual([]);
  });
});
