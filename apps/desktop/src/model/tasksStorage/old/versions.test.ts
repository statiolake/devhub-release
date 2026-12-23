import { anAgentId } from "../../ids.testKit.js";
import { taskId, escalationId, type TaskId } from "../../orchestrationIds.js";
import { describe, expect, it } from "vitest";
import { archivedWith } from "./archive.js";
import { migrateOldFiles } from "./beforeTasks.js";
import {
  GUESSED_SATISFIER_NOTE,
  migrateTasksV1,
  migrateTasksV5,
  withPriorities,
} from "./versions1to5.js";
import { migrateTasksV9 } from "./versions6to10.js";
import { readTasksFile } from "../read.js";
import { APPROVAL_OPTIONS } from "../../escalationKinds.js";
import {
  createEscalation,
  isOpen,
  type Escalation,
} from "../../escalations.js";
import { createTask, type Task } from "../../tasks.js";
import { EMPTY_TASKS } from "../../tasksFile.js";
import {
  tasksFromJson,
  tasksJson,
  TASKS_FILE_VERSION,
} from "../current/file.js";
import { planOf, waitingIn } from "../../tasksPlan.js";
import { THIS_MACHINE, machineOfHost } from "../../machineId.js";

/** How the board would file a migrated task, from its facts alone. */
function taskStatus(
  task: Task,
  escalations: readonly Escalation[],
  waiting: boolean,
): string {
  if (task.done !== undefined) return "done";
  if (escalations.some((one) => one.taskId === task.id && isOpen(one)))
    return "answer";
  return waiting ? "waiting" : "in_progress";
}

const PR = "https://github.com/acme/pay/pull/1234";
const ISSUE = "https://github.com/acme/app/issues/128";
const WORKER = "a1b2c3d4-0000-4000-8000-000000000001";
const RESEARCH = "b2c3d4e5-0000-4000-8000-000000000002";
const DOCS = "c3d4e5f6-0000-4000-8000-000000000003";
const question = (markdown: string, at: number, options?: string[]) => ({
  role: "orchestrator",
  markdown,
  at,
  ...(options === undefined ? {} : { options }),
});
const answer = (markdown: string, at: number) => ({
  role: "human",
  markdown,
  at,
});

/** The files a DevHub before tasks kept: every old state there was. */
const OLD = {
  escalations: {
    version: 1,
    next: 6,
    orchestratorAgentId: "orch-1",
    escalations: [
      {
        // 要回答, asked again after an answer: its latest question.
        id: 1,
        title: "決済のタイムアウトを延ばす修正をマージしてよいか",
        entries: [
          question("最初の質問", 10, ["はい", "いいえ"]),
          answer("staging で確かめて", 20),
          question("staging で確かめた。マージしてよいか", 30, [
            "マージする",
            "見送る",
          ]),
        ],
        agents: [WORKER],
        links: [PR],
        linkLabels: { [PR]: "タイムアウト延長の PR" },
        createdAt: 10,
        updatedAt: 30,
        priority: "high",
        effort: "quick",
        rankNote: "2 人が止まっている",
      },
      {
        // 対応中: answered, being carried out.
        id: 2,
        title: "ログイン 500 の直し方",
        entries: [
          question("案 A か案 B か", 40, ["案 A", "案 B"]),
          answer("案 A", 50),
        ],
        agents: [],
        links: [ISSUE],
        createdAt: 40,
        updatedAt: 50,
      },
      {
        // 待機中: parked on a trigger and a time.
        id: 3,
        title: "リリース日をいつにするか",
        entries: [
          question("リリースはいつか", 60),
          {
            role: "orchestrator",
            kind: "wait",
            markdown: "Bob から Slack で返事が来たら",
            at: 70,
            dueAt: 999,
          },
        ],
        agents: [RESEARCH],
        links: [],
        createdAt: 60,
        updatedAt: 70,
      },
      {
        // 対応中 by a hold: nobody answered.
        id: 4,
        title: "調査の範囲を広げてよいか",
        entries: [
          question("広げてよいか", 80),
          {
            role: "orchestrator",
            kind: "held",
            markdown: "先に調べる",
            at: 90,
          },
        ],
        agents: [],
        links: [],
        createdAt: 80,
        updatedAt: 90,
      },
      {
        // Closed with an answer.
        id: 5,
        title: "ログの保存期間",
        entries: [question("30 日でよいか", 100), answer("90 日に", 110)],
        agents: [],
        links: [],
        createdAt: 100,
        updatedAt: 120,
        closed: { at: 120, note: "90 日で設定した" },
      },
    ],
  },
  work: {
    version: 1,
    work: [
      {
        // The item escalation 2 links: its agents join that task.
        subject: "item acme/app#128",
        url: ISSUE,
        itemKind: "issue",
        agents: [
          {
            agentId: DOCS,
            name: "login-fix",
            profileId: "claude",
            kind: "claude",
            presentation: "gui",
            machine: THIS_MACHINE,
            folder: "/w/app_128",
            sessions: ["s-128"],
            startedAt: 45,
            seenAt: 55,
            stoppedAt: 56,
          },
        ],
      },
      {
        // An item no escalation is about: a task of its own.
        subject: "item acme/web#7",
        url: "https://github.com/acme/web/pull/7",
        itemKind: "pr",
        agents: [
          {
            agentId: "d4e5f6a7-0000",
            name: "PR 7 review",
            profileId: "claude",
            kind: "claude",
            presentation: "gui",
            machine: THIS_MACHINE,
            folder: "/w/web",
            sessions: ["s-7"],
            startedAt: 5,
            seenAt: 130,
          },
        ],
      },
      {
        // issue=pending work: the task its agent is bound to (escalation 3).
        subject: `agent ${RESEARCH}`,
        agents: [
          {
            agentId: RESEARCH,
            name: "調査",
            profileId: "claude",
            kind: "claude",
            presentation: "tui",
            machine: machineOfHost("box"),
            folder: "/srv/app",
            sessions: ["s-r"],
            startedAt: 55,
            seenAt: 75,
          },
        ],
      },
    ],
  },
  memos: {
    version: 2,
    memos: [
      { subject: "esc 1", text: "マージされたらリリース告知", at: 35 },
      {
        subject: "item acme/app#128",
        text: "CI が通ったらレビュー依頼",
        at: 57,
      },
      { subject: "item acme/ops#3", text: "まだ誰も見ていない", at: 58 },
      { subject: "req 2", text: "Issue を起票させる", at: 140 },
    ],
  },
  priorities: {
    version: 1,
    priorities: {
      "item acme/web#7": { priority: "low", at: 131, note: "急がない" },
      "req 2": { priority: "high", at: 141 },
      "item acme/none#1": { priority: "high", at: 1 },
    },
  },
  requests: {
    version: 1,
    requests: [
      {
        id: 1,
        text: "ダッシュボードの数字を確認して",
        at: 125,
        state: "filed",
        sentAt: 126,
        filed: { at: 127, note: "https://github.com/acme/app/issues/140" },
      },
      {
        id: 2,
        text: "請求書 CSV の文字化けを直す\n取引先から報告",
        at: 135,
        state: "sent",
        sentAt: 136,
      },
    ],
  },
};

