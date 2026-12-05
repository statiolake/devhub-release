import { describe, expect, it } from "vitest";
import { migrateOldFiles, migrateTasksV1 } from "./taskMigration.js";
import { isOpen, type Escalation } from "./escalations.js";
import {
  planOf,
  TASKS_FILE_VERSION,
  tasksFromJson,
  waitingIn,
  type Task,
} from "./tasks.js";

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
            machine: "local",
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
            machine: "local",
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
            machine: "ssh:box",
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
  const file = migrateOldFiles(OLD, 1_000);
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
        migrated: true,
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
    // Its pull request alone, with no Issue: held off the task until GitHub
    // says the Issue it closes (`linkChecks`); its label dropped, and said.
    expect(ranked).toMatchObject({ pulls: [] });
    expect(ranked).not.toHaveProperty("issue");
    expect(file.linkChecks).toContainEqual({ task: ranked!.id, pulls: [PR] });
    expect(
      (file.standings ?? [])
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
      // Asked, answered, then asked again: the first is past, numbered on.
      [6, 1, "最初の質問", "staging で確かめて", null],
      [1, 1, "staging で確かめた。マージしてよいか", null, null],
      [2, 2, "案 A か案 B か", "案 A", null],
      [3, 3, "リリースはいつか", null, "withdrawn"],
      [4, 4, "広げてよいか", null, "withdrawn"],
      [5, 5, "30 日でよいか", "90 日に", null],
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
      { agentId: RESEARCH, machine: "ssh:box", sessions: ["s-r"] },
    ]);
    expect(byTitle("acme/web#7")).toMatchObject({
      pulls: [],
      agents: [{ agentId: "d4e5f6a7-0000", sessions: ["s-7"] }],
    });
    expect(file.linkChecks).toContainEqual({
      task: byTitle("acme/web#7")!.id,
      pulls: ["https://github.com/acme/web/pull/7"],
    });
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
    expect(tasksFromJson(JSON.parse(JSON.stringify(file)))).toEqual(file);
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
    );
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
          { kind: "task-done", task: 2 },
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
    expect(file.version).toBe(TASKS_FILE_VERSION);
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
      migrated: true,
    });
    expect(file.gates[1]).toMatchObject({
      conditions: [{ kind: "external", what: "Slack で Bob から" }],
      by: { kind: "party", name: "unknown" },
    });
  });

  it("derives the old statuses: waits are waiting, a met wait and a 処理中 one runnable", () => {
    expect([1, 2, 3, 4, 5].map((id) => plan.taskState(id))).toEqual([
      "runnable",
      "waiting",
      "waiting",
      "waiting",
      "runnable",
    ]);
  });
});
