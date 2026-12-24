import { describe, expect, it } from "vitest";

import { ORCHESTRATOR_LAUNCH_ID } from "./agentProfile.js";
import { defaultConfig } from "./config.js";
import type { ConfiguredAgentProfile } from "./configTables/agentProfiles.js";
import {
  launchProfile,
  noSuchProfileWords,
  settingsProfile,
  switchChoices,
  switchProblem,
} from "./configuredProfiles.js";

const profile = (
  id: string,
  more: Partial<ConfiguredAgentProfile> = {},
): ConfiguredAgentProfile => ({
  id,
  display_name: id,
  kind: "claude",
  command: id,
  args: [],
  env: {},
  secret_env: {},
  ...more,
});
const config = {
  ...defaultConfig(),
  agent_profiles: [
    profile("own", { hidden: true }),
    profile("second"),
    profile("quiet", { hidden: true }),
    profile("plain", { bare: true }),
    profile("codex", { kind: "codex" }),
  ],
};

describe("a profile by its id", () => {
  it("is one of the settings' for whoever names it, and the Orchestrator's own too for a launch", () => {
    expect(settingsProfile(config, "quiet")?.id).toBe("quiet");
    expect(settingsProfile(config, ORCHESTRATOR_LAUNCH_ID)).toBeUndefined();
    expect(launchProfile(config, "quiet")?.id).toBe("quiet");
    expect(launchProfile(config, ORCHESTRATOR_LAUNCH_ID)?.command).toBe("own");
    expect(launchProfile(config, "gone")).toBeUndefined();
  });

  it("is said not to be there in one sentence, with those there are when they help", () => {
    expect(noSuchProfileWords("gone")).toBe(
      "「gone」というエージェントプロファイルはありません。",
    );
    expect(noSuchProfileWords("gone", [{ id: "a" }, { id: "b" }])).toBe(
      "「gone」というエージェントプロファイルはありません。設定にあるプロファイルは a, b です。",
    );
    expect(noSuchProfileWords("gone", [])).toMatch(/は なし です。$/u);
  });
});

describe("a switch of profile", () => {
  const from = { id: "own", kind: "claude", bare: false } as never;

  it("is to one of the same CLI with the same tools, a hidden one by name alone", () => {
    const problems = config.agent_profiles.map((one) =>
      switchProblem(from, one),
    );
    expect(problems).toEqual([undefined, undefined, undefined, "tools", "cli"]);
    expect(switchChoices(config, from).map((one) => one.id)).toEqual([
      "own",
      "second",
    ]);
  });
});
