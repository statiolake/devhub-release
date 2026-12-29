import { taskId } from "./orchestrationIds.js";
import { describe, expect, it } from "vitest";
import {
  changeWords,
  termShort,
  termUrls,
  termWords,
  type GateTerm,
  type Satisfier,
  GateTermError,
  isPerson,
  parseGateTerm,
  parseSatisfier,
  satisfierLabel,
  satisfierWords,
} from "./gateTerms.js";
import { conditionFrom, satisfierFrom } from "./tasksStorage/current/plan.js";

const time = (text: string) => Date.parse(text);
const condition = (text: string): GateTerm => parseGateTerm(text, time);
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
        new RegExp(`${kind}: はなくなりました。Issue や PR の変化`, "u"),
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
    ).toBe("PR #9: 担当者 me→me, bob");
    expect(
      changeWords("https://github.com/acme/web/issues/3", before, {
        ...before,
        updatedAt: "2026-11-18T11:00:00Z",
      }),
    ).toBe("Issue #3: 更新あり（コメント・コミット・ラベルなど）");
    // A pull request's details not read now (absent) are no change.
    const { review: _r, unresolved: _u, checks: _c, ...unread } = before;
    expect(changeWords(pr, before, unread)).toBeUndefined();
    const kept = { kind: "changed" as const, item: pr, since: before };
    expect(conditionFrom(JSON.parse(JSON.stringify(kept)))).toEqual(kept);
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
      item: "https://github.com/acme/web/issues/123",
    };
    expect(termWords(stored)).toBe("changed acme/web#123");
    expect(termShort(stored)).toBe("#123 が変わったら");
  });

  it("refuses lane-left: (gone), and leaves a stored one out", () => {
    expect(() => condition("lane-left:acme/web#123")).toThrow(
      /lane-left: はなくなりました/u,
    );
    expect(
      conditionFrom({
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
    for (const one of kept)
      expect(conditionFrom(JSON.parse(JSON.stringify(one)))).toEqual(one);
    expect(conditionFrom({ kind: "nope" })).toBeUndefined();
    expect(
      conditionFrom({ kind: "cmd", command: "x", everyMs: 60_000 }),
    ).toBeUndefined();
    expect(conditionFrom({ kind: "task-done", task: 7 })).toBeUndefined();
  });

  it("names who satisfies a gate: a task, an agent, a party, the clock", () => {
    expect(parseSatisfier("%7")).toEqual({ kind: "task", task: 7 });
    expect(parseSatisfier("#7")).toEqual({ kind: "task", task: 7 });
    expect(parseSatisfier("T7")).toEqual({ kind: "task", task: 7 });
    expect(parseSatisfier("agent=1a2b3c4d")).toEqual({
      kind: "agent",
      named: "1a2b3c4d",
    });
    expect(parseSatisfier("clock")).toEqual({ kind: "clock" });
    const party: Satisfier = { kind: "party", name: "upstream maintainer" };
    expect(parseSatisfier("upstream maintainer")).toEqual(party);
    expect(isPerson(party)).toBe(false);
    expect(isPerson({ kind: "party", name: "human: review" })).toBe(true);
    // Nobody waits on their own work, and a gate is not on the person's
    // board: work only they can do is an escalation.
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
      /--by にはゲートを満たす者を付けてください/u,
    );
    expect(satisfierWords({ kind: "task", task: taskId(7) })).toBe("%7");
    // The board says it in the person's words.
    expect(satisfierLabel({ kind: "task", task: taskId(7) })).toBe("%7");
    expect(satisfierLabel({ kind: "clock" })).toBe("DevHub");
    expect(satisfierLabel(party)).toBe(satisfierWords(party));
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
