/** A task, made. */

import { taskId } from "./orchestrationIds.js";
import { createTask, type Task } from "./tasks.js";

export const ISSUE = "https://github.com/acme/app/issues/128";

export function made(
  patch: Partial<Parameters<typeof createTask>[1]> = {},
): Task {
  return createTask(taskId(1), { title: "ログイン修正", ...patch }, 100);
}
