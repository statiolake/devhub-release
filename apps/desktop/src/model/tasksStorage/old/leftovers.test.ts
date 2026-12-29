import { edgeJson } from "../../plan.js";
import { tasksJson } from "../current/file.js";
import { taskId } from "../../orchestrationIds.js";
import { describe, expect, it } from "vitest";
import { promoteDraft, raiseEscalation } from "../../escalationRules.js";
import { isOpen } from "../../escalations.js";
import { createTask } from "../../tasks.js";
import { EMPTY_TASKS, type TasksFile } from "../../tasksFile.js";
import { readTasksFile } from "../read.js";
import { RETIRED_STOP_NOTE } from "./leftovers.js";

const PR = "https://github.com/acme/web/pull/7";
const task = (id: number, more: Record<string, unknown> = {}) => ({
  id,
  title: `t${String(id)}`,
  rev: 1,
  premiseRev: 1,
  pulls: [],
  agents: [],
  createdAt: 1,
  updatedAt: 1,
  priority: id,
  ...more,
});
const gate = (id: number, conditions: unknown[], more = {}) => ({
  id,
  conditions,
  by: { kind: "party", name: "Bob" },
  createdAt: 1,
  ...more,
});
const rows = (file: ReturnType<typeof readTasksFile>["file"]) =>
  file.rows.filter((one) => one.kind === "gate_removed").map((one) => one.text);

describe("a gate of a kind that is gone", () => {
  const LINE =
    "gate=1 (checks-passed acme/web#7; external 'Bob') を %1, %2 から外しました (checks-passed: は廃止された種類のゲート)";

  it.each([6, 11])(
    "comes off the plan whole as version %i is read: said, told, the file kept aside",
    (version) => {
      const { file, said, from } = readTasksFile(
        {
          version,
          tasks: [task(1), task(2), task(3)],
          escalations: [],
          gates: [
            gate(1, [
              { kind: "checks-passed", item: PR },
              { kind: "external", what: "Bob" },
            ]),
            gate(2, [{ kind: "changed", item: PR }]),
          ],
          edges: [
            { from: "g1", to: "t1" },
            { from: "g1", to: "t2" },
            { from: "g2", to: "t3" },
          ],
        },
        9,
      );
      expect(file.gates.map((one) => one.id)).toEqual([2]);
      expect(file.edges.map(edgeJson)).toEqual([{ from: "g2", to: "t3" }]);
      // What stood beside it moved; the other did not.
      expect(file.tasks.map((one) => one.rev)).toEqual([2, 2, 1]);
      expect(said).toContain(LINE);
      expect(rows(file)).toEqual([LINE]);
      expect(from).toBe(version);
      // Read once: what is written then has nothing left to say.
      expect(
        readTasksFile(JSON.parse(JSON.stringify(tasksJson(file))), 10),
      ).toEqual({ file, ended: [], setAside: [], said: [] });
    },
  );

  it("one on a command DevHub ran comes off the same way", () => {
    const { file } = readTasksFile(
      {
        version: 11,
        tasks: [task(1)],
        escalations: [],
        gates: [
          gate(1, [
            { kind: "cmd", command: "gh pr checks 7", everyMs: 600_000 },
          ]),
        ],
        edges: [{ from: "g1", to: "t1" }],
      },
      9,
    );
    expect(file.gates).toEqual([]);
    expect(rows(file)).toEqual([
      "gate=1 (cmd 'gh pr checks 7') を %1 から外しました (cmd: は廃止された種類のゲート)",
    ]);
  });

  it("kept met (version 5): its record stays, and nothing is taken off", () => {
    const { file, said } = readTasksFile(
      {
        version: 5,
        tasks: [task(1)],
        escalations: [],
        gates: [
          gate(1, [{ kind: "checks-passed", item: PR }], {
            satisfied: { at: 4, how: "checks-passed acme/web#7" },
          }),
        ],
        edges: [{ from: "g1", to: "t1" }],
      },
      9,
    );
    expect(file.gates).toEqual([]);
    expect(file.emptiedGates).toMatchObject([
      { gate: 1, how: "checks-passed acme/web#7" },
    ]);
    expect(rows(file)).toEqual([]);
    expect(said.join("\n")).not.toContain("廃止された");
  });

  it("a wait of version 1 on them waits no more, said", () => {
    const { file } = readTasksFile(
      {
        version: 1,
        tasks: [
          task(1, {
            status: "waiting",
            waitNote: "CI",
            until: [{ kind: "checks-failed", item: PR }],
            links: [],
          }),
        ],
        escalations: [],
      },
      9,
    );
    expect(file.gates).toEqual([]);
    expect(rows(file)).toEqual([
      "待ち (checks-failed acme/web#7) を %1 から外しました (checks-failed: は廃止された種類のゲート)",
    ]);
  });
});

