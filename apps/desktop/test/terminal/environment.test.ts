import { describe, expect, it } from "vitest";
import { notNested, terminalEnvironment } from "../../src/main/terminal/pty";

describe("the tmux client's environment", () => {
  it("describes the surface that actually exists, not the host's terminal", () => {
    const env = terminalEnvironment({
      TERM: "xterm-ghostty",
      COLORTERM: undefined,
      PATH: "/opt/tools/bin",
    });
    // The surface is DevHub's own whatever DevHub was launched from.
    expect(env.TERM).toBe("xterm-256color");
    expect(env.COLORTERM).toBe("truecolor");
    expect(env.PATH).toBe("/opt/tools/bin");
  });

  it("does not let a client believe it is nested in the parent's server", () => {
    const env = notNested({
      TMUX: "/tmp/tmux-501/default,123,0",
      TMUX_PANE: "%3",
    });
    expect(env.TMUX).toBeUndefined();
    expect(env.TMUX_PANE).toBeUndefined();
  });
});
