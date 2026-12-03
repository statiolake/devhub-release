import { describe, expect, it } from "vitest";
import {
  isUnconfirmed,
  taskStateOf,
  taskStateWords,
  type TaskStateFacts,
} from "./taskState.js";

const none: TaskStateFacts = {
  done: false,
  atWork: false,
  handling: false,
  answer: false,
  waiting: false,
};

describe("a task's state", () => {
  it("is 処理中 while an agent of it works", () => {
    expect(taskStateWords(taskStateOf({ ...none, atWork: true }))).toBe(
      "処理中",
    );
  });

  it("is 確認中 while a handler is on a delivery about it", () => {
    expect(taskStateWords(taskStateOf({ ...none, handling: true }))).toBe(
      "確認中",
    );
  });

  it("is 回答待ち while an escalation of it is open", () => {
    expect(taskStateWords(taskStateOf({ ...none, answer: true }))).toBe(
      "回答待ち",
    );
  });

  it("is 処理中 once a start is given for it, slot or not: the queue is transparent", () => {
    // Admitted at once (a slot free) or kept for a slot: one state, no number.
    expect(taskStateOf({ ...none, atWork: true })).toEqual(
      taskStateOf({ ...none, startGiven: true }),
    );
    expect(taskStateWords(taskStateOf({ ...none, startGiven: true }))).toBe(
      "処理中",
    );
  });

  it("is 確認中 while a delivery about it is with the leader, a handler on it or not", () => {
    expect(taskStateOf({ ...none, handling: true })).toEqual(
      taskStateOf({ ...none, delivery: true }),
    );
    expect(taskStateWords(taskStateOf({ ...none, delivery: true }))).toBe(
      "確認中",
    );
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
    for (const facts of [
      { ...none, startGiven: true },
      { ...none, delivery: true },
      { ...none, startGiven: true, answer: true },
    ])
      expect(taskStateWords(taskStateOf(facts))).not.toMatch(/\d/u);
  });

  it("is 待機 behind a gate or a predecessor", () => {
    expect(taskStateWords(taskStateOf({ ...none, waiting: true }))).toBe(
      "待機",
    );
  });

  it("is 放置 when none of those holds (in no queue), and 完了 once done", () => {
    expect(taskStateOf(none)).toEqual({ kind: "neglected" });
    expect(isUnconfirmed(taskStateOf(none))).toBe(true);
    expect(isUnconfirmed(taskStateOf({ ...none, delivery: true }))).toBe(false);
    expect(isUnconfirmed(taskStateOf({ ...none, startGiven: true }))).toBe(
      false,
    );
    expect(taskStateWords(taskStateOf(none))).toBe("放置");
    expect(taskStateOf({ ...none, done: true, atWork: true })?.kind).toBe(
      "done",
    );
  });

  it("follows 処理中 > 確認中 > 回答待ち > 待機, then 放置", () => {
    const all: TaskStateFacts = {
      done: false,
      atWork: true,
      startGiven: true,
      handling: true,
      delivery: true,
      answer: true,
      waiting: true,
    };
    const order = [
      "processing",
      "processing",
      "checking",
      "checking",
      "answer",
      "waiting",
      "neglected",
    ];
    const drop: (keyof TaskStateFacts)[] = [
      "atWork",
      "startGiven",
      "handling",
      "delivery",
      "answer",
      "waiting",
    ];
    let facts: TaskStateFacts = all;
    for (const [at, kind] of order.entries()) {
      expect(taskStateOf(facts).kind).toBe(kind);
      const key = drop[at];
      if (key === undefined) break;
      const { [key]: _gone, ...rest } = facts;
      facts = {
        ...rest,
        ...(typeof all[key] === "boolean" ? { [key]: false } : {}),
      } as TaskStateFacts;
    }
  });

  it("shows a start given on a task with an escalation or a gate as 処理中, as an admitted one", () => {
    for (const more of [{ answer: true }, { waiting: true }])
      expect(taskStateOf({ ...none, ...more, startGiven: true })).toEqual(
        taskStateOf({ ...none, ...more, atWork: true }),
      );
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
      { kind: "held", why: ["parked"] },
      { kind: "held", why: ["parked", "not_mine"] },
    ] as const;
    for (const cards of held)
      expect(taskStateDisplayWords({ kind: "waiting", cards } as never)).toBe(
        "Waiting",
      );
    expect(taskStateDisplayWords({ kind: "waiting" })).toBe("Waiting");
    expect(taskStateWords({ kind: "waiting", cards: held[2] } as never)).toBe(
      "待機 (寝かせ中)",
    );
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
    ).toEqual({ step: "in no step", project: "acme/1", anomaly: true });
    expect(
      workflowStepWords({
        project: "acme/1",
        status: "ambiguous",
        candidates: ["A", "B"],
      })?.step,
    ).toBe("undecided: A / B");
    expect(
      workflowStepWords({ project: "acme/1", status: "unread" })?.anomaly,
    ).toBe(false);
  });
});
