import { conditionJson } from "./tasksStorage/current/condition.js";
import { SOME_MARKS } from "./condition.testKit.js";
import { linkId } from "./github.js";
import { taskId, escalationId } from "./orchestrationIds.js";
import { taskSubject } from "./subject.js";
import { anAgentId } from "./ids.testKit.js";
import { sameCondition, isOfCard, taskCondition } from "./condition.js";
import { ROW_KINDS } from "./condition.js";
import { describe, expect, it } from "vitest";
import { clockTime } from "./clockTime.js";
import {
  type Finding,
  eventInFlight,
  lastWordsSection,
  nextRung,
  QUOTED_WORDS_CHARS,
  READ_IN_FULL,
  SAID_KEPT_CHARS,
  type Row,
  ROW_RULES,
  rowsNow,
  rowsUntold,
  unsettledEvent,
  withRung,
} from "./row.js";
import { readRows } from "./tasksStorage/current/ledger.js";

const failing: Finding = {
  subject: taskSubject(taskId(1)),
  kind: "ci_failing",
  marks: { card: linkId("acme/app#9"), head: "abc" },
  text: "CI が失敗しています: acme/app#9",
};
const noMember: Finding = {
  subject: taskSubject(taskId(1)),
  kind: "start_member",
  marks: null,
  text: "%1 に動ける担当がいません。",
};
const notMoving: Finding = {
  subject: taskSubject(taskId(1)),
  kind: "no_progress",
  marks: "f1",
  text: "止まっています。",
};

const row = (one: Finding, at = 10): Row => ({ ...one, at });
const tell = (
  rows: readonly Row[],
  one: Finding,
  to: "member" | "leader",
  at: number,
) =>
  rows.map((row) =>
    sameCondition(row, one) ? withRung(row, to, at, row.text) : row,
  );

describe("the ladder (nextRung)", () => {
  it("starts on the kind's first responder: the member's events at the member, the leader's at the leader", () => {
    expect(nextRung(row(failing))).toBe("member");
    expect(nextRung(row(notMoving))).toBe("member");
    expect(nextRung(row(noMember))).toBe("leader");
  });

  it("climbs member → leader → master, one rung each, never the same rung twice", () => {
    let rows: readonly Row[] = [row(failing)];
    rows = tell(rows, failing, "member", 20);
    expect(nextRung(rows[0]!)).toBe("leader");
    rows = tell(rows, failing, "leader", 30);
    expect(nextRung(rows[0]!)).toBe("master");
    expect(rows[0]!.rungs?.map((one) => one.to)).toEqual(["member", "leader"]);
    // The leader's own: leader, then master.
    const leaders = tell([row(noMember)], noMember, "leader", 20);
    expect(nextRung(leaders[0]!)).toBe("master");
  });

  it("records no rung of the master's: past the leader the master is next, and a stored one does not read", () => {
    let rows: readonly Row[] = [row(failing)];
    rows = tell(rows, failing, "member", 20);
    rows = tell(rows, failing, "leader", 30);
    expect(nextRung(rows[0]!)).toBe("master");
    const stored = JSON.parse(
      JSON.stringify(rows.map(conditionJson)),
    ) as Record<string, unknown>[];
    const { rows: read } = readRows([
      {
        ...stored[0],
        rungs: [
          ...(stored[0]!["rungs"] as unknown[]),
          { to: "master", at: 40, text: "trouble 1: マスターが閉じた" },
        ],
      },
    ]);
    expect(read[0]!.rungs?.map((one) => one.to)).toEqual(["member", "leader"]);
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
      const one: Finding = {
        ...taskCondition(kind, taskId(1), SOME_MARKS[kind]),
        text: "",
      };
      expect(ROW_RULES[kind].once, kind).toBe(true);
      expect(nextRung(tell([row(one)], one, "member", 20)[0]!), kind).toBe(
        undefined,
      );
    }
    const talk: Finding = { ...noMember, kind: "direct_talk", marks: 1 };
    expect(nextRung(tell([row(talk)], talk, "leader", 20)[0]!)).toBe(undefined);
  });

  it("never tells a quiet row (ours, or a baseline)", () => {
    expect(nextRung({ ...row(failing), quiet: true })).toBeUndefined();
  });

  it("has no count and no then: the kind table holds only the first responder and how it is observed", () => {
    for (const kind of ROW_KINDS) {
      const keys = Object.keys(ROW_RULES[kind]);
      expect(keys, kind).not.toContain("limit");
      expect(keys, kind).not.toContain("then");
      expect(keys, kind).not.toContain("to");
      // A usage limit's reset is nobody's to settle: told to nobody.
      expect(
        kind === "usage_limit" ? [undefined] : ["leader", "member"],
        kind,
      ).toContain(ROW_RULES[kind].first);
    }
  });
});

