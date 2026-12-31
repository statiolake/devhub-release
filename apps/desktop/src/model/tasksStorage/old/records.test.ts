import { archiveV11, migrateTasksV11 } from "./version11.js";
import {
  storedTask,
  kitIdOf,
  storedEscalation,
  storedFile,
} from "../stored.testKit.js";
import { entryId } from "../../conversation.js";
import { taskSubject } from "../../subject.js";
import {
  aTaskId,
  aNumberedAgentId,
  anEscalationId,
  aTroubleId,
} from "../../ids.testKit.js";
import { describe, expect, it } from "vitest";
import { memberCondition, conditionOn } from "../../condition.js";
import { readArchive } from "../archive.js";
import { readTasksFile } from "../read.js";

const file11 = (more: Record<string, unknown>) =>
  storedFile(11, { tasks: [task()], ...more });
const read = (more: Record<string, unknown>) =>
  migrateTasksV11(file11(more), kitIdOf);
const task = (more: Record<string, unknown> = {}) =>
  storedTask(1, { priority: 1, ...more });
const trouble = (more: Record<string, unknown>) => ({
  id: 1,
  taskId: 1,
  blocking: true,
  origin: "rule",
  title: "t",
  markdown: "m",
  at: 1,
  ...more,
});
const escalation = (more: Record<string, unknown>) =>
  storedEscalation(4, 1, { origin: "member", ...more });

const [AGENT, W] = [aNumberedAgentId(1), aNumberedAgentId(2)];