describe("the conversion from before tasks", () => {
  const { file, said } = migrateOldFiles(OLD, 1_000);
  const byTitle = (title: string) =>
    file.tasks.find((one) => one.title === title)!;
  const status = (title: string) =>
    taskStatus(
      byTitle(title),
      file.escalations,
      waitingIn(file, byTitle(title)),
    );

  it("makes each escalation a task under its own number, in the matching status", () => {
    expect(file.tasks.slice(0, 5).map((one) => [one.id, one.title])).toEqual([
      [1, "決済のタイムアウトを延ばす修正をマージしてよいか"],
      [2, "ログイン 500 の直し方"],
      [3, "リリース日をいつにするか"],
      [4, "調査の範囲を広げてよいか"],
      [5, "ログの保存期間"],
    ]);
    expect(
      file.tasks
        .slice(0, 5)
        .map((one) => taskStatus(one, file.escalations, waitingIn(file, one))),
    ).toEqual(["answer", "in_progress", "waiting", "in_progress", "done"]);
    // Status is derived, never stored.
    for (const task of file.tasks) expect(task).not.toHaveProperty("status");
    // Its wait is a gate before it: the time, any of, with the note.
    const release = byTitle("リリース日をいつにするか");
    expect(release).not.toHaveProperty("status");
    expect(release).not.toHaveProperty("waitNote");
    expect(file.gates).toEqual([
      {
        id: 1,
        conditions: [{ kind: "time", at: 999 }],
        by: { kind: "clock" },
        note: "Bob から Slack で返事が来たら",
        createdAt: expect.any(Number) as number,
      },
    ]);
    expect(file.edges).toEqual([{ from: "g1", to: `t${String(release.id)}` }]);
    expect(byTitle("ログの保存期間").done).toEqual({
      at: 120,
      note: "90 日で設定した",
    });
    // Its rank is dropped: its priority is the fresh one by id.
    const ranked = byTitle("決済のタイムアウトを延ばす修正をマージしてよいか");
    expect(ranked).not.toHaveProperty("priorityNote");
    // Its pull request alone, with no Issue: which Issue it closes needs
    // GitHub, so it is dropped (the task starts with none), and said; its
    // label dropped, and said.
    expect(ranked).toMatchObject({ pulls: [] });
    expect(ranked).not.toHaveProperty("issue");
    expect(file).not.toHaveProperty("linkChecks");
    expect(said).toContain(
      `%${String(ranked!.id)}'s pull request ${PR} was dropped: the task has no Issue, and which Issue the pull request closes cannot be read without GitHub; the task starts with no pull requests.`,
    );
    expect(
      file.rows
        .filter((one) => one.kind === "links_changed")
        .map((one) => one.text),
    ).toContainEqual(
      `- %${String(ranked!.id)}「決済のタイムアウトを延ばす修正をマージしてよいか」: リンクのラベルを外した (1 件)`,
    );
    expect(ranked).not.toHaveProperty("memo");
  });

  it("keeps one question each: the open one's latest ask, the person's answer, or withdrawn; an earlier ask is a past one", () => {
    expect(
      file.escalations.map((one) => [
        one.id,
        one.taskId,
        one.question.markdown,
        one.answer?.markdown ?? null,
        one.withdrawn === undefined ? null : "withdrawn",
      ]),
    ).toEqual([
      // In number order (version 7 merges each task's pending ones by it).
      [1, 1, "staging で確かめた。マージしてよいか", null, null],
      [2, 2, "案 A か案 B か", "案 A", null],
      [3, 3, "リリースはいつか", null, "withdrawn"],
      [4, 4, "広げてよいか", null, "withdrawn"],
      [5, 5, "30 日でよいか", "90 日に", null],
      // Asked, answered, then asked again: the first is past, numbered on.
      [6, 1, "最初の質問", "staging で確かめて", null],
    ]);
    const esc = (id: number) => file.escalations.find((one) => one.id === id)!;
    expect(esc(1).question.options).toEqual(["マージする", "見送る"]);
    expect(esc(6).question.options).toEqual(["はい", "いいえ"]);
    expect(esc(2).answer?.option).toBe("案 A");
  });

  it("puts the work records' agents on their tasks, with their sessions, one open task each", () => {
    expect(byTitle("ログイン 500 の直し方").agents).toMatchObject([
      {
        agentId: DOCS,
        sessions: ["s-128"],
        folder: "/w/app_128",
        stoppedAt: 56,
      },
    ]);
    expect(byTitle("リリース日をいつにするか").agents).toMatchObject([
      { agentId: RESEARCH, machine: machineOfHost("box"), sessions: ["s-r"] },
    ]);
    expect(byTitle("acme/web#7")).toMatchObject({
      pulls: [],
      agents: [{ agentId: "d4e5f6a7-0000", sessions: ["s-7"] }],
    });
    expect(said).toContain(
      `%${String(byTitle("acme/web#7")!.id)}'s pull request https://github.com/acme/web/pull/7 was dropped: the task has no Issue, and which Issue the pull request closes cannot be read without GitHub; the task starts with no pull requests.`,
    );
    const open = file.tasks.filter((one) => one.done === undefined);
    const bound = open.flatMap((one) =>
      one.agents.map((agent) => agent.agentId),
    );
    expect(new Set(bound).size).toBe(bound.length);
  });

  it("reads neither the memos nor the priorities", () => {
    for (const task of file.tasks) expect(task).not.toHaveProperty("memo");
    // A memo's subject makes no task of its own.
    expect(file.tasks.some((one) => one.title === "acme/ops#3")).toBe(false);
    // The priorities' file is not read: no task gets one, none is made.
    expect(file.tasks.some((one) => one.title.includes("acme/none"))).toBe(
      false,
    );
    // Every open task gets a fresh priority (by id, highest first), none
    // from the old file.
    const open = file.tasks.filter((one) => one.done === undefined);
    expect(open.map((one) => one.priority)).toEqual(
      open.map((_, at) => open.length - at),
    );
  });

  it("makes the person's requests tasks: an open one with their words, a filed one done", () => {
    expect(status("ダッシュボードの数字を確認して")).toBe("done");
    expect(byTitle("ダッシュボードの数字を確認して").done?.note).toBe(
      "https://github.com/acme/app/issues/140",
    );
    expect(status("請求書 CSV の文字化けを直す")).toBe("in_progress");
    expect(byTitle("請求書 CSV の文字化けを直す")).toMatchObject({
      request: {
        text: "請求書 CSV の文字化けを直す\n取引先から報告",
        sentAt: 136,
      },
    });
  });

  it("is a file this DevHub reads, numbering on past everything", () => {
    expect(tasksFromJson(JSON.parse(JSON.stringify(tasksJson(file))))).toEqual(
      file,
    );
    expect(file.nextEscalation).toBe(7);
    expect(file.nextTask).toBe(
      Math.max(...file.tasks.map((one) => one.id)) + 1,
    );
    expect(file.orchestratorAgentId).toBe("orch-1");
  });

  it("leaves out what does not read, never the rest", () => {
    const partial = migrateOldFiles(
      {
        escalations: {
          version: 1,
          escalations: [{ id: "x" }, OLD.escalations.escalations[1]],
        },
        memos: "nonsense",
      },
      1_000,
    ).file;
    expect(partial.tasks.map((one) => one.title)).toEqual([
      "ログイン 500 の直し方",
    ]);
  });
});