describe("escalations stored under kinds no longer raised", () => {
  it("a proceed naming a step is its approval; one naming none, a blocked_by_mechanism and an observed are questions; a member's stop still pending is withdrawn (a trouble now), said", () => {
    let file: TasksFile = {
      ...EMPTY_TASKS,
      nextTask: 6,
      tasks: [taskId(1), taskId(2), taskId(3), taskId(4), taskId(5)].map((id) =>
        createTask(id, { title: `task ${String(id)}` }, 0),
      ),
    };
    for (const on of [taskId(1), taskId(2), taskId(3), taskId(4), taskId(5)]) {
      const kind = on === 1 ? "approval" : "question";
      const raised = raiseEscalation(
        file,
        {
          taskId: on,
          title: `q on ${String(on)}`,
          markdown: "本文",
          origin: "leader",
          kind,
          ...(kind === "approval" ? { step: "publish" } : {}),
        },
        10,
      );
      file = promoteDraft(raised.file, raised.escalation.id, 11).file;
    }
    const stored = JSON.parse(JSON.stringify(tasksJson(file))) as {
      escalations: Record<string, unknown>[];
    };
    const on = (task: number) =>
      stored.escalations.find((one) => one["taskId"] === task)!;
    on(1)["kind"] = "proceed"; // its step kept
    on(2)["kind"] = "proceed";
    on(3)["kind"] = "blocked_by_mechanism";
    on(4)["kind"] = "observed";
    Object.assign(on(5), {
      kind: "sign_in",
      origin: "devhub",
      condition: { subject: "task 5", kind: "sign_in", marks: "a1" },
    });
    const { file: read, said } = readTasksFile(stored, 99);
    const of = (task: number) =>
      read.escalations.find((one) => one.taskId === task)!;
    expect([1, 2, 3, 4, 5].map((task) => of(task).kind)).toEqual([
      "approval",
      "question",
      "question",
      "question",
      "question",
    ]);
    expect(of(1).step).toBe("publish");
    expect(of(2).step).toBeUndefined();
    // Their buttons as they were raised.
    expect(of(1).question.options).toEqual(["すすめてよい", "直してほしい"]);
    expect([1, 2, 3, 4].map((task) => isOpen(of(task)))).toEqual([
      true,
      true,
      true,
      true,
    ]);
    expect(of(5).withdrawn).toEqual({ at: 99, note: RETIRED_STOP_NOTE });
    expect(said).toEqual([
      expect.stringMatching(
        /^!5「q on 5」 .*its condition, .*"kind":"sign_in"/u,
      ),
      expect.stringContaining("(a member's stop, sign_in) was withdrawn"),
    ]);
    // Read again, nothing more is said, nothing changes.
    const again = readTasksFile(
      JSON.parse(JSON.stringify(tasksJson(read))),
      100,
    );
    expect(again.said).toEqual([]);
    expect(again.file.escalations).toEqual(read.escalations);
  });
});
