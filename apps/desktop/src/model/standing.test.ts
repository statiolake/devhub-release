import { describe, expect, it } from "vitest";
import { clockTime } from "./clockTime.js";
import {
  STANDING_KINDS,
  STANDING_KINDS_LIST,
  eventInFlight,
  nextRung,
  readStandings,
  standingsNow,
  standingsTold,
  standingsUntold,
  unsettledEvent,
  lastWordsSection,
  QUOTED_WORDS_CHARS,
  SAID_KEPT_CHARS,
  READ_IN_FULL,
  type Condition,
  type Standing,
} from "./standing.js";

const failing: Condition = {
  subject: "task 1",
  kind: "ci_failing",
  marks: "acme/app#9@abc",
  text: "CI が失敗しています: acme/app#9",
};
const noMember: Condition = {
  subject: "task 1",
  kind: "start_member",
  marks: "",
  text: "%1 に動ける主担当がいません。",
};
const notMoving: Condition = {
  subject: "task 1",
  kind: "no_progress",
  marks: "f1",
  text: "止まっています。",
};

const row = (one: Condition, at = 10): Standing => ({ ...one, at });
const tell = (
  rows: readonly Standing[],
  one: Condition,
  to: "member" | "leader",
  at: number,
) => standingsTold(rows, [one], to, at);

describe("the ladder (nextRung)", () => {
  it("starts on the kind's first responder: the member's events at the member, the leader's at the leader", () => {
    expect(nextRung(row(failing))).toBe("member");
    expect(nextRung(row(notMoving))).toBe("member");
    expect(nextRung(row(noMember))).toBe("leader");
  });

  it("climbs member → leader → master, one rung each, never the same rung twice", () => {
    let rows: readonly Standing[] = [row(failing)];
    rows = tell(rows, failing, "member", 20);
    expect(nextRung(rows[0]!)).toBe("leader");
    rows = tell(rows, failing, "leader", 30);
    expect(nextRung(rows[0]!)).toBe("master");
    expect(rows[0]!.rungs?.map((one) => one.to)).toEqual(["member", "leader"]);
    // The leader's own: leader, then master.
    const leaders = tell([row(noMember)], noMember, "leader", 20);
    expect(nextRung(leaders[0]!)).toBe("master");
  });

  it("ends at the master's rung once the master closed its report quietly: nothing next, not in flight, read back", () => {
    let rows: readonly Standing[] = [row(failing), row(notMoving, 15)];
    rows = tell(rows, failing, "member", 20);
    rows = tell(rows, failing, "leader", 30);
    rows = standingsTold(rows, [failing], "master", 40);
    expect(nextRung(rows[0]!)).toBe(undefined);
    // The task's other event is the one in flight now.
    expect(eventInFlight(rows, true)?.kind).toBe("no_progress");
    const { standings, unparsed } = readStandings(
      JSON.parse(JSON.stringify(rows)),
    );
    expect(unparsed).toEqual([]);
    expect(standings[0]!.rungs?.map((one) => one.to)).toEqual([
      "member",
      "leader",
      "master",
    ]);
    expect(unsettledEvent(rows[0]!, []).markdown).toContain("- マスター (");
  });

  it("tells a one-off and a once-per-marks kind once, no ladder past it", () => {
    for (const kind of [
      "comment",
      "mention",
      "pr_closed",
      "issue_closed",
      "review_approved",
      "changes_requested",
      "cards_closed",
    ] as const) {
      const one: Condition = { ...failing, kind, marks: "c1" };
      expect(STANDING_KINDS[kind].once, kind).toBe(true);
      expect(nextRung(tell([row(one)], one, "member", 20)[0]!), kind).toBe(
        undefined,
      );
    }
    const talk: Condition = { ...noMember, kind: "direct_talk", marks: "w1" };
    expect(nextRung(tell([row(talk)], talk, "leader", 20)[0]!)).toBe(undefined);
  });

  it("never tells a quiet row (ours, or a baseline)", () => {
    expect(nextRung({ ...row(failing), quiet: true })).toBeUndefined();
  });

  it("has no count and no then: the kind table holds only the first responder and how it is observed", () => {
    for (const kind of STANDING_KINDS_LIST) {
      const keys = Object.keys(STANDING_KINDS[kind]);
      expect(keys, kind).not.toContain("limit");
      expect(keys, kind).not.toContain("then");
      expect(keys, kind).not.toContain("to");
      expect(["leader", "member"], kind).toContain(STANDING_KINDS[kind].first);
    }
  });
});