describe("version 1 to 2: waits become the plan", () => {
  const v1 = {
    version: 1,
    nextTask: 6,
    nextEscalation: 1,
    tasks: [
      {
        id: 1,
        title: "API",
        status: "in_progress",
        links: ["https://github.com/acme/web/issues/9"],
        agents: [],
        createdAt: 1,
        updatedAt: 1,
      },
      {
        id: 2,
        title: "UI (API の後)",
        status: "waiting",
        until: [{ kind: "task-done", task: 1 }],
        links: [],
        agents: [],
        createdAt: 2,
        updatedAt: 2,
      },
      {
        id: 3,
        title: "リリース",
        status: "waiting",
        waitNote: "#9 が閉じて checks が通ったら",
        checkAt: 5_000,
        until: [
          {
            kind: "changed",
            item: "https://github.com/acme/web/issues/9",
          },
          { kind: "cmd", command: "make ok", everyMs: 600_000 },
          { kind: "task-done", task: taskId(2) },
        ],
        links: [],
        agents: [],
        createdAt: 3,
        updatedAt: 3,
      },
      {
        id: 4,
        title: "Bob の返事",
        status: "waiting",
        waitNote: "Slack で Bob から",
        links: [],
        agents: [],
        createdAt: 4,
        updatedAt: 4,
      },
      {
        id: 5,
        title: "起きた待機",
        status: "waiting",
        waitNote: "x",
        until: [{ kind: "task-done", task: 1 }],
        wakeMet: { condition: "task-done 1", at: 9 },
        links: [],
        agents: [],
        createdAt: 5,
        updatedAt: 5,
      },
    ],
    escalations: [],
  };
  const { file, gates, edges } = migrateTasksV1(v1, 10);
  const plan = planOf(file);

  it("drops the stored status and starts every task at rev 1", () => {
    for (const task of file.tasks) {
      expect(task).not.toHaveProperty("status");
      expect(task).not.toHaveProperty("until");
      expect(task.rev).toBe(1);
    }
  });

  it("makes each task-done: an edge, the rest one gate before the task (any of), the note an external gate", () => {
    expect(gates).toBe(2);
    expect(edges).toBe(4);
    expect(file.edges).toEqual(
      expect.arrayContaining([
        { from: "t1", to: "t2" },
        { from: "t2", to: "t3" },
        { from: "g1", to: "t3" },
        { from: "g2", to: "t4" },
      ]),
    );
    expect(file.gates[0]).toMatchObject({
      conditions: [
        { kind: "changed", item: "https://github.com/acme/web/issues/9" },
        { kind: "cmd", command: "make ok", everyMs: 600_000 },
        { kind: "time", at: 5_000 },
      ],
      // The open task that links the item drives it.
      by: { kind: "task", task: 1 },
      note: "#9 が閉じて checks が通ったら",
    });
    expect(file.gates[0]).not.toHaveProperty("migrated");
    // A party satisfier is a guess, and its note says so.
    expect(file.gates[1]).toMatchObject({
      conditions: [{ kind: "external", what: "Slack で Bob から" }],
      by: { kind: "party", name: "unknown" },
      note: `Slack で Bob から ${GUESSED_SATISFIER_NOTE}`,
    });
  });

  it("derives the old statuses: waits are waiting, a met wait and a 処理中 one runnable", () => {
    expect(
      [taskId(1), taskId(2), taskId(3), taskId(4), taskId(5)].map((id) =>
        plan.taskState(id),
      ),
    ).toEqual(["runnable", "waiting", "waiting", "waiting", "runnable"]);
  });

  it("makes a one-outcome wait a changed: gate, and says a wait that does not read — never releases the task in silence", () => {
    const PR = "https://github.com/acme/web/pull/4";
    const { file: read, said } = migrateTasksV1(
      {
        version: 1,
        nextTask: 3,
        nextEscalation: 1,
        tasks: [
          {
            id: 1,
            title: "マージ待ち",
            status: "waiting",
            until: [{ kind: "pr-merged", item: PR }],
            links: [],
            agents: [],
            createdAt: 1,
            updatedAt: 1,
          },
          {
            id: 2,
            title: "読めない待ち",
            status: "waiting",
            until: [{ kind: "nonsense" }, { kind: "time", at: 50 }],
            links: [],
            agents: [],
            createdAt: 2,
            updatedAt: 2,
          },
        ],
        escalations: [],
      },
      10,
    );
    const before = (task: number) =>
      read.edges
        .filter((edge) => edge.to === `t${String(task)}`)
        .map(
          (edge) =>
            read.gates.find((gate) => `g${String(gate.id)}` === edge.from)
              ?.conditions,
        );
    expect(before(1)).toEqual([[{ kind: "changed", item: PR }]]);
    expect(before(2)).toEqual([[{ kind: "time", at: 50 }]]);
    expect(said).toContain(
      '%2\'s wait condition that did not read was left out: {"kind":"nonsense"}.',
    );
  });
});

