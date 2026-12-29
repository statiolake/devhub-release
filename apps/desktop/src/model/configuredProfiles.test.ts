import { anAgentProfileId } from "./ids.testKit.js";
import { claudeNamed } from "./configTables/agentProfiles.testKit.js";
import { describe, expect, it } from "vitest";

import { ORCHESTRATOR_LAUNCH_ID } from "./agentProfile.js";
import { defaultConfig } from "./config.js";
import {
  launchProfile,
  noSuchProfileWords,
  settingsProfile,
  switchChoices,
  switchProblem,
} from "./configuredProfiles.js";
const config = {
  ...defaultConfig(),
  agent_profiles: [
    claudeNamed(anAgentProfileId("own"), { hidden: true }),
    claudeNamed(anAgentProfileId("second")),
    claudeNamed(anAgentProfileId("quiet"), { hidden: true }),
    claudeNamed(anAgentProfileId("plain"), { bare: true }),
    claudeNamed(anAgentProfileId("codex"), { kind: "codex" }),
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
    expect(
      noSuchProfileWords("gone", [
        { id: anAgentProfileId("a") },
        { id: anAgentProfileId("b") },
      ]),
    ).toBe(
      "「gone」というエージェントプロファイルはありません。設定にあるプロファイルは a, b です。",
    );
    expect(noSuchProfileWords("gone", [])).toMatch(/は なし です。$/u);
  });
});

describe("a switch of profile", () => {
  const from = {
    id: anAgentProfileId("own"),
    kind: "claude",
    bare: false,
  } as const;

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
