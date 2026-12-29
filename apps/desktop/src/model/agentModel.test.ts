import { anAgentProfileId } from "./ids.testKit.js";
import { describe, expect, it } from "vitest";
import {
  modelKindProblem,
  modelOf,
  modelOverride,
  modelProblem,
  switchedModel,
  withArgument,
  withModel,
} from "./agentModel.js";

describe("an Agent's model", () => {
  it("takes Claude's aliases and full ids, passed through, and nothing else", () => {
    for (const name of [
      "haiku",
      "sonnet",
      "opus",
      "fable",
      "claude-sonnet-4-5",
      "claude-opus-4-1[1m]",
      "us.anthropic.claude-sonnet-4-5-v1:0",
    ])
      expect(modelProblem(name)).toBeUndefined();
    for (const name of ["", "-p", "two words", "a\u0000b", "x".repeat(129)])
      expect(modelProblem(name)).toMatch(
        /--model にはモデル名を渡してください/u,
      );
  });

  it("replaces the profile's --model, in either spelling, and never adds a second", () => {
    expect(
      withModel(["--model", "opus", "--verbose", "--model=opus[1m]"], "haiku"),
    ).toEqual(["--verbose", "--model", "haiku"]);
    expect(withModel(["--permission-mode", "plan"], "sonnet")).toEqual([
      "--permission-mode",
      "plan",
      "--model",
      "sonnet",
    ]);
    const twice = withModel(withModel(["--model", "opus"], "haiku"), "sonnet");
    expect(twice.filter((arg) => arg === "--model")).toHaveLength(1);
    expect(modelOf(twice)).toBe("sonnet");
  });

  it("says a model only where it differs from the profile's own", () => {
    expect(modelOverride(["--model", "haiku"], ["--model", "opus"])).toBe(
      "haiku",
    );
    expect(modelOverride(["--model", "opus"], ["--model", "opus"])).toBe(
      undefined,
    );
    expect(modelOverride(["--model", "haiku"], [])).toBe("haiku");
    expect(modelOverride([], ["--model", "opus"])).toBeUndefined();
  });

  it("refuses every kind but Claude's", () => {
    expect(
      modelKindProblem("claude", anAgentProfileId("claude")),
    ).toBeUndefined();
    expect(modelKindProblem("codex", anAgentProfileId("codex"))).toMatch(
      /--model は Claude のプロファイル用です。'codex' は codex を動かし/u,
    );
    expect(modelKindProblem("custom", anAgentProfileId("shell"))).toMatch(
      /'shell' は custom を動かし/u,
    );
  });
});

describe("the model a switch of profile goes on on", () => {
  it("is the new profile's own --model, else DevHub's default, never the one the session ran on", () => {
    expect(switchedModel("claude", ["--model", "sonnet"], "opus")).toBe(
      "sonnet",
    );
    expect(switchedModel("claude", ["--model=haiku"], "opus")).toBe("haiku");
    // A profile that names none: the default, named, so the resumed
    // session does not stay on its transcript's model.
    expect(switchedModel("claude", [], "opus")).toBe("opus");
    // Another CLI's: DevHub names none.
    expect(switchedModel("codex", ["-m", "gpt"], "opus")).toBeUndefined();
  });
});

describe("an argument set", () => {
  it("is said once, in place of the one there was, in either form", () => {
    expect(withArgument(["--effort=low", "-x"], "--effort", "high")).toEqual([
      "--effort",
      "high",
      "-x",
    ]);
    expect(withArgument(["-x"], "--effort", "high")).toEqual([
      "-x",
      "--effort",
      "high",
    ]);
  });
});
