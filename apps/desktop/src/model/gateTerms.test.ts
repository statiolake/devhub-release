import type { TaskId } from "./ids.js";
import { taskRef } from "./plan.js";
import { aGateId, aGateNumber, aTaskId, markOf } from "./ids.testKit.js";
import {
  gateJson,
  gateFrom,
  gateTermFrom,
  satisfierFrom,
} from "./tasksStorage/current/plan.js";
import { itemAt } from "./github.testKit.js";
import { parseGitHubItemUrl } from "./github.js";
import { describe, expect, it } from "vitest";
import {
  changeWords,
  termShort,
  termUrls,
  termWords,
  type GateTerm,
  type ItemChange,
  type Satisfier,
  GateTermError,
  isPerson,
  parseGateTerm,
  parseSatisfier,
  satisfierLabel,
  satisfierWords,
} from "./gateTerms.js";

const time = (text: string) => Date.parse(text);
const condition = (text: string): GateTerm => parseGateTerm(text, time);
const read = condition;

describe("when a gate is expected, in the tasks file", () => {
  const stored = {
    id: aGateId(1),
    number: aGateNumber(1),
    conditions: [{ kind: "external", what: "Bob の返事" }],
    by: { kind: "party", name: "upstream maintainer" },
    createdAt: 5,
  };
  it.each([
    ["neither field", {}, undefined, {}],
    [
      "a duration",
      { expectMs: 60 },
      { kind: "within", ms: 60 },
      { expectMs: 60 },
    ],
    ["a time", { expectAt: 70 }, { kind: "by", at: 70 }, { expectAt: 70 }],
    [
      "both, the time over the duration",
      { expectMs: 60, expectAt: 70 },
      { kind: "by", at: 70 },
      { expectAt: 70 },
    ],
  ])(
    "is read of %s, and written back in the same fields",
    (_what, fields, expected, written) => {
      const gate = gateFrom({ ...stored, ...fields })!;
      expect(gate.expect).toEqual(expected);
      expect(gateJson(gate)).toEqual({ ...stored, ...written });
    },
  );
});

describe("what a changed: condition is compared against, in the tasks file", () => {
  const item = "https://github.com/acme/api/pull/12";
  const since = { updatedAt: "2026-12-01T00:00:00Z", assignees: [], lanes: [] };
  it.each([
    ["open", "open"],
    ["closed", "closed"],
    ["merged", "merged"],
    ["draft", "open"],
  ])("keeps the reading of an item that was %s, as %s", (stored, state) => {
    expect(
      gateTermFrom({
        kind: "changed",
        item,
        since: { ...since, state: stored },
      }),
    ).toMatchObject({ since: { ...since, state } });
  });
  it("counts from the next reading where the state is no word it knows", () => {
    expect(
      gateTermFrom({ kind: "changed", item, since: { ...since, state: "x" } }),
    ).toEqual({ kind: "changed", item: parseGitHubItemUrl(item) });
  });
});

