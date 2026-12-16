import { describe, expect, it } from "vitest";
import {
  CMD_DEFAULT_EVERY_MS,
  GateConditionError,
  changeWords,
  commandRunWords,
  conditionUrls,
  conditionFrom,
  conditionShort,
  conditionWords,
  isPerson,
  itemConditionMet,
  lastErrorLine,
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
  it("takes changed: on an Issue or a pull request (the lane rule is the plan's)", () => {
    expect(condition("changed:acme/web#123")).toEqual({
      kind: "changed",
      item: "https://github.com/acme/web/issues/123",
    });
    expect(condition("changed:https://github.com/acme/web/pull/7")).toEqual({
      kind: "changed",
      item: "https://github.com/acme/web/pull/7",
    });
    expect(() => condition("changed:")).toThrow(/changed: needs an item/u);
    expect(() => condition("changed:#12")).toThrow(
      /not an Issue or a pull request/u,
    );
  });

  it("refuses the checks, listing the kinds a gate takes", () => {
    for (const text of ["checks-passed:acme/web#7", "checks-failed:acme/web#7"])
      expect(() => condition(text)).toThrow(
        /is gone\. A pull request's checks .*A gate takes cmd:, external:, time: and changed:\./u,
      );
  });

  // Was: read back from the file as changed: on every load. Converted once
  // by version 5 to 6 now (`migrateTasksV5`); the reader does not read them.
  it("refuses the old one-outcome kinds, and does not read them back from the file", () => {
    for (const kind of [
      "issue-closed",
      "issue-reopened",
      "pr-merged",
      "pr-closed",
      "pr-approved",
    ]) {
      expect(() => condition(`${kind}:acme/web#7`)).toThrow(
        new RegExp(
          `${kind}: is gone\\. A change to an Issue or a pull request`,
          "u",
        ),
      );
      expect(
        conditionFrom({ kind, item: "https://github.com/acme/web/pull/7" }),
      ).toBeUndefined();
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
    // A pull request's details not read now (absent) are no change.
    const { review: _r, unresolved: _u, checks: _c, ...unread } = before;
    expect(changeWords(pr, before, unread)).toBeUndefined();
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
      /not a gate condition\. It takes cmd:, time:, external:, changed:/u,
    );
    // Another task is an edge, not a condition.
    expect(refused("task-done:7")).toMatch(/an edge of the plan: task after/u);
    expect(refused("external:")).toMatch(/says what is waited for/u);
    expect(refused("lane-left:")).toMatch(/lane-left: is gone/u);
    expect(refused("changed:web#1")).toMatch(/not an Issue or a pull request/u);
    expect(refused("cmd:true every=30s")).toMatch(/at least 1m/u);
    expect(refused("cmd:true every=soon")).toMatch(/not a duration/u);
    expect(refused("cmd:''")).toMatch(/needs a command/u);
  });

  it("says each the way a line and the card do", () => {
    const stored: GateCondition = {
      kind: "changed",
      item: "https://github.com/acme/web/issues/123",
    };
    expect(conditionWords(stored)).toBe("changed acme/web#123");
    expect(conditionShort(stored)).toBe("#123 が変わったら");
    expect(
      conditionShort({
        kind: "checks-passed",
        item: "https://github.com/acme/web/pull/7",
      }),
    ).toBe("#7 の checks が通ったら");
    expect(conditionWords(condition("cmd:'make check' every=2h"))).toBe(
      "cmd 'make check' every=2h",
    );
  });

  it("refuses lane-left: (gone), and leaves a stored one out", () => {
    expect(() => condition("lane-left:acme/web#123")).toThrow(
      /lane-left: is gone/u,
    );
    expect(
      conditionFrom({
        kind: "lane-left",
        item: "https://github.com/acme/web/issues/123",
      }),
    ).toBeUndefined();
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
    expect(parseSatisfier("%7")).toEqual({ kind: "task", task: 7 });
    expect(parseSatisfier("#7")).toEqual({ kind: "task", task: 7 });
    expect(parseSatisfier("agent=1a2b3c4d")).toEqual({
      kind: "agent",
      agentId: "1a2b3c4d",
    });
    expect(parseSatisfier("clock")).toEqual({ kind: "clock" });
    const party = parseSatisfier("upstream maintainer");
    expect(party).toEqual({ kind: "party", name: "upstream maintainer" });
    expect(isPerson(party)).toBe(false);
    expect(isPerson({ kind: "party", name: "human: review" })).toBe(true);
    // Nobody waits on their own work, and a gate is not on the person's
    // board: work only they can do is an escalation (project-items#49).
    for (const person of [
      "human",
      "human: cursor-agent login",
      "人",
      "person",
      "マスター",
      "master",
    ])
      expect(() => parseSatisfier(person)).toThrow(
        /does not wait on the person/u,
      );
    expect(() => parseSatisfier("  ")).toThrow(/--by names who satisfies/u);
    expect(satisfierWords({ kind: "task", task: 7 })).toBe("%7");
    expect(satisfierFrom(JSON.parse(JSON.stringify(party)))).toEqual(party);
    expect(satisfierFrom({ kind: "party", name: "" })).toBeUndefined();
  });

  it("says where each target opens, and nothing for a command or a time", () => {
    expect(conditionUrls(condition("changed:acme/web#9"))).toEqual([
      "https://github.com/acme/web/issues/9",
    ]);
    expect(
      conditionUrls({
        kind: "checks-failed",
        item: "https://github.com/acme/web/pull/9",
      }),
    ).toEqual(["https://github.com/acme/web/pull/9/checks"]);
    expect(
      conditionUrls(
        condition("external:'Bob の返事 https://slack.com/archives/C1/p2'"),
      ),
    ).toEqual(["https://slack.com/archives/C1/p2"]);
    expect(conditionUrls(condition("cmd:'make check'"))).toEqual([]);
    expect(conditionUrls(condition("time:2026-11-20T09:00"))).toEqual([]);
  });
});

describe("why a cmd: condition's run did not meet its gate (statiolake/project-items#315)", () => {
  it("tells a command not found from another exit, a run past its time and one that never ran", () => {
    expect(
      commandRunWords({ kind: "exited", code: 0, stderr: "" }),
    ).toBeUndefined();
    expect(
      commandRunWords({
        kind: "exited",
        code: 127,
        stderr: "sh: 1: gh: not found",
      }),
    ).toBe("コマンドが見つからない (終了コード 127)「sh: 1: gh: not found」");
    expect(commandRunWords({ kind: "exited", code: 126, stderr: "" })).toBe(
      "コマンドを実行できない (終了コード 126)",
    );
    expect(commandRunWords({ kind: "exited", code: 1, stderr: "" })).toBe(
      "終了コード 1",
    );
    expect(commandRunWords({ kind: "timed_out" })).toBe(
      "60 秒で終わらず止めた",
    );
    expect(
      commandRunWords({
        kind: "not_run",
        reason: "シグナル SIGKILL で止まった",
      }),
    ).toBe("実行できなかった (シグナル SIGKILL で止まった)");
  });

  it("keeps the last line a command wrote to stderr, cut short", () => {
    expect(lastErrorLine("first\n  last line  \n\n")).toBe("last line");
    expect(lastErrorLine("")).toBe("");
    expect(lastErrorLine("x".repeat(300))).toHaveLength(200);
  });
});
