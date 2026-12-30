import { fileWith } from "../../tasks.testKit.js";
import {
  reread,
  written,
  drawnEdges,
  kitIdOf,
  storedEscalation,
  storedFile,
  storedTask,
} from "../stored.testKit.js";
import { itemAt } from "../../github.testKit.js";
import {
  anEscalationId,
  aTaskId,
  aGateId,
  aNumberedAgentId,
} from "../../ids.testKit.js";
import { describe, expect, it } from "vitest";
import { escalationState } from "../../escalations.js";
import { escalationFrom as readEscalation } from "../current/escalation.js";
import { tasksFromJson } from "../current/file.js";
import {
  KINDS_CHANGED_NOTE,
  migrateTasksV3,
  migrateTasksV4,
  migrateTasksV5,
} from "./versions1to5.js";

const W1 = aNumberedAgentId(1);

/** Version-5 file `stored`, in today's form. */
const fromV5 = (stored: Readonly<Record<string, unknown>>) =>
  migrateTasksV5({ ...stored, version: 5 }, 0, kitIdOf).file;

/** What a file of this version holds of one task. */
const today = (more: Readonly<Record<string, unknown>> = {}) => ({
  ...written(fileWith(1)),
  ...more,
});

/** `record` under the names this version gives it: number `number`, on task 1. */
const named = (
  { id: _id, ...record }: Readonly<Record<string, unknown>>,
  number: number,
) => ({ ...record, id: anEscalationId(number), number, taskId: aTaskId(1) });