describe("a record no version number tells of, in a file of version 11 (todaysForm)", () => {
  it("what a cleanup is held at is each thing left and its worktree, once one sentence", () => {
    const { file, said } = read({
      tasks: [
        task({
          cleanupHold: {
            what: "完了",
            why: "w",
            leftovers: ["/w/x:  M src/a: b.ts"],
            at: 5,
          },
        }),
      ],
    });
    expect(file.tasks[0]?.cleanupHold?.leftovers).toEqual([
      { root: "/w/x", reason: " M src/a: b.ts" },
    ]);
    expect(said).toEqual([]);
  });

  it("a trouble's row is its condition, whether kept as `ladder` or named by a stop's key", () => {
    const row = {
      subject: "task 1",
      kind: "task_stalled",
      marks: "no_profile",
    };
    const key = `member_stopped agent=${AGENT}`;
    const { file, said } = read({
      troubles: [trouble({ ladder: row }), trouble({ id: 2, key })],
    });
    expect(file.troubles.map((one) => one.condition)).toEqual([
      conditionOn(taskSubject(aTaskId(1)), "task_stalled", {
        kind: "no_profile",
      }),
      memberCondition("member_stopped", aTaskId(1), AGENT),
    ]);
    expect(file.troubles[0]).not.toHaveProperty("ladder");
    // Nothing was lost: nothing is said.
    expect(said).toEqual([]);
  });

  it("a condition of a kind DevHub reads no more is left out, said whole, the file copied aside: what stood for it stays", () => {
    const gone = { subject: "task 1", kind: "stalled", marks: "x" };
    const {
      file,
      said: [, ...said],
      from,
    } = readTasksFile(
      file11({
        troubles: [trouble({ ladder: gone })],
        escalations: [escalation({ condition: gone })],
      }),
      9,
    );
    expect(file.troubles).toHaveLength(1);
    expect(file.troubles[0]).not.toHaveProperty("condition");
    expect(file.escalations[0]).not.toHaveProperty("condition");
    expect(said).toEqual([
      expect.stringMatching(/^!4「q」 .*"kind":"stalled"/u),
      expect.stringMatching(/^trouble 1「t」 .*"kind":"stalled"/u),
      // One thing on a task at a time, as for any other.
      expect.stringContaining("was put back to its task's draft"),
    ]);
    for (const line of said.slice(0, 2))
      expect(line).toContain(JSON.stringify(gone));
    expect(from).toBe(11);
  });

  it("a trouble handled by the mute it had is closed", () => {
    expect(
      read({ troubles: [trouble({ handled: { at: 2, how: "mute" } })] }).file
        .troubles[0]?.handled,
    ).toEqual({ at: 2, how: "close" });
  });

  it("who raised a trouble and the leader's check of it: once `rule` or `agent` with its id, and its `review`", () => {
    const passed = { at: 3, by: "devhub", reason: "10 分" };
    const { file, said } = read({
      tasks: [
        task({
          agents: [{ agentId: W, name: "w", kind: "claude", boundAt: 1 }],
        }),
      ],
      troubles: [
        trouble({}),
        trouble({ id: 2, origin: "agent", agentId: W, review: { at: 1 } }),
        trouble({ id: 3, origin: "agent", review: { at: 1, passed } }),
        trouble({ id: 4, origin: "devhub", agentId: W }),
      ],
    });
    expect(
      file.troubles.map(({ origin, raisedBy, screening }) => ({
        origin,
        raisedBy,
        screening,
      })),
    ).toEqual([
      { origin: "devhub" },
      { origin: "member", raisedBy: W, screening: {} },
      {
        origin: "leader",
        screening: { released: { ...passed, by: { kind: "devhub" } } },
      },
      { origin: "devhub" },
    ]);
    expect(said).toEqual([]);
  });

  it("who raised an escalation and the leader's check of it: once on its draft or its screening, its release beside it", () => {
    const screened = { at: 3, by: AGENT, reason: "マスターのもの" };
    const { file } = read({
      escalations: [
        escalation({ draft: { by: W }, screening: { by: W } }),
        escalation({ id: 5, screened }),
        escalation({
          id: 6,
          origin: "leader",
          withdrawn: { at: 2 },
          screening: { by: "外部の呼び出し元" },
        }),
      ],
    });
    expect(
      file.escalations.map(({ draft, raisedBy, screening }) => ({
        draft,
        raisedBy,
        screening,
      })),
    ).toEqual([
      { draft: {}, raisedBy: W, screening: {} },
      {
        screening: {
          released: { ...screened, by: { kind: "agent", agentId: AGENT } },
        },
      },
      { screening: {} },
    ]);
    expect(file.escalations[0]).not.toHaveProperty("screened");
  });

  it("a mute keeps what it was allowed on, kept as a number or as its spelling", () => {
    const mute = { event: "no_progress", subject: "", at: 1 };
    const { file } = read({
      tasks: [
        task({
          suppressed: [
            { ...mute, escalation: 12 },
            { ...mute, subject: "a", trouble: 3 },
            { ...mute, subject: "b", by: "!12" },
            { ...mute, subject: "c", by: "trouble 3" },
            { ...mute, subject: "d", by: { kind: "trouble", id: 3 } },
          ],
        }),
      ],
    });
    const escalation12 = { kind: "escalation", id: anEscalationId(12) };
    const trouble3 = { kind: "trouble", id: aTroubleId(3) };
    expect(file.tasks[0]?.suppressed?.map((one) => one.by)).toEqual([
      escalation12,
      trouble3,
      escalation12,
      trouble3,
      trouble3,
    ]);
  });

  it("an escalation put back keeps what it is held under, once a number under its name", () => {
    const held = (more: Record<string, unknown>) => ({
      draft: { held: { at: 7, ...more } },
    });
    const { file, said } = read({
      tasks: [task(), task({ id: 2, priority: 2 })],
      escalations: [
        escalation(held({ trouble: 3 })),
        escalation({ id: 5, taskId: 2, ...held({ escalation: 4 }) }),
      ],
    });
    expect(file.escalations.map((one) => one.draft)).toEqual([
      { held: { at: 7, under: { kind: "trouble", id: aTroubleId(3) } } },
      { held: { at: 7, under: { kind: "escalation", id: anEscalationId(4) } } },
    ]);
    expect(said).toEqual([]);
  });

  it("an answer owed with no words has the escalation's own, or says there are none", () => {
    const answer = { markdown: "月曜に", at: 2, option: "はい" };
    const { file } = read({
      escalations: [
        escalation({ answer, leaderCopy: { who: "w", words: [] } }),
        escalation({ id: 5, leaderCopy: { who: "w" } }),
      ],
      tasks: [
        task({
          escalationAnswers: [
            { escalation: 4, at: 2, title: "q", answers: [] },
          ],
        }),
      ],
    });
    const words = [{ text: "月曜に", option: "はい" }];
    expect(file.escalations.map((one) => one.leaderCopy?.words)).toEqual([
      words,
      [{ text: "(この記録に答えの言葉は残っていません)" }],
    ]);
    expect(file.tasks[0]?.escalationAnswers?.[0]?.answers).toEqual(words);
  });

  it("a reason kept as a single text is whoever asked's, and the person's line is made of it", () => {
    const text = "EACCES: permission denied, unlink '/w/x'";
    const both = { message: text, shown: "権限がありません" };
    const act = { act: "send", tries: 1, since: 1, at: 1, next: 2 };
    const { file } = read({
      tasks: [
        task({
          failedActs: [{ ...act, why: text }],
          startFailure: { at: 1, verb: "start", count: 1, reason: text },
        }),
      ],
      escalations: [
        escalation({ screener: { at: 1, verdict: "failed", reason: text } }),
      ],
      troubles: [trouble({ reason: text })],
    });
    expect(file.tasks[0]?.failedActs?.[0]?.reason).toEqual(both);
    expect(file.rows[0]?.shown).toContain(both.shown);
    expect(file.escalations[0]?.screener?.reason).toEqual(both);
    expect(file.troubles[0]?.reason).toEqual(both);
  });

  it("a start that failed and a wait on a usage limit, once a task's own, are its rows; the limit's escalation is marked by the stop, and a row whose failure is gone is over with it", () => {
    const { file, said } = read({
      tasks: [
        task({
          startFailure: { at: 5, verb: "start", count: 2, reason: "no such" },
          usageWait: {
            cli: "codex",
            agentId: AGENT,
            entry: "e 1",
            since: 7,
            resetsAt: 99,
          },
        }),
        task({ id: 2, priority: 2 }),
      ],
      escalations: [
        escalation({
          kind: "usage_limit",
          origin: "devhub",
          condition: {
            subject: "task 1",
            kind: "usage_limit",
            marks: `agent=${AGENT}`,
          },
        }),
      ],
      standings: [1, 2].map((id) => ({
        subject: `task ${String(id)}`,
        kind: "start_failed",
        marks: "failing",
        text: "前",
        at: 3,
        rungs: [{ to: "leader", at: 4, text: "前" }],
      })),
    });
    const limit = conditionOn(taskSubject(aTaskId(1)), "usage_limit", {
      agentId: AGENT,
      cli: "codex",
      entry: entryId("e 1"),
    });
    expect(file.rows).toEqual([
      expect.objectContaining({
        subject: taskSubject(aTaskId(1)),
        kind: "start_failed",
        at: 3,
        count: 2,
        text: "start が 2 回続けて失敗しました: no such",
        rungs: [{ to: "leader", at: 4, text: "前" }],
      }),
      expect.objectContaining({ ...limit, at: 7, until: 99 }),
    ]);
    expect(file.escalations[0]?.condition).toEqual(limit);
    expect(file.tasks[0]).not.toHaveProperty("usageWait");
    expect(said).toEqual([]);
  });

  it("a record of the archive is turned by the same rule (archiveV11), and one that does not read still says what closed", () => {
    const line = (kind: "task" | "escalation", record: unknown) =>
      JSON.stringify({
        ...{ kind, id: 4, taskId: 1, title: "q", at: 9, record },
        ...(kind === "task" ? { how: "完了" } : { state: "answered" }),
      });
    const of = (text: string) => {
      const { records, unread } = readArchive(archiveV11(text, kitIdOf));
      expect(unread).toBe(0);
      return [...records.values()][0];
    };
    const old = escalation({ kind: "proceed", step: "Review" });
    expect(of(line("escalation", old))).toMatchObject({
      was: { kind: "approval", step: "Review" },
      record: { number: 4, kind: "approval", step: "Review" },
    });
    const odd = of(line("escalation", escalation({ kind: "x" })));
    expect(odd).toMatchObject({
      kind: "escalation",
      id: anEscalationId(4),
      number: 4,
      title: "q",
    });
    expect(odd).not.toHaveProperty("was");
    const agent = { agentId: AGENT, sessions: ["s"], boundAt: 1, folder: "/p" };
    expect(of(line("task", task({ agents: [agent] })))).toMatchObject({
      was: { agents: [agent] },
    });
  });
});