describe("version 5 to 6: the answers are facts, the reader reads only what is kept now", () => {
  /** A version 5 file with task 1 (its agent w1) and `more`. */
  const v5 = (more: Record<string, unknown> = {}) => ({
    version: 5,
    nextTask: 3,
    nextEscalation: 9,
    tasks: [
      {
        id: 1,
        title: "ログイン修正",
        rev: 1,
        premiseRev: 1,
        pulls: [],
        agents: [{ agentId: "w1", name: "W", sessions: [], boundAt: 1 }],
        createdAt: 1,
        updatedAt: 1,
        priority: 2,
      },
      {
        id: 2,
        title: "済んだ",
        rev: 1,
        premiseRev: 1,
        pulls: [],
        agents: [],
        createdAt: 1,
        updatedAt: 1,
        done: { at: 5 },
      },
    ],
    escalations: [],
    gates: [],
    nextGate: 1,
    edges: [],
    ...more,
  });
  const event = (type: string, patch: Record<string, unknown> = {}) => ({
    type,
    task: { id: 1, title: "古い題" },
    escalationId: 3,
    title: "どちらで",
    agents: [{ id: "w1", name: "W" }],
    contact: "w1",
    answers: [{ text: "A で", option: "A", pictures: ["/p/a.png"] }],
    premiseMoved: ["%1 が動いた"],
    others: [{ id: 4, taskId: 1, title: "別の問い" }],
    othersFollow: true,
    ...patch,
  });

  it("keeps an answer for the leader as its facts, `human.answered` as `person.answered`, and reads them back", () => {
    for (const type of ["human.answered", "person.answered"]) {
      const { file, said } = migrateTasksV5(
        v5({
          tasks: [
            {
              ...v5().tasks[0],
              escalationAnswers: [
                { escalation: 3, at: 50, event: event(type) },
              ],
            },
            v5().tasks[1],
          ],
        }),
        0,
      );
      // Its one agent becomes its primary member (version 10).
      expect(said).toEqual(["%1's one agent w1 is its primary member."]);
      expect(file.tasks[0]!.escalationAnswers).toEqual([
        {
          escalation: 3,
          at: 50,
          title: "どちらで",
          contact: "w1",
          answers: [{ text: "A で", option: "A", pictures: ["/p/a.png"] }],
          others: [{ id: 4, taskId: 1, title: "別の問い" }],
          othersFollow: true,
        },
      ]);
      // Version 6 reads it back as it was written.
      expect(
        tasksFromJson(JSON.parse(JSON.stringify(tasksJson(file)))),
      ).toEqual(file);
    }
  });

  it("says an answer that does not read and leaves it out, never in silence; a done task's go with it", () => {
    const { file, said } = migrateTasksV5(
      v5({
        tasks: [
          {
            ...v5().tasks[0],
            escalationAnswers: [
              { escalation: 3, at: 50, event: event("person.answered") },
              { escalation: 4, at: 51, event: { type: "task.mystery" } },
              { escalation: 5, at: 52 },
            ],
          },
          {
            ...v5().tasks[1],
            escalationAnswers: [
              { escalation: 6, at: 53, event: event("person.answered") },
            ],
          },
        ],
      }),
      0,
    );
    expect(
      file.tasks[0]!.escalationAnswers?.map((one) => one.escalation),
    ).toEqual([3]);
    expect(said).toEqual([
      expect.stringMatching(
        /^%1's answer for the leader did not read and was left out: .*task\.mystery/u,
      ),
      expect.stringMatching(
        /^%1's answer for the leader did not read and was left out: \{"escalation":5/u,
      ),
      "%1's one agent w1 is its primary member.",
    ]);
    expect(file.tasks[1]).not.toHaveProperty("escalationAnswers");
  });

  it("refuses at version 6 an answer kept as an event: the person's answer is never lost in silence", () => {
    const stored = {
      ...v5(),
      version: TASKS_FILE_VERSION,
      tasks: [
        {
          ...v5().tasks[0],
          escalationAnswers: [
            { escalation: 3, at: 50, event: event("person.answered") },
          ],
        },
      ],
    };
    expect(() => tasksFromJson(stored)).toThrow(
      /task 1's answer 1 for the leader does not read/u,
    );
  });

  it("leaves out a gate past its time kept about each task it held, saying so; a row about the gate stays", () => {
    const row = (subject: string, marks: string) => ({
      subject,
      kind: "gate_overdue",
      marks,
      text: "過ぎた",
      at: 10,
      given: 1,
    });
    const { file, said } = migrateTasksV5(
      v5({ standings: [row("task 1", "g5 500"), row("gate 6", "700")] }),
      0,
    );
    // Version 9: said once, it is its leader's rung told.
    const { given: _given, ...kept } = row("gate 6", "700");
    void _given;
    expect(file.rows).toEqual([
      { ...kept, rungs: [{ to: "leader", at: 10, text: "過ぎた" }] },
    ]);
    expect(said).toEqual([
      expect.stringContaining("task 1 (g5 500) left out"),
      expect.stringContaining("a gate_overdue row (gate 6) said 1 time(s)"),
      "%1's one agent w1 is its primary member.",
    ]);
  });

  it("is what the reader read from version 5 before, once: a v6 file of it reads the same, and converts nothing again", () => {
    const { file } = migrateTasksV5(
      v5({
        queue: [1],
        escalations: [
          {
            id: 3,
            taskId: 1,
            title: "q",
            question: { markdown: "b", at: 1, options: ["承認"] },
            links: [],
            createdAt: 1,
            review: true,
          },
        ],
      }),
      0,
    );
    expect(file.escalations[0]).toMatchObject({
      origin: "member",
      // A stepless proceed then: a question now, its buttons kept.
      kind: "question",
      agentId: "w1",
      question: { options: ["すすめてよい"] },
    });
    const again = tasksFromJson(JSON.parse(JSON.stringify(tasksJson(file))));
    expect(again).toEqual(file);
    expect(
      migrateTasksV5(
        {
          ...(JSON.parse(JSON.stringify(tasksJson(file))) as Record<
            string,
            unknown
          >),
          version: 5,
        },
        0,
      ),
    ).toEqual({ file, said: [] });
  });

  it("converts its gates and edges as version 6 reads them, saying what it leaves out — and version 6 refuses what does not read", () => {
    const PR = "https://github.com/acme/app/pull/9";
    const file = v5({
      gates: [
        // A one-outcome kind: changed: now.
        {
          id: 1,
          conditions: [{ kind: "pr-approved", item: PR }],
          by: { kind: "party", name: "human: review" },
          createdAt: 1,
        },
        // lane-left: and one that reads: the one that reads is kept.
        {
          id: 2,
          conditions: [
            { kind: "lane-left", project: "acme/7", lane: "Review" },
            { kind: "time", at: 50 },
          ],
          by: { kind: "clock" },
          createdAt: 1,
        },
        // A condition that does not read beside one that does: said.
        {
          id: 3,
          conditions: [{ kind: "nonsense" }, { kind: "time", at: 60 }],
          by: { kind: "clock" },
          createdAt: 1,
        },
      ],
      nextGate: 4,
      edges: [
        { from: "g1", to: "t1" },
        { from: "g2", to: "t1" },
        { from: "g3", to: "t1" },
        // To a task not there, and one that does not read: said.
        { from: "t7", to: "t1" },
        { from: "x", to: "t1" },
      ],
    });
    const { file: read, said } = migrateTasksV5(file, 9);
    expect(read.gates.map((one) => [one.id, one.conditions])).toEqual([
      [1, [{ kind: "changed", item: PR }]],
      [2, [{ kind: "time", at: 50 }]],
      [3, [{ kind: "time", at: 60 }]],
    ]);
    expect(read.edges).toEqual([
      { from: "g1", to: "t1" },
      { from: "g2", to: "t1" },
      { from: "g3", to: "t1" },
    ]);
    const words = said.join("\n");
    expect(words).toContain(
      "gate=2's lane-left: condition was left out (the kind is gone); its other conditions stand.",
    );
    expect(words).not.toContain("gate=2 (lane-left:) deleted");
    expect(words).toContain(
      'gate=3\'s condition that did not read was left out: {"kind":"nonsense"}',
    );
    expect(words).toContain(
      'named a node not there was left out: {"from":"t7","to":"t1"}',
    );
    expect(words).toContain(
      'did not read was left out: {"from":"x","to":"t1"}',
    );
    // The current version reads only what is kept: the same file as it
    // was refuses. (Version 6 itself is converted first, on load.)
    expect(() =>
      tasksFromJson({ ...file, version: TASKS_FILE_VERSION }),
    ).toThrow(/gate 1 of the tasks file does not read/u);
    expect(() =>
      tasksFromJson({
        ...v5(),
        version: TASKS_FILE_VERSION,
        edges: [{ from: "t7", to: "t1" }],
      }),
    ).toThrow(/an edge of the tasks file names a node that is not there/u);
    expect(() => tasksFromJson({ ...file, version: 6 })).toThrow(
      /the tasks file is version 6/u,
    );
  });
});

