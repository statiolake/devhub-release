import { describe, expect, it } from "vitest";
import { issueSplitLines, withOneIssuePerTask } from "./oneIssuePerTask.js";
import { EMPTY_TASKS, type Task, type TasksFile } from "./tasks.js";

const I1 = "https://github.com/acme/app/issues/1";
const I2 = "https://github.com/acme/app/issues/2";
const I3 = "https://github.com/acme/tracker/issues/3";
const P1 = "https://github.com/acme/app/pull/10";
const P2 = "https://github.com/acme/app/pull/20";

function task(id: number, patch: Partial<Task> = {}): Task {
  return {
    id,
    title: `T${String(id)}`,
    rev: 1,
    premiseRev: 1,
    links: [],
    agents: [],
    createdAt: 1,
    updatedAt: 1,
    priority: 10 - id,
    ...patch,
  } as Task;
}

function file(tasks: Task[], edges: TasksFile["edges"] = []): TasksFile {
  return {
    ...EMPTY_TASKS,
    tasks,
    edges,
    nextTask: Math.max(...tasks.map((one) => one.id)) + 1,
  };
}

describe("a task linking several Issues, split on load", () => {
  it("keeps the first Issue, makes a task for each other one, with its pull requests, place and priority", () => {
    const before = file(
      [
        task(1, {
          title: "まとめ",
          links: [I1, P1, I2, P2, I3],
          linkLabels: { [P2]: "fix" },
          relations: {
            under: [{ pr: P2.toLowerCase(), issue: I2 }],
            notUnder: [],
          },
          agents: [
            { agentId: "a", name: "a", sessions: [] },
          ] as unknown as Task["agents"],
          scope: ["src"],
          deadline: { at: 100, setAt: 1, weight0: 1 },
        }),
        task(2),
        task(3),
      ],
      [
        { from: "t2", to: "t1" },
        { from: "t1", to: "t3" },
      ],
    );
    const { file: after, splits } = withOneIssuePerTask(before, 50);
    const byId = new Map(after.tasks.map((one) => [one.id, one]));
    expect(byId.get(1)).toMatchObject({ links: [I1, P1], rev: 2 });
    expect(byId.get(1)!.agents).toHaveLength(1);
    expect(byId.get(1)!.relations).toBeUndefined();
    expect(byId.get(4)).toMatchObject({
      title: "まとめ (acme/app#2)",
      links: [I2, P2],
      linkLabels: { [P2]: "fix" },
      agents: [],
      deadline: { at: 100 },
    });
    expect(byId.get(4)).not.toHaveProperty("scope");
    expect(byId.get(5)).toMatchObject({
      title: "まとめ (acme/tracker#3)",
      links: [I3],
    });
    // Just below %1, in order, above %2.
    const p = (id: number) => byId.get(id)!.priority!;
    expect(p(1)).toBeGreaterThan(p(4));
    expect(p(4)).toBeGreaterThan(p(5));
    expect(p(5)).toBeGreaterThan(p(2));
    // Its place in the plan copied: after what %1 is after, before what is after %1.
    expect(after.edges).toEqual(
      expect.arrayContaining([
        { from: "t2", to: "t4" },
        { from: "t4", to: "t3" },
        { from: "t2", to: "t5" },
        { from: "t5", to: "t3" },
      ]),
    );
    expect(after.nextTask).toBe(6);
    expect(splits).toEqual([
      {
        task: 1,
        title: "まとめ",
        kept: I1,
        made: [
          { task: 4, issue: I2 },
          { task: 5, issue: I3 },
        ],
      },
    ]);
    expect(issueSplitLines(splits)).toEqual([
      "- %1「まとめ」: acme/app#1 のまま。%4 に acme/app#2、%5 に acme/tracker#3",
    ]);
    // Idempotent.
    expect(withOneIssuePerTask(after, 60)).toEqual({ file: after, splits: [] });
  });

  it("leaves a file with one Issue per task as it is", () => {
    const before = file([task(1, { links: [I1, P1, P2] }), task(2)]);
    expect(withOneIssuePerTask(before, 5).file).toBe(before);
  });
});
