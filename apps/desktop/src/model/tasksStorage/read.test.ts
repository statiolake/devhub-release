import {
  written,
  drawnEdges,
  kitIdOf,
  storedFile,
  storedTask,
} from "./stored.testKit.js";
import { taskSubject } from "../subject.js";
import { readTasksFile } from "./read.js";
import { EMPTY_TASKS } from "../tasksFile.js";
import { describe, expect, it } from "vitest";
import {
  migrateTasksV3,
  migrateTasksV4,
  migrateTasksV5,
} from "./old/versions1to5.js";
import {
  tasksFromJson,
  TASKS_FILE_VERSION,
  tasksJson,
} from "./current/file.js";
import { archiveLine, readArchive } from "./archive.js";
import { closedTask } from "../archive.js";
import { bindAgent } from "../taskAgents.js";
import {
  aTaskId,
  aNumberedAgentId,
  anEscalationId,
  aTroubleId,
} from "../ids.testKit.js";
import { made, fileWith } from "../tasks.testKit.js";
import { THIS_MACHINE } from "../machineId.js";

const W1 = aNumberedAgentId(1);

describe("the file as it is written (`tasksJson`)", () => {
  it("has its version, the ledger under `standings`, and no list that is empty", () => {
    expect(tasksJson(EMPTY_TASKS)).toEqual({
      version: TASKS_FILE_VERSION,
      nextNumbers: { task: 1, escalation: 1, trouble: 1, gate: 1 },
      tasks: [],
      escalations: [],
      gates: [],
      edges: [],
    });
    const file = {
      ...fileWith(1),
      rows: [
        {
          subject: taskSubject(aTaskId(1)),
          kind: "start_member" as const,
          marks: null,
          text: "担当がいません",
          at: 5,
        },
      ],
    };
    const stored = written(file);
    expect(stored["standings"]).toEqual([
      { ...file.rows[0], subject: `task ${aTaskId(1)}`, marks: "none" },
    ]);
    expect(stored).not.toHaveProperty("rows");
    expect(tasksFromJson(stored)).toEqual(file);
  });

  it("stores a task's member as `memberId`, in the file and in the archive's record", () => {
    const task = bindAgent(made(), { agentId: W1, name: "worker" }, 10);
    const stored = written({ ...fileWith(1), tasks: [task] }) as {
      readonly tasks: readonly Record<string, unknown>[];
    };
    expect(stored.tasks[0]).toMatchObject({ memberId: W1 });
    expect(tasksFromJson(stored).tasks[0]!.memberId).toBe(W1);
    const line = archiveLine(closedTask(task, { what: "完了" }, 20));
    expect(JSON.parse(line)).toMatchObject({ record: { memberId: W1 } });
    expect([...readArchive(line).records.values()]).toMatchObject([
      { kind: "task", was: { memberId: W1 } },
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
          escalationId: anEscalationId(3),
          number: 3,
          at: 102,
          title: "どちらで",
          contactId: W1,
          answers: [{ text: "A で", option: "A", pictures: ["/p/1.png"] }],
          others: [
            {
              id: anEscalationId(5),
              number: 5,
              taskId: aTaskId(2),
              taskNumber: 2,
              title: "別の",
            },
          ],
          othersFollow: true,
        },
        {
          escalationId: anEscalationId(4),
          number: 4,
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
        agents: [{ id: W1, name: "W" }],
        contact: W1,
        answers: [{ text: "A で" }],
        accepted: { recommendation: "A", executed: "merged" },
      },
    };
    const migrated = migrateTasksV3({
      version: 3,
      tasks: [
        storedTask(1, { escalationAnswer: answer }),
        storedTask(2, { title: "別" }),
      ],
      escalations: [],
    });
    const [one, two] = migrateTasksV5(migrateTasksV4(migrated, 0), 0, kitIdOf)
      .file.tasks;
    expect(one!.escalationAnswers).toEqual([
      {
        escalationId: anEscalationId(3),
        number: 3,
        at: 102,
        title: "どちらで",
        contactId: W1,
        answers: [{ text: "A で" }],
        accepted: { recommendation: "A" },
      },
    ]);
    expect(one).not.toHaveProperty("escalationAnswer");
    expect(two).not.toHaveProperty("escalationAnswers");
    // This version reads only the list: a single answer there is not one.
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
    const task = (id: number, more: Record<string, unknown> = {}) =>
      storedTask(id, { priority: id, ...more });
    const closed = task(1, { done: { at: 5, note: "済み" } });
    const { file, ended, from, said } = readTasksFile(
      storedFile(11, {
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
      }),
      99,
    );
    expect(file.tasks.map((one) => one.number)).toEqual([2]);
    expect(drawnEdges(file)).toEqual(["gate=1 → %2"]);
    expect(file.nextNumbers.task).toBe(4);
    expect(file.escalations[0]?.withdrawn).toBeDefined();
    expect(ended).toMatchObject([
      {
        number: 1,
        what: "完了",
        at: 5,
        why: "済み",
        record: { number: 1, title: closed["title"], done: closed["done"] },
      },
      { number: 3, what: "完了", at: 99 },
    ]);
    expect(ended[0]!.was).toMatchObject({ number: 1 });
    expect(from).toBe(11);
    expect(said).toEqual([
      "2 closed task(s) went to the archive.",
      `closed task %3's time of completion did not read: "x"; the archive has its record as it was.`,
      expect.stringContaining("converted to version 13"),
    ]);
  });
});

describe("who acted on a report, one string in version 12", () => {
  const agentId = aNumberedAgentId(1);
  const act = (by: string) => ({ at: 3, by, reason: "マスターのもの" });

  it("is an Agent or a word for one who is none, in the file and in the archive", () => {
    const trouble = {
      id: aTroubleId(1),
      number: 1,
      blocking: true,
      origin: "member",
      title: "t",
      markdown: "b",
      at: 1,
      screening: { released: act("leader") },
      moved: act("devhub"),
      revisions: [
        { at: 2, by: agentId, title: "t", markdown: "a" },
        { at: 3, by: "outside", title: "t", markdown: "a" },
      ],
    };
    const { file, from, archived } = readTasksFile(
      { ...written(EMPTY_TASKS), version: 12, troubles: [trouble] },
      99,
    );
    expect(from).toBe(12);
    expect(file.troubles).toMatchObject([
      {
        screening: { released: { by: { kind: "leader" } } },
        moved: { by: { kind: "devhub" } },
        revisions: [
          { by: { kind: "agent", agentId } },
          { by: { kind: "outside" } },
        ],
      },
    ]);
    const line = { kind: "trouble", id: trouble.id, record: trouble };
    expect(JSON.parse(archived!(JSON.stringify(line)))).toMatchObject({
      record: { moved: { by: { kind: "devhub" } } },
    });
  });
});
