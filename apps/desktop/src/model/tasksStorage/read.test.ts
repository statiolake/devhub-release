import { EMPTY_TASKS } from "../tasksFile.js";
import { taskId } from "../orchestrationIds.js";
import { describe, expect, it } from "vitest";
import {
  migrateTasksV3,
  migrateTasksV4,
  migrateTasksV5,
} from "./old/versions1to5.js";
import { completeTask, createTask } from "../tasks.js";
import {
  tasksFromJson,
  TASKS_FILE_VERSION,
  tasksJson,
} from "./current/file.js";
import { made } from "../tasks.testKit.js";
import { THIS_MACHINE } from "../machineId.js";

describe("the file as it is written (`tasksJson`)", () => {
  it("has its version, the ledger under `standings`, and no list that is empty", () => {
    expect(tasksJson(EMPTY_TASKS)).toEqual({
      version: TASKS_FILE_VERSION,
      nextTask: 1,
      nextEscalation: 1,
      tasks: [],
      escalations: [],
      nextTrouble: 1,
      gates: [],
      nextGate: 1,
      edges: [],
    });
    const file = {
      ...EMPTY_TASKS,
      nextTask: 2,
      tasks: [createTask(taskId(1), { title: "one" }, 0)],
      rows: [
        {
          subject: "task 1",
          kind: "start_member" as const,
          marks: "",
          text: "担当がいません",
          at: 5,
        },
      ],
    };
    const written = JSON.parse(JSON.stringify(tasksJson(file))) as Record<
      string,
      unknown
    >;
    expect(written["standings"]).toEqual(file.rows);
    expect(written).not.toHaveProperty("rows");
    expect(tasksFromJson(written)).toEqual(file);
  });
});

describe("a task's loop fields", () => {
  it("are kept through the file, dropped when it is done, and the retired run queue's fields are dropped on load; the nag is not read back (a restart resets it)", () => {
    const task = {
      ...made(),
      instruction: [{ from: "person", text: "先に README", at: 101 }],
      escalationAnswers: [
        {
          escalation: 3,
          at: 102,
          title: "どちらで",
          contact: "w1",
          answers: [{ text: "A で", option: "A", pictures: ["/p/1.png"] }],
          others: [{ id: 5, taskId: 2, title: "別の" }],
          othersFollow: true,
        },
        {
          escalation: 4,
          at: 103,
          title: "進めてよいか",
          answers: [],
          accepted: { recommendation: "マージする" },
        },
      ],
      nag: { count: 1, fingerprint: "f", at: 105 },
      cleanupHold: {
        what: "完了",
        why: "マスターの「完了」",
        leftovers: [{ root: "/w/x", reason: "?? notes.md" }],
        at: 106,
        keepWorktrees: true,
        worktrees: [
          {
            machine: THIS_MACHINE,
            root: "/w/x",
            mainWorktree: "/w/app",
            looseTold: 2,
          },
        ],
      },
      failedActs: [
        {
          act: "read",
          reason: { message: "502", shown: "GitHub が答えませんでした" },
          tries: 2,
          since: 90,
          at: 107,
          next: 167,
        },
      ],
      // Retired: a start held for a slot, and the old reminder's record.
      queuedStart: { at: 1, verb: "agent-new", command: { verb: "agent-new" } },
      lastNeedsHandling: { fingerprint: "x", workedAt: 1 },
    };
    const [read] = tasksFromJson({
      version: TASKS_FILE_VERSION,
      tasks: [task],
      escalations: [],
    }).tasks;
    expect(read).toMatchObject({
      instruction: task.instruction,
      escalationAnswers: task.escalationAnswers,
      cleanupHold: task.cleanupHold,
      failedActs: task.failedActs,
    });
    expect(read).not.toHaveProperty("nag");
    expect(read).not.toHaveProperty("queuedStart");
    expect(read).not.toHaveProperty("lastNeedsHandling");
    const done = completeTask(read!, "済み", 130);
    for (const key of [
      "instruction",
      "escalationAnswers",
      "cleanupHold",
      "failedActs",
    ])
      expect(done).not.toHaveProperty(key);
  });
});

describe("the person's answers waiting for the leader (version 3 to 4 to 6)", () => {
  it("makes a task's one answer the first of its list, once, kept as facts", () => {
    // As version 3 kept it: the event made at the answer, of the type the
    // person's answers had before they were `person.*`.
    const answer = {
      escalation: 3,
      at: 102,
      event: {
        type: "human.answered",
        task: { id: 1, title: "ログイン修正" },
        escalationId: 3,
        title: "どちらで",
        agents: [{ id: "w1", name: "W" }],
        contact: "w1",
        answers: [{ text: "A で" }],
        accepted: { recommendation: "A", executed: "merged" },
      },
    };
    const migrated = migrateTasksV3({
      version: 3,
      tasks: [
        { ...made(), escalationAnswer: answer },
        createTask(taskId(2), { title: "別" }, 100),
      ],
      escalations: [],
    });
    const [one, two] = migrateTasksV5(migrateTasksV4(migrated, 0), 0).file
      .tasks;
    expect(one!.escalationAnswers).toEqual([
      {
        escalation: 3,
        at: 102,
        title: "どちらで",
        contact: "w1",
        answers: [{ text: "A で" }],
        accepted: { recommendation: "A" },
      },
    ]);
    expect(one).not.toHaveProperty("escalationAnswer");
    expect(two).not.toHaveProperty("escalationAnswers");
    // Version 4 reads only the list: a single answer there is not one.
    expect(
      tasksFromJson({
        version: TASKS_FILE_VERSION,
        tasks: [{ ...made(), escalationAnswer: answer }],
        escalations: [],
      }).tasks[0],
    ).not.toHaveProperty("escalationAnswers");
  });
});
