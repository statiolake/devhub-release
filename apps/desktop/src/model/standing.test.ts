import { describe, expect, it } from "vitest";
import {
  STANDING_KINDS,
  STANDING_KINDS_LIST,
  standingsDue,
  standingsExhausted,
  readStandings,
  standingsGiven,
  standingsNow,
  READ_IN_FULL,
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
  const notices = standingsNow(before, holding, READ_IN_FULL, now, added);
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
    // Raised to the person then, the row is held by the escalation that
    // stands for it (the service's `#raisedOn`), not by the ledger: the
    // ledger keeps no number of the person's.
    expect(Object.keys(exhausted[0]!).sort()).toEqual(
      ["at", "given", "kind", "marks", "subject", "text"].sort(),
    );
  });

  it("give a screening by its own turn, not notify's: once, one retry, then exhausted — never a third send", () => {
    const screening: Condition = {
      subject: "task 1",
      kind: "screening",
      marks: "!12",
      text: "!12 が審査を待っている",
    };
    expect(noticeTurns("screening")).toBe(2);
    let notices = standingsNow([], [stalled, screening], READ_IN_FULL, 10);
    // notify gives the task's other notices; the loop's `screen` this one.
    expect(noticesDue(notices).map((one) => one.kind)).toEqual(["stalled"]);
    expect(noticesDue(notices, "screening").map((one) => one.marks)).toEqual([
      "!12",
    ]);
    for (const turn of [1, 2]) {
      notices = standingsGiven(
        standingsNow(notices, [screening], READ_IN_FULL, 10 + turn),
        noticesDue(notices, "screening"),
      );
      expect(notices[0]!.given).toBe(turn);
    }
    expect(noticesDue(notices, "screening")).toEqual([]);
    expect(standingsExhausted(notices).map((one) => one.kind)).toEqual([
      "screening",
    ]);
    // Its verdict clears it; a report raised again is another escalation.
    expect(standingsNow(notices, [], READ_IN_FULL, 40)).toEqual([]);
    expect(
      noticesDue(
        standingsNow(
          notices,
          [{ ...screening, marks: "!13" }],
          READ_IN_FULL,
          40,
        ),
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
      kind: "deadline_passed",
      marks: "500",
      text: "遅れ",
    };
    expect(noticeTurns("deadline_passed")).toBe(1);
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
    const said = standingsGiven(
      standingsNow([], [threads(3)], READ_IN_FULL, 10),
      [threads(3)],
    );
    expect(standingsNow(said, [threads(2)], READ_IN_FULL, 20)).toEqual([
      { ...threads(3), text: "未解決 2", at: 10, given: 1 },
    ]);
    expect(standingsNow(said, [threads(4)], READ_IN_FULL, 30)).toEqual([
      { ...threads(4), at: 30, given: 0 },
    ]);
  });

  it("keep a row its rule could not read as it stands, its count and turns: cleared only when read and false", () => {
    const threads = (count: number): Condition => ({
      subject: "task 1",
      kind: "review_comments",
      marks: "acme/app#9",
      text: `未解決 ${String(count)}`,
      count,
    });
    const failing: Condition = {
      subject: "task 1",
      kind: "ci_failing",
      marks: "acme/app#9@abc",
      text: "CI が落ちた",
    };
    const said = standingsGiven(
      standingsNow([], [threads(3), failing], READ_IN_FULL, 10),
      [threads(3), failing],
    );
    // The pull request's details not read: neither holding nor gone.
    const unread = standingsNow(
      said,
      [],
      (row) => row.marks.startsWith("acme/app#9"),
      20,
    );
    expect(unread).toEqual(said);
    // Read again, the same: kept with what was said; read and false: gone.
    expect(standingsNow(unread, [threads(3)], READ_IN_FULL, 30)).toEqual([
      { ...threads(3), at: 10, given: 1 },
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
    const kept = standingsNow([], [], READ_IN_FULL, 10, [talked]);
    expect(standingsNow(kept, [], READ_IN_FULL, 20)).toEqual(kept);
  });

  it("read back what reads, and name what does not", () => {
    const one: Standing = {
      ...stalled,
      at: 1,
      given: 2,
    };
    expect(readStandings(JSON.parse(JSON.stringify([one])))).toEqual({
      standings: [one],
      unparsed: [],
    });
    // A row on the person's board before version 7 is an escalation now:
    // not read as a row.
    const odd = [
      { ...one, kind: "mystery" },
      { kind: "stalled" },
      3,
      { ...one, board: 4 },
      { ...one, answered: 5 },
      { ...one, note: "マスターにしか決められない" },
    ];
    expect(readStandings([one, ...odd])).toEqual({
      standings: [one],
      unparsed: odd,
    });
    expect(readStandings(undefined)).toEqual({ standings: [], unparsed: [] });
    // Not a list at all: unread whole, never silently none.
    expect(readStandings({ kind: "stalled" })).toEqual({
      standings: [],
      unparsed: [{ kind: "stalled" }],
    });
  });
});

describe("the ledger's rows", () => {
  it("are one condition per subject, kind and marks: another subject is another row", () => {
    const other: Condition = { ...stalled, subject: "task 2" };
    const rows = standingsGiven(
      standingsNow([], [stalled, other], READ_IN_FULL, 1),
      [stalled],
    );
    expect(rows.map((one) => [one.subject, one.given])).toEqual([
      ["task 1", 1],
      ["task 2", 0],
    ]);
  });
});

describe("the ledger holds no row of the person's (version 7)", () => {
  it("has no kind that reaches the person's board as a row: what DevHub asks the person is an escalation", () => {
    for (const kind of [
      "permission",
      "member_question",
      "devhub_bug",
      "github_unread",
      "member_silent",
      "no_profile",
      "question_untasked",
    ])
      expect(
        (STANDING_KINDS_LIST as readonly string[]).includes(kind),
        kind,
      ).toBe(false);
    for (const kind of STANDING_KINDS_LIST)
      expect(Object.keys(STANDING_KINDS[kind]), kind).not.toContain("premise");
  });
});
