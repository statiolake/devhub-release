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

  it("is 処理待ち N while a start of it is queued", () => {
    expect(taskStateWords(taskStateOf({ ...none, startOrder: 2 }))).toBe(
      "処理待ち 2",
    );
  });

  it("is 確認待ち N while a delivery about it waits", () => {
    expect(taskStateWords(taskStateOf({ ...none, eventOrder: 3 }))).toBe(
      "確認待ち 3",
    );
  });

  it("is 待機 behind a gate or a predecessor", () => {
    expect(taskStateWords(taskStateOf({ ...none, waiting: true }))).toBe(
      "待機",
    );
  });

  it("is 放置 when none of those holds (in no queue), and 完了 once done", () => {
    expect(taskStateOf(none)).toEqual({ kind: "neglected" });
    expect(isUnconfirmed(taskStateOf(none))).toBe(true);
    expect(isUnconfirmed(taskStateOf({ ...none, eventOrder: 1 }))).toBe(false);
    expect(taskStateWords(taskStateOf(none))).toBe("放置");
    expect(taskStateOf({ ...none, done: true, atWork: true })?.kind).toBe(
      "done",
    );
  });

  it("follows 処理中 > 確認中 > 回答待ち > 処理待ち > 確認待ち > 待機, then 放置", () => {
    const all: TaskStateFacts = {
      done: false,
      atWork: true,
      handling: true,
      answer: true,
      startOrder: 1,
      eventOrder: 1,
      waiting: true,
    };
    const order = [
      "processing",
      "checking",
      "answer",
      "queued",
      "pending",
      "waiting",
      "neglected",
    ];
    const drop: (keyof TaskStateFacts)[] = [
      "atWork",
      "handling",
      "answer",
      "startOrder",
      "eventOrder",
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

  it("shows a queued start on a task that later got a gate as 処理待ち", () => {
    expect(taskStateOf({ ...none, startOrder: 1, waiting: true })?.kind).toBe(
      "queued",
    );
  });
});
