import { aTaskId, numberOf } from "./ids.testKit.js";
import type { TaskId } from "./ids.js";
import { describe, expect, it } from "vitest";
import { defaultPriority, priorityOrder, resolvePriority } from "./priority.js";
import { fileWith } from "./tasks.testKit.js";
import { reread } from "./tasksStorage/stored.testKit.js";

const open = (id: TaskId, priority?: number) => ({
  id,
  number: numberOf(id),
  ...(priority === undefined ? {} : { priority }),
});

describe("task priority", () => {
  it("orders the tasks highest first", () => {
    expect(
      priorityOrder([
        open(aTaskId(1), 1),
        open(aTaskId(2), 3),
        open(aTaskId(4), 2),
      ]),
    ).toEqual([2, 4, 1].map(aTaskId));
  });

  it("puts a new task below the lowest open one, 0 with none", () => {
    expect(defaultPriority([])).toBe(0);
    expect(defaultPriority([open(aTaskId(1), 4), open(aTaskId(2), -1.5)])).toBe(
      -3,
    );
  });

  it("refuses a taken value, naming free ones between its neighbours", () => {
    const tasks = [
      open(aTaskId(1), 10),
      open(aTaskId(2), 5),
      open(aTaskId(3), 4),
    ];
    expect(() =>
      resolvePriority(tasks, aTaskId(9), { kind: "value", value: 5 }),
    ).toThrow(/%2 のもの.*8 \(%2 のすぐ上\) か 4\.5 \(すぐ下\)/u);
    expect(
      resolvePriority(tasks, aTaskId(2), { kind: "value", value: 5 }),
    ).toBe(5);
    expect(() =>
      resolvePriority(tasks, aTaskId(9), { kind: "value", value: Number.NaN }),
    ).toThrow(/有限の数/u);
  });

  it("picks a value just before / after an open task", () => {
    const tasks = [
      open(aTaskId(1), 10),
      open(aTaskId(2), 5),
      open(aTaskId(3), 4),
    ];
    expect(
      resolvePriority(tasks, aTaskId(9), {
        kind: "before",
        taskId: aTaskId(1),
      }),
    ).toBe(11);
    expect(
      resolvePriority(tasks, aTaskId(9), { kind: "after", taskId: aTaskId(3) }),
    ).toBe(3);
    expect(
      resolvePriority(tasks, aTaskId(9), {
        kind: "before",
        taskId: aTaskId(3),
      }),
    ).toBe(4.5);
    // Moving 3 above 2: 2's neighbour above is 1.
    expect(
      resolvePriority(tasks, aTaskId(3), {
        kind: "before",
        taskId: aTaskId(2),
      }),
    ).toBe(8);
    expect(() =>
      resolvePriority(tasks, aTaskId(3), {
        kind: "before",
        taskId: aTaskId(3),
      }),
    ).toThrow(/自分自身/u);
    expect(() =>
      resolvePriority(tasks, aTaskId(3), {
        kind: "before",
        taskId: aTaskId(99),
      }),
    ).toThrow(/もう開いていません/u);
  });
});

describe("a tasks file's priorities", () => {
  it("refuses two open tasks with one priority", () => {
    const file = fileWith(2);
    expect(() =>
      reread({
        ...file,
        tasks: file.tasks.map((one) => ({ ...one, priority: 1 })),
      }),
    ).toThrow(/tasks %1 and %2 are open with one priority, 1/u);
  });
});
