import { describe, expect, it } from "vitest";
import {
  taskStateOf,
  taskStateWords,
  type TaskStateFacts,
} from "./taskState.js";

const none: TaskStateFacts = {
  done: false,
  member: false,
  leader: false,
  answer: false,
};

describe("a task's state", () => {
  it("is 処理中 for a member's run: its agent at work, or a run accepted for it", () => {
    expect(taskStateWords(taskStateOf({ ...none, member: true }))).toBe(
      "処理中",
    );
  });

  it("is 直接会話中 while the person talks with its member, below a member's run only", () => {
    expect(
      taskStateWords(
        taskStateOf({ ...none, direct: true, leader: true, answer: true }),
      ),
    ).toBe("直接会話中");
    expect(
      taskStateWords(taskStateOf({ ...none, direct: true, member: true })),
    ).toBe("処理中");
  });

  it("is 確認中 for a leader turn about it", () => {
    expect(taskStateWords(taskStateOf({ ...none, leader: true }))).toBe(
      "確認中",
    );
  });

  it("is 確認中 while the screener reads its escalation, never 放置", () => {
    expect(taskStateWords(taskStateOf({ ...none, screener: true }))).toBe(
      "確認中",
    );
  });

  it("is 回答待ち while its escalation waits on the board", () => {
    expect(taskStateWords(taskStateOf({ ...none, answer: true }))).toBe(
      "回答待ち",
    );
  });

  it("is 待機 while the loop keeps it waiting, with why", () => {
    expect(
      taskStateWords(taskStateOf({ ...none, waitReason: { kind: "off" } })),
    ).toBe("待機 (オフ)");
    expect(
      taskStateWords(taskStateOf({ ...none, waitReason: { kind: "gated" } })),
    ).toBe("待機 (前が未了)");
    expect(
      taskStateWords(
        taskStateOf({
          ...none,
          waitReason: {
            kind: "cards",
            cards: { kind: "held", state: "寝かせ中" },
          },
        }),
      ),
    ).toBe("待機 (寝かせ中)");
  });

  it("has no state, word or label that says a task waits in a queue", async () => {
    const { TASK_STATE_WORDS, TASK_STATE_DISPLAY_WORDS } = await import(
      "./taskState.js"
    );
    const words = [
      ...Object.values(TASK_STATE_WORDS),
      ...Object.values(TASK_STATE_DISPLAY_WORDS),
    ].join(" ");
    expect(words).not.toMatch(/処理待ち|確認待ち|Queued|Pending/u);
  });

  it("is 放置 when none of those holds, and 完了 once done", () => {
    expect(taskStateOf(none)).toEqual({ kind: "neglected" });
    expect(taskStateWords(taskStateOf(none))).toBe("放置");
    expect(taskStateOf({ ...none, done: true, member: true }).kind).toBe(
      "done",
    );
  });

  it("follows 処理中 > 確認中 > 回答待ち > 待機, then 放置", () => {
    const all: TaskStateFacts = {
      done: false,
      member: true,
      leader: true,
      answer: true,
      waitReason: { kind: "gated" },
    };
    expect(taskStateOf(all).kind).toBe("processing");
    expect(taskStateOf({ ...all, member: false }).kind).toBe("checking");
    expect(taskStateOf({ ...all, member: false, leader: false }).kind).toBe(
      "answer",
    );
    expect(
      taskStateOf({ ...all, member: false, leader: false, answer: false }).kind,
    ).toBe("waiting");
  });

  it("is 待機 (端末エージェント) before all but 完了 while a terminal is bound: nothing else of it can be read", () => {
    const why = { kind: "unreadable", agent: "t1" } as const;
    const all: TaskStateFacts = {
      done: false,
      member: true,
      direct: true,
      leader: true,
      answer: true,
      waitReason: why,
    };
    expect(taskStateOf(all)).toEqual({ kind: "waiting", why });
    expect(taskStateOf({ ...all, done: true })).toEqual({ kind: "done" });
  });
});

describe("a task whose cards are not read yet", () => {
  it("is 未読, never 待機: nothing known holds it", async () => {
    const { taskStateDisplayWords } = await import("./taskState.js");
    const unread: TaskStateFacts = {
      ...none,
      waitReason: { kind: "cards", cards: { kind: "unknown" } },
    };
    const state = taskStateOf(unread);
    // No reason given: a read on its way.
    expect(state).toEqual({ kind: "unread", why: { kind: "reading" } });
    expect(taskStateWords(state)).toBe(
      "未読 (カード未読: GitHub から読み込み中)",
    );
    expect(taskStateDisplayWords(state)).toBe("読込中");
    // Below 回答待ち, above nothing else that waits.
    expect(taskStateOf({ ...unread, answer: true }).kind).toBe("answer");
    expect(taskStateOf({ ...unread, leader: true }).kind).toBe("checking");
  });
});

