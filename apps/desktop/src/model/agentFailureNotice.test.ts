/**
 * A failure about one Agent, as its page's notice says it: its words, and
 * the remedies it offers, which main carries out (`answerAgentFailure`).
 */

import { describe, expect, it } from "vitest";
import type { AgentFailureStateWire, AgentWire } from "../ipc/appShell.js";
import {
  ON_SDK_TERMINAL,
  agentFailureKey,
  agentFailureNotice,
  isAgentFailureRemedy,
} from "./agentFailureNotice.js";

function agent(more: Partial<AgentWire> = {}): AgentWire {
  return {
    id: "agent-1",
    workspaceId: "workspace-1",
    displayName: "Codex 1",
    ordinal: 1,
    profileId: "codex",
    profileKind: "codex",
    presentation: "gui",
    status: "error",
    runtimeHealth: "healthy",
    controlState: { kind: "running" },
    unread: undefined,
    activity: undefined,
    injection: { kind: "idle" },
    ...more,
  } as unknown as AgentWire;
}

function said(failure: AgentFailureStateWire, more: Partial<AgentWire> = {}) {
  return agentFailureNotice(agent({ failure, ...more }), failure);
}

const labels = (failure: AgentFailureStateWire, more?: Partial<AgentWire>) =>
  said(failure, more).remedies.map((one) => one.label);
const remedies = (failure: AgentFailureStateWire, more?: Partial<AgentWire>) =>
  said(failure, more).remedies.map((one) => one.remedy);

describe("an Agent's failure notice", () => {
  it("is keyed by its Agent alone: a failure that changes updates it in place", () => {
    expect(agentFailureKey("agent-1")).toBe("agent-failure:agent-1");
  });

  it("names the failure, then says what happened and the CLI's own words", () => {
    const notice = said({
      code: "agent_runtime_unavailable",
      detail: "DevHub could not find 'tmux' on PATH.",
    });
    expect(notice.summary).toBe("エージェントのランタイムに接続できない");
    expect(notice.detail).toBe(
      "このエージェントのターミナルに接続できませんでした。\nDevHub could not find 'tmux' on PATH.",
    );
  });

  it("offers no button to show the Agent: it is in the Agent's own pane", () => {
    expect(labels({ code: "conversation_refused" })).not.toContain(
      "Codex 1 を表示",
    );
  });
});

describe("what a failure's notice offers", () => {
  it("restarts the session of a GUI Agent its CLI stopped, and a terminal to sign in on", () => {
    expect(remedies({ code: "conversation_not_signed_in" })).toEqual([
      "restart",
      "open_terminal",
    ]);
    expect(labels({ code: "conversation_not_signed_in" })).toEqual([
      "再試行",
      "ターミナルを開いてサインイン",
    ]);
  });

  it("offers an ACP agent no terminal to sign in on: its command is a protocol server", () => {
    expect(
      remedies(
        { code: "conversation_not_signed_in" },
        { profileId: "antigravity", profileKind: "acp" },
      ),
    ).toEqual(["restart"]);
  });

  it("carries a conversation DevHub cannot follow on in a terminal, and no Restart", () => {
    expect(remedies({ code: "conversation_protocol_mismatch" })).toEqual([
      "continue_in_terminal",
    ]);
  });

  it("says why the terminal is not offered while the Agent is on the API key", () => {
    const notice = said(
      { code: "conversation_refused" },
      { billingVia: "api_switch" },
    );
    expect(notice.remedies.map((one) => one.remedy)).not.toContain(
      "continue_in_terminal",
    );
    expect(notice.detail).toContain(ON_SDK_TERMINAL);
    expect(ON_SDK_TERMINAL).toMatch(/サブスクリプション/u);
  });

  it("follows a conversation its machine stopped again", () => {
    expect(remedies({ code: "conversation_failed", retryable: true })).toEqual([
      "follow_again",
      "continue_in_terminal",
    ]);
  });

  it("offers nothing for a terminal Agent's own failures", () => {
    expect(
      remedies({ code: "tmux_session_conflict" }, { presentation: "tui" }),
    ).toEqual([]);
  });

  it("starts again an Agent whose start failed", () => {
    expect(
      remedies(
        { code: "agent_runtime_unavailable", notStarted: true },
        { presentation: "tui" },
      ),
    ).toEqual(["start_again"]);
  });

  it("leaves a sign-in that waits to its machine's notice, and retries one that failed", () => {
    expect(
      remedies({
        code: "machine_sign_in",
        signIn: { state: "waiting", host: "devbox", url: "https://x" },
      }),
    ).toEqual([]);
    const failed = said({
      code: "machine_sign_in",
      signIn: { state: "failed", host: "devbox", reason: "cancelled" },
    });
    expect(failed.remedies.map((one) => one.remedy)).toEqual(["start_again"]);
    expect(failed.detail).toContain("cancelled");
  });

  it("knows its remedies by name, and nothing else", () => {
    expect(isAgentFailureRemedy("restart")).toBe(true);
    expect(isAgentFailureRemedy("show")).toBe(false);
  });
});
