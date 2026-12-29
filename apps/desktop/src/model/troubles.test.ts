import { SOME_MARKS } from "./condition.testKit.js";
import { DEVHUB_SUBJECT, taskSubject, type Subject } from "./subject.js";
import { type ConditionKind, conditionOn } from "./condition.js";
import { troubleId, taskId } from "./orchestrationIds.js";
import { describe, expect, it } from "vitest";
import { troubleFrom } from "./tasksStorage/current/trouble.js";
import {
  holdsNothing,
  onTasks,
  type Trouble,
  troubleButtons,
  troubleOn,
  troubleText,
} from "./troubles.js";
import { bothRead } from "./refusal.js";

const one: Trouble = {
  id: troubleId(7),
  taskId: taskId(3),
  blocking: true,
  origin: "devhub",
  title: "GitHub を読めない",
  markdown: "本文",
  at: 0,
};

describe("a report on several tasks", () => {
  it("stands on each of them, and on no other", () => {
    const shared: Trouble = { ...one, tasks: [taskId(3), taskId(5)] };
    expect([3, 5, 7].map((id) => troubleOn(shared, taskId(id)))).toEqual([
      true,
      true,
      false,
    ]);
    expect([3, 5].map((id) => troubleOn(one, taskId(id)))).toEqual([
      true,
      false,
    ]);
  });

  it("is kept in the tasks' order, the first of them its own; on none, it is over", () => {
    expect(onTasks(one, [taskId(12), taskId(5)])).toEqual({
      ...one,
      taskId: 5,
      tasks: [5, 12],
    });
    expect(onTasks(one, [])).toBeUndefined();
  });

  it("is on none of the tasks that rest, and not over while one does", () => {
    const resting = onTasks(
      { ...one, tasks: [taskId(3), taskId(5)] },
      [],
      [taskId(5), taskId(3)],
    )!;
    expect(resting).toMatchObject({ taskId: 3, tasks: [], resting: [3, 5] });
    expect([3, 5].map((id) => troubleOn(resting, taskId(id)))).toEqual([
      false,
      false,
    ]);
    expect(onTasks(resting, [taskId(5)])).toEqual({
      ...one,
      taskId: 5,
      tasks: [5],
    });
  });

  it("is read back as it was stored", () => {
    const stored: Trouble = {
      ...one,
      tasks: [taskId(3)],
      resting: [taskId(5)],
      seen: { at: 9 },
    };
    expect(troubleFrom(JSON.parse(JSON.stringify(stored)))).toEqual(stored);
  });
});

describe("the failure a report is on", () => {
  const reason = {
    message: "git worktree remove: Permission denied\n(/w/x)",
    shown: "権限がありません",
  };

  it("is given whole to an Agent, after the person's words of it", () => {
    expect(troubleText({ ...one, record: "## 事実" })).toBe(
      `${one.markdown}\n\n## 事実`,
    );
    expect(troubleText({ ...one, reason })).toBe(
      "本文\n\n## 失敗の内容\n> git worktree remove: Permission denied\n> (/w/x)",
    );
    for (const same of [one, { ...one, reason: bothRead("x") }])
      expect(troubleText(same)).toBe("本文");
  });

  it("is read back as it was stored", () => {
    const stored: Trouble = { ...one, reason };
    expect(troubleFrom(JSON.parse(JSON.stringify(stored)))).toEqual(stored);
  });
});

describe("the buttons a report offers", () => {
  it("are 「再試行」 and 「閉じる」; on a cause tasks share, 「知らせを止める」 instead of closing, once", () => {
    expect(troubleButtons(one)).toEqual(["retry", "close"]);
    expect(troubleButtons({ ...one, tasks: [taskId(3)] })).toEqual([
      "retry",
      "seen",
    ]);
    expect(
      troubleButtons({ ...one, tasks: [taskId(3)], seen: { at: 1 } }),
    ).toEqual(["retry"]);
  });
});

describe("what a report holds", () => {
  const on = (kind: ConditionKind, subject: Subject) =>
    holdsNothing(
      { condition: conditionOn(subject, kind, SOME_MARKS[kind]) },
      taskId(3),
    );

  it("is nothing where it says that this task stands still", () => {
    expect(on("task_stalled", taskSubject(taskId(3)))).toBe(true);
    expect(on("shared_cause", DEVHUB_SUBJECT)).toBe(true);
    expect(on("member_stopped", taskSubject(taskId(3)))).toBe(false);
    expect(holdsNothing({}, taskId(3))).toBe(false);
  });

  it("is the task it was moved to, where it says that another stands still", () => {
    expect(on("task_stalled", taskSubject(taskId(9)))).toBe(false);
  });
});
