import { describe, expect, it } from "vitest";
import { answerEscalation, createEscalation } from "./escalations.js";
import {
  bindAgent,
  completeTask,
  createTask,
  editTask,
  linkTask,
  observedAgent,
  checkEstimate,
  checkScopes,
  parseTaskId,
  taskStatus,
  tasksFromJson,
  unbindAgent,
  unlinkTask,
  type Task,
} from "./tasks.js";

const ISSUE = "https://github.com/acme/app/issues/128";

function made(patch: Partial<Parameters<typeof createTask>[1]> = {}): Task {
  return createTask(1, { title: "ログイン修正", ...patch }, 100);
}

describe("a task's status", () => {
  it("is derived: 処理中 (runnable) or 待機 from the plan, 回答待ち exactly while a question on it is open, done once completed", () => {
    const task = made();
    expect(task).not.toHaveProperty("status");
    expect(taskStatus(task, [], false)).toBe("in_progress");
    expect(taskStatus(task, [], true)).toBe("waiting");
    const question = createEscalation(
      3,
      {
        taskId: 1,
        title: "q",
        markdown: "b",
        recommendation: { text: "r", reversible: true },
      },
      110,
    );
    expect(taskStatus(task, [question], true)).toBe("answer");
    // Another task's question is not this one's.
    expect(taskStatus(task, [{ ...question, taskId: 2 }], false)).toBe(
      "in_progress",
    );
    expect(
      taskStatus(task, [answerEscalation(question, "a", 120)], false),
    ).toBe("in_progress");
    const done = completeTask(task, "済み", 130);
    expect(taskStatus(done, [question], true)).toBe("done");
  });

  it("counts what a decision rests on (rev): title, scope, estimate, links, completion — not the memo", () => {
    const task = made();
    expect(task.rev).toBe(1);
    expect(editTask(task, { memo: "次" }, 2).rev).toBe(1);
    expect(editTask(task, { title: "ログイン修正" }, 2).rev).toBe(1);
    expect(editTask(task, { title: "別" }, 2).rev).toBe(2);
    expect(editTask(task, { scope: ["docs/"] }, 2)).toMatchObject({
      rev: 2,
      scope: ["docs"],
    });
    expect(editTask(task, { estimate: "L" }, 2).rev).toBe(2);
    expect(linkTask(task, [ISSUE], undefined, 2).rev).toBe(2);
    expect(completeTask(task, undefined, 2).rev).toBe(2);
    expect(() => checkEstimate("XL")).toThrow(/S, M or L/u);
    expect(checkScopes(["./a//b/", "a/b", "c"])).toEqual(["a/b", "c"]);
  });
});

describe("what a task holds", () => {
  it("links, labelled, each once, and unlinks", () => {
    const linked = linkTask(made(), [ISSUE, ISSUE], { [ISSUE]: "Issue" }, 110);
    expect(linked.links).toEqual([ISSUE]);
    expect(linked.linkLabels).toEqual({ [ISSUE]: "Issue" });
    const back = unlinkTask(linked, [ISSUE], 120);
    expect(back.links).toEqual([]);
    expect(back.linkLabels).toBeUndefined();
    expect(() => unlinkTask(back, [ISSUE], 130)).toThrow(/has no link/u);
  });

  it("one memo, a title: edited, and taken away by an empty one", () => {
    const edited = editTask(made(), { memo: " 次は CI ", title: "新題" }, 110);
    expect(edited).toMatchObject({
      memo: { text: "次は CI", at: 110 },
      title: "新題",
    });
    const cleared = editTask(edited, { memo: "" }, 120);
    expect(cleared.memo).toBeUndefined();
    expect(() => editTask(made(), { memo: "x".repeat(501) }, 1)).toThrow(
      /keep it to 500/u,
    );
    expect(() => editTask(made(), {}, 1)).toThrow(/task edit gives/u);
  });

  it("binds agents, keeps a stopped one's sessions, and lets a resumed one take its place", () => {
    const bound = bindAgent(made(), { agentId: "a1", name: "fix" }, 110);
    const live = {
      agentId: "a1",
      name: "fix",
      named: false,
      profileId: "claude",
      kind: "claude",
      presentation: "gui" as const,
      machine: "local",
      folder: "/w",
      session: "s1",
    };
    const seen = observedAgent(bound.agents[0]!, live, 120);
    expect(seen).toMatchObject({ sessions: ["s1"], seenAt: 120 });
    // Nothing moved within the hour: the same entry.
    expect(observedAgent(seen, live, 130)).toBe(seen);
    const stopped = observedAgent(seen, undefined, 140);
    expect(stopped.stoppedAt).toBe(140);
    const resumed = observedAgent(stopped, { ...live, agentId: "a2" }, 150);
    expect(resumed).toMatchObject({ agentId: "a2", sessions: ["s1"] });
    expect(resumed.stoppedAt).toBeUndefined();
    expect(unbindAgent(bound, "a1", 160).agents).toEqual([]);
    expect(() => unbindAgent(bound, "zz", 160)).toThrow(/not bound/u);
  });

  it("round-trips through the file, and refuses one whose escalation has no task", () => {
    const task = editTask(
      linkTask(
        bindAgent(made(), { agentId: "a1", name: "x" }, 1),
        [ISSUE],
        undefined,
        2,
      ),
      { memo: "m" },
      3,
    );
    const question = createEscalation(
      2,
      {
        taskId: 1,
        title: "q",
        markdown: "b",
        recommendation: { text: "r", reversible: true },
      },
      4,
    );
    const file = {
      version: 2,
      nextTask: 2,
      nextEscalation: 3,
      tasks: [{ ...task, deadline: { at: 900, setAt: 5, weight0: 7_200_000 } }],
      escalations: [question],
      gates: [
        {
          id: 1,
          conditions: [{ kind: "time" as const, at: 500 }],
          by: { kind: "clock" as const },
          createdAt: 5,
        },
      ],
      nextGate: 2,
      edges: [{ from: "g1" as const, to: "t1" as const }],
    };
    expect(tasksFromJson(JSON.parse(JSON.stringify(file)))).toEqual(file);
    // The last review's time is kept; one that is not a time is left out.
    expect(tasksFromJson({ ...file, reviewedAt: 42 })).toEqual({
      ...file,
      reviewedAt: 42,
    });
    expect(tasksFromJson({ ...file, reviewedAt: "soon" })).toEqual(file);
    // The obsolete notices told are kept; what is not a list of them is not.
    expect(
      tasksFromJson({ ...file, obsoleteTold: { "1": ["https://x/1 closed"] } }),
    ).toEqual({ ...file, obsoleteTold: { "1": ["https://x/1 closed"] } });
    expect(
      tasksFromJson({ ...file, obsoleteTold: { "1": "x", "2": [3] } }),
    ).toEqual(file);
    // A task stored with the priority it once had is read without it.
    expect(
      tasksFromJson({
        ...file,
        tasks: [{ ...file.tasks[0], priority: "high", priorityNote: "本番" }],
      }),
    ).toEqual(file);
    expect(() =>
      tasksFromJson({ ...file, escalations: [{ ...question, taskId: 9 }] }),
    ).toThrow(/task #9, which is not there/u);
    expect(() => tasksFromJson({ ...file, version: 3 })).toThrow(/version 3/u);
  });

  it("reads #12, 12, T12 and task=12 as ids", () => {
    for (const text of ["#12", "12", "T12", "task=12"])
      expect(parseTaskId(text)).toBe(12);
    expect(parseTaskId("esc=12")).toBeUndefined();
  });
});
