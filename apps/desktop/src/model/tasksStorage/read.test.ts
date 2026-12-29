import { edgeJson } from "../plan.js";
import { taskSubject } from "../subject.js";
import { readTasksFile } from "./read.js";
import { EMPTY_TASKS } from "../tasksFile.js";
import { taskId } from "../orchestrationIds.js";
import { describe, expect, it } from "vitest";
import {
  migrateTasksV3,
  migrateTasksV4,
  migrateTasksV5,
} from "./old/versions1to5.js";
import { createTask } from "../tasks.js";
import {
  tasksFromJson,
  TASKS_FILE_VERSION,
  tasksJson,
} from "./current/file.js";
import { archiveLine, readArchive } from "./archive.js";
import { closedTask } from "../archive.js";
import { bindAgent } from "../taskAgents.js";
import { anAgentId } from "../ids.testKit.js";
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
          subject: taskSubject(taskId(1)),
          kind: "start_member" as const,
          marks: null,
          text: "担当がいません",
          at: 5,
        },
      ],
    };
    const written = JSON.parse(JSON.stringify(tasksJson(file))) as Record<
      string,
      unknown
    >;
    expect(written["standings"]).toEqual([
      { ...file.rows[0], subject: "task 1", marks: "none" },
    ]);
    expect(written).not.toHaveProperty("rows");
    expect(tasksFromJson(written)).toEqual(file);
  });

  it("stores a task's member as `primary`, in the file and in the archive's record", () => {
    const task = bindAgent(
      made(),
      { agentId: anAgentId("w1"), name: "worker" },
      10,
    );
    const written = JSON.parse(
      JSON.stringify(tasksJson({ ...EMPTY_TASKS, nextTask: 2, tasks: [task] })),
    ) as { readonly tasks: readonly Record<string, unknown>[] };
    expect(written.tasks[0]).toMatchObject({ primary: "w1" });
    expect(written.tasks[0]).not.toHaveProperty("member");
    expect(tasksFromJson(written).tasks[0]!.member).toBe("w1");
    const line = archiveLine(closedTask(task, { what: "完了" }, 20));
    expect(JSON.parse(line)).toMatchObject({ record: { primary: "w1" } });
    expect([...readArchive(line).records.values()]).toMatchObject([
      { kind: "task", was: { member: "w1" } },
    ]);
  });
});

describe("a task's loop fields", () => {
  it("are kept through the file, and the retired run queue's fields are dropped on load; the nag is not read back (a restart resets it)", () => {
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

describe("the closed tasks an older DevHub kept in the file", () => {
  it("go to the archive, whole, with their edges, and what stood open on them is settled", () => {
    const task = (id: number, more: Record<string, unknown> = {}) => ({
      ...(JSON.parse(JSON.stringify(made())) as Record<string, unknown>),
      id,
      priority: id,
      ...more,
    });
    const closed = task(1, { done: { at: 5, note: "済み" } });
    const { file, ended, from, said } = readTasksFile(
      {
        version: TASKS_FILE_VERSION,
        nextTask: 1,
        nextEscalation: 2,
        tasks: [closed, task(2), task(3, { done: { at: "x" } })],
        escalations: [
          {
            id: 1,
            taskId: 1,
            origin: "member",
            kind: "question",
            title: "どちらで",
            question: { markdown: "A か B か", at: 2 },
            createdAt: 2,
          },
        ],
        gates: [
          {
            id: 1,
            conditions: [{ kind: "external", what: "Bob" }],
            by: { kind: "task", task: 1 },
            createdAt: 2,
          },
        ],
        nextGate: 2,
        edges: [
          { from: "t1", to: "t2" },
          { from: "g1", to: "t2" },
        ],
      },
      99,
    );
    expect(file.tasks.map((one) => one.id)).toEqual([2]);
    expect(file.edges.map(edgeJson)).toEqual([{ from: "g1", to: "t2" }]);
    expect(file.nextTask).toBe(4);
    expect(file.escalations[0]?.withdrawn).toBeDefined();
    expect(ended).toMatchObject([
      { id: 1, what: "完了", at: 5, why: "済み", record: closed },
      { id: 3, what: "完了", at: 99 },
    ]);
    expect(ended[0]!.was).toMatchObject({ id: 1 });
    expect(from).toBe(TASKS_FILE_VERSION);
    expect(said).toEqual([
      "2 closed task(s) went to the archive.",
      `closed task %3's time of completion did not read: "x"; the archive has its record as it was.`,
    ]);
  });
});
