import { describe, expect, it } from "vitest";
import {
  STANDING_KINDS,
  standingsDue,
  standingsExhausted,
  readStandings,
  standingsGiven,
  standingsTakenBack,
  standingsNow,
  type Condition,
  type Standing,
} from "./standing.js";

const noticeTurns = (kind: Condition["kind"]): number =>
  STANDING_KINDS[kind].limit;
const noticesDue = (
  rows: readonly Standing[],
  via: "notice" | "screening" | "question" = "notice",
) => standingsDue(rows, via);

const stalled: Condition = {
  subject: "task 1",
  kind: "stalled",
  marks: "f1",
  text: "止まっている",
};

/** One pass: what holds now, then the leader turns given for what is due. */
function pass(
  before: readonly Standing[],
  holding: readonly Condition[],
  now: number,
  added: readonly Condition[] = [],
): { notices: readonly Standing[]; given: readonly Standing[] } {
  const notices = standingsNow(before, holding, now, added);
  const given = noticesDue(notices);
  return { notices: standingsGiven(notices, given), given };
}

describe("the ledger's notices to the leader", () => {
  it("give a failure that retries two leader turns, then it is exhausted: a devhub_bug, and no more turns", () => {
    expect(noticeTurns("stalled")).toBe(2);
    const first = pass([], [stalled], 10);
    expect(first.given.map((one) => one.kind)).toEqual(["stalled"]);
    const second = pass(first.notices, [stalled], 20);
    expect(second.given).toHaveLength(1);
    // After the first turn it is not exhausted; once the retry's turn ended
    // (the service asks only while no leader turn runs for the task), it is.
    expect(standingsExhausted(first.notices)).toEqual([]);
    const third = pass(second.notices, [stalled], 30);
    expect(third.given).toEqual([]);
    const exhausted = standingsExhausted(third.notices);
    expect(exhausted.map((one) => one.kind)).toEqual(["stalled"]);
    // Turned to the person (on the board): neither given nor exhausted
    // again while it stands there, nor once answered there.
    const turned = third.notices.map((one) => ({ ...one, board: 7 }));
    expect(noticesDue(turned)).toEqual([]);
    expect(standingsExhausted(turned)).toEqual([]);
    const answered = third.notices.map((one) => ({ ...one, answered: 40 }));
    expect(standingsExhausted(answered)).toEqual([]);
  });

  it("give a screening by its own turn, not notify's: once, one retry, then exhausted — never a third send", () => {
    const screening: Condition = {
      subject: "task 1",
      kind: "screening",
      marks: "!12",
      text: "!12 が審査を待っている",
    };
    expect(noticeTurns("screening")).toBe(2);
    let notices = standingsNow([], [stalled, screening], 10);
    // notify gives the task's other notices; the loop's `screen` this one.
    expect(noticesDue(notices).map((one) => one.kind)).toEqual(["stalled"]);
    expect(noticesDue(notices, "screening").map((one) => one.marks)).toEqual([
      "!12",
    ]);
    for (const turn of [1, 2]) {
      notices = standingsGiven(
        standingsNow(notices, [screening], 10 + turn),
        noticesDue(notices, "screening"),
      );
      expect(notices[0]!.given).toBe(turn);
    }
    expect(noticesDue(notices, "screening")).toEqual([]);
    expect(standingsExhausted(notices).map((one) => one.kind)).toEqual([
      "screening",
    ]);
    // Its verdict clears it; a report raised again is another escalation.
    expect(standingsNow(notices, [], 40)).toEqual([]);
    expect(
      noticesDue(
        standingsNow(notices, [{ ...screening, marks: "!13" }], 40),
        "screening",
      ),
    ).toHaveLength(1);
  });

  it("start the count afresh for other marks, and drop a condition that no longer holds", () => {
    const first = pass([], [stalled], 10);
    const moved = pass(first.notices, [{ ...stalled, marks: "f2" }], 20);
    expect(moved.notices).toEqual([
      { ...stalled, marks: "f2", at: 20, given: 1 },
    ]);
    expect(pass(moved.notices, [], 30).notices).toEqual([]);
  });

  it("give the other kinds once per marks, never exhausted", () => {
    const overdue: Condition = {
      subject: "task 1",
      kind: "gate_overdue",
      marks: "g1 500",
      text: "遅れ",
    };
    expect(noticeTurns("gate_overdue")).toBe(1);
    const first = pass([], [overdue], 10);
    expect(first.given).toHaveLength(1);
    const second = pass(first.notices, [overdue], 20);
    expect(second.given).toEqual([]);
    expect(standingsExhausted(second.notices)).toEqual([]);
  });

  it("make a count new only past the highest recorded: fewer keeps the row and what was said", () => {
    const threads = (count: number): Condition => ({
      subject: "task 1",
      kind: "review_comments",
      marks: "acme/app#9",
      text: `未解決 ${String(count)}`,
      count,
    });
    const said = standingsGiven(standingsNow([], [threads(3)], 10), [
      threads(3),
    ]);
    expect(standingsNow(said, [threads(2)], 20)).toEqual([
      { ...threads(3), text: "未解決 2", at: 10, given: 1 },
    ]);
    expect(standingsNow(said, [threads(4)], 30)).toEqual([
      { ...threads(4), at: 30, given: 0 },
    ]);
  });

  it("keep a one-off until it is given, then let it go", () => {
    const talked: Condition = {
      subject: "task 1",
      kind: "direct_talk",
      marks: "w1",
      text: "直接対話が終わった",
    };
    const first = pass([], [], 10, [talked]);
    expect(first.given.map((one) => one.kind)).toEqual(["direct_talk"]);
    expect(pass(first.notices, [], 20).notices).toEqual([]);
    // Not given yet (a turn was running): it stays.
    const kept = standingsNow([], [], 10, [talked]);
    expect(standingsNow(kept, [], 20)).toEqual(kept);
  });

  it("read back what reads, and name what does not", () => {
    const one: Standing = {
      ...stalled,
      at: 1,
      given: 2,
      board: 4,
      note: "マスターにしか決められない",
    };
    expect(readStandings(JSON.parse(JSON.stringify([one])))).toEqual({
      standings: [one],
      unread: [],
    });
    const odd = [{ ...one, kind: "mystery" }, { kind: "stalled" }, 3];
    expect(readStandings([one, ...odd])).toEqual({
      standings: [one],
      unread: odd,
    });
    expect(readStandings(undefined)).toEqual({ standings: [], unread: [] });
    // Not a list at all: unread whole, never silently none.
    expect(readStandings({ kind: "stalled" })).toEqual({
      standings: [],
      unread: [{ kind: "stalled" }],
    });
  });
});

describe("a notice turn dropped before the leader saw it", () => {
  it("gives back the turn of each still standing, never below none", () => {
    const one = (kind: "stalled" | "gate_overdue", given: number) => ({
      subject: "task 1",
      kind,
      marks: "m",
      text: "t",
      at: 1,
      given,
    });
    expect(
      standingsTakenBack(
        [one("stalled", 1), one("gate_overdue", 0)],
        [
          { subject: "task 1", kind: "stalled" as const, marks: "m" },
          { subject: "task 1", kind: "gate_overdue" as const, marks: "m" },
        ],
      ).map((each) => each.given),
    ).toEqual([0, 0]);
    expect(
      standingsTakenBack(
        [one("stalled", 1)],
        [{ subject: "task 1", kind: "stalled", marks: "x" }],
      )[0]!.given,
    ).toBe(1);
  });
});

describe("the ledger's rows", () => {
  it("are one condition per subject, kind and marks: another subject is another row", () => {
    const other: Condition = { ...stalled, subject: "task 2" };
    const rows = standingsGiven(standingsNow([], [stalled, other], 1), [
      stalled,
    ]);
    expect(rows.map((one) => [one.subject, one.given])).toEqual([
      ["task 1", 1],
      ["task 2", 0],
    ]);
  });
});
