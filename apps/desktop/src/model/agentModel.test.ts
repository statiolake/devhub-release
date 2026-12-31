import { anAgentProfileId } from "./ids.testKit.js";
import { describe, expect, it } from "vitest";
import {
  effortProblem,
  modelProblem,
  profileRunsOn,
  runsOnProblems,
  startedOn,
  switchedOver,
} from "./agentModel.js";
import { BUILT_IN_CLI_DEFAULTS } from "./cliDefaults.js";

describe("a model's and an effort's name", () => {
  it("is one word the CLI is left to know", () => {
    for (const name of [
      "haiku",
      "claude-opus-4-1[1m]",
      "us.anthropic.claude-sonnet-4-5-v1:0",
      "gpt-6.3-astra",
    ])
      expect(modelProblem(name)).toBeUndefined();
    for (const name of ["", "-p", "two words", "a\u0000b", "x".repeat(129)])
      expect(modelProblem(name)).toMatch(
        /--model にはモデル名を渡してください/u,
      );
    expect(effortProblem("xhigh")).toBeUndefined();
    for (const name of ["", "High", "-e", "a b"])
      expect(effortProblem(name)).toMatch(/--effort には/u);
  });
});

describe("a start's model and effort", () => {
  const claude = { id: anAgentProfileId("claude"), kind: "claude" } as const;
  const codex = { id: anAgentProfileId("codex"), kind: "codex" } as const;
  const agy = { id: anAgentProfileId("agy"), kind: "acp" } as const;
  const profiles = [
    { ...claude, model: "opus", effort: "medium" },
    { ...codex, model: "gpt-6.2-sol", effort: "medium" },
    agy,
  ];

  it("are taken by Claude and Codex alike", () => {
    for (const [profile, asked] of [
      [claude, { model: "haiku", effort: "max" }],
      [codex, { model: "gpt-6.3-astra", effort: "low" }],
      [codex, { model: "my-provider/model" }],
      [agy, {}],
    ] as const)
      expect(runsOnProblems(profile, asked, profiles)).toEqual([]);
  });

  it("are refused where they cannot be right, with what to name instead", () => {
    expect(runsOnProblems(codex, { model: "opus" }, profiles)).toEqual([
      "モデル opus は Claude Code のものなので、Codex のプロファイル「codex」では使えません。Codex のモデルを指定するか、--profile を Claude Code のものに変えてください: claude (opus、medium)",
    ]);
    expect(
      runsOnProblems(claude, { model: "gpt-6.3", effort: "turbo" }, profiles),
    ).toEqual([
      "モデル gpt-6.3 は Codex のものなので、Claude Code のプロファイル「claude」では使えません。Claude Code のモデルを指定するか、--profile を Codex のものに変えてください: codex (gpt-6.2-sol、medium)",
      "effort turbo は Claude Code にありません。--effort には low、medium、high、xhigh、max のどれかを指定してください",
    ]);
    expect(
      runsOnProblems(agy, { model: "x", effort: "low" }, profiles),
    ).toEqual([
      "プロファイル「agy」(acp) では --model と --effort を指定できません。--model と --effort を外せば、プロファイルの設定どおりに始まります。指定できるのは Claude Code と Codex のプロファイルです: claude (opus、medium)、codex (gpt-6.2-sol、medium)",
    ]);
  });

  it("are the profile's arguments', else DevHub's default", () => {
    const starts = BUILT_IN_CLI_DEFAULTS;
    expect(
      profileRunsOn({ kind: "codex", args: ["-m", "gpt-6.3-astra"] }, starts),
    ).toEqual({ model: "gpt-6.3-astra", effort: starts.codex.effort });
    expect(profileRunsOn({ kind: "acp", args: [] }, starts)).toEqual({});
    expect(switchedOver({ kind: "claude", args: [] }, starts)).toEqual({
      model: { name: starts.claude.model, chosen: false },
      effort: { name: starts.claude.effort, chosen: false },
    });
    expect(startedOn({ kind: "claude", args: ["--effort=low"] })).toEqual({
      effort: "low",
    });
  });
});
