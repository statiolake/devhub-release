import { describe, expect, it } from "vitest";
import {
  CMD_DEFAULT_EVERY_MS,
  GateConditionError,
  conditionFrom,
  conditionShort,
  conditionWords,
  isPerson,
  itemConditionMet,
  parseGateCondition,
  parseSatisfier,
  satisfierFrom,
  satisfierWords,
  type GateCondition,
} from "./gateConditions.js";

const time = (text: string) => Date.parse(text);
const condition = (text: string): GateCondition =>
  parseGateCondition(text, time);
const read = condition;

describe("a gate's conditions (task gate new --until)", () => {
  it("reads every item kind, by owner/repo#N or URL, as its canonical URL", () => {
    expect(condition("issue-closed:acme/web#123")).toEqual({
      kind: "issue-closed",
      item: "https://github.com/acme/web/issues/123",
    });
    expect(
      condition("issue-reopened:https://github.com/acme/web/issues/9#x"),
    ).toEqual({
      kind: "issue-reopened",
      item: "https://github.com/acme/web/issues/9",
    });
    for (const kind of [
      "pr-merged",
      "pr-closed",
      "pr-approved",
      "checks-passed",
      "checks-failed",
    ])
      expect(condition(`${kind}:acme/web#7`)).toEqual({
        kind,
        item: "https://github.com/acme/web/pull/7",
      });
    expect(
      condition("pr-merged:https://github.com/acme/web/pull/7/files"),
    ).toEqual({
      kind: "pr-merged",
      item: "https://github.com/acme/web/pull/7",
    });
  });

  it("reads a command with its interval, a time, and a party's word", () => {
    expect(condition("cmd:'curl -fsS https://x/health' every=15m")).toEqual({
      kind: "cmd",
      command: "curl -fsS https://x/health",
      everyMs: 15 * 60_000,
    });
    expect(condition("cmd:test -f /tmp/done")).toEqual({
      kind: "cmd",
      command: "test -f /tmp/done",
      everyMs: CMD_DEFAULT_EVERY_MS,
    });
    expect(read("time:2026-11-20T09:00")).toEqual({
      kind: "time",
      at: Date.parse("2026-11-20T09:00"),
    });
    expect(read("external:'Bob の返事'")).toEqual({
      kind: "external",
      what: "Bob の返事",
    });
  });

  it("refuses what does not read, naming every kind it takes", () => {
    const refused = (text: string) => {
      try {
        read(text);
      } catch (error) {
        expect(error).toBeInstanceOf(GateConditionError);
        return (error as Error).message;
      }
      throw new Error(`${text} was taken`);
    };
    expect(refused("deploy-done:x")).toMatch(
      /not a gate condition\. It takes issue-closed:, issue-reopened:, pr-merged:, pr-closed:, pr-approved:, checks-passed:, checks-failed:, cmd:, time:, external:/u,
    );
    // Another task is an edge, not a condition.
    expect(refused("task-done:7")).toMatch(/an edge of the plan: task after/u);
    expect(refused("external:")).toMatch(/says what is waited for/u);
    expect(refused("issue-closed:")).toMatch(/needs an item/u);
    expect(refused("issue-closed:web#1")).toMatch(
      /not an Issue or a pull request/u,
    );
    expect(refused("pr-merged:https://github.com/acme/web/issues/3")).toMatch(
      /is an Issue, not a pull request/u,
    );
    expect(refused("cmd:true every=30s")).toMatch(/at least 1m/u);
    expect(refused("cmd:true every=soon")).toMatch(/not a duration/u);
    expect(refused("cmd:''")).toMatch(/needs a command/u);
  });

  it("says each the way a line and the card do", () => {
    expect(conditionWords(condition("issue-closed:acme/web#123"))).toBe(
      "issue-closed acme/web#123",
    );
    expect(conditionShort(condition("issue-closed:acme/web#123"))).toBe(
      "#123 が閉じたら",
    );
    expect(conditionShort(condition("checks-passed:acme/web#7"))).toBe(
      "#7 の checks が通ったら",
    );
    expect(conditionWords(condition("cmd:'make check' every=2h"))).toBe(
      "cmd 'make check' every=2h",
    );
  });

  it("reads lane-left: an Issue by owner/repo#N, a pull request by its URL; said with its lane", () => {
    expect(condition("lane-left:acme/web#123")).toEqual({
      kind: "lane-left",
      item: "https://github.com/acme/web/issues/123",
    });
    expect(condition("lane-left:https://github.com/acme/web/pull/9")).toEqual({
      kind: "lane-left",
      item: "https://github.com/acme/web/pull/9",
    });
    const parked: GateCondition = {
      kind: "lane-left",
      item: "https://github.com/acme/web/issues/123",
      lane: "ほぼ完了",
    };
    expect(conditionShort(parked)).toBe("#123 が「ほぼ完了」から外れたら");
    expect(conditionWords(parked)).toBe("lane-left acme/web#123 (ほぼ完了)");
    expect(conditionFrom(JSON.parse(JSON.stringify(parked)))).toEqual(parked);
    expect(() => condition("lane-left:")).toThrow(GateConditionError);
  });

  it("is met by the item's facts as read, and never by facts not read", () => {
    const open = { state: "open" as const, review: "none", checks: "pending" };
    const cases: [GateCondition["kind"], object, boolean][] = [
      ["issue-closed", { state: "closed" }, true],
      ["issue-closed", open, false],
      ["issue-reopened", open, true],
      ["issue-reopened", { state: "closed" }, false],
      ["pr-merged", { state: "merged" }, true],
      ["pr-merged", { state: "closed" }, false],
      ["pr-closed", { state: "closed" }, true],
      ["pr-closed", { state: "merged" }, false],
      ["pr-approved", { ...open, review: "approved" }, true],
      ["pr-approved", open, false],
      ["checks-passed", { ...open, checks: "passing" }, true],
      ["checks-failed", { ...open, checks: "failing" }, true],
      ["checks-failed", { ...open, checks: "pending" }, false],
    ];
    for (const [kind, facts, met] of cases)
      expect({
        kind,
        facts,
        met: itemConditionMet(kind as never, facts as never),
      }).toEqual({
        kind,
        facts,
        met,
      });
    expect(itemConditionMet("issue-closed", undefined)).toBe(false);
  });

  it("is read back from the file, and what does not read is left out", () => {
    const kept = [
      condition("issue-closed:acme/web#123"),
      condition("cmd:'make check' every=5m"),
      condition("time:2026-11-20T09:00"),
      condition("external:'Bob'"),
    ];
    for (const one of kept)
      expect(conditionFrom(JSON.parse(JSON.stringify(one)))).toEqual(one);
    expect(conditionFrom({ kind: "nope" })).toBeUndefined();
    expect(
      conditionFrom({ kind: "cmd", command: "x", everyMs: 1 }),
    ).toBeUndefined();
    expect(conditionFrom({ kind: "task-done", task: 7 })).toBeUndefined();
  });

  it("names who satisfies a gate: a task, an agent, a party, the clock", () => {
    expect(parseSatisfier("task=7")).toEqual({ kind: "task", task: 7 });
    expect(parseSatisfier("#7")).toEqual({ kind: "task", task: 7 });
    expect(parseSatisfier("agent=1a2b3c4d")).toEqual({
      kind: "agent",
      agentId: "1a2b3c4d",
    });
    expect(parseSatisfier("clock")).toEqual({ kind: "clock" });
    const party = parseSatisfier("human: review");
    expect(party).toEqual({ kind: "party", name: "human: review" });
    expect(isPerson(party)).toBe(true);
    expect(isPerson(parseSatisfier("upstream maintainer"))).toBe(false);
    expect(() => parseSatisfier("  ")).toThrow(/--by names who satisfies/u);
    expect(satisfierWords({ kind: "task", task: 7 })).toBe("task=7");
    expect(satisfierFrom(JSON.parse(JSON.stringify(party)))).toEqual(party);
    expect(satisfierFrom({ kind: "party", name: "" })).toBeUndefined();
  });
});