describe("what was stored before the kinds (version 5 to 6)", () => {
  const base = {
    id: 1,
    taskId: 1,
    title: "q",
    question: { markdown: "b", at: 1, options: ["承認", "直してほしい"] },
    links: [],
    createdAt: 1,
  };
  const raised = (stored: Record<string, unknown>) =>
    fromV5(storedFile(5, { escalations: [stored] }));
  const convertedFrom = (stored: Record<string, unknown>) =>
    raised(stored).escalations[0]!;

  it("reads nothing from before the kinds at this version: refused, never guessed", () => {
    for (const stored of [
      { ...base, origin: "member", class: "approval" },
      { ...base, review: true },
      { ...base, title: "DevHub への要望: x" },
    ])
      expect(() =>
        tasksFromJson(today({ escalations: [named(stored, 1)] })),
      ).toThrow(/origin|kind/u);
  });

  it("reads an approval as a proceed (a stepless one: a question now, its buttons kept), its 承認 (and older 完了) as すすめてよい", () => {
    const one = convertedFrom({
      ...base,
      origin: "member",
      class: "approval",
      screened: { at: 2, by: "screener", reason: "r" },
    });
    expect(one.kind).toBe("question");
    expect(one.question.options).toEqual(["すすめてよい", "直してほしい"]);
    expect(escalationState(one)).toBe("open");
    const older = convertedFrom({
      ...base,
      review: true,
      question: { markdown: "b", at: 1, options: ["完了", "直してほしい"] },
    });
    expect(older.kind).toBe("question");
    expect(older.question.options![0]).toBe("すすめてよい");
  });

  it("reads a secret as blocked_by_mechanism (a question now), a DevHub request as a trouble of the leader's (version 9)", () => {
    expect(
      convertedFrom({ ...base, origin: "member", class: "secret" }).kind,
    ).toBe("question");
    for (const stored of [
      { ...base, origin: "leader", class: "devhub_request" },
      { ...base, title: "DevHub への要望: x" },
    ]) {
      const file = raised(stored);
      expect(file.escalations, JSON.stringify(stored)).toEqual([]);
      expect(file.troubles, JSON.stringify(stored)).toEqual([
        expect.objectContaining({
          number: 1,
          taskId: aTaskId(1),
          blocking: true,
          origin: "leader",
          title: stored.title,
        }),
      ]);
    }
  });

  it("keeps a member's DevHub bug the member's, whose agent is no longer on the task", () => {
    const stored = {
      ...base,
      origin: "member",
      kind: "devhub_bug",
      agentId: aNumberedAgentId(9),
    };
    const file = raised(stored);
    expect(file.troubles).toEqual([
      expect.objectContaining({
        origin: "member",
        raisedBy: aNumberedAgentId(9),
        title: stored.title,
      }),
    ]);
  });

  it("withdraws a question, a report still with the screener and one sent back, to be raised again with a kind", () => {
    for (const stored of [
      {
        ...base,
        origin: "member",
        class: "question",
        screened: { at: 2, by: "screener", reason: "r" },
      },
      { ...base, origin: "member", screening: { by: "w" } },
      {
        ...base,
        origin: "member",
        returned: { at: 2, by: "s", reason: "r", member: "w" },
      },
    ]) {
      const one = convertedFrom(stored);
      expect(escalationState(one)).toBe("withdrawn");
      expect(one.withdrawn?.note).toBe(KINDS_CHANGED_NOTE);
    }
  });

  it("drops a rule kind once held for the leader (a notice now); keeps an unknown one as a DevHub bug, on the board as a row (migrateTasksV3)", () => {
    const migrated = migrateTasksV3({
      version: 3,
      tasks: [],
      escalations: [
        { ...base, id: 1, origin: "devhub", kind: "stalled" },
        { ...base, id: 2, byDevhub: true, rule: "gate_overdue %1" },
        { ...base, id: 3, byDevhub: true, rule: "mystery thing" },
        { ...base, id: 4, origin: "devhub", kind: "mystery" },
        // Version 3 read a member's or the leader's of a kind no report
        // is as DevHub's: so does the migration, never refusing the file.
        { ...base, id: 5, origin: "leader", kind: "stalled" },
        { ...base, id: 6, origin: "member", kind: "mystery" },
      ],
    });
    expect(migrated["escalations"]).toEqual([]);
    expect(migrated["standings"]).toEqual([
      expect.objectContaining({
        subject: "task 1",
        kind: "devhub_bug",
        marks: "unknown-rule mystery thing",
        board: 3,
      }),
      expect.objectContaining({
        kind: "devhub_bug",
        marks: "unknown-rule mystery",
        board: 4,
      }),
      expect.objectContaining({
        kind: "devhub_bug",
        marks: "unknown-rule mystery",
        board: 6,
      }),
    ]);
    // Read as an escalation (a file of version 7), DevHub's own is one of
    // a kind it knows: a rule kind is none, never guessed.
    expect(() =>
      readEscalation(
        named({ ...base, origin: "devhub", kind: "stalled" }, 1),
        "e",
      ),
    ).toThrow(/kind "stalled" is not one/u);
    expect(() =>
      readEscalation(
        named({ ...base, origin: "member", kind: "mystery" }, 1),
        "e",
      ),
    ).toThrow(/kind "mystery" is not one/u);
  });

  it("keeps the file whole: what DevHub raised of its own leaves the escalations once, the rest reads", () => {
    const file = storedFile(3, {
      nextEscalation: 3,
      escalations: [
        { ...base, origin: "devhub", kind: "stalled" },
        { ...base, id: 2, origin: "member", class: "approval" },
      ],
    });
    const read = fromV5(migrateTasksV4(migrateTasksV3(file), 0));
    // A stepless proceed then, read as what it is now: a question.
    expect(read.escalations.map((one) => [one.number, one.kind])).toEqual([
      [2, "question"],
    ]);
  });
});

