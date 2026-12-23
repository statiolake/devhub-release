import { taskId } from "./orchestrationIds.js";
import { describe, expect, it } from "vitest";
import {
  ACT_WORDS,
  isTaskAct,
  REPORT_AFTER_TRIES,
  type FailedAct,
  type TaskAct,
} from "./failedAct.js";
import { bothRead } from "./refusal.js";
import {
  anEscalation,
  aTask,
  taskMoment,
  type Said,
} from "./taskMoment.testKit.js";
import { causeOf, isStep, waitMarks, type Due, type Wait } from "./wait.js";
import { CAUSES, STEPS } from "./wait.testKit.js";
import {
  causeReport,
  holdsEscalation,
  onCause,
  ownReport,
  type CauseReading,
} from "./waitReports.js";

const now = new Date(2026, 0, 5, 12, 0).getTime();

/** `act` failed `tries` times in a row, tried again in five minutes. */
const failed = (act: TaskAct, tries = REPORT_AFTER_TRIES): FailedAct => ({
  act,
  reason: {
    message: "GitHub から読めない:\nHTTP 502",
    shown: "GitHub から読めない:\n502",
  },
  tries,
  since: now - 60_000,
  at: now,
  next: now + 5 * 60_000,
});

type OwnWait = Parameters<typeof ownReport>[1];

const RETRIES = Object.keys(ACT_WORDS)
  .filter(isTaskAct)
  .map((act) => ({ kind: "retry", failed: failed(act, 7) }) as const);
/** What a task's own report can be on: a shared cause has the one between its tasks. */
const OWN: readonly OwnWait[] = [...RETRIES, ...STEPS].filter(
  (on) => causeOf(on, true) === undefined,
);

/** No name of the code's own is said to the person. */
const INTERNAL =
  /no_progress|leader_turn|wait_check|rate_limit|cleanup|no_leader|no_profile|undefined/u;

describe("how the open report on a cause has a task after a pass", () => {
  const due = (on: Wait, overdue = false): Due => ({ on, overdue });
  const pass = due({ kind: "pass" });
  const noLeader = taskMoment({ leader: false });

  it.each(CAUSES)("$kind: no more, once it was shown gone", (cause) => {
    expect(onCause(cause, "stands", noLeader, pass, true)).toBeUndefined();
    expect(
      onCause(cause, "stands", taskMoment({ off: true }), undefined, true),
    ).toBeUndefined();
  });

  it.each(CAUSES)(
    "$kind: as it was while the mode is off, which tries nothing",
    (cause) => {
      for (const was of ["stands", "rests"] as const)
        expect(
          onCause(cause, was, taskMoment({ off: true }), undefined, false),
        ).toBe(was);
    },
  );

  it.each(CAUSES)(
    "$kind: stands while nothing is known yet, and rests while somebody or something else has the task",
    (cause) => {
      const sessions = due({ kind: "sessions" });
      expect(onCause(cause, "stands", noLeader, sessions, false)).toBe(
        "stands",
      );
      for (const facts of [
        { working: true },
        { task: aTask({ agents: [{ ...aTask().agents[0]!, directTalk: 1 }] }) },
        { escalations: [anEscalation()] },
        { held: { kind: "gated" } },
      ] satisfies readonly Said[])
        expect(
          onCause(cause, "stands", taskMoment(facts), undefined, false),
        ).toBe("rests");
      for (const kind of ["draft", "background", "closing"] as const)
        expect(onCause(cause, "stands", noLeader, due({ kind }), false)).toBe(
          "rests",
        );
    },
  );

  it("stands on what waits on the cause itself, whatever was shown before", () => {
    const [leader, , github] = CAUSES;
    expect(
      onCause(leader!, "stands", noLeader, due({ kind: "no_leader" }), true),
    ).toBe("stands");
    const read = due({ kind: "retry", failed: failed("read") }, true);
    expect(onCause(github!, "stands", noLeader, read, true)).toBe("stands");
  });

  it("rests while the task goes on without it: its member is told with no leader, not with no card read", () => {
    const tell = due({ kind: "tell", rung: "member", event: "no_progress" });
    expect(
      CAUSES.map((cause) => onCause(cause, "stands", noLeader, tell, false)),
    ).toEqual(["rests", "rests", "stands", "stands"]);
  });

  it("stands while the leader turn that tries for a profile has not started", () => {
    const tried = taskMoment({ leaderTurn: "going" });
    const [leader, profile] = CAUSES;
    expect(onCause(profile!, "stands", tried, undefined, false)).toBe("stands");
    expect(onCause(leader!, "stands", tried, undefined, false)).toBe("rests");
  });
});

