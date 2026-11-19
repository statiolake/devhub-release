import { describe, expect, it } from "vitest";
import {
  CMD_DEFAULT_EVERY_MS,
  GateConditionError,
  changeWords,
  conditionUrls,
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
  it("reads changed: and the checks, by owner/repo#N or URL, as its canonical URL", () => {
    expect(condition("changed:acme/web#123")).toEqual({
      kind: "changed",
      item: "https://github.com/acme/web/issues/123",
    });
    expect(
      condition("changed:https://github.com/acme/web/pull/7/files"),
    ).toEqual({ kind: "changed", item: "https://github.com/acme/web/pull/7" });
    for (const kind of ["checks-passed", "checks-failed"])
      expect(condition(`${kind}:acme/web#7`)).toEqual({
        kind,
        item: "https://github.com/acme/web/pull/7",
      });
  });

  it("refuses the old one-outcome kinds, and reads them back from the file as changed:", () => {
    for (const kind of [
      "issue-closed",
      "issue-reopened",
      "pr-merged",
      "pr-closed",
      "pr-approved",
    ]) {
      expect(() => condition(`${kind}:acme/web#7`)).toThrow(
        new RegExp(
          `${kind}: is gone\\. An Issue or a pull request is waited on by changed:<item>`,
          "u",
        ),
      );
      expect(
        conditionFrom({ kind, item: "https://github.com/acme/web/pull/7" }),
      ).toEqual({
        kind: "changed",
        item: "https://github.com/acme/web/pull/7",
      });
    }
  });

  it("says what changed between two readings, and nothing when nothing did", () => {
    const before = {
      state: "open",
      updatedAt: "2026-11-18T10:00:00Z",
      review: "review_required",
      unresolved: 0,
      checks: "pending",
      assignees: ["me"],
      lanes: ["acme/7: In Progress"],
    };
    const pr = "https://github.com/acme/web/pull/9";
    expect(changeWords(pr, before, before)).toBeUndefined();
    expect(
      changeWords(pr, before, {
        ...before,
        review: "changes_requested",
        unresolved: 2,
      }),
    ).toBe("PR #9: レビュー レビュー待ち→変更要求、未解決 0→2");
    expect(changeWords(pr, before, { ...before, state: "merged" })).toBe(
      "PR #9: 状態 open→merged",
    );
    expect(
      changeWords(pr, before, { ...before, lanes: ["acme/7: Done"] }),
    ).toBe("PR #9: レーン acme/7: In Progress→acme/7: Done");
    expect(
      changeWords(pr, before, { ...before, assignees: ["me", "bob"] }),
    ).toBe("PR #9: アサイン me→me,bob");
    expect(
      changeWords("https://github.com/acme/web/issues/3", before, {
        ...before,
        updatedAt: "2026-11-18T11:00:00Z",
      }),
    ).toBe("Issue #3: 更新あり (コメント・コミット・ラベルなど)");
    const kept = { kind: "changed" as const, item: pr, since: before };
    expect(conditionFrom(JSON.parse(JSON.stringify(kept)))).toEqual(kept);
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
      /not a gate condition\. It takes changed:, checks-passed:, checks-failed:, cmd:, time:, external:, lane-left:/u,
    );
    // Another task is an edge, not a condition.
    expect(refused("task-done:7")).toMatch(/an edge of the plan: task after/u);
    expect(refused("external:")).toMatch(/says what is waited for/u);
    expect(refused("changed:")).toMatch(/needs an item/u);
    expect(refused("changed:web#1")).toMatch(/not an Issue or a pull request/u);
    expect(
      refused("checks-passed:https://github.com/acme/web/issues/3"),
    ).toMatch(/is an Issue, not a pull request/u);
    expect(refused("cmd:true every=30s")).toMatch(/at least 1m/u);
    expect(refused("cmd:true every=soon")).toMatch(/not a duration/u);
    expect(refused("cmd:''")).toMatch(/needs a command/u);
  });

  it("says each the way a line and the card do", () => {
    expect(conditionWords(condition("changed:acme/web#123"))).toBe(
      "changed acme/web#123",
    );
    expect(conditionShort(condition("changed:acme/web#123"))).toBe(
      "#123 が変わったら",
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
      ["checks-passed", { ...open, checks: "passing" }, true],
      ["checks-passed", open, false],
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
    expect(itemConditionMet("checks-passed", undefined)).toBe(false);
  });

  it("is read back from the file, and what does not read is left out", () => {
    const kept = [
      condition("changed:acme/web#123"),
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

  it("says where each target opens, and nothing for a command or a time", () => {
    expect(conditionUrls(condition("changed:acme/web#9"))).toEqual([
      "https://github.com/acme/web/issues/9",
    ]);
    expect(conditionUrls(condition("lane-left:acme/web#9"))).toEqual([
      "https://github.com/acme/web/issues/9",
    ]);
    expect(conditionUrls(condition("checks-failed:acme/web#9"))).toEqual([
      "https://github.com/acme/web/pull/9/checks",
    ]);
    expect(
      conditionUrls(
        condition("external:'Bob の返事 https://slack.com/archives/C1/p2'"),
      ),
    ).toEqual(["https://slack.com/archives/C1/p2"]);
    expect(conditionUrls(condition("cmd:'make check'"))).toEqual([]);
    expect(conditionUrls(condition("time:2026-11-20T09:00"))).toEqual([]);
  });
});