describe("a rule of DevHub's kept as an escalation", () => {
  const raw = (rule: string, closed = false) => ({
    id: 4,
    taskId: 1,
    title: "マスターが手動で対応中",
    question: { markdown: "直接会話", at: 50 },
    links: [],
    createdAt: 50,
    byDevhub: true,
    rule,
    ...(closed ? { withdrawn: { at: 60 } } : {}),
  });
  const file = (escalation: unknown) =>
    storedFile(5, {
      tasks: [
        storedTask(1, {
          agents: [{ agentId: W1, name: "W", sessions: [], boundAt: 10 }],
        }),
      ],
      escalations: [escalation],
    });

  it("migrates an open direct-mode escalation once (version 5 to 6): the agent's directTalk, no escalation", () => {
    const read = fromV5(file(raw(`direct-mode agent=${W1}`)));
    expect(read.escalations).toEqual([]);
    expect(read.tasks[0]!.agents[0]!.directTalk).toBe(50);
    // This version reads no such escalation: refused, never taken for one.
    expect(() =>
      tasksFromJson(
        today({ escalations: [named(raw(`direct-mode agent=${W1}`), 4)] }),
      ),
    ).toThrow(/has `rule`, which no escalation of this version has/u);
    // A closed one leaves nothing behind.
    const closed = fromV5(file(raw(`direct-mode agent=${W1}`, true)));
    expect(closed.escalations).toEqual([]);
    expect(closed.tasks[0]!.agents[0]).not.toHaveProperty("directTalk");
    // And it is kept on the agent through the file.
    expect(reread(read)).toEqual(read);
  });

  it("makes byDevhub and its rule its row of the ledger, once (version 3 to 4): DevHub raises no escalation", () => {
    const migrated = (escalation: unknown) =>
      migrateTasksV3({ ...file(escalation), version: 3 });
    const rows = (rule: string) => migrated(raw(rule))["standings"];
    expect(rows(`permission agent=${W1} request=r9`)).toEqual([
      expect.objectContaining({
        subject: "task 1",
        kind: "permission",
        marks: `agent=${W1} request=r9`,
        board: 4,
      }),
    ]);
    expect(rows(`question agent=${W1} request=q1`)).toEqual([
      expect.objectContaining({
        subject: "task 1",
        kind: "question",
        marks: `member_question agent=${W1} request=q1`,
        board: 4,
      }),
    ]);
    expect(rows("devhub-bug card-read x %1")).toEqual([
      expect.objectContaining({
        kind: "devhub_bug",
        marks: "card-read x %1",
        board: 4,
      }),
    ]);
    for (const rule of [
      "purposes-exhausted",
      "stalled %1",
      "task-needs-handling %1",
      `unmanage agent=${W1}`,
      "",
    ]) {
      expect(migrated(raw(rule))["escalations"]).toEqual([]);
      expect(rows(rule)).toBeUndefined();
    }
    expect(rows("mystery %1")).toEqual([
      expect.objectContaining({
        kind: "devhub_bug",
        marks: "unknown-rule mystery %1",
      }),
    ]);
    // A closed one of DevHub's leaves nothing.
    expect(migrated(raw("devhub-bug card-read x %1", true))).not.toHaveProperty(
      "standings",
    );
    // The person's direct talk is version 5 to 6's (`directTalk`), untouched.
    expect(
      fromV5(migrateTasksV4(migrated(raw(`direct-mode agent=${W1}`)), 0))
        .tasks[0]!.agents[0]!.directTalk,
    ).toBe(50);
    // A member's report.
    const { byDevhub: _b, rule: _r, ...report } = raw("x");
    void _b;
    void _r;
    expect(fromV5(file(report)).escalations[0]!.origin).toBe("member");
    // The leader's DevHub request was a devhub_bug escalation then.
    const request = fromV5(file({ ...report, class: "devhub_request" }));
    expect(request.escalations).toEqual([]);
    expect(request.troubles).toEqual([
      expect.objectContaining({ origin: "leader", blocking: true }),
    ]);
    // One from before its class: its title says it.
    expect(
      fromV5(file({ ...report, title: "DevHub への要望: 何か" })).troubles,
    ).toEqual([
      expect.objectContaining({
        origin: "leader",
        title: "DevHub への要望: 何か",
      }),
    ]);
  });
});