describe("one event at a time (eventInFlight)", () => {
  it("keeps the one told in flight until its condition is read false, whatever waits behind it", () => {
    const older: Finding = { ...failing, kind: "conflict", marks: linkId("x") };
    let rows: readonly Row[] = [row(older, 5), row(failing, 10)];
    rows = tell(rows, failing, "member", 20);
    expect(eventInFlight(rows, true)?.kind).toBe("ci_failing");
    // Read false: the next in the queue.
    rows = rowsNow(rows, [older], READ_IN_FULL, 30);
    expect(eventInFlight(rows, true)?.kind).toBe("conflict");
  });

  it("takes the leader's first, then the oldest, no_progress last", () => {
    const rows = [
      row(notMoving, 1),
      row(failing, 3),
      row({ ...failing, kind: "conflict", marks: linkId("x") }, 2),
      row({ ...noMember, kind: "wait_unrecorded", marks: {} }, 4),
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
    const screening: Finding = {
      subject: taskSubject(taskId(1)),
      kind: "screening",
      marks: escalationId(12),
      text: "!12 が審査を待っている",
    };
    expect(eventInFlight([row(screening)], true)).toBeUndefined();
    expect(rowsUntold([row(screening)], "screening")).toHaveLength(1);
    expect(
      rowsUntold(tell([row(screening)], screening, "leader", 2), "screening"),
    ).toEqual([]);
  });
});

describe("the ledger's rows (rowsNow)", () => {
  it("start the ladder afresh for other marks, and drop a condition that no longer holds", () => {
    const said = tell([row(notMoving)], notMoving, "member", 20);
    const moved = rowsNow(
      said,
      [{ ...notMoving, marks: "f2" }],
      READ_IN_FULL,
      30,
    );
    expect(moved).toEqual([{ ...notMoving, marks: "f2", at: 30 }]);
    expect(rowsNow(moved, [], READ_IN_FULL, 40)).toEqual([]);
  });

  it("make a count new only past the highest recorded (told afresh from its first rung): fewer keeps the row and what was said", () => {
    const threads = (count: number): Finding => ({
      subject: taskSubject(taskId(1)),
      kind: "review_comments",
      marks: linkId("acme/app#9"),
      text: `未解決 ${String(count)}`,
      count,
    });
    const said = tell(
      rowsNow([], [threads(3)], READ_IN_FULL, 10),
      threads(3),
      "member",
      15,
    );
    const rungs = said[0]!.rungs;
    expect(rowsNow(said, [threads(4)], READ_IN_FULL, 20)).toEqual([
      { ...threads(4), at: 20 },
    ]);
    expect(rowsNow(said, [threads(2)], READ_IN_FULL, 20)).toEqual([
      { ...threads(2), count: 3, at: 10, rungs },
    ]);
  });

  it("keep a row its rule could not read as it stands, its rungs too: cleared only when read and false", () => {
    const said = tell(
      rowsNow([], [failing], READ_IN_FULL, 10),
      failing,
      "member",
      15,
    );
    const unread = rowsNow(
      said,
      [],
      (one) => isOfCard(one, linkId("acme/app#9")),
      20,
    );
    expect(unread).toEqual(said);
    expect(rowsNow(unread, [], READ_IN_FULL, 30)).toEqual([]);
  });

  it("keep a one-off until it is told, then let it go", () => {
    const talked: Finding = {
      subject: taskSubject(taskId(1)),
      kind: "direct_talk",
      marks: 1,
      text: "直接会話が終わった",
    };
    const kept = rowsNow([], [], READ_IN_FULL, 10, [talked]);
    expect(rowsNow(kept, [], READ_IN_FULL, 20)).toEqual(kept);
    const said = tell(kept, talked, "leader", 30);
    expect(rowsNow(said, [], READ_IN_FULL, 40)).toEqual([]);
  });

  it("are one condition per subject, kind and marks: another subject is another row", () => {
    const other: Finding = { ...failing, subject: taskSubject(taskId(2)) };
    const rows = tell(
      rowsNow([], [failing, other], READ_IN_FULL, 1),
      failing,
      "member",
      2,
    );
    expect(rows.map((one) => [one.subject, one.rungs?.length ?? 0])).toEqual([
      [{ kind: "task", id: 1 }, 1],
      [{ kind: "task", id: 2 }, 0],
    ]);
  });
});

describe("reading the ledger back", () => {
  it("reads back what reads, its rungs and quiet, and names what does not", () => {
    const one: Row = {
      ...failing,
      at: 1,
      rungs: [{ to: "member", at: 2, text: "CI が失敗しています" }],
    };
    const quiet: Row = { ...noMember, at: 3, quiet: true };
    expect(
      readRows(JSON.parse(JSON.stringify([one, quiet].map(conditionJson)))),
    ).toEqual({
      rows: [one, quiet],
      unparsed: [],
    });
    // A row on the person's board before version 7 is an escalation now,
    // and a kind that is gone is no row: neither is read as one.
    const kept = conditionJson(one);
    const odd = [
      { ...kept, kind: "mystery" },
      { ...kept, kind: "stalled" },
      { kind: "ci_failing" },
      3,
      { ...kept, board: 4 },
      { ...kept, answered: 5 },
      { ...kept, note: "マスターにしか決められない" },
    ];
    expect(readRows([kept, ...odd])).toEqual({
      rows: [one],
      unparsed: odd,
    });
    expect(readRows(undefined)).toEqual({ rows: [], unparsed: [] });
    expect(readRows({ kind: "ci_failing" })).toEqual({
      rows: [],
      unparsed: [{ kind: "ci_failing" }],
    });
  });
});

describe("the master's rung (unsettledEvent)", () => {
  it("says a failure the event quotes in the person's words, and keeps an Agent's", () => {
    const failed: Finding = {
      subject: taskSubject(taskId(1)),
      kind: "start_failed",
      marks: "failing",
      text: "agent-new が 2 回続けて失敗しました: ENOENT: no such file",
      shown:
        "エージェントの起動が 2 回続けて失敗しました: ファイルがありません",
    };
    const [stored] = tell([row(failed)], failed, "leader", 20);
    const [read] = readRows(
      JSON.parse(JSON.stringify([stored!].map(conditionJson))),
    ).rows;
    const { markdown, reason } = unsettledEvent(read!, [], undefined, {
      now: 0,
      name: () => undefined,
    });
    expect(markdown).toContain(failed.shown);
    expect(markdown).not.toContain("ENOENT");
    expect(reason).toEqual({ message: failed.text, shown: failed.shown });
  });

  it("follows the failure an event quotes, told or not", () => {
    const failed: Finding = { ...noMember, text: "a", shown: "あ" };
    const told = tell([row(failed)], failed, "leader", 20);
    const next = rowsNow(
      told,
      [{ ...failed, text: "b", shown: "い" }],
      READ_IN_FULL,
      30,
    );
    expect(next[0]).toMatchObject({ text: "b", shown: "い", at: 10 });
    expect(next[0]!.rungs).toHaveLength(1);
    const { shown: _shown, ...plain } = failed;
    void _shown;
    expect(rowsNow(next, [plain], READ_IN_FULL, 40)[0]).not.toHaveProperty(
      "shown",
    );
  });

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
    const {
      title,
      markdown: told,
      record: markdown,
    } = unsettledEvent(said, ["acme/app#9: 開いている"], undefined, {
      now,
      name: () => undefined,
    });
    // In the person's words: the event by what it is called, never its
    // kind's id; times on their clock, never an ISO stamp.
    expect(title).toBe("誰も解消できなかった: %1 の CI が落ちている");
    // A kind called in Japanese stands against the の with no space.
    expect(
      unsettledEvent(
        { ...said, kind: "untracked_issue", marks: null },
        [],
        undefined,
        {
          now,
          name: () => undefined,
        },
      ).title,
    ).toBe("誰も解消できなかった: %1 の担当になった未追跡の Issue");
    // The person's part says what stands and what they can do; the line an
    // agent was told, a command in it, is the record's alone.
    expect(told).toContain(
      "「%1 の CI が落ちている」が、メンバーとリーダーに伝えたあとも続いています。",
    );
    expect(told).toContain("「再試行」: ");
    expect(told).toContain("「閉じる」: ");
    expect(told).not.toContain(failing.text);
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
      ).record,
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
      expect((ROW_KINDS as readonly string[]).includes(kind), kind).toBe(false);
    for (const kind of ROW_KINDS)
      expect(Object.keys(ROW_RULES[kind]), kind).not.toContain("premise");
  });
});