describe("why a task's cards are not read (statiolake/project-items#305)", () => {
  it("says a failed read with GitHub's words and the rate limit with its reset: never a bare 未読込", async () => {
    const { taskStateDisplayWords, cardsUnreadWords } = await import(
      "./taskState.js"
    );
    const unread: TaskStateFacts = {
      ...none,
      waitReason: { kind: "cards", cards: { kind: "unknown" } },
    };
    const failed = taskStateOf({
      ...unread,
      unread: { kind: "failed", reason: "Could not resolve to an Issue" },
    });
    expect(failed).toEqual({
      kind: "unread",
      why: { kind: "failed", reason: "Could not resolve to an Issue" },
    });
    expect(taskStateDisplayWords(failed)).toBe("読込失敗");
    expect(taskStateWords(failed)).toContain(
      "GitHub から読めない: Could not resolve to an Issue",
    );
    const held = taskStateOf({
      ...unread,
      unread: { kind: "held", words: "GitHub の rate limit: 残り 3/5000" },
    });
    expect(taskStateDisplayWords(held)).toBe("読込待ち");
    expect(
      cardsUnreadWords({
        kind: "held",
        words: "GitHub の rate limit: 残り 3/5000",
      }),
    ).toBe("GitHub の rate limit: 残り 3/5000");
  });
});

describe("what the screen says of waiting and of the workflow step", () => {
  it("says plain Waiting whatever holds the task, while the CLI keeps the reason", async () => {
    const { taskStateDisplayWords, taskStateWords } = await import(
      "./taskState.js"
    );
    const held = [
      { kind: "blocked" },
      { kind: "unknown" },
      { kind: "held", state: "寝かせ中" },
      { kind: "held", state: "担当が他の人" },
    ] as const;
    for (const cards of held)
      expect(
        taskStateDisplayWords({
          kind: "waiting",
          why: { kind: "cards", cards },
        }),
      ).toBe("待機");
    expect(
      taskStateDisplayWords({ kind: "waiting", why: { kind: "off" } }),
    ).toBe("待機");
    expect(
      taskStateWords({
        kind: "waiting",
        why: { kind: "cards", cards: held[2] },
      }),
    ).toBe("待機 (寝かせ中)");
  });

  it("says a task with a terminal agent bound waits, for the terminal, and is left alone like off", async () => {
    const { leftAlone, taskStateDisplayWords, taskStateWords } = await import(
      "./taskState.js"
    );
    const why = { kind: "unreadable", agent: "t1" } as const;
    expect(taskStateWords({ kind: "waiting", why })).toBe(
      "待機 (端末エージェント)",
    );
    expect(taskStateDisplayWords({ kind: "waiting", why })).toBe("待機");
    expect(leftAlone(why)).toBe(true);
    expect(leftAlone({ kind: "off" })).toBe(true);
    expect(leftAlone({ kind: "gated" })).toBe(false);
    expect(leftAlone(undefined)).toBe(false);
  });

  it("names the step, says a task in no step outright, and has no line without a workflow", async () => {
    const { workflowStepWords } = await import("./taskState.js");
    expect(workflowStepWords(undefined)).toBeUndefined();
    expect(
      workflowStepWords({
        project: "acme/1",
        status: "matched",
        name: "Review",
      }),
    ).toEqual({ step: "Review", project: "acme/1", anomaly: false });
    expect(
      workflowStepWords({ project: "acme/1", status: "unmatched" }),
    ).toEqual({
      step: "ステップ未確定",
      project: "acme/1",
      anomaly: true,
    });
    expect(
      workflowStepWords({
        project: "acme/1",
        status: "ambiguous",
        candidates: ["A", "B"],
      })?.step,
    ).toBe("ステップ未確定 (A / B)");
    expect(
      workflowStepWords({ project: "acme/1", status: "unread" })?.anomaly,
    ).toBe(false);
  });

  it("says why a step is not read, as the task's state says it: being read, failed with GitHub's words, or held (#171)", async () => {
    const { workflowStepWords } = await import("./taskState.js");
    expect(
      workflowStepWords({ project: "acme/1", status: "unread" })?.step,
    ).toBe("ステップ未確定 (GitHub から読み込み中)");
    expect(
      workflowStepWords({
        project: "acme/1",
        status: "unread",
        unread: { kind: "failed", reason: "Bad credentials" },
      }),
    ).toEqual({
      step: "ステップ未確定 (GitHub から読めない: Bad credentials (巡回ごとに読み直す))",
      project: "acme/1",
      anomaly: true,
    });
    expect(
      workflowStepWords({
        project: "acme/1",
        status: "unread",
        unread: { kind: "held", words: "rate limit" },
      })?.step,
    ).toBe("ステップ未確定 (rate limit)");
  });
});