describe("a gate's conditions (task gate new --until)", () => {
  it("takes changed: on an Issue or a pull request (the lane rule is the plan's)", () => {
    expect(condition("changed:acme/web#123")).toEqual({
      kind: "changed",
      item: itemAt("https://github.com/acme/web/issues/123"),
    });
    expect(condition("changed:https://github.com/acme/web/pull/7")).toEqual({
      kind: "changed",
      item: itemAt("https://github.com/acme/web/pull/7"),
    });
    expect(() => condition("changed:")).toThrow(
      /changed: には項目を付けてください/u,
    );
    expect(() => condition("changed:#12")).toThrow(
      /は Issue でも PR でもありません/u,
    );
  });

  it("refuses the checks, listing the kinds a gate takes", () => {
    for (const text of ["checks-passed:acme/web#7", "checks-failed:acme/web#7"])
      expect(() => condition(text)).toThrow(
        /はなくなりました。PR のチェック.*ゲートに使えるのは time:、external:、changed: です。/u,
      );
  });

  it("refuses the old one-outcome kinds, and does not read them back from the file", () => {
    for (const kind of [
      "issue-closed",
      "issue-reopened",
      "pr-merged",
      "pr-closed",
      "pr-approved",
    ]) {
      expect(() => condition(`${kind}:acme/web#7`)).toThrow(
        new RegExp(`${kind}: はなくなりました。Issue や PR が変わる`, "u"),
      );
      expect(
        gateTermFrom({ kind, item: "https://github.com/acme/web/pull/7" }),
      ).toBeUndefined();
    }
  });

  it("says what changed between two readings, and nothing when nothing did", () => {
    const before: ItemChange = {
      state: "open",
      updatedAt: "2026-11-18T10:00:00Z",
      review: "review_required",
      unresolved: 0,
      checks: "pending",
      assignees: ["me"],
      lanes: ["acme/7: In Progress"],
    };
    const pr = "https://github.com/acme/web/pull/9";
    expect(changeWords(itemAt(pr), before, before)).toBeUndefined();
    expect(
      changeWords(itemAt(pr), before, {
        ...before,
        review: "changes_requested",
        unresolved: 2,
      }),
    ).toBe("PR #9: レビュー レビュー待ち→変更要求、未解決 0→2");
    expect(
      changeWords(itemAt(pr), before, { ...before, state: "merged" }),
    ).toBe("PR #9: 状態 open→merged");
    expect(
      changeWords(itemAt(pr), before, { ...before, lanes: ["acme/7: Done"] }),
    ).toBe("PR #9: レーン acme/7: In Progress→acme/7: Done");
    expect(
      changeWords(itemAt(pr), before, { ...before, assignees: ["me", "bob"] }),
    ).toBe("PR #9: 担当者 me→me, bob");
    expect(
      changeWords(itemAt("https://github.com/acme/web/issues/3"), before, {
        ...before,
        updatedAt: "2026-11-18T11:00:00Z",
      }),
    ).toBe("Issue #3: 更新あり（コメント・コミット・ラベルなど）");
    // A pull request's details not read now (absent) are no change.
    const { review: _r, unresolved: _u, checks: _c, ...unread } = before;
    expect(changeWords(itemAt(pr), before, unread)).toBeUndefined();
    const kept = { kind: "changed" as const, item: pr, since: before };
    expect(gateTermFrom(kept)).toEqual({ ...kept, item: itemAt(pr) });
    expect(
      gateTermFrom({ ...kept, since: { ...before, checks: "odd" } }),
    ).toEqual({
      ...kept,
      item: itemAt(pr),
      since: Object.fromEntries(
        Object.entries(before).filter(([key]) => key !== "checks"),
      ),
    });
    expect(
      gateTermFrom({ ...kept, since: { ...before, state: "odd" } }),
    ).toEqual({ kind: "changed", item: itemAt(pr) });
  });

  it("reads a time and a party's word", () => {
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
        expect(error).toBeInstanceOf(GateTermError);
        return (error as Error).message;
      }
      throw new Error(`${text} was taken`);
    };
    expect(refused("deploy-done:x")).toMatch(
      /はゲートの条件ではありません。time:、external:、changed: のどれか/u,
    );
    // Another task is an edge, not a condition.
    expect(refused("task-done:7")).toMatch(/計画の辺です: task after/u);
    expect(refused("external:")).toMatch(/には待つものを書いてください/u);
    expect(refused("lane-left:")).toMatch(/lane-left: はなくなりました/u);
    expect(refused("changed:web#1")).toMatch(
      /は Issue でも PR でもありません/u,
    );
    expect(refused("cmd:'gh pr checks 9' every=10m")).toMatch(
      /cmd: はなくなりました。.*task after.*ゲートに使えるのは/u,
    );
  });

  it("says each the way a line and the card do", () => {
    const stored: GateTerm = {
      kind: "changed",
      item: itemAt("https://github.com/acme/web/issues/123"),
    };
    expect(termWords(stored)).toBe("changed acme/web#123");
    expect(termShort(stored)).toBe("#123 が変わったら");
  });

  it("refuses lane-left: (gone), and leaves a stored one out", () => {
    expect(() => condition("lane-left:acme/web#123")).toThrow(
      /lane-left: はなくなりました/u,
    );
    expect(
      gateTermFrom({
        kind: "lane-left",
        item: "https://github.com/acme/web/issues/123",
      }),
    ).toBeUndefined();
  });

  it("is read back from the file, and what does not read is left out", () => {
    const kept = [
      condition("changed:acme/web#123"),
      condition("time:2026-11-20T09:00"),
      condition("external:'Bob'"),
    ];
    const stored = gateJson({
      id: aGateId(1),
      number: aGateNumber(1),
      conditions: kept,
      by: { kind: "clock" },
      createdAt: 0,
    }) as { conditions: unknown[] };
    expect(stored.conditions.map(gateTermFrom)).toEqual(kept);
    expect(gateTermFrom({ kind: "nope" })).toBeUndefined();
    expect(
      gateTermFrom({ kind: "cmd", command: "x", everyMs: 60_000 }),
    ).toBeUndefined();
    expect(gateTermFrom({ kind: "task-done", task: 7 })).toBeUndefined();
  });

  it("names who satisfies a gate: a task, an agent, a party, the clock", () => {
    expect(parseSatisfier("%7")).toEqual({ kind: "task", number: 7 });
    expect(parseSatisfier("#7")).toEqual({ kind: "task", number: 7 });
    expect(parseSatisfier("T7")).toEqual({ kind: "task", number: 7 });
    expect(parseSatisfier("agent=1a2b3c4d")).toEqual({
      kind: "agent",
      named: "1a2b3c4d",
    });
    expect(parseSatisfier("clock")).toEqual({ kind: "clock" });
    const party: Satisfier = { kind: "party", name: "upstream maintainer" };
    expect(parseSatisfier("upstream maintainer")).toEqual(party);
    expect(isPerson(party)).toBe(false);
    expect(isPerson({ kind: "party", name: "human: review" })).toBe(true);
    for (const person of [
      "human",
      "human: cursor-agent login",
      "人",
      "person",
      "マスター",
      "master",
    ])
      expect(() => parseSatisfier(person)).toThrow(
        /ゲートでマスターを待つことはできません/u,
      );
    expect(() => parseSatisfier("  ")).toThrow(
      /ゲートには満たす者を付けてください/u,
    );
    const markOfTask = (id: TaskId) => markOf(taskRef(id));
    expect(
      satisfierWords({ kind: "task", taskId: aTaskId(7) }, markOfTask),
    ).toBe("%7");
    // The board says it in the person's words.
    expect(
      satisfierLabel({ kind: "task", taskId: aTaskId(7) }, markOfTask),
    ).toBe("%7");
    expect(satisfierLabel({ kind: "clock" }, markOfTask)).toBe("DevHub");
    expect(satisfierLabel(party, markOfTask)).toBe(
      satisfierWords(party, markOfTask),
    );
    expect(satisfierFrom(JSON.parse(JSON.stringify(party)))).toEqual(party);
    expect(satisfierFrom({ kind: "party", name: "" })).toBeUndefined();
  });

  it("says where each target opens, and nothing for a time", () => {
    expect(termUrls(condition("changed:acme/web#9"))).toEqual([
      "https://github.com/acme/web/issues/9",
    ]);
    expect(
      termUrls(
        condition("external:'Bob の返事 https://slack.com/archives/C1/p2'"),
      ),
    ).toEqual(["https://slack.com/archives/C1/p2"]);
    expect(termUrls(condition("time:2026-11-20T09:00"))).toEqual([]);
  });
});
