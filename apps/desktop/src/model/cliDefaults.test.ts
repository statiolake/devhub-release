import { describe, expect, it } from "vitest";
import {
  ANTIGRAVITY_MODES,
  BUILT_IN_ANTIGRAVITY_START,
  BUILT_IN_CLI_DEFAULTS,
  CLI_MODES,
  CLI_NAMES,
  CODEX_MODES,
  cliDefaultsOf,
  STRICTEST_ANTIGRAVITY_MODE,
  STRICTEST_CLI_MODE,
  withCliDefaults,
  withRunsOn,
} from "./cliDefaults.js";

const CLAUDE = { model: "opus", effort: "high", mode: "auto" };
const CODEX = { model: "gpt-b", effort: "medium", mode: "auto" };

/** The overrides that start Codex in its Auto mode. */
const CODEX_AUTO = [
  "-c",
  'approval_policy="on-request"',
  "-c",
  'sandbox_mode="workspace-write"',
];

describe("withCliDefaults", () => {
  it("names Claude's model, effort and mode when the command line leaves them out", () => {
    expect(withCliDefaults("claude", ["--verbose"], CLAUDE)).toEqual([
      "--verbose",
      "--model",
      "opus",
      "--effort",
      "high",
      "--permission-mode",
      "auto",
    ]);
  });

  it("hands a profile's advisor on as --advisor, unless its arguments name one", () => {
    expect(
      withCliDefaults("claude", ["--verbose"], { ...CLAUDE, advisor: "opus" }),
    ).toEqual([
      "--verbose",
      "--advisor",
      "opus",
      "--model",
      "opus",
      "--effort",
      "high",
      "--permission-mode",
      "auto",
    ]);
    expect(
      withCliDefaults("claude", ["--advisor=fable"], {
        ...CLAUDE,
        advisor: "opus",
      }),
    ).toEqual([
      "--advisor=fable",
      "--model",
      "opus",
      "--effort",
      "high",
      "--permission-mode",
      "auto",
    ]);
  });

  it("keeps what the profile's own arguments name, in either spelling", () => {
    expect(
      withCliDefaults(
        "claude",
        ["--model=haiku", "--effort", "low", "--permission-mode=plan"],
        CLAUDE,
      ),
    ).toEqual(["--model=haiku", "--effort", "low", "--permission-mode=plan"]);
    expect(withCliDefaults("claude", ["--model", "haiku"], CLAUDE)).toEqual([
      "--model",
      "haiku",
      "--effort",
      "high",
      "--permission-mode",
      "auto",
    ]);
  });

  it("takes Claude's --dangerously-skip-permissions as the profile's own mode", () => {
    // Appended after it, --permission-mode would be the one the CLI reads.
    expect(
      withCliDefaults("claude", ["--dangerously-skip-permissions"], CLAUDE),
    ).toEqual([
      "--dangerously-skip-permissions",
      "--model",
      "opus",
      "--effort",
      "high",
    ]);
    expect(
      cliDefaultsOf("claude", ["--dangerously-skip-permissions"], CLAUDE).mode,
    ).toEqual({ value: "bypassPermissions", source: "profile" });
  });

  it("fills only the effort and mode of a start without a model (a resume)", () => {
    expect(
      withCliDefaults("claude", [], { effort: "high", mode: "auto" }),
    ).toEqual(["--effort", "high", "--permission-mode", "auto"]);
    expect(
      withCliDefaults("codex", [], { effort: "low", mode: "read-only" }),
    ).toEqual([
      "-c",
      'model_reasoning_effort="low"',
      "-c",
      'approval_policy="on-request"',
      "-c",
      'sandbox_mode="read-only"',
    ]);
  });

  it("puts Codex's as -c overrides before its arguments, keeping the profile's own", () => {
    expect(withCliDefaults("codex", ["--verbose"], CODEX)).toEqual([
      "-c",
      'model="gpt-b"',
      "-c",
      'model_reasoning_effort="medium"',
      ...CODEX_AUTO,
      "--verbose",
    ]);
    expect(
      withCliDefaults(
        "codex",
        ["-c", 'model="own"', "--config=model_reasoning_effort=high"],
        CODEX,
      ),
    ).toEqual([
      ...CODEX_AUTO,
      "-c",
      'model="own"',
      "--config=model_reasoning_effort=high",
    ]);
  });

  it("leaves Codex's mode to a profile that says anything of its approvals or sandbox", () => {
    for (const own of [
      ["--yolo"],
      ["--full-auto"],
      ["-s", "read-only"],
      ["--ask-for-approval=never"],
      ["-c", 'sandbox_mode="danger-full-access"'],
      ["-c", "approval_policy=untrusted"],
    ])
      expect(withCliDefaults("codex", own, CODEX)).toEqual([
        "-c",
        'model="gpt-b"',
        "-c",
        'model_reasoning_effort="medium"',
        ...own,
      ]);
  });

  it("reads a Codex profile's own mode as the preset its overrides are", () => {
    expect(
      cliDefaultsOf("codex", ["-c", 'sandbox_mode="read-only"'], CODEX).mode,
    ).toEqual({ value: "read-only", source: "profile" });
    expect(
      cliDefaultsOf("codex", ["-c", "approval_policy=never"], CODEX).mode,
    ).toEqual({ value: "full-access", source: "profile" });
    expect(cliDefaultsOf("codex", [], CODEX).mode).toEqual({
      value: "auto",
      source: "settings",
    });
  });
});

