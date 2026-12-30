import { aTaskId, aTaskNumber, numberOf } from "./ids.testKit.js";
import { type TasksFile, EMPTY_TASKS } from "./tasksFile.js";

import {
  createTask,
  type NewTask,
  type Task,
  type CleanupHold,
  type AnswerDelivery,
} from "./tasks.js";

export const ISSUE = "https://github.com/acme/app/issues/128";

export function made(patch: Partial<NewTask> = {}): Task {
  return createTask(
    aTaskId(1),
    aTaskNumber(1),
    { title: "ログイン修正", ...patch },
    100,
  );
}

export const aCleanupHold = (over: Partial<CleanupHold> = {}): CleanupHold => ({
  what: "完了",
  why: "",
  leftovers: [],
  at: 0,
  ...over,
});

export const anAnswerDelivery = (
  over: Pick<AnswerDelivery, "escalationId"> & Partial<AnswerDelivery>,
): AnswerDelivery => ({
  number: numberOf(over.escalationId),
  at: 0,
  title: "質問",
  answers: [],
  ...over,
});

export function fileWith(count: number): TasksFile {
  const tasks = Array.from({ length: count }, (_, index) =>
    createTask(
      aTaskId(index + 1),
      aTaskNumber(index + 1),
      { title: `task ${String(index + 1)}` },
      0,
    ),
  );
  return {
    ...EMPTY_TASKS,
    nextNumbers: { ...EMPTY_TASKS.nextNumbers, task: aTaskNumber(count + 1) },
    tasks,
  };
}
