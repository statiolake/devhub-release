import { describe, expect, it } from "vitest";
import {
  BUILT_IN_CLI_DEFAULTS,
  claudeStarted,
  cliDefaultsOf,
  cliStartProblem,
  withCliDefaults,
} from "./cliDefaults.js";

const CLAUDE = { model: "opus", effort: "high" };
const CODEX = { model: "gpt-b", effort: "medium" };

describe("withCliDefaults", () => {
  it("names Claude's model and effort when the command line leaves them out", () => {
    expect(withCliDefaults("claude", ["--verbose"], CLAUDE)).toEqual([
      "--verbose",
      "--model",
      "opus",
      "--effort",
      "high",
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
    ]);
    expect(
      withCliDefaults("claude", ["--advisor=fable"], {
        ...CLAUDE,
        advisor: "opus",
      }),
    ).toEqual(["--advisor=fable", "--model", "opus", "--effort", "high"]);
  });

  it("keeps what the profile's own arguments name, in either spelling", () => {
    expect(
      withCliDefaults("claude", ["--model=haiku", "--effort", "low"], CLAUDE),
    ).toEqual(["--model=haiku", "--effort", "low"]);
    expect(withCliDefaults("claude", ["--model", "haiku"], CLAUDE)).toEqual([
      "--model",
      "haiku",
      "--effort",
      "high",
    ]);
  });

  it("fills only the effort of a start without a model (a resume)", () => {
    expect(withCliDefaults("claude", [], { effort: "high" })).toEqual([
      "--effort",
      "high",
    ]);
  });

  it("puts Codex's as -c overrides before its arguments, keeping the profile's own", () => {
    expect(withCliDefaults("codex", ["--yolo"], CODEX)).toEqual([
      "-c",
      'model="gpt-b"',
      "-c",
      'model_reasoning_effort="medium"',
      "--yolo",
    ]);
    expect(
      withCliDefaults(
        "codex",
        ["-c", 'model="own"', "--config=model_reasoning_effort=high"],
        CODEX,
      ),
    ).toEqual(["-c", 'model="own"', "--config=model_reasoning_effort=high"]);
  });
});

describe("a Codex profile's -m", () => {
  it("names its model, handed on as -c model= so the app-server starts on it too", () => {
    expect(withCliDefaults("codex", ["-m", "gpt-own"], CODEX)).toEqual([
      "-c",
      'model="gpt-own"',
      "-c",
      'model_reasoning_effort="medium"',
      "-m",
      "gpt-own",
    ]);
    expect(
      withCliDefaults("codex", ["--model=gpt-own"], { effort: "low" }),
    ).toEqual([
      "-c",
      'model="gpt-own"',
      "-c",
      'model_reasoning_effort="low"',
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
    expect(cliStartProblem("claude", { model: "", effort: "high" })).toBe(
      "model",
    );
    expect(
      cliStartProblem("claude", { model: "--resume", effort: "high" }),
    ).toBe("model");
    expect(cliStartProblem("claude", { model: "opus", effort: "ultra" })).toBe(
      "effort",
    );
    expect(cliStartProblem("codex", { model: "gpt-b", effort: "ultra" })).toBe(
      undefined,
    );
    expect(cliStartProblem("codex", { model: "gpt-b", effort: "Hi gh" })).toBe(
      "effort",
    );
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
