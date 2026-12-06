import { describe, expect, it } from "vitest";
import {
  defaultPriority,
  priorityOrder,
  resolvePriority,
  withPriorities,
} from "./priority.js";
import { TASKS_FILE_VERSION, tasksFromJson } from "./tasks.js";
import { migrateTasksV5 } from "./taskMigration.js";

const open = (id: number, priority?: number) => ({
  id,
  ...(priority === undefined ? {} : { priority }),
});

describe("task priority", () => {
  it("orders the open tasks highest first, leaving done ones out", () => {
    expect(
      priorityOrder([open(1, 1), open(2, 3), { id: 3, done: {} }, open(4, 2)]),
    ).toEqual([2, 4, 1]);
  });

  it("puts a new task below the lowest open one, 0 with none", () => {
    expect(defaultPriority([])).toBe(0);
    expect(defaultPriority([open(1, 4), open(2, -1.5)])).toBe(-3);
    // A done task's old value does not count.
    expect(defaultPriority([{ id: 1, priority: -9, done: {} }])).toBe(0);
  });

  it("refuses a taken value, naming free ones between its neighbours", () => {
    const tasks = [open(1, 10), open(2, 5), open(3, 4)];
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
    const tasks = [open(1, 10), open(2, 5), open(3, 4)];
    expect(resolvePriority(tasks, 9, { before: 1 })).toBe(11);
    expect(resolvePriority(tasks, 9, { after: 3 })).toBe(3);
    expect(resolvePriority(tasks, 9, { before: 3 })).toBe(4.5);
    // Moving 3 above 2: 2's neighbour above is 1.
    expect(resolvePriority(tasks, 3, { before: 2 })).toBe(8);
    expect(() => resolvePriority(tasks, 3, { before: 3 })).toThrow(/itself/u);
    expect(() => resolvePriority(tasks, 3, { before: 99 })).toThrow(
      /not an open task/u,
    );
  });

  it("gives the open tasks without one a value in the old order, below the rest", () => {
    const given = withPriorities(
      [
        open(1),
        open(2),
        open(3, 0),
        open(4),
        { id: 5, done: {} as unknown },
      ] as {
        id: number;
        priority?: number;
        done?: unknown;
      }[],
      [4, 1],
    );
    expect(given.map((one) => one.priority)).toEqual([
      -2,
      -3,
      0,
      -1,
      undefined,
    ]);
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

  it("migrates the old run-queue list into priorities and drops it, once (version 5 to 6)", () => {
    const read = migrateTasksV5(
      file([task(1), task(2), task(3)], { queue: [3, 1], version: 5 }),
      0,
    ).file;
    expect(read.tasks.map((one) => one.priority)).toEqual([2, 1, 3]);
    expect(read).not.toHaveProperty("queue");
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
