import { aFailedAct } from "./failedAct.testKit.js";
import { taskId } from "./orchestrationIds.js";
import { describe, expect, it } from "vitest";
import type { FailedAct } from "./failedAct.js";
import { leftAlone } from "./taskMoment.js";
import {
  anEscalation,
  aRow,
  aTask,
  aTrouble,
  taskMoment,
  type Said,
} from "./taskMoment.testKit.js";
import {
  TASK_STATE_DISPLAY_WORDS,
  TASK_STATE_WORDS,
  taskStateDisplayWords,
  taskStateOf,
  taskStateWords,
} from "./taskState.js";
import {
  causeCondition,
  stepRule,
  unreadWords,
  type UnreadWait,
} from "./wait.js";

/** Its clean-up failed, tried again at 05:18. */
const failed: FailedAct = aFailedAct({
  reason: { message: "Permission denied", shown: "権限がありません" },
  tries: 2,
  next: new Date(2026, 0, 5, 5, 18).getTime(),
});

const AT_WORK: Said = {
  working: true,
};
const TALKED_WITH: Said = {
  task: aTask({ agents: [{ ...aTask().agents[0]!, directTalk: 1 }] }),
};
const LEADER_ON_IT: Said = { leaderTurn: "going" };
const ASKS_THE_PERSON: Said = { escalations: [anEscalation()] };
const GATED: Said = { held: { kind: "gated" } };
const TERMINAL: Said = { holder: "terminal" };

/** The state of a task all of `facts` hold of. */
const stateOf = (...facts: readonly Said[]) =>
  taskStateOf(
    taskMoment(facts.reduce<Said>((all, one) => ({ ...all, ...one }), {})),
  );
const kindOf = (...facts: readonly Said[]) => stateOf(...facts).kind;
const wordsOf = (...facts: readonly Said[]) =>
  taskStateWords(stateOf(...facts));

describe("a task's state", () => {
  it("follows 処理中 > 直接会話中 > 確認中 > 回答待ち > 待機, then 放置", () => {
    const all = [AT_WORK, TALKED_WITH, LEADER_ON_IT, ASKS_THE_PERSON, GATED];
    expect(all.map((_, at) => wordsOf(...all.slice(at)))).toEqual([
      "処理中",
      "直接会話中",
      "確認中",
      "回答待ち",
      "待機 (前が未了)",
    ]);
    expect(wordsOf()).toBe("放置 (次: 何をするか決める)");
  });

  it("is 確認中 while the screener reads its escalation, never 放置", () => {
    expect(wordsOf({ screener: true })).toBe("確認中");
  });

  it("is 確認中 while its cards are read again before it is told on; what holds it, or stands before the person, comes first", () => {
    const rereading = { rereading: true };
    expect(kindOf(rereading)).toBe("checking");
    expect(kindOf(rereading, ASKS_THE_PERSON)).toBe("answer");
    expect(kindOf(rereading, { off: true })).toBe("waiting");
  });

  it("is 待機 while the loop keeps it waiting, with why", () => {
    expect(wordsOf({ off: true })).toBe("待機 (オフ)");
    expect(wordsOf({ away: true })).toBe("待機 (ネットワーク待ち)");
    expect(
      wordsOf({
        held: { kind: "cards", cards: { kind: "held", state: "寝かせ中" } },
      }),
    ).toBe("待機 (寝かせ中)");
  });

  it("is 待機 with its cause once the person knows of that, whatever else would keep it waiting", () => {
    const known: Said = {
      troubles: [
        aTrouble(causeCondition({ kind: "no_leader" }), {
          tasks: [taskId(1)],
          seen: { at: 0 },
        }),
      ],
    };
    expect(wordsOf(known)).toBe("待機 (リーダーが動いていない)");
    expect(stateOf(known, { off: true })).toEqual({
      kind: "waiting",
      on: { kind: "no_leader" },
      known: true,
    });
    expect(kindOf(known, ASKS_THE_PERSON)).toBe("answer");
    expect(kindOf(known, AT_WORK)).toBe("processing");
  });

  it("has no state, word or label that says a task waits in a queue", () => {
    const words = [
      ...Object.values(TASK_STATE_WORDS),
      ...Object.values(TASK_STATE_DISPLAY_WORDS),
    ].join(" ");
    expect(words).not.toMatch(/処理待ち|確認待ち|Queued|Pending/u);
  });

  it("carries what acts next on a 放置 task, and says once it is overdue that it is reported", () => {
    const event = aRow("no_progress", "leader");
    const on = { kind: "tell", rung: "leader", event: "no_progress" } as const;
    expect(stateOf({ event })).toEqual({
      kind: "neglected",
      on,
      overdue: false,
    });
    const overdue = stateOf({
      event,
      stood: { on: "stood tell no_progress leader", ms: stepRule(on).limitMs },
    });
    expect(overdue).toEqual({ kind: "neglected", on, overdue: true });
    expect(taskStateWords(overdue)).toBe(
      "放置 (次: 進められないことを報告する)",
    );
  });

  it("is 待機, not 放置, while the one event that stands is one the person muted", () => {
    expect(wordsOf({ muted: aRow("no_progress") })).toBe(
      "待機 (マスターが通知を止めた)",
    );
  });

  it("is 待機, not 放置, while an act that failed waits for its next try, saying when", () => {
    expect(stateOf({ failed })).toEqual({
      kind: "waiting",
      on: { kind: "retry", failed },
    });
    expect(wordsOf({ failed })).toMatch(
      /^待機 \(後片付けが失敗、.*05:18 に再試行\)$/u,
    );
  });

  it("is what its clean-up is, once its close or drop was decided, whoever still works on it", () => {
    const all = [
      { ending: true },
      AT_WORK,
      TALKED_WITH,
      LEADER_ON_IT,
      TERMINAL,
    ];
    expect(wordsOf(...all)).toBe("待機 (後片付け中)");
    // Its report before the person.
    expect(kindOf(...all, ASKS_THE_PERSON)).toBe("answer");
  });

  it("is never 放置 once its close or drop was decided: a clean-up that keeps failing, or does not end, is 待機 on it", () => {
    const failing = { ...failed, tries: 100 };
    expect(stateOf({ ending: true, failed: failing })).toEqual({
      kind: "waiting",
      on: { kind: "retry", failed: failing },
    });
    expect(
      stateOf({
        ending: true,
        stood: { on: "stood wait closing", ms: Number.MAX_SAFE_INTEGER },
      }),
    ).toEqual({ kind: "waiting", on: { kind: "closing" } });
  });

  it("is 待機 (ターミナルのエージェント) before all else while a terminal is bound: nothing else of it can be read", () => {
    expect(
      wordsOf(AT_WORK, TALKED_WITH, LEADER_ON_IT, ASKS_THE_PERSON, TERMINAL),
    ).toBe("待機 (ターミナルのエージェント)");
  });

  it("is left alone off and with a terminal, and nowhere else", () => {
    expect(leftAlone(taskMoment(TERMINAL))).toBe(true);
    expect(leftAlone(taskMoment({ off: true }))).toBe(true);
    expect(leftAlone(taskMoment(GATED))).toBe(false);
    expect(leftAlone(taskMoment())).toBe(false);
  });

  it("says plain 待機 on screen whatever holds the task", () => {
    const blocked: Said = {
      held: { kind: "cards", cards: { kind: "blocked" } },
    };
    for (const facts of [{ off: true }, GATED, TERMINAL, blocked])
      expect(taskStateDisplayWords(stateOf(facts))).toBe("待機");
  });
});