describe("a Codex profile's -m", () => {
  it("names its model, handed on as -c model= so the app-server starts on it too", () => {
    expect(withCliDefaults("codex", ["-m", "gpt-own"], CODEX)).toEqual([
      "-c",
      'model="gpt-own"',
      "-c",
      'model_reasoning_effort="medium"',
      ...CODEX_AUTO,
      "-m",
      "gpt-own",
    ]);
    expect(
      withCliDefaults("codex", ["--model=gpt-own"], {
        effort: "low",
        mode: "auto",
      }),
    ).toEqual([
      "-c",
      'model="gpt-own"',
      "-c",
      'model_reasoning_effort="low"',
      ...CODEX_AUTO,
      "--model=gpt-own",
    ]);
    expect(cliDefaultsOf("codex", ["-m", "gpt-own"], CODEX).model).toEqual({
      value: "gpt-own",
      source: "profile",
    });
  });
});

describe("cliDefaultsOf", () => {
  it("says the settings' value, or the profile's where its arguments name one", () => {
    expect(cliDefaultsOf("claude", ["--effort", "max"], CLAUDE)).toEqual({
      cli: "claude",
      model: { value: "opus", source: "settings" },
      effort: { value: "max", source: "profile" },
      mode: { value: "auto", source: "settings" },
    });
    expect(cliDefaultsOf("codex", ["-c", "model=bare"], CODEX).model).toEqual({
      value: "bare",
      source: "profile",
    });
  });
});

describe("the modes sessions start in", () => {
  it("starts both CLIs in their Auto mode by default", () => {
    expect(BUILT_IN_CLI_DEFAULTS.claude.mode).toBe("auto");
    expect(BUILT_IN_CLI_DEFAULTS.codex.mode).toBe("auto");
  });

  it("names a strictest mode for each, one of its own modes and not the one it starts in by default", () => {
    for (const cli of CLI_NAMES) {
      expect(CLI_MODES[cli].map((one) => one.id)).toContain(
        STRICTEST_CLI_MODE[cli],
      );
      expect(STRICTEST_CLI_MODE[cli], cli).not.toBe(
        BUILT_IN_CLI_DEFAULTS[cli].mode,
      );
    }
    // Codex's: its requests go to the person, in a sandbox that writes nothing.
    expect(
      CODEX_MODES.find((one) => one.id === STRICTEST_CLI_MODE.codex),
    ).toMatchObject({ approvalPolicy: "on-request", sandbox: "read-only" });
    expect(ANTIGRAVITY_MODES.map((one) => one.id)).toContain(
      STRICTEST_ANTIGRAVITY_MODE,
    );
    expect(STRICTEST_ANTIGRAVITY_MODE).not.toBe(
      BUILT_IN_ANTIGRAVITY_START.mode,
    );
  });
});

describe("withRunsOn", () => {
  it("is said once, in place of whatever the arguments named, in either form", () => {
    expect(
      withRunsOn(
        "claude",
        ["--model", "opus", "--verbose", "--model=opus[1m]"],
        "model",
        "haiku",
      ),
    ).toEqual(["--verbose", "--model", "haiku"]);
    expect(withRunsOn("claude", ["-x"], "effort", "high")).toEqual([
      "-x",
      "--effort",
      "high",
    ]);
    expect(
      withRunsOn(
        "codex",
        ["-m", "gpt-a", "--config=model=gpt-b", "-c", "x=1"],
        "model",
        "gpt-c",
      ),
    ).toEqual(["-c", 'model="gpt-c"', "-c", "x=1"]);
    expect(
      withRunsOn(
        "codex",
        ["-m", "gpt-a", "-c", "model_reasoning_effort=low"],
        "effort",
        "high",
      ),
    ).toEqual(["-c", 'model_reasoning_effort="high"', "-m", "gpt-a"]);
  });
});
