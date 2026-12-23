import { taskId, type TaskId } from "../../orchestrationIds.js";
import { describe, expect, it } from "vitest";
import { withOneIssuePerTask } from "./oneIssuePerTask.js";
import {
  tasksFromJson,
  TASKS_FILE_VERSION,
  tasksJson,
} from "../current/file.js";

const I1 = "https://github.com/acme/app/issues/1";
const I2 = "https://github.com/acme/app/issues/2";
const I3 = "https://github.com/acme/tracker/issues/3";
const P1 = "https://github.com/acme/app/pull/10";
const P2 = "https://github.com/acme/app/pull/20";

/** A task as a file from before one controlling Issue kept it. */
function task(id: number, patch: Record<string, unknown> = {}) {
  return {
    id,
    title: `T${String(id)}`,
    rev: 1,
    premiseRev: 1,
    agents: [],
    createdAt: 1,
    updatedAt: 1,
    priority: 10 - id,
    ...patch,
  };
}

/** The file as read (`parsed`) and as `tasksFromJson` reads it. */
function stored(
  tasks: Record<string, unknown>[],
  edges: { from: string; to: string }[] = [],
) {
  const parsed = {
    version: TASKS_FILE_VERSION,
    nextTask: Math.max(...tasks.map((one) => one["id"] as number)) + 1,
    nextEscalation: 1,
    tasks,
    escalations: [],
    gates: [],
    nextGate: 1,
    edges,
  };
  return { parsed, file: tasksFromJson(parsed) };
}

describe("one controlling Issue per task, on load", () => {
  it("splits a task linking several Issues: the first stays, each other gets a task with its pull requests, place and priority", () => {
    const { parsed, file } = stored(
      [
        task(1, {
          title: "まとめ",
          links: [I1, P1, I2, P2, I3],
          linkLabels: { [P2]: "fix" },
          relations: { under: [{ pr: P2, issue: I2 }], notUnder: [] },
          agents: [{ agentId: "a", name: "a", sessions: [], boundAt: 1 }],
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
    const {
      file: after,
      notices,
      said,
    } = withOneIssuePerTask(parsed, file, 50);
    const byId = new Map(after.tasks.map((one) => [one.id, one]));
    expect(byId.get(taskId(1))).toMatchObject({
      issue: I1,
      pulls: [P1],
      rev: 2,
    });
    expect(byId.get(taskId(1))!.agents).toHaveLength(1);
    expect(byId.get(taskId(1))).not.toHaveProperty("relations");
    expect(byId.get(taskId(4))).toMatchObject({
      title: "まとめ (acme/app#2)",
      issue: I2,
      pulls: [P2],
      agents: [],
      deadline: { at: 100 },
    });
    expect(byId.get(taskId(4))).not.toHaveProperty("scope");
    expect(byId.get(taskId(4))).not.toHaveProperty("linkLabels");
    expect(byId.get(taskId(5))).toMatchObject({
      title: "まとめ (acme/tracker#3)",
      issue: I3,
      pulls: [],
    });
    // Just below %1, in order, above %2.
    const p = (id: TaskId) => byId.get(id)!.priority!;
    expect(p(taskId(1))).toBeGreaterThan(p(taskId(4)));
    expect(p(taskId(4))).toBeGreaterThan(p(taskId(5)));
    expect(p(taskId(5))).toBeGreaterThan(p(taskId(2)));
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
    // Every pull request stays under its task's Issue: the pull-request
    // sync settles it against GitHub, as any task's. Nothing waits apart.
    expect(after).not.toHaveProperty("linkChecks");
    // The label dropped is a line of the log of its own.
    expect(said.slice(1)).toEqual([
      "%1's 1 link label(s) were dropped: links have no labels now.",
    ]);
    expect(notices).toEqual([
      "- %1「まとめ」: リンクのラベルを外した (1 件)",
      "- %1「まとめ」: acme/app#1 のまま。%4 に acme/app#2、%5 に acme/tracker#3 (分けた側は元の前後関係と期限を写し、優先度は元のすぐ下)",
    ]);
    expect(
      after.rows
        .filter((one) => one.kind === "links_changed")
        .map((one) => one.text),
    ).toEqual(notices);
    // Idempotent: a file converted keeps no links the old way.
    const again = JSON.parse(JSON.stringify(tasksJson(after))) as unknown;
    expect(withOneIssuePerTask(again, after, 60)).toEqual({
      file: after,
      notices: [],
      said: [],
    });
  });

  it("drops what is not a GitHub Issue or pull request, and a PR-only task's pull requests, each said", () => {
    const { parsed, file } = stored([
      task(1, { links: ["https://example.com/doc", P1] }),
      task(2, { links: [I1, P2, I2], done: { at: 5 } }),
    ]);
    const {
      file: after,
      notices,
      said,
    } = withOneIssuePerTask(parsed, file, 50);
    // Which Issue the pull request closes needs GitHub: it starts empty.
    expect(after.tasks[0]).toMatchObject({ pulls: [] });
    expect(after.tasks[0]).not.toHaveProperty("issue");
    expect(after).not.toHaveProperty("linkChecks");
    expect(notices[0]).toBe(
      "- %1「T1」: GitHub の Issue・PR でないリンクを外した: https://example.com/doc",
    );
    expect(notices[1]).toBe(
      "- %1「T1」: Issue がなく PR だけ (acme/app#10): PR が閉じる Issue は GitHub を読まないと決められないので、PR を外した。このタスクは Issue なし",
    );
    // A done task keeps its first Issue; the rest is not split off.
    expect(after.tasks.find((one) => one.id === 2)).toMatchObject({
      issue: I1,
      pulls: [],
    });
    expect(after.tasks).toHaveLength(2);
    // One line of the log per thing dropped.
    expect(said.slice(1)).toEqual([
      "%1's link https://example.com/doc was dropped: a task links only its Issue and that Issue's pull requests.",
      `%1's pull request ${P1} was dropped: the task has no Issue, and which Issue the pull request closes cannot be read without GitHub; the task starts with no pull requests.`,
      `%2's pull request ${P2} was dropped: the task is done; the task starts with no pull requests.`,
      `%2's further Issue ${I2} was dropped: the task is done, so it is not split into a task per Issue.`,
    ]);
  });

  it("leaves a file from after it as it is", () => {
    const { parsed, file } = stored([task(1, { issue: I1, pulls: [P1] })]);
    expect(withOneIssuePerTask(parsed, file, 5)).toEqual({
      file,
      notices: [],
      said: [],
    });
  });
});