describe("one event at a time (eventInFlight)", () => {
  it("keeps the one told in flight until its condition is read false, whatever waits behind it", () => {
    const older: Condition = { ...failing, kind: "conflict", marks: "x" };
    let rows: readonly Standing[] = [row(older, 5), row(failing, 10)];
    rows = tell(rows, failing, "member", 20);
    expect(eventInFlight(rows, true)?.kind).toBe("ci_failing");
    // Read false: the next in the queue.
    rows = standingsNow(rows, [older], READ_IN_FULL, 30);
    expect(eventInFlight(rows, true)?.kind).toBe("conflict");
  });

  it("takes the leader's first, then the oldest, no_progress last", () => {
    const rows = [
      row(notMoving, 1),
      row(failing, 3),
      row({ ...failing, kind: "conflict", marks: "x" }, 2),
      row({ ...noMember, kind: "wait_unrecorded" }, 4),
    ];
    expect(eventInFlight(rows, true)?.kind).toBe("wait_unrecorded");
    expect(eventInFlight(rows.slice(0, 3), true)?.kind).toBe("conflict");
    expect(eventInFlight(rows.slice(0, 1), true)?.kind).toBe("no_progress");
  });

  it("reaches first: a member's event waits while the task has no member, its rung kept, and the leader's is taken", () => {
    const told = tell([row(failing, 1)], failing, "member", 2);
    expect(eventInFlight([...told, row(noMember, 3)], false)?.kind).toBe(
      "ci_failing",
    );
    // Its next rung is the leader's: reachable without a member.
    expect(
      eventInFlight([row(failing, 1), row(noMember, 3)], false)?.kind,
    ).toBe("start_member");
    expect(eventInFlight([row(failing, 1)], false)).toBeUndefined();
  });

  it("knows only the task's events: a duty, a screening or a question is told by its own turn", () => {
    const screening: Condition = {
      subject: "task 1",
      kind: "screening",
      marks: "!12",
      text: "!12 が審査を待っている",
    };
    expect(eventInFlight([row(screening)], true)).toBeUndefined();
    expect(standingsUntold([row(screening)], "screening")).toHaveLength(1);
    expect(
      standingsUntold(
        tell([row(screening)], screening, "leader", 2),
        "screening",
      ),
    ).toEqual([]);
  });
});

describe("the ledger's rows (standingsNow)", () => {
  it("start the ladder afresh for other marks, and drop a condition that no longer holds", () => {
    const said = tell([row(notMoving)], notMoving, "member", 20);
    const moved = standingsNow(
      said,
      [{ ...notMoving, marks: "f2" }],
      READ_IN_FULL,
      30,
    );
    expect(moved).toEqual([{ ...notMoving, marks: "f2", at: 30 }]);
    expect(standingsNow(moved, [], READ_IN_FULL, 40)).toEqual([]);
  });

  it("make a count new only past the highest recorded (told afresh from its first rung): fewer keeps the row and what was said", () => {
    const threads = (count: number): Condition => ({
      subject: "task 1",
      kind: "review_comments",
      marks: "acme/app#9",
      text: `未解決 ${String(count)}`,
      count,
    });
    const said = tell(
      standingsNow([], [threads(3)], READ_IN_FULL, 10),
      threads(3),
      "member",
      15,
    );
    const rungs = said[0]!.rungs;
    expect(standingsNow(said, [threads(4)], READ_IN_FULL, 20)).toEqual([
      { ...threads(4), at: 20 },
    ]);
    expect(standingsNow(said, [threads(2)], READ_IN_FULL, 20)).toEqual([
      { ...threads(2), count: 3, at: 10, rungs },
    ]);
  });

  it("keep a row its rule could not read as it stands, its rungs too: cleared only when read and false", () => {
    const said = tell(
      standingsNow([], [failing], READ_IN_FULL, 10),
      failing,
      "member",
      15,
    );
    const unread = standingsNow(
      said,
      [],
      (one) => one.marks.startsWith("acme/app#9"),
      20,
    );
    expect(unread).toEqual(said);
    expect(standingsNow(unread, [], READ_IN_FULL, 30)).toEqual([]);
  });

  it("keep a one-off until it is told, then let it go", () => {
    const talked: Condition = {
      subject: "task 1",
      kind: "direct_talk",
      marks: "w1",
      text: "直接会話が終わった",
    };
    const kept = standingsNow([], [], READ_IN_FULL, 10, [talked]);
    expect(standingsNow(kept, [], READ_IN_FULL, 20)).toEqual(kept);
    const said = tell(kept, talked, "leader", 30);
    expect(standingsNow(said, [], READ_IN_FULL, 40)).toEqual([]);
  });

  it("are one condition per subject, kind and marks: another subject is another row", () => {
    const other: Condition = { ...failing, subject: "task 2" };
    const rows = tell(
      standingsNow([], [failing, other], READ_IN_FULL, 1),
      failing,
      "member",
      2,
    );
    expect(rows.map((one) => [one.subject, one.rungs?.length ?? 0])).toEqual([
      ["task 1", 1],
      ["task 2", 0],
    ]);
  });
});

