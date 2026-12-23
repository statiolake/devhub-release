import { describe, expect, it } from "vitest";
import {
  EXTENSION_RESTARTS,
  HELPER_RESTARTS,
  RestartBudget,
} from "./restartBudget.js";

describe("the restart rules", () => {
  it("are two: DevHub's own helpers end at the third death in a minute, an extension's processes at the sixth in three", () => {
    expect(HELPER_RESTARTS).toEqual({ restarts: 2, windowMs: 60_000 });
    expect(EXTENSION_RESTARTS).toEqual({ restarts: 5, windowMs: 180_000 });
  });
});

describe.each([
  ["DevHub's own helpers", HELPER_RESTARTS],
  ["an extension's processes", EXTENSION_RESTARTS],
])("the restarts of %s", (_whose, rule) => {
  it("are given as often as the rule says, and the next death is refused", () => {
    const budget = new RestartBudget(rule);
    for (let death = 0; death < rule.restarts; death += 1)
      expect(budget.take(death)).toBe(true);
    expect(budget.take(rule.restarts)).toBe(false);
    // A refused one is no restart: the first of them leaves the window alone.
    expect(budget.take(rule.windowMs)).toBe(true);
    expect(budget.take(rule.windowMs)).toBe(false);
  });

  it("say its last five lines after each death, and at the last that it stays down", () => {
    const budget = new RestartBudget(rule);
    for (let death = 0; death < rule.restarts; death += 1)
      expect(budget.died(0, "1\n2\n3\n4\n5\n6\n")).toEqual({
        again: true,
        rest: ": 2\n3\n4\n5\n6",
      });
    expect(budget.died(0)).toEqual({
      again: false,
      rest: `（再起動の上限に達しました: ${String(rule.windowMs / 60_000)} 分間に ${String(rule.restarts)} 回）`,
    });
  });

  it("are forgotten once the person started it again", () => {
    const budget = new RestartBudget(rule);
    for (let death = 0; death < rule.restarts; death += 1) budget.take(0);
    expect(budget.take(0)).toBe(false);
    budget.reset();
    expect(budget.take(0)).toBe(true);
  });
});
