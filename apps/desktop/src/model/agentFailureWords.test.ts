import { describe, expect, it } from "vitest";
import { agentFailureLabel } from "./agentFailureWords.js";

describe("what a refusal about one Agent reads as", () => {
  it("lets a tmux refusal say the command and the reason, and nothing twice", () => {
    // The summary is the same sentence with the facts taken out, so the
    // detail stands alone rather than following it.
    expect(
      agentFailureLabel({
        code: "tmux_command_failed",
        detail: "tmux `kill-session` failed: can't find session: nope",
      }),
    ).toBe("tmux `kill-session` failed: can't find session: nope");
    expect(
      agentFailureLabel({
        code: "tmux_command_timed_out",
        detail: "tmux `list-sessions` did not answer within 8 s",
      }),
    ).toBe("tmux `list-sessions` did not answer within 8 s");
  });

  it("still says something when there is nothing tmux told it", () => {
    expect(agentFailureLabel({ code: "tmux_command_failed" })).toBe(
      "このエージェントのターミナルが操作を受け付けませんでした。",
    );
  });

  it("keeps both halves for a code whose detail adds something", () => {
    expect(
      agentFailureLabel({
        code: "agent_runtime_unavailable",
        detail: "DevHub could not find 'tmux' on PATH.",
      }),
    ).toBe(
      "このエージェントのターミナルに接続できませんでした。 DevHub could not find 'tmux' on PATH.",
    );
  });
});