describe("a task whose cards are not read yet", () => {
  const unread = (on: UnreadWait): Said => ({
    held: { kind: "unread", on },
  });

  it("is 未読, never 待機: nothing known holds it", () => {
    const reading = unread({ kind: "github" });
    expect(wordsOf(reading)).toBe("未読 (カード未読: GitHub から読み込み中)");
    // Below 回答待ち, above nothing else that waits.
    expect(kindOf(reading, ASKS_THE_PERSON)).toBe("answer");
    expect(kindOf(reading, LEADER_ON_IT)).toBe("checking");
  });

  it("says a failed read with GitHub's words and the rate limit with its reset: never a bare 未読込", () => {
    const reason = {
      message: "Could not resolve to an Issue",
      shown: "GitHub にありません。",
    };
    const retry = {
      kind: "retry",
      failed: { ...failed, act: "read", reason },
    } as const;
    const limit = {
      kind: "rate_limit",
      words: "GitHub の rate limit: 残り 3/5000",
    } as const;
    const shown = (on: UnreadWait) =>
      taskStateDisplayWords(stateOf(unread(on)));
    expect(shown({ kind: "github" })).toBe("読込中");
    expect(shown(retry)).toBe("読込失敗");
    expect(shown(limit)).toBe("読込待ち");
    // Due again, or held by the limit: failed still, until a read succeeds.
    const { failed: last } = retry;
    expect(shown({ kind: "github", failed: last })).toBe("読込失敗");
    expect(shown({ ...limit, failed: last })).toBe("読込失敗");
    expect(unreadWords({ kind: "github", failed: last }, "message")).toBe(
      "GitHub から読めない: Could not resolve to an Issue（読み直し中）",
    );
    expect(unreadWords({ ...limit, failed: last }, "message")).toBe(
      `GitHub から読めない: Could not resolve to an Issue（${limit.words}）`,
    );
    expect(wordsOf(unread(retry))).toContain(
      "GitHub から読めない: Could not resolve to an Issue",
    );
    expect(unreadWords(retry, "shown")).toContain(
      "GitHub から読めない: GitHub にありません。",
    );
    expect(unreadWords(limit, "shown")).toBe(limit.words);
  });
});
