import { describe, expect, it } from "vitest";
import {
  CMD_DEFAULT_EVERY_MS,
  WaitConditionError,
  conditionShort,
  conditionWords,
  conditionsFrom,
  itemConditionMet,
  parseWaitCondition,
  type WaitCondition,
} from "./waitConditions.js";
import {
  EMPTY_TASKS,
  createTask,
  setTaskStatus,
  tasksFromJson,
  wakeMet,
} from "./tasks.js";

const time = (text: string) => Date.parse(text);
const read = (text: string) => parseWaitCondition(text, time);
const condition = (text: string): WaitCondition => {
  const one = read(text);
  if (!("condition" in one)) throw new Error("not a condition");
  return one.condition;
};

describe("--until: a 待機 task's wake conditions", () => {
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

  it("reads a command with its interval, and a time as the wait's --check-at", () => {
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
      checkAt: Date.parse("2026-11-20T09:00"),
    });
  });

  it("refuses what does not read, naming every kind it takes", () => {
    const refused = (text: string) => {
      try {
        read(text);
      } catch (error) {
        expect(error).toBeInstanceOf(WaitConditionError);
        return (error as Error).message;
      }
      throw new Error(`${text} was taken`);
    };
    expect(refused("deploy-done:x")).toMatch(
      /not a condition\. It takes issue-closed:, issue-reopened:, pr-merged:, pr-closed:, pr-approved:, checks-passed:, checks-failed:, time:, cmd:/u,
    );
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

  it("is met by the item's facts as read, and never by facts not read", () => {
    const open = { state: "open" as const, review: "none", checks: "pending" };
    const cases: [WaitCondition["kind"], object, boolean][] = [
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

  it("is kept with the task across a restart, with what was met; a new status clears both", () => {
    const until = [
      condition("issue-closed:acme/web#123"),
      condition("cmd:'make check' every=5m"),
    ];
    const task = wakeMet(
      createTask(1, { title: "待つ", waitNote: "#123 待ち", until }, 10),
      "issue-closed acme/web#123",
      20,
    );
    expect(task.until).toEqual(until);
    const file = tasksFromJson(
      JSON.parse(
        JSON.stringify({ ...EMPTY_TASKS, nextTask: 2, tasks: [task] }),
      ),
    );
    expect(file.tasks[0]).toMatchObject({
      until,
      wakeMet: { condition: "issue-closed acme/web#123", at: 20 },
    });
    // Met once: not again.
    expect(wakeMet(file.tasks[0]!, "cmd …", 30).wakeMet?.at).toBe(20);
    const moved = setTaskStatus(file.tasks[0]!, "waiting", { note: "別" }, 40);
    expect(moved.until).toBeUndefined();
    expect(moved.wakeMet).toBeUndefined();
    expect(() =>
      setTaskStatus(file.tasks[0]!, "in_progress", { until }, 40),
    ).toThrow(/--until is what wakes a 待機 task/u);
    // A condition that does not read is left out, not the task.
    expect(
      conditionsFrom([
        { kind: "nope" },
        { kind: "cmd", command: "x", everyMs: 1 },
        until[0],
      ]),
    ).toEqual([until[0]]);
  });
});