describe("a task's own report", () => {
  const report = (on: OwnWait) =>
    ownReport(
      { id: taskId(12), title: "読み込みを速くする" },
      on,
      {
        rungs: [
          { to: "member", at: now - 3_600_000, event: "no_progress" },
          {
            to: "leader",
            at: now - 1_800_000,
            event: "no_progress",
            failed: true,
          },
        ],
        stood: 600_000,
      },
      { now },
    );

  it.each(OWN.map((on) => [waitMarks(on), on] as const))(
    "%s: says why, what was tried and what the person can do, no internal name in it",
    (_marks, on) => {
      const { title, markdown } = report(on);
      expect(title).toContain("%12");
      expect(title.length).toBeLessThanOrEqual(200);
      expect(markdown.match(/^## .*$/gmu)).toEqual([
        "## 問題",
        "## DevHub が試したこと",
        "## できること",
      ]);
      expect(markdown).toContain("「再試行」: ");
      expect(markdown).toContain("「閉じる」: ");
      expect(markdown).toContain("をメンバーに伝えた");
      expect(markdown).toContain("その番が失敗した");
      expect(`${title}\n${markdown}`).not.toMatch(INTERNAL);
    },
  );

  it.each(RETRIES.filter((on) => causeOf(on, true) === undefined))(
    "$failed.act keeps failing: what failed and how often, the machine's own words, and when it is tried next",
    (on) => {
      const { title, markdown } = report(on);
      expect(title).toBe(
        `%12 の${ACT_WORDS[on.failed.act]}が 7 回続けて失敗している`,
      );
      expect(markdown).toContain("> GitHub から読めない:\n> 502");
      expect(markdown).toContain("すべて失敗した（最後は 12:00）");
      expect(markdown).toContain("- 次は 12:05 に試す");
      expect(markdown).toContain("いますぐもう一度試す");
    },
  );

  it("of a leader turn the mode holds names no next try: it goes again once on", () => {
    const words = (held: boolean) =>
      report({
        kind: "retry",
        failed: { ...failed("leader_turn", 7), ...(held ? { held } : {}) },
      }).markdown;
    expect(words(true)).toContain("オンにすると、また伝えます");
    expect(words(true)).not.toMatch(/- 次は |いますぐ|試し続け/u);
    expect(words(false)).toContain("- 次は 12:05 に試す");
    expect(words(false)).not.toContain("オン");
  });

  it("says so when nobody was told anything", () => {
    const { markdown } = ownReport(
      { id: taskId(1), title: "a" },
      { kind: "pass" },
      { rungs: [] },
      { now },
    );
    expect(markdown).toContain("まだ誰にも何も伝えていない");
  });

  it("leaves to the escalation itself what stands still of one", () => {
    const all: readonly Wait[] = [...RETRIES, ...STEPS, ...CAUSES];
    expect(
      all
        .filter(holdsEscalation)
        .map((on) => (on.kind === "retry" ? on.failed.act : on.kind))
        .sort(),
    ).toEqual([
      "draft",
      "leader_turn",
      "no_leader",
      "no_profile",
      "screening",
      "screening",
    ]);
    expect(isStep({ kind: "no_leader" })).toBe(true);
    expect(holdsEscalation({ kind: "no_leader" })).toBe(false);
  });
});

describe("the one report on a cause", () => {
  const CARD = "https://github.com/example/app/issues/7";
  const read: CauseReading = {
    tasks: [
      { id: taskId(3), title: "読み込みを速くする" },
      { id: taskId(12), title: "検索を直す" },
    ],
    failed: [],
    seen: false,
    now,
  };

  it.each(CAUSES)(
    "$kind: names every task it stops, what the person can do and what each button does, no internal name in it",
    (cause) => {
      const { title, markdown } = causeReport(cause, {
        ...read,
        failed: cause.kind === "github" ? [failed("read")] : [],
        url: cause.kind === "card" ? CARD : undefined,
      });
      expect(title.length).toBeLessThanOrEqual(200);
      expect(title.includes(CARD)).toBe(cause.kind === "card");
      expect(markdown.startsWith("## 問題")).toBe(true);
      expect(markdown).toContain(
        "- %3「読み込みを速くする」\n- %12「検索を直す」",
      );
      expect(markdown).toContain("## できること");
      expect(markdown).toContain("「再試行」: ");
      expect(markdown).toContain("「知らせを止める」: ");
      expect(markdown).not.toContain("「閉じる」");
      expect(`${title}\n${markdown}`).not.toMatch(INTERNAL);
    },
  );

  it("quotes the latest failure, in the person's words, and keeps it for an Agent", () => {
    const last = failed("read");
    const { markdown, reason } = causeReport(
      { kind: "github" },
      {
        ...read,
        failed: [last, { ...last, reason: bothRead("503"), at: now - 60_000 }],
      },
    );
    expect(markdown).toContain("  > GitHub から読めない:\n  > 502");
    expect(markdown).not.toContain("503");
    expect(reason).toEqual(last.reason);
  });

  it("offers to stop the alerts only until the person did", () => {
    const { markdown } = causeReport(
      { kind: "no_leader" },
      { ...read, seen: true },
    );
    expect(markdown).not.toContain("「知らせを止める」");
    expect(markdown).toContain("「再試行」: ");
  });

  it("says which profiles are out, and until when", () => {
    const { markdown } = causeReport(
      { kind: "no_profile" },
      {
        ...read,
        profiles: {
          until: now + 3_600_000,
          skipped: [
            {
              profile: "main",
              unusable: {
                provider: "example",
                reason: bothRead("使用上限"),
                until: now + 3_600_000,
              },
            },
          ],
        },
      },
    );
    expect(markdown).toContain("13:00 に使えるようになる見込み");
    expect(markdown).toContain("- main（example）: 使用上限、13:00 まで");
  });
});
