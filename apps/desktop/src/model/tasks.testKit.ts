import { type TasksFile } from "./tasksFile.js";
import { EMPTY_TASKS } from "./tasksFile.js";
/** A task, made. */

import { taskId } from "./orchestrationIds.js";
import {
  createTask,
  type Task,
  type CleanupHold,
  type AnswerDelivery,
} from "./tasks.js";

export const ISSUE = "https://github.com/acme/app/issues/128";

export function made(
  patch: Partial<Parameters<typeof createTask>[1]> = {},
): Task {
  return createTask(taskId(1), { title: "ログイン修正", ...patch }, 100);
}

/** A whole `CleanupHold`: a test names what its case is about. */
export const aCleanupHold = (over: Partial<CleanupHold> = {}): CleanupHold => ({
  what: "完了",
  why: "",
  leftovers: [],
  at: 0,
  ...over,
});

/** A whole `AnswerDelivery`: a test names what its case is about. */
export const anAnswerDelivery = (
  over: Pick<AnswerDelivery, "escalation"> & Partial<AnswerDelivery>,
): AnswerDelivery => ({
  at: 0,
  title: "質問",
  answers: [],
  ...over,
});

export function fileWith(count: number): TasksFile {
  const tasks = Array.from({ length: count }, (_, index) =>
    createTask(taskId(index + 1), { title: `task ${String(index + 1)}` }, 0),
  );
  return { ...EMPTY_TASKS, nextTask: taskId(count + 1), tasks };
}