describe("a version-5 file's run-queue list, as priorities (`withPriorities`)", () => {
  const open = (id: number, priority?: number) => ({
    id: taskId(id),
    ...(priority === undefined ? {} : { priority }),
  });

  it("gives the open tasks without one a value in the old order, below the rest", () => {
    const given = withPriorities(
      [
        open(1),
        open(2),
        open(3, 0),
        open(4),
        { id: taskId(5), done: {} as unknown },
      ] as {
        id: TaskId;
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

describe("what only a conversion or an older build wrote, at every version (`readTasksFile`)", () => {
  const PR = "https://github.com/acme/app/pull/9";
  const ISSUE = "https://github.com/acme/app/issues/3";
  const task = (id: number, more: Record<string, unknown> = {}) => ({
    id,
    title: `T${String(id)}`,
    rev: 1,
    premiseRev: 1,
    pulls: [],
    agents: [],
    createdAt: 1,
    updatedAt: 1,
    ...more,
  });
  /** A version 5 file: an open task with no Issue, a done one, one with an Issue. */
  const v5 = () => ({
    version: 5,
    nextTask: 4,
    nextEscalation: 1,
    tasks: [
      task(1, { lastReview: { at: 1 }, queuedStart: 2 }),
      task(2, { done: { at: 5 } }),
      task(3, {
        issue: ISSUE,
        pulls: [PR],
        lastNeedsHandling: 3,
        masterCommentRun: { at: 4, seenRunning: true },
      }),
    ],
    escalations: [],
    gates: [],
    nextGate: 1,
    edges: [],
  });
  const leftovers = {
    linkChecks: [
      { task: 1, pulls: [PR] },
      { task: 2, pulls: [PR] },
      { task: 3, pulls: [PR] },
    ],
    gates: [
      {
        id: 1,
        conditions: [{ kind: "external", what: "Bob から" }],
        by: { kind: "party", name: "unknown" },
        note: "Slack で",
        createdAt: 1,
        migrated: true,
        checkEveryMs: 60_000,
      },
      {
        id: 2,
        conditions: [{ kind: "time", at: 5_000 }],
        by: { kind: "clock" },
        createdAt: 1,
        migrated: true,
      },
    ],
    nextGate: 3,
    // Both hold the open task without an Issue, so every version keeps them.
    edges: [
      { from: "g1", to: "t1" },
      { from: "g2", to: "t1" },
    ],
  };
  const leftoverLines = [
    `%1's pull request ${PR}, waiting on a link check, was dropped: the task has no Issue, and which Issue the pull request closes is no longer read from GitHub for a conversion; the task starts with no pull requests.`,
    `%2's pull request ${PR}, waiting on a link check, was dropped: the task is done; the task starts with no pull requests.`,
    "%3's link check was dropped: its pull requests stay under its Issue and are settled against GitHub by the pull-request sync.",
    "%1's lastReview (the retired 完了 review) was dropped: nothing reads it now.",
    "%1's queuedStart (the retired run queue's start) was dropped: nothing reads it now.",
    "%3's lastNeedsHandling (the retired reminder's last reading) was dropped: nothing reads it now.",
    "%3's masterCommentRun (the retired master's comment's run (a viewer's comment is no master's words)) was dropped: nothing reads it now.",
    "gate=1's own check cadence (checkEveryMs 60000) was dropped: every gate is checked on one cadence now.",
    `gate=1's mark "made from a wait" was dropped: its note says the satisfier was a guess now.`,
    `gate=2's mark "made from a wait" was dropped: its satisfier (not a party) was not a guess.`,
  ];
  const notice =
    "- %1「T1」: PR acme/app#9 を外した: PR が閉じる Issue は変換のために GitHub から読まなくなった。このタスクは Issue なし";

  /** A file of `version`, from version 5's, with every leftover on it. */
  const fileAt = (version: 5 | 6 | 7 | 8): Record<string, unknown> => {
    if (version === 5) return { ...v5(), ...leftovers };
    const current = migrateTasksV5(v5(), 0).file;
    const plain = JSON.parse(JSON.stringify(tasksJson(current))) as Record<
      string,
      unknown
    >;
    const tasks = (plain["tasks"] as Record<string, unknown>[]).map((one) =>
      one["id"] === 1
        ? { ...one, lastReview: { at: 1 }, queuedStart: 2 }
        : one["id"] === 3
          ? {
              ...one,
              lastNeedsHandling: 3,
              masterCommentRun: { at: 4, seenRunning: true },
            }
          : one,
    );
    return { ...plain, tasks, ...leftovers, version };
  };

  for (const version of [5, 6, 7, 8] as const) {
    it(`version ${String(version)}: drops each with a line, tells the main leader, and notes the guessed satisfier`, () => {
      const { file, said, from } = readTasksFile(fileAt(version), 99);
      expect(said.slice(0, leftoverLines.length)).toEqual(leftoverLines);
      expect(from).toBe(version);
      expect(file).not.toHaveProperty("linkChecks");
      for (const one of file.tasks) {
        expect(one).not.toHaveProperty("lastReview");
        expect(one).not.toHaveProperty("queuedStart");
        expect(one).not.toHaveProperty("lastNeedsHandling");
        expect(one).not.toHaveProperty("masterCommentRun");
      }
      expect(file.tasks.find((one) => one.id === 3)).toMatchObject({
        issue: ISSUE,
        pulls: [PR],
      });
      expect(file.rows.filter((row) => row.kind === "links_changed")).toEqual([
        expect.objectContaining({ subject: "devhub", text: notice, at: 99 }),
      ]);
      expect(file.gates[0]).toMatchObject({
        id: 1,
        note: `Slack で ${GUESSED_SATISFIER_NOTE}`,
      });
      expect(file.gates[0]).not.toHaveProperty("checkEveryMs");
      expect(file.gates[1]).not.toHaveProperty("note");
      for (const gate of file.gates)
        expect(gate).not.toHaveProperty("migrated");
    });
  }

  it("this version: a ledger row a trouble's 「閉じる」 left told on the master's rung starts its ladder again, said, the file copied aside", () => {
    const plain = JSON.parse(
      JSON.stringify(tasksJson(migrateTasksV5(v5(), 0).file)),
    ) as Record<string, unknown>;
    const row = {
      subject: "task 1",
      kind: "no_progress",
      marks: "",
      text: "手が止まっている",
      at: 10,
    };
    const { file, said, from } = readTasksFile(
      {
        ...plain,
        version: TASKS_FILE_VERSION,
        standings: [
          {
            ...row,
            rungs: [
              { to: "member", at: 20, text: "t" },
              { to: "leader", at: 30, text: "t" },
              { to: "master", at: 40, text: "trouble 1: マスターが閉じた" },
            ],
          },
        ],
      },
      99,
    );
    expect(file.rows).toContainEqual(row);
    expect(said).toEqual([
      "the ledger's no_progress on task 1 (), kept told on the master's rung since its trouble was closed, starts its ladder again from its first responder: 「閉じる」 makes a report as if it had never been raised.",
    ]);
    expect(from).toBe(TASKS_FILE_VERSION);
  });

  it("this version: an empty list of link checks is said too, and the file as read is copied aside", () => {
    const plain = JSON.parse(
      JSON.stringify(tasksJson(migrateTasksV5(v5(), 0).file)),
    ) as Record<string, unknown>;
    const { said, from } = readTasksFile(
      { ...plain, version: TASKS_FILE_VERSION, linkChecks: [] },
      99,
    );
    expect(said).toEqual([
      "an empty list of link checks (linkChecks) was dropped: nothing waits on GitHub apart from the pull-request sync.",
    ]);
    expect(from).toBe(TASKS_FILE_VERSION);
    // Without any, nothing is said and nothing is copied aside.
    expect(
      readTasksFile({ ...plain, version: TASKS_FILE_VERSION }, 99),
    ).toMatchObject({ said: [] });
    expect(
      readTasksFile({ ...plain, version: TASKS_FILE_VERSION }, 99),
    ).not.toHaveProperty("from");
  });

  it("a bug report's words for the leader (gone: the master's words go by the task's bar): an open report's dropped, the words said; one handled by them leaves the history, said", () => {
    const plain = JSON.parse(
      JSON.stringify(tasksJson(migrateTasksV5(v5(), 0).file)),
    ) as Record<string, unknown>;
    const report = {
      taskId: 1,
      blocking: true,
      origin: "rule",
      title: "誰も解消できなかった: no_progress",
      markdown: "本文",
      condition: { subject: "task 1", kind: "no_progress", marks: "" },
      at: 5,
    };
    const { file, said, from } = readTasksFile(
      {
        ...plain,
        version: 10,
        bugReports: [
          { ...report, id: 1, answer: { markdown: "もう一度やらせて", at: 6 } },
          {
            ...report,
            id: 2,
            answer: { markdown: "見直して", at: 6 },
            handled: { at: 7, how: "words" },
          },
          { ...report, id: 3, handled: { at: 7, how: "reread" } },
          {
            ...report,
            id: 4,
            origin: "agent",
            condition: undefined,
            handled: { at: 7, how: "reread" },
          },
        ],
        nextBugReport: 5,
      },
      99,
    );
    expect(said).toEqual([
      "bug 1's words for the leader (「もう一度やらせて」, at 1970-01-01T00:00:00.006Z) were dropped: the master's words go by the task's own bar now; the report stays open.",
      "bug 2, handled by words for the leader, was dropped from the handled reports: that handling is gone.",
      "bug 3, handled 「直した・読み直して」 (gone), is recorded as handled by 「再試行」, which is what it did.",
      "bug 4, handled 「直した・読み直して」 (gone), is recorded as handled by 「閉じる」, which is what it did.",
      "the tasks file was converted to version 11: the bug reports are 困りごと (troubles); the old file is copied aside before the converted one is written.",
    ]);
    expect(from).toBe(10);
    expect(file.troubles.map((one) => [one.id, one.handled?.how])).toEqual([
      [1, undefined],
      [3, "retry"],
      [4, "close"],
    ]);
    expect(file.troubles[0]).not.toHaveProperty("answer");
    expect(file.nextTrouble).toBe(5);
  });

  it("version 10 → 11 (migrateTasksV10): renames the stored bug reports, their next number, a draft held under one and a mute stored by one", () => {
    const plain = JSON.parse(
      JSON.stringify(tasksJson(migrateTasksV5(v5(), 0).file)),
    ) as Record<string, unknown>;
    const report = {
      id: 3,
      taskId: 1,
      blocking: false,
      origin: "agent",
      title: "CI が長い",
      markdown: "本文",
      at: 5,
    };
    const tasks = (plain["tasks"] as Record<string, unknown>[]).map(
      (task, at) =>
        at === 0
          ? {
              ...task,
              suppressed: [
                { event: "no_progress", subject: "", bug: 3, at: 6 },
              ],
            }
          : task,
    );
    const { file, said, from } = readTasksFile(
      {
        ...plain,
        version: 10,
        tasks,
        bugReports: [report],
        nextBugReport: 4,
      },
      99,
    );
    expect(said).toContain(
      "the tasks file was converted to version 11: the bug reports are 困りごと (troubles); the old file is copied aside before the converted one is written.",
    );
    expect(from).toBe(10);
    expect(file.troubles).toEqual([expect.objectContaining({ id: 3 })]);
    expect(file.nextTrouble).toBe(4);
    expect(file).not.toHaveProperty("bugReports");
    expect(file.tasks[0]?.suppressed).toEqual([
      {
        event: "no_progress",
        subject: "",
        by: { kind: "trouble", id: 3 },
        at: 6,
      },
    ]);
  });

  it("names a closed bug report of the archive a trouble, the rest as it is", () => {
    const lines = [
      JSON.stringify({
        kind: "bug",
        id: 1,
        taskId: 2,
        title: "t",
        at: 3,
        handled: "close",
        record: {},
      }),
      JSON.stringify({
        kind: "task",
        id: 2,
        title: "t",
        at: 3,
        how: "完了",
        record: {},
      }),
      "not json",
      "",
    ].join("\n");
    const out = archivedWith(10)!(lines).split("\n");
    expect(JSON.parse(out[0]!)).toMatchObject({ kind: "trouble", id: 1 });
    expect(out.slice(1)).toEqual(lines.split("\n").slice(1));
    expect(archivedWith(11)).toBeUndefined();
  });
});

describe("version 9 → 10: each task records its primary member (migrateTasksV9)", () => {
  const agent = (agentId: string, sessions: string[], stoppedAt?: number) => ({
    agentId,
    name: agentId,
    sessions,
    boundAt: 1,
    ...(stoppedAt === undefined ? {} : { stoppedAt }),
  });
  const task = (id: number, agents: unknown[]) => ({
    id,
    title: `t${String(id)}`,
    rev: 1,
    premiseRev: 1,
    pulls: [],
    agents,
    createdAt: 1,
    updatedAt: 1,
    priority: id,
  });
  const file = (tasks: unknown[]) => ({
    version: 9,
    nextTask: 9,
    nextEscalation: 1,
    tasks,
    escalations: [],
    gates: [],
    nextGate: 1,
    edges: [],
  });

  it("makes a task's one agent its primary; several leave none for the leader", () => {
    const { file: read, said } = migrateTasksV9(
      file([
        task(1, [agent("a", ["s1"])]),
        task(2, [agent("b", ["s2"], 5), agent("c", ["s3"])]),
        task(3, []),
      ]),
    );
    expect(read.tasks.map((one) => one.primary)).toEqual([
      "a",
      undefined,
      undefined,
    ]);
    expect(said.join("\n")).toContain("%2 has 2 agents and no primary member");
  });

  it("drops an entry provably superseded by a resume under a new id, then makes the one left primary", () => {
    const { file: read, said } = migrateTasksV9(
      file([task(1, [agent("old", ["s1"], 5), agent("new", ["s1"])])]),
    );
    expect(read.tasks[0]!.agents.map((one) => one.agentId)).toEqual(["new"]);
    expect(read.tasks[0]!.primary).toBe("new");
    expect(said.join("\n")).toContain("its conversation s1 goes on as new");
  });
});

// A step's approval goes straight to the
// master; one an older DevHub left in screening is put on the board.
describe("a step's approval held for screening, read back (`readTasksFile`)", () => {
  it("is on the board as one raised now is: its kind's buttons; any other kind stays in screening", () => {
    const member = {
      title: "公開してよいか",
      markdown: "本文",
      origin: "member" as const,
      raisedBy: anAgentId("w"),
      screening: {},
    };
    const stored = JSON.parse(
      JSON.stringify({
        ...tasksJson(EMPTY_TASKS),
        nextTask: 3,
        tasks: [
          createTask(taskId(1), { title: "one" }, 0),
          createTask(taskId(2), { title: "two" }, 0),
        ],
        nextEscalation: 3,
        escalations: [
          {
            ...createEscalation(
              escalationId(1),
              {
                ...member,
                taskId: taskId(1),
                kind: "approval",
                step: "publish",
              },
              5,
            ),
            screener: {
              at: 6,
              verdict: "leader",
              reason: "代わりに決められる",
            },
          },
          createEscalation(
            escalationId(2),
            { ...member, taskId: taskId(2), kind: "question" },
            5,
          ),
        ],
      }),
    ) as unknown;
    const { file, said, from } = readTasksFile(stored, 99);
    const [approval, question] = file.escalations;
    expect(approval).not.toHaveProperty("screening");
    expect(approval).not.toHaveProperty("screener");
    expect(approval).toMatchObject({
      kind: "approval",
      step: "publish",
      question: { options: APPROVAL_OPTIONS },
    });
    expect(question).toMatchObject({ raisedBy: "w", screening: {} });
    expect(said).toEqual([
      expect.stringMatching(
        /^!1「公開してよいか」 on %1 \(a step's approval held for screening\) was put on the board/u,
      ),
    ]);
    expect(from).toBe(TASKS_FILE_VERSION);
  });
});
