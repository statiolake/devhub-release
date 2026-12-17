import { describe, expect, it } from "vitest";
import {
  BUILT_IN_CLI_DEFAULTS,
  claudeStarted,
  cliDefaultsOf,
  cliStartProblem,
  withCliDefaults,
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

describe("cliStartProblem", () => {
  it("accepts the built-in defaults", () => {
    expect(cliStartProblem("claude", BUILT_IN_CLI_DEFAULTS.claude)).toBe(
      undefined,
    );
    expect(cliStartProblem("codex", BUILT_IN_CLI_DEFAULTS.codex)).toBe(
      undefined,
    );
  });

  it("refuses a model that is not one word and an effort the CLI does not take", () => {
    expect(cliStartProblem("claude", { ...CLAUDE, model: "" })).toBe("model");
    expect(cliStartProblem("claude", { ...CLAUDE, model: "--resume" })).toBe(
      "model",
    );
    expect(cliStartProblem("claude", { ...CLAUDE, effort: "ultra" })).toBe(
      "effort",
    );
    expect(cliStartProblem("codex", { ...CODEX, effort: "ultra" })).toBe(
      undefined,
    );
    expect(cliStartProblem("codex", { ...CODEX, effort: "Hi gh" })).toBe(
      "effort",
    );
  });

  it("refuses a mode the CLI does not have", () => {
    expect(cliStartProblem("claude", { ...CLAUDE, mode: "full-access" })).toBe(
      "mode",
    );
    expect(cliStartProblem("codex", { ...CODEX, mode: "acceptEdits" })).toBe(
      "mode",
    );
    expect(cliStartProblem("codex", { ...CODEX, mode: "read-only" })).toBe(
      undefined,
    );
  });

  it("starts both CLIs in their Auto mode by default", () => {
    expect(BUILT_IN_CLI_DEFAULTS.claude.mode).toBe("auto");
    expect(BUILT_IN_CLI_DEFAULTS.codex.mode).toBe("auto");
  });
});

describe("claudeStarted", () => {
  it("reads the model and effort a command line starts Claude on", () => {
    expect(claudeStarted(["--model", "opus", "--effort=low"])).toEqual({
      model: "opus",
      effort: "low",
    });
    expect(claudeStarted(["--resume", "abc"])).toEqual({});
  });
});
