import {
  aGateId,
  aGateNumber,
  anEscalationId,
  aTaskId,
  aTaskNumber,
} from "./ids.testKit.js";
import { taskSubject } from "./subject.js";
import { itemAt } from "./github.testKit.js";
import { describe, expect, it } from "vitest";
import { type GitHubItem, type GitHubItemId, linkId } from "./github.js";
import { withItemsRenamed } from "./itemRenames.js";
import { createTask } from "./tasks.js";
import { EMPTY_TASKS, type TasksFile } from "./tasksFile.js";
import { tasksFromJson, tasksJson } from "./tasksStorage/current/file.js";

const OLD = "https://github.com/acme/app";
const NEW = "https://github.com/acme/web";
const names = new Map<GitHubItemId, GitHubItem>([
  [linkId(`${OLD}/issues/7`), itemAt(`${NEW}/issues/7`)],
  [linkId(`${OLD}/pull/9`), itemAt(`${NEW}/pull/9`)],
]);

/** A file naming Issue 7 and pull request 9 of `at` wherever a file names one. */
const naming = (at: string): TasksFile => {
  const issue = linkId(`${at}/issues/7`);
  const pull = linkId(`${at}/pull/9`);
  return {
    ...EMPTY_TASKS,
    nextNumbers: { ...EMPTY_TASKS.nextNumbers, task: 2, gate: 2 },
    tasks: [
      {
        ...createTask(
          aTaskId(1),
          aTaskNumber(1),
          { title: "画面", issue: itemAt(`${at}/issues/7`) },
          0,
        ),
        pulls: [itemAt(`${at}/pull/9`)],
        suppressed: [
          {
            event: "ci_failing",
            subject: pull,
            by: { kind: "escalation", id: anEscalationId(1) },
            at: 1,
          },
        ],
        failedActs: [
          {
            act: "read",
            reason: { message: "gone", shown: "gone" },
            tries: 1,
            since: 1,
            at: 1,
            next: 2,
            card: issue,
          },
        ],
      },
    ],
    gates: [
      {
        id: aGateId(1),
        number: aGateNumber(1),
        conditions: [
          { kind: "changed", item: itemAt(`${at}/issues/7`) },
          { kind: "time", at: 5 },
        ],
        by: { kind: "clock" },
        createdAt: 0,
      },
    ],
    issueDependencies: [{ blocked: issue, blocker: pull }],
    rows: [
      {
        subject: taskSubject(aTaskId(1)),
        kind: "ci_failing",
        marks: { card: pull, head: "abc" },
        text: "失敗",
        at: 1,
      },
      {
        subject: { kind: "item", key: issue },
        kind: "untracked_issue",
        marks: null,
        text: "未追跡",
        at: 1,
      },
    ],
  };
};

describe("what the file keeps of an item GitHub gives another name", () => {
  it("is written under the name it has now, everywhere, each task's link said", () => {
    const { file, said } = withItemsRenamed(naming(OLD), names);
    expect(file).toEqual(naming(NEW));
    expect(said).toEqual([
      expect.stringMatching(
        /%1「画面」: acme\/app#7 は GitHub で acme\/web#7/u,
      ),
      expect.stringMatching(
        /%1「画面」: acme\/app#9 は GitHub で acme\/web#9/u,
      ),
    ]);
  });

  it("is the same file when it names none of them, or is written anew already", () => {
    const file = naming(NEW);
    expect(withItemsRenamed(file, names)).toEqual({ file, said: [] });
    expect(withItemsRenamed(file, names).file).toBe(file);
    expect(withItemsRenamed(naming(OLD), new Map()).said).toEqual([]);
  });

  it("has a pull request linked by both of its names once, and a condition told under both once", () => {
    const old = naming(OLD);
    const both: TasksFile = {
      ...old,
      tasks: [
        {
          ...old.tasks[0]!,
          pulls: [itemAt(`${NEW}/pull/9`), itemAt(`${OLD}/pull/9`)],
        },
      ],
      rows: [...old.rows, ...naming(NEW).rows],
    };
    const { file } = withItemsRenamed(both, names);
    expect(file.tasks[0]!.pulls).toEqual([itemAt(`${NEW}/pull/9`)]);
    expect(file.rows).toEqual(naming(NEW).rows);
  });
});

describe("a file written when a pull request's own page was its key", () => {
  it("reads as the same items, so nothing told or muted is lost", () => {
    const file = naming(OLD);
    const id = String(linkId(`${OLD}/pull/9`));
    const text = JSON.stringify(tasksJson(file));
    const before = text.replaceAll(id, `${OLD}/pull/9`);
    expect(before).not.toBe(text);
    const read = tasksFromJson(JSON.parse(before))!;
    expect(read.rows).toEqual(file.rows);
    expect(read.issueDependencies).toEqual(file.issueDependencies);
    expect(read.tasks[0]!.failedActs).toEqual(file.tasks[0]!.failedActs);
  });
});
