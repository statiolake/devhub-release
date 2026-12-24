import { taskId, type TaskId } from "./orchestrationIds.js";
import { describe, expect, it } from "vitest";
import { defaultPriority, priorityOrder, resolvePriority } from "./priority.js";
import {
  tasksFromJson,
  TASKS_FILE_VERSION,
} from "./tasksStorage/current/file.js";

const open = (id: TaskId, priority?: number) => ({
  id,
  ...(priority === undefined ? {} : { priority }),
});

describe("task priority", () => {
  it("orders the open tasks highest first, leaving done ones out", () => {
    expect(
      priorityOrder([
        open(taskId(1), 1),
        open(taskId(2), 3),
        { id: taskId(3), done: {} },
        open(taskId(4), 2),
      ]),
    ).toEqual([2, 4, 1]);
  });

  it("puts a new task below the lowest open one, 0 with none", () => {
    expect(defaultPriority([])).toBe(0);
    expect(defaultPriority([open(taskId(1), 4), open(taskId(2), -1.5)])).toBe(
      -3,
    );
    // A done task's old value does not count.
    expect(defaultPriority([{ id: taskId(1), priority: -9, done: {} }])).toBe(
      0,
    );
  });

  it("refuses a taken value, naming free ones between its neighbours", () => {
    const tasks = [open(taskId(1), 10), open(taskId(2), 5), open(taskId(3), 4)];
    expect(() => resolvePriority(tasks, 9, { value: 5 })).toThrow(
      /%2's.*8 \(just above %2\) or 4\.5 \(just below\)/u,
    );
    // Its own value is not taken from itself.
    expect(resolvePriority(tasks, 2, { value: 5 })).toBe(5);
    expect(() => resolvePriority(tasks, 9, { value: Number.NaN })).toThrow(
      /finite/u,
    );
  });

  it("picks a value just before / after an open task", () => {
    const tasks = [open(taskId(1), 10), open(taskId(2), 5), open(taskId(3), 4)];
    expect(resolvePriority(tasks, 9, { before: taskId(1) })).toBe(11);
    expect(resolvePriority(tasks, 9, { after: taskId(3) })).toBe(3);
    expect(resolvePriority(tasks, 9, { before: taskId(3) })).toBe(4.5);
    // Moving 3 above 2: 2's neighbour above is 1.
    expect(resolvePriority(tasks, 3, { before: taskId(2) })).toBe(8);
    expect(() => resolvePriority(tasks, 3, { before: taskId(3) })).toThrow(
      /itself/u,
    );
    expect(() => resolvePriority(tasks, 3, { before: taskId(99) })).toThrow(
      /not an open task/u,
    );
  });
});

describe("a tasks file's priorities", () => {
  const task = (id: number, extra: Record<string, unknown> = {}) => ({
    id,
    title: `t${String(id)}`,
    rev: 1,
    links: [],
    agents: [],
    createdAt: 1,
    updatedAt: 1,
    ...extra,
  });
  const file = (tasks: unknown[], more: Record<string, unknown> = {}) => ({
    version: TASKS_FILE_VERSION,
    nextTask: 9,
    nextEscalation: 1,
    tasks,
    escalations: [],
    ...more,
  });

  it("refuses two open tasks with one priority, and drops a done task's", () => {
    expect(() =>
      tasksFromJson(file([task(1, { priority: 1 }), task(2, { priority: 1 })])),
    ).toThrow(/one priority, 1/u);
    const read = tasksFromJson(
      file([
        task(1, { priority: 1 }),
        task(2, { priority: 1, done: { at: 2 } }),
      ]),
    );
    expect(read.tasks[1]).not.toHaveProperty("priority");
  });
});