describe("reading the ledger back", () => {
  it("reads back what reads, its rungs and quiet, and names what does not", () => {
    const one: Standing = {
      ...failing,
      at: 1,
      rungs: [{ to: "member", at: 2, text: "CI が失敗しています" }],
    };
    const quiet: Standing = { ...noMember, at: 3, quiet: true };
    expect(readStandings(JSON.parse(JSON.stringify([one, quiet])))).toEqual({
      standings: [one, quiet],
      unparsed: [],
    });
    // A row on the person's board before version 7 is an escalation now,
    // and a kind that is gone is no row: neither is read as one.
    const odd = [
      { ...one, kind: "mystery" },
      { ...one, kind: "stalled" },
      { kind: "ci_failing" },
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
    expect(readStandings({ kind: "ci_failing" })).toEqual({
      standings: [],
      unparsed: [{ kind: "ci_failing" }],
    });
  });
});

describe("the master's rung (unsettledEvent)", () => {
  it("lists the event, the facts DevHub believes and every rung told", () => {
    const said = tell(
      tell(
        [row(failing, Date.UTC(2026, 0, 1))],
        failing,
        "member",
        Date.UTC(2026, 0, 1, 1),
      ),
      failing,
      "leader",
      Date.UTC(2026, 0, 1, 2),
    )[0]!;
    const now = Date.UTC(2026, 0, 1, 3);
    const { title, markdown } = unsettledEvent(
      said,
      ["acme/app#9: 開いている"],
      undefined,
      { now, name: () => undefined },
    );
    // In the person's words: the event by what it is called, never its
    // kind's id; times on their clock, never an ISO stamp.
    expect(title).toBe("誰も解消できなかった: %1 の CI が落ちている");
    expect(markdown).toContain("## DevHub が見ている事実");
    expect(markdown).toContain(`- CI が落ちている: ${failing.text}`);
    expect(markdown).toContain("- acme/app#9: 開いている");
    expect(markdown).toContain(
      `- メンバー (${clockTime(Date.UTC(2026, 0, 1, 1), now)})`,
    );
    expect(markdown).toContain(
      `- リーダー (${clockTime(Date.UTC(2026, 0, 1, 2), now)})`,
    );
    // A line to an agent is headed by its kind's id: not shown here.
    expect(
      unsettledEvent(
        {
          ...said,
          rungs: [
            { to: "leader", at: now, text: "[start_member] %1 を始める" },
          ],
        },
        [],
        undefined,
        { now, name: () => undefined },
      ).markdown,
    ).toContain(`- リーダー (${clockTime(now, now)}): %1 を始める`);
    expect(markdown).not.toContain("ci_failing");
    expect(markdown).not.toMatch(/\d{4}-\d\d-\d\dT/u);
    // No retry: the master's buttons are the report's.
    expect(markdown).not.toContain("リトライ");
  });
});

describe("the ledger holds no row of the person's, and no retired kind", () => {
  it("has no kind that reaches the person's board as a row, nor one the redesign retired", () => {
    for (const kind of [
      "permission",
      "member_question",
      "devhub_bug",
      "github_unread",
      "member_silent",
      "no_profile",
      "question_untasked",
      "stalled",
      "deadline_passed",
      "workflow_check",
      "workflow_guard",
      "sync_refused",
    ])
      expect(
        (STANDING_KINDS_LIST as readonly string[]).includes(kind),
        kind,
      ).toBe(false);
    for (const kind of STANDING_KINDS_LIST)
      expect(Object.keys(STANDING_KINDS[kind]), kind).not.toContain("premise");
  });
});

describe("the last words of those told on the ladder (lastWordsSection, statiolake/project-items#205)", () => {
  const at = Date.UTC(2026, 0, 1, 1);
  const member = "a1b2c3d4-0000-4000-8000-000000000000";
  const shown = {
    now: at,
    name: (id: string) =>
      id === member ? "member-7" : id === "f0" ? "fork 0" : undefined,
  };
  const told = clockTime(at, at);

  it("quotes each agent told as its own, says why where there are no words, and never the master's rung", () => {
    const section = lastWordsSection(
      [
        { to: "member", at, text: "t", agentId: member },
        { to: "leader", at, text: "t", agentId: "f0" },
        { to: "leader", at, text: "t", agentId: "f1" },
        { to: "leader", at, text: "t", agentId: "f2" },
        { to: "leader", at, text: "t", agentId: "f3" },
        { to: "leader", at, text: "t", failed: true, agentId: "f4" },
        { to: "leader", at, text: "t" },
        { to: "master", at, text: "t" },
      ],
      [
        { kind: "said", text: "一行目\n\n三行目" },
        { kind: "said", text: "  " },
        { kind: "no_turn" },
        { kind: "not_found" },
        { kind: "gone" },
        undefined,
        undefined,
        undefined,
      ],
      shown,
    );
    // An agent by its name, the time on the person's clock; one whose name
    // is not known any more is its role alone — never an id.
    expect(section).toContain(
      `### メンバー [member-7](devhub:agent/${member}) (${told} に伝えた)\n\n> 一行目\n>\n> 三行目\n`,
    );
    expect(section).toContain(
      `[fork 0](devhub:agent/f0) (${told} に伝えた)\n\n(何も言わずにターンを終えた)`,
    );
    expect(section).toContain(
      `### リーダー (${told} に伝えた)\n\n(伝えた語を受けたターンが終わっていない`,
    );
    expect(section).not.toMatch(/\[f[1-4]\]|a1b2c3d4\]|\d{4}-\d\d-\d\dT/u);
    expect(section).toContain(
      "(伝えた語を受けたターンが終わっていない: 取っていないか、まだ動いている)",
    );
    expect(section).toContain("(伝えた語がその会話に見つからない");
    expect(section).toContain("(その会話はもうない: エージェントが閉じられた)");
    expect(section).toContain(
      "(そのターンは失敗した: 伝えた語は誰にも読まれていない)",
    );
    expect(section).toContain("(誰に伝えたか記録がない: 言葉を読めない)");
    expect(section).not.toContain("マスター");
    expect(section).not.toContain("## 全文");
    expect(
      lastWordsSection(
        [{ to: "member", at, text: "t", agentId: member }],
        [{ kind: "unread", why: "EACCES" }],
      ),
    ).toContain("(会話を読めなかった: EACCES)");
  });

  it("cuts a long one where it is quoted, and gives it whole at the end", () => {
    const long = "あ".repeat(QUOTED_WORDS_CHARS + 5);
    const section = lastWordsSection(
      [{ to: "leader", at, text: "t", agentId: "f0" }],
      [{ kind: "said", text: long }],
      shown,
    );
    expect(section).toContain(
      `> ${"あ".repeat(QUOTED_WORDS_CHARS)}\n\n(ここまで ${String(QUOTED_WORDS_CHARS)} 字。全 ${String(long.length)} 字は末尾の「全文」に)`,
    );
    expect(
      section.endsWith(
        `## 全文\n\n### リーダー [fork 0](devhub:agent/f0)\n\n> ${long}`,
      ),
    ).toBe(true);
  });

  it("keeps on a rung whom it was told to and the words its turn said (cut), read back from the file", () => {
    const told = standingsTold(
      standingsNow([], [failing], READ_IN_FULL, 0),
      [failing],
      "leader",
      at,
      undefined,
      false,
      { agentId: "f0", said: "x".repeat(SAID_KEPT_CHARS + 1) },
    );
    expect(told[0]!.rungs![0]).toMatchObject({ agentId: "f0" });
    expect(told[0]!.rungs![0]!.said).toHaveLength(SAID_KEPT_CHARS);
    const back = readStandings(JSON.parse(JSON.stringify(told)));
    expect(back.standings).toEqual(told);
  });
});