describe("the last words of those told on the ladder (lastWordsSection)", () => {
  const at = Date.UTC(2026, 0, 1, 1);
  const member = anAgentId("a1b2c3d4-0000-4000-8000-000000000000");
  const shown = {
    now: at,
    name: (id: string) =>
      id === member ? "member-7" : id === "f0" ? "%7 task.notice" : undefined,
  };
  const told = clockTime(at, at);

  it("says of a turn that was cut that it was cut, with its words so far", () => {
    const rung = { to: "member", at, text: "t", agentId: member } as const;
    const of = (text: string) =>
      lastWordsSection([rung], [{ kind: "said", text, cut: true }], shown);
    expect(of("途中まで")).toContain("> 途中まで\n\n（ターンは途中で切れた");
    expect(of("")).toContain("（ターンは途中で切れた");
    expect(of("")).not.toContain("何も言わずに");
  });

  it("quotes each agent told as its own, and says why where there are no words", () => {
    const section = lastWordsSection(
      [
        { to: "member", at, text: "t", agentId: member },
        { to: "leader", at, text: "t", agentId: anAgentId("f0") },
        { to: "leader", at, text: "t", agentId: anAgentId("f1") },
        { to: "leader", at, text: "t", agentId: anAgentId("f2") },
        { to: "leader", at, text: "t", agentId: anAgentId("f3") },
        { to: "leader", at, text: "t", failed: true, agentId: anAgentId("f4") },
        { to: "leader", at, text: "t" },
      ],
      [
        { kind: "said", text: "一行目\n\n三行目" },
        { kind: "said", text: "  " },
        { kind: "no_turn" },
        { kind: "not_found" },
        { kind: "gone" },
        undefined,
        undefined,
      ],
      shown,
    );
    // A member by its name, the time on the person's clock; a leader's turn,
    // which closed with its fork, by its role alone — never an id.
    expect(section).toContain(
      `### メンバー [member-7](devhub:agent/${member})（${told} に伝えた）\n\n> 一行目\n>\n> 三行目\n`,
    );
    expect(section).toContain(
      `### リーダー（${told} に伝えた）\n\n（何も言わずにターンを終えた）`,
    );
    expect(section).toContain(
      `### リーダー（${told} に伝えた）\n\n（伝えた語を受けたターンが終わっていない`,
    );
    expect(section).not.toMatch(
      /f[0-4]\]|task\.notice|a1b2c3d4\]|\d{4}-\d\d-\d\dT/u,
    );
    expect(section).toContain(
      "（伝えた語を受けたターンが終わっていない: 取っていないか、まだ動いている）",
    );
    expect(section).toContain("（伝えた語がその会話に見つからない");
    expect(section).toContain(
      "（その会話はもうない: エージェントが閉じられた）",
    );
    expect(section).toContain(
      "（そのターンは失敗した: 伝えた語は誰にも読まれていない）",
    );
    expect(section).toContain("（誰に伝えたか記録がない: 言葉を読めない）");
    expect(section).not.toContain("マスター");
    expect(section).not.toContain("## 全文");
    expect(
      lastWordsSection(
        [{ to: "member", at, text: "t", agentId: member }],
        [{ kind: "unread", reason: "EACCES" }],
        shown,
      ),
    ).toContain("（会話を読めなかった: EACCES）");
  });

  it("cuts a long one where it is quoted, and gives it whole at the end", () => {
    const long = "あ".repeat(QUOTED_WORDS_CHARS + 5);
    const section = lastWordsSection(
      [{ to: "leader", at, text: "t", agentId: anAgentId("f0") }],
      [{ kind: "said", text: long }],
      shown,
    );
    expect(section).toContain(
      `> ${"あ".repeat(QUOTED_WORDS_CHARS)}\n\n(ここまで ${String(QUOTED_WORDS_CHARS)} 字。全 ${String(long.length)} 字は末尾の「全文」に)`,
    );
    expect(section.endsWith(`## 全文\n\n### リーダー\n\n> ${long}`)).toBe(true);
  });

  it("keeps on a rung whom it was told to and the words its turn said (cut), read back from the file", () => {
    const told = rowsNow([], [failing], READ_IN_FULL, 0).map((row) =>
      withRung(row, "leader", at, row.text, false, {
        agentId: anAgentId("f0"),
        said: "x".repeat(SAID_KEPT_CHARS + 1),
      }),
    );
    expect(told[0]!.rungs![0]).toMatchObject({ agentId: "f0" });
    expect(told[0]!.rungs![0]!.said).toHaveLength(SAID_KEPT_CHARS);
    const back = readRows(JSON.parse(JSON.stringify(told.map(conditionJson))));
    expect(back.rows).toEqual(told);
  });
});
