/**
 * A failure about one Agent, as its page's notice says it: its words, and
 * the remedies it offers, which main carries out (`answerAgentFailure`).
 */

import { aWorkspaceId, anAgentId, anAgentProfileId } from "./ids.testKit.js";
import { agentRow } from "../ipc/appShell.testKit.js";
import { agentProfileId } from "./ids.js";
import { describe, expect, it } from "vitest";
import type { AgentFailureStateWire, AgentWire } from "../ipc/appShell.js";
import {
  agentFailureKey,
  agentFailureNotice,
  isAgentFailureRemedy,
} from "./agentFailureNotice.js";
import { bothRead } from "./refusal.js";

function agent(more: Partial<AgentWire> = {}): AgentWire {
  return agentRow("agent-1", aWorkspaceId("workspace-1"), {
    name: "Codex 1",
    ordinal: 1,
    profile: {
      id: anAgentProfileId("codex"),
      kind: "codex",
      chosenModel: undefined,
    },
    drawn: { status: "error", unread: undefined },
    ...more,
  });
}

function said(failure: AgentFailureStateWire, more: Partial<AgentWire> = {}) {
  return agentFailureNotice(agent({ failure, ...more }), failure);
}

const labels = (failure: AgentFailureStateWire, more?: Partial<AgentWire>) =>
  said(failure, more).remedies.map((one) => one.label);
const remedies = (failure: AgentFailureStateWire, more?: Partial<AgentWire>) =>
  said(failure, more).remedies.map((one) => one.remedy);

describe("an Agent's failure notice", () => {
  it("is no error where the person did not let it start, and offers to ask again", () => {
    const reason = bothRead(
      "/srv/api を信頼しなかったため、始めませんでした。",
    );
    const more = { launch: { kind: "failed" as const } };
    const notice = said({ code: "declined", reason }, more);
    expect(notice).toMatchObject({
      level: "info",
      summary: "起動していない",
      detail: reason.shown,
    });
    expect(notice.remedies.map((one) => one.remedy)).toEqual([
      "start_again",
      "close",
    ]);
    expect(said({ code: "request_refused", reason }, more).level).toBe(
      undefined,
    );
  });

  it("is keyed by its Agent alone: a failure that changes updates it in place", () => {
    expect(agentFailureKey(anAgentId("agent-1"))).toBe("agent-failure:agent-1");
  });

  it("names the failure, then says what happened and the CLI's own words", () => {
    const notice = said({
      code: "agent_runtime_unavailable",
      reason: {
        message: "DevHub could not find 'tmux' on PATH.",
        shown: "PATH に tmux が見つかりません。",
      },
    });
    expect(notice.summary).toBe("エージェントのランタイムに接続できない");
    expect(notice.detail).toBe(
      "このエージェントのターミナルに接続できませんでした。\nPATH に tmux が見つかりません。",
    );
    // What an Agent is told of it is what 「詳細をコピー」 adds.
    expect(notice.technical).toBe("DevHub could not find 'tmux' on PATH.");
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
      "sign_in_terminal",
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
        {
          profile: {
            id: agentProfileId("antigravity"),
            kind: "acp",
            chosenModel: undefined,
          },
        },
      ),
    ).toEqual(["restart"]);
  });

  it("offers the CLI itself for a conversation DevHub cannot follow, and no Restart", () => {
    expect(remedies({ code: "conversation_protocol_mismatch" })).toEqual([
      "open_cli_in_terminal",
    ]);
    // One not moved over yet is moved again, its CLI running on meanwhile.
    expect(remedies({ code: "conversation_not_moved" })).toEqual([
      "start_again",
      "open_cli_in_terminal",
    ]);
    expect(labels({ code: "conversation_protocol_mismatch" })).toEqual([
      "CLI をターミナルで開く",
    ]);
  });

  it("offers no terminal for a CLI whose command to go on DevHub does not know", () => {
    expect(
      remedies(
        { code: "conversation_protocol_mismatch" },
        {
          profile: {
            id: agentProfileId("cursor"),
            kind: "cursor",
            chosenModel: undefined,
          },
        },
      ),
    ).toEqual([]);
  });

  it("follows a conversation its machine stopped again", () => {
    expect(remedies({ code: "conversation_failed", retryable: true })).toEqual([
      "follow_again",
      "open_cli_in_terminal",
    ]);
  });

  it("offers nothing for a failure of the terminal the person's own command runs in", () => {
    expect(
      remedies(
        { code: "tmux_session_conflict" },
        {
          presentation: "tui",
          profile: {
            id: agentProfileId("custom"),
            kind: "custom",
            chosenModel: undefined,
          },
        },
      ),
    ).toEqual([]);
  });

  it("launches again an Agent whose launch failed, or closes it", () => {
    for (const code of [
      "agent_runtime_unavailable",
      "machine_sign_in",
    ] as const)
      expect(
        remedies({ code }, { presentation: "tui", launch: { kind: "failed" } }),
      ).toEqual(["start_again", "close"]);
  });

  it("leaves a sign-in that waits to its machine's notice, and retries one that failed", () => {
    expect(
      remedies({
        code: "machine_sign_in",
        signIn: { kind: "waiting", host: "devbox", url: "https://x" },
      }),
    ).toEqual([]);
    const failed = said({
      code: "machine_sign_in",
      reason: bothRead("サインインが完了しませんでした。"),
      signIn: { kind: "failed", host: "devbox" },
    });
    expect(failed.remedies.map((one) => one.remedy)).toEqual(["start_again"]);
    expect(failed.detail).toContain("サインインが完了しませんでした。");
  });

  it("knows its remedies by name, and nothing else", () => {
    expect(isAgentFailureRemedy("restart")).toBe(true);
    expect(isAgentFailureRemedy("show")).toBe(false);
  });
});
