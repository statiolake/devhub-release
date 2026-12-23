import { describe, expect, it } from "vitest";
import { agentFailureLabel, agentFailureSummary } from "./agentFailureWords.js";
import { bothRead } from "./refusal.js";

describe("what a refusal about one Agent reads as", () => {
  it("lets a tmux refusal say the command and the reason, and nothing twice", () => {
    // The summary is the same sentence with the facts taken out, so the
    // reason stands alone rather than following it.
    expect(
      agentFailureLabel({
        code: "tmux_command_failed",
        reason: bothRead(
          "tmux `kill-session` failed: can't find session: nope",
        ),
      }),
    ).toBe("tmux `kill-session` failed: can't find session: nope");
    expect(
      agentFailureLabel({
        code: "tmux_command_timed_out",
        reason: bothRead("tmux `list-sessions` did not answer within 8 s"),
      }),
    ).toBe("tmux `list-sessions` did not answer within 8 s");
  });

  it("still says something when there is nothing tmux told it", () => {
    expect(agentFailureLabel({ code: "tmux_command_failed" })).toBe(
      "このエージェントのターミナルが操作を受け付けませんでした。",
    );
  });

  it("says the summary once where the reason is the same sentence", () => {
    expect(
      agentFailureLabel({
        code: "workspace_unavailable",
        reason: {
          message: "chdir: EACCES",
          shown: agentFailureSummary("workspace_unavailable"),
        },
      }),
    ).toBe(agentFailureSummary("workspace_unavailable"));
  });

  it("keeps both halves for a code whose reason adds something, in the person's words", () => {
    expect(
      agentFailureLabel({
        code: "agent_runtime_unavailable",
        reason: {
          message: "DevHub could not find 'tmux' on PATH.",
          shown: "PATH に tmux が見つかりません。",
        },
      }),
    ).toBe(
      "このエージェントのターミナルに接続できませんでした。PATH に tmux が見つかりません。",
    );
  });
});