describe("a task and its question of a version-5 file", () => {
  const task = (more: Readonly<Record<string, unknown>> = {}) =>
    storedTask(1, {
      agents: [{ agentId: W1, name: "x", sessions: [], boundAt: 1 }],
      ...more,
    });
  const v5 = (one: Readonly<Record<string, unknown>>) =>
    fromV5(
      storedFile(5, {
        nextEscalation: 3,
        tasks: [one],
        escalations: [storedEscalation(2, 1, { origin: "member" })],
      }),
    );

  it("gives a question with no contact agent its task's most recently active one", () => {
    expect(v5(task()).escalations[0]?.agentId).toBe(W1);
    const later = aNumberedAgentId(2);
    const agents = [
      { agentId: W1, name: "x", sessions: [], boundAt: 1 },
      { agentId: later, name: "y", sessions: [], boundAt: 9 },
    ];
    expect(v5(task({ agents })).escalations[0]?.agentId).toBe(later);
  });

  it("makes a word priority a number; this version reads none from a word", () => {
    const file = v5(task({ priority: "high", priorityNote: "本番" }));
    expect(file.tasks[0]!.priority).toBe(1);
    expect(file.tasks).toEqual(v5(task()).tasks);
    const stored = written(file);
    expect(
      tasksFromJson({
        ...stored,
        tasks: [
          {
            ...(stored["tasks"] as Record<string, unknown>[])[0],
            priority: "high",
          },
        ],
      }).tasks[0],
    ).not.toHaveProperty("priority");
  });
});

describe("a version-5 file's run-queue list", () => {
  const task = (id: number) => ({
    id,
    title: `t${String(id)}`,
    rev: 1,
    links: [],
    agents: [],
    createdAt: 1,
    updatedAt: 1,
  });

  it("is made the tasks' priorities and dropped", () => {
    const read = fromV5({
      nextTask: 9,
      nextEscalation: 1,
      tasks: [task(1), task(2), task(3)],
      escalations: [],
      queue: [3, 1],
    });
    expect(read.tasks.map((one) => one.priority)).toEqual([2, 1, 3]);
    expect(read).not.toHaveProperty("queue");
  });
});

describe("a one-outcome gate of a version-5 file", () => {
  const PULL = "https://github.com/acme/app/pull/9";
  const gate = {
    conditions: [{ kind: "pr-approved", item: PULL }],
    by: { kind: "party", name: "human: review" },
    createdAt: 1,
  };

  it("is converted to `changed`; this version refuses one", () => {
    const file = fromV5(
      storedFile(5, {
        gates: [{ ...gate, id: 1 }],
        nextGate: 2,
        edges: [{ from: "g1", to: "t1" }],
      }),
    );
    expect(file.gates[0]!.conditions).toMatchObject([
      { kind: "changed", item: itemAt(PULL) },
    ]);
    expect(() =>
      tasksFromJson(today({ gates: [{ ...gate, id: aGateId(1), number: 1 }] })),
    ).toThrow(/gate 1 of the tasks file does not read/u);
  });
});

describe("a gate a version-5 file kept met", () => {
  it("is deleted, its record moved to the tasks after it", () => {
    const task = (id: number) =>
      storedTask(id, { createdAt: 100, updatedAt: 100 });
    const file = fromV5({
      nextTask: 3,
      nextEscalation: 1,
      tasks: [task(1), task(2)],
      escalations: [],
      gates: [
        {
          id: 5,
          conditions: [{ kind: "external", what: "Bob の承認" }],
          by: { kind: "party", name: "human: Bob" },
          createdAt: 100,
          satisfied: { at: 300, how: "passed by the orchestrator" },
        },
        {
          id: 6,
          conditions: [{ kind: "external", what: "まだ" }],
          by: { kind: "party", name: "human: Bob" },
          createdAt: 100,
        },
      ],
      nextGate: 7,
      edges: [
        { from: "t1", to: "g5" },
        { from: "g5", to: "t2" },
        { from: "g6", to: "t2" },
      ],
    });
    expect(file.gates.map((one) => one.number)).toEqual([6]);
    expect(drawnEdges(file)).toEqual(["gate=6 → %2"]);
    expect(file.emptiedGates).toEqual([
      {
        gateId: aGateId(5),
        number: 5,
        words: "「Bob の承認」",
        how: "passed by the orchestrator",
        at: 300,
      },
    ]);
    // A record moved: nothing counted as changed on load.
    expect(file.tasks[1]!.rev).toBe(1);
    expect(file.tasks[1]!.updatedAt).toBe(100);
  });
});
