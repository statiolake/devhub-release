import { describe, expect, it } from "vitest";
import {
  goalActions,
  goalArgsOf,
  goalFacts,
  goalLine,
  goalRefused,
  goalRequestOf,
  type AgentGoal,
  type GoalControls,
} from "./goal.js";

const CODEX: GoalControls = { by: "cli", pause: true, budget: true };
const CLAUDE: GoalControls = { by: "cli", pause: false, budget: false };

const DEVHUB: GoalControls = { by: "devhub", pause: true, budget: false };

const GOAL: AgentGoal = {
  objective: "ship it",
  status: "active",
  tokensUsed: 1200,
  tokenBudget: undefined,
  timeUsedSeconds: 75,
  checks: undefined,
  lastReason: undefined,
};

describe("a /goal line", () => {
  it("is read only as the message's first word", () => {
    expect(goalArgsOf("/goal ship it")).toBe("ship it");
    expect(goalArgsOf("  /goal")).toBe("");
    expect(goalArgsOf("/goals ship")).toBeUndefined();
    expect(goalArgsOf("see /goal ship")).toBeUndefined();
  });

  it("asks to set the objective, or to clear, pause or resume it", () => {
    expect(goalRequestOf("  ship it  ", CODEX)).toEqual({
      request: { action: "set", objective: "ship it", tokenBudget: undefined },
    });
    expect(goalRequestOf("CLEAR", CLAUDE)).toEqual({
      request: { action: "clear" },
    });
    expect(goalRequestOf("pause", CODEX)).toEqual({
      request: { action: "pause" },
    });
    expect(goalRequestOf("resume", CODEX)).toEqual({
      request: { action: "resume" },
    });
  });

  it("takes a token budget before the objective", () => {
    expect(goalRequestOf("--budget 50000 ship it", CODEX)).toEqual({
      request: { action: "set", objective: "ship it", tokenBudget: 50000 },
    });
    expect(goalRequestOf("--budget=50000 ship it", CODEX)).toEqual({
      request: { action: "set", objective: "ship it", tokenBudget: 50000 },
    });
    expect(goalRequestOf("--budget 0 ship", CODEX).refused).toBeDefined();
    expect(goalRequestOf("--budget 5k ship", CODEX).refused).toBeDefined();
    expect(goalRequestOf("--budget 500", CODEX).refused).toBeDefined();
    expect(goalRequestOf("--budget", CODEX).refused).toBeDefined();
  });

  it("refuses what the CLI's goal does not take, saying why", () => {
    expect(goalRequestOf("", CODEX).refused).toContain("/goal");
    expect(goalRequestOf("pause", CLAUDE).refused).toContain("/goal clear");
    expect(goalRequestOf("--budget 9 ship", CLAUDE).refused).toBeDefined();
    expect(goalRefused({ action: "resume" }, CLAUDE)).toBeDefined();
    expect(
      goalRefused(
        { action: "set", objective: "x", tokenBudget: undefined },
        CLAUDE,
      ),
    ).toBeUndefined();
  });

  it("is written back as the person would type it", () => {
    expect(goalLine({ action: "clear" })).toBe("/goal clear");
    expect(
      goalLine({ action: "set", objective: "ship it", tokenBudget: undefined }),
    ).toBe("/goal ship it");
    expect(
      goalLine({ action: "set", objective: "ship it", tokenBudget: 10 }),
    ).toBe("/goal --budget 10 ship it");
  });
});

describe("a goal's buttons", () => {
  it("offer pause while it is pursued, resume while it waits, and clear always", () => {
    expect(goalActions(GOAL, CODEX)).toEqual(["pause", "clear"]);
    expect(goalActions({ ...GOAL, status: "paused" }, CODEX)).toEqual([
      "resume",
      "clear",
    ]);
    expect(goalActions({ ...GOAL, status: "complete" }, CODEX)).toEqual([
      "clear",
    ]);
    expect(goalActions(GOAL, CLAUDE)).toEqual(["clear"]);
  });

  it("follow a check of DevHub's: paused under it, gone on with where it failed, over at the last", () => {
    expect(goalActions({ ...GOAL, status: "checking" }, DEVHUB)).toEqual([
      "pause",
      "clear",
    ]);
    for (const status of ["check-waiting", "check-failed"] as const)
      expect(goalActions({ ...GOAL, status }, DEVHUB)).toEqual([
        "resume",
        "clear",
      ]);
    expect(goalActions({ ...GOAL, status: "check-limited" }, DEVHUB)).toEqual([
      "clear",
    ]);
  });
});

describe("a goal's facts", () => {
  it("say what it spent, and how often a check found it unmet until it is met", () => {
    const facts = (over: Partial<AgentGoal>, controls = CODEX) =>
      goalFacts(
        { ...GOAL, tokensUsed: undefined, timeUsedSeconds: undefined, ...over },
        controls,
        0,
      );
    expect(facts({})).toBeUndefined();
    expect(facts({ checks: 3 })).toBe("3 回の確認で未達");
    expect(facts({ checks: 3 }, DEVHUB)).toBe("DevHub が 3 回確認して未達");
    expect(facts({ checks: 3, status: "complete" }, DEVHUB)).toBe(
      "DevHub が確認",
    );
  });
});
