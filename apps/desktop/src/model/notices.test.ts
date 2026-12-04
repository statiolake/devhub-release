import { describe, expect, it } from "vitest";
import {
  noticesDue,
  noticesExhausted,
  noticesFrom,
  noticesGiven,
  noticesNow,
  noticeTurns,
  type NoticeCondition,
  type TaskNotice,
} from "./notices.js";

const stalled: NoticeCondition = {
  kind: "stalled",
  marks: "f1",
  text: "止まっている",
};

/** One pass: what holds now, then the leader turns given for what is due. */
function pass(
  before: readonly TaskNotice[],
  holding: readonly NoticeCondition[],
  now: number,
  added: readonly NoticeCondition[] = [],
): { notices: readonly TaskNotice[]; given: readonly TaskNotice[] } {
  const notices = noticesNow(before, holding, now, added);
  const given = noticesDue(notices);
  return { notices: noticesGiven(notices, given), given };
}

describe("notices to the leader", () => {
  it("give a failure that retries two leader turns, then it is exhausted: a devhub_bug, and no more turns", () => {
    expect(noticeTurns("stalled")).toBe(2);
    const first = pass([], [stalled], 10);
    expect(first.given.map((one) => one.kind)).toEqual(["stalled"]);
    const second = pass(first.notices, [stalled], 20);
    expect(second.given).toHaveLength(1);
    // After the first turn it is not exhausted; once the retry's turn ended
    // (the service asks only while no leader turn runs for the task), it is.
    expect(noticesExhausted(first.notices, () => false)).toEqual([]);
    const third = pass(second.notices, [stalled], 30);
    expect(third.given).toEqual([]);
    const exhausted = noticesExhausted(third.notices, () => false);
    expect(exhausted.map((one) => one.kind)).toEqual(["stalled"]);
    // Raised: no more while its escalation is pending; raised again once
    // it is not.
    const raised = third.notices.map((one) => ({ ...one, raised: 7 }));
    expect(noticesDue(raised)).toEqual([]);
    expect(noticesExhausted(raised, (id) => id === 7)).toEqual([]);
    expect(noticesExhausted(raised, () => false)).toHaveLength(1);
  });

  it("give a screening by its own turn, not notify's: once, one retry, then exhausted — never a third send", () => {
    const screening: NoticeCondition = {
      kind: "screening",
      marks: "!12",
      text: "!12 が審査を待っている",
    };
    expect(noticeTurns("screening")).toBe(2);
    let notices = noticesNow([], [stalled, screening], 10);
    // notify gives the task's other notices; the loop's `screen` this one.
    expect(noticesDue(notices).map((one) => one.kind)).toEqual(["stalled"]);
    expect(noticesDue(notices, true).map((one) => one.marks)).toEqual(["!12"]);
    for (const turn of [1, 2]) {
      notices = noticesGiven(
        noticesNow(notices, [screening], 10 + turn),
        noticesDue(notices, true),
      );
      expect(notices[0]!.turns).toBe(turn);
    }
    expect(noticesDue(notices, true)).toEqual([]);
    expect(
      noticesExhausted(notices, () => false).map((one) => one.kind),
    ).toEqual(["screening"]);
    // Its verdict clears it; a report raised again is another escalation.
    expect(noticesNow(notices, [], 40)).toEqual([]);
    expect(
      noticesDue(
        noticesNow(notices, [{ ...screening, marks: "!13" }], 40),
        true,
      ),
    ).toHaveLength(1);
  });

  it("start the count afresh for other marks, and drop a condition that no longer holds", () => {
    const first = pass([], [stalled], 10);
    const moved = pass(first.notices, [{ ...stalled, marks: "f2" }], 20);
    expect(moved.notices).toEqual([
      { ...stalled, marks: "f2", at: 20, turns: 1 },
    ]);
    expect(pass(moved.notices, [], 30).notices).toEqual([]);
  });

  it("give the other kinds once per marks, never exhausted", () => {
    const overdue: NoticeCondition = {
      kind: "gate_overdue",
      marks: "g1 500",
      text: "遅れ",
    };
    expect(noticeTurns("gate_overdue")).toBe(1);
    const first = pass([], [overdue], 10);
    expect(first.given).toHaveLength(1);
    const second = pass(first.notices, [overdue], 20);
    expect(second.given).toEqual([]);
    expect(noticesExhausted(second.notices, () => false)).toEqual([]);
  });

  it("keep a one-off until it is given, then let it go", () => {
    const unmanaged: NoticeCondition = {
      kind: "unmanaged",
      marks: "w1",
      text: "外れた",
    };
    const first = pass([], [], 10, [unmanaged]);
    expect(first.given.map((one) => one.kind)).toEqual(["unmanaged"]);
    expect(pass(first.notices, [], 20).notices).toEqual([]);
    // Not given yet (a turn was running): it stays.
    const kept = noticesNow([], [], 10, [unmanaged]);
    expect(noticesNow(kept, [], 20)).toEqual(kept);
  });

  it("read back what reads, leaving out what does not", () => {
    const one: TaskNotice = { ...stalled, at: 1, turns: 2, raised: 4 };
    expect(noticesFrom(JSON.parse(JSON.stringify([one])))).toEqual([one]);
    expect(
      noticesFrom([{ ...one, kind: "mystery" }, { kind: "stalled" }, 3]),
    ).toEqual([]);
    expect(noticesFrom(undefined)).toEqual([]);
  });
});
