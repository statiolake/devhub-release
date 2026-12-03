import { describe, expect, it } from "vitest";
import {
  answerEscalation,
  createEscalation,
  withdrawEscalation,
  type Escalation,
} from "./escalations.js";
import {
  bindAgent,
  completeTask,
  createTask,
  editTask,
  linkTask,
  markWorked,
  observedAgent,
  pickTaskAgent,
  pickWords,
  checkEstimate,
  checkScopes,
  parseTaskId,
  taskStatus,
  tasksFromJson,
  unbindAgent,
  autoLinkTask,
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

  it("counts what a decision rests on (rev): title, scope, estimate, links, completion", () => {
    const task = made();
    expect(task.rev).toBe(1);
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

  it("links a pull request only to a task with its controlling Issue; any number of them", () => {
    const PR1 = "https://github.com/acme/app/pull/1";
    const PR2 = "https://github.com/acme/app/pull/2";
    expect(() => linkTask(made(), [PR1], undefined, 110)).toThrow(
      /no controlling Issue.*link the Issue first \(task link/u,
    );
    // The Issue in the same call counts; made with a pull request alone does not.
    const linked = linkTask(made(), [ISSUE, PR1], undefined, 110);
    expect(linkTask(linked, [PR2], undefined, 120).links).toEqual([
      ISSUE,
      PR1,
      PR2,
    ]);
    expect(() =>
      createTask(2, { title: "PR だけ", links: [PR1] }, 100),
    ).toThrow(/controlling Issue/u);
    expect(
      createTask(2, { title: "両方", links: [ISSUE, PR1] }, 100).links,
    ).toEqual([ISSUE, PR1]);
    // DevHub's own link leaves a task with no Issue alone.
    expect(autoLinkTask(made(), [PR1]).links).toEqual([]);
    expect(autoLinkTask(linked, [PR2]).links).toEqual([ISSUE, PR1, PR2]);
  });

  it("a title: edited", () => {
    const edited = editTask(made(), { title: "新題" }, 110);
    expect(edited).toMatchObject({ title: "新題" });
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
      { title: "m" },
      3,
    );
    const question = createEscalation(
      2,
      {
        taskId: 1,
        title: "q",
        markdown: "b",
        recommendation: { text: "r", reversible: true },
        agentId: "a1",
      },
      4,
    );
    const file = {
      version: 2,
      nextTask: 2,
      nextEscalation: 3,
      tasks: [
        {
          ...task,
          deadline: { at: 900, setAt: 5, weight0: 7_200_000 },
          priority: 2.5,
        },
      ],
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
    // A question kept from before the contact agent: the task's latest.
    const { agentId: _agentId, ...older } = question;
    expect(
      tasksFromJson({ ...file, escalations: [older] }).escalations[0]?.agentId,
    ).toBe("a1");
    // The last review's time is kept; one that is not a time is left out.
    expect(tasksFromJson({ ...file, reviewedAt: 42 })).toEqual({
      ...file,
      reviewedAt: 42,
    });
    expect(tasksFromJson({ ...file, reviewedAt: "soon" })).toEqual(file);
    // The obsolete notices told are gone: an old file's are left out.
    expect(
      tasksFromJson({ ...file, obsoleteTold: { "1": ["https://x/1 closed"] } }),
    ).toEqual(file);
    // A task stored with the word priority it once had gets a number.
    expect(
      tasksFromJson({
        ...file,
        tasks: [{ ...file.tasks[0], priority: "high", priorityNote: "本番" }],
      }),
    ).toEqual({ ...file, tasks: [{ ...file.tasks[0], priority: 1 }] });
    expect(() =>
      tasksFromJson({ ...file, escalations: [{ ...question, taskId: 9 }] }),
    ).toThrow(/%9, which is not there/u);
    expect(() => tasksFromJson({ ...file, version: 3 })).toThrow(/version 3/u);
  });

  it("reads #12, 12, T12 and %12 as ids", () => {
    for (const text of ["#12", "12", "T12", "%12"])
      expect(parseTaskId(text)).toBe(12);
    expect(parseTaskId("!12")).toBeUndefined();
  });
});

describe("the one agent a task names (pickTaskAgent)", () => {
  /** Task 1 with agents a, b, c bound in that order; `worked` by id. */
  function withAgents(worked: Record<string, number> = {}): Task {
    let task = made();
    for (const [index, id] of ["a", "b", "c"].entries())
      task = bindAgent(task, { agentId: id, name: `agent ${id}` }, 110 + index);
    for (const [id, at] of Object.entries(worked))
      task = markWorked(task, id, at);
    return task;
  }

  /** Every order of the task's agents. */
  function orders(task: Task): Task[] {
    const out: Task[] = [];
    const permute = (rest: Task["agents"], done: Task["agents"]) => {
      if (rest.length === 0) out.push({ ...task, agents: done });
      rest.forEach((one, index) =>
        permute(
          rest.filter((_, at) => at !== index),
          [...done, one],
        ),
      );
    };
    permute(task.agents, []);
    return out;
  }

  function asked(id: number, agentId: string, at: number): Escalation {
    return createEscalation(
      id,
      {
        taskId: 1,
        title: `q${String(id)}`,
        markdown: "b",
        recommendation: { text: "r", reversible: true },
        agentId,
      },
      at,
    );
  }

  it("takes the one that worked most recently, whatever the order of the list", () => {
    const task = withAgents({ a: 500, b: 900, c: 300 });
    for (const one of orders(task)) {
      const pick = pickTaskAgent(one, [])!;
      expect(pick.agent.agentId).toBe("b");
      expect(pick.why).toBe("worked");
      expect(pick.others.map((other) => other.agentId).sort()).toEqual([
        "a",
        "c",
      ]);
    }
    expect(pickWords(pickTaskAgent(task, [])!)).toBe("最後に作業した");
  });

  it("puts the contact of the task's latest question first, open or answered, never a withdrawn one's", () => {
    const task = withAgents({ a: 500, b: 900, c: 300 });
    const older = asked(1, "c", 200);
    const latest = answerEscalation(asked(2, "a", 400), "はい", 450);
    for (const one of orders(task)) {
      const pick = pickTaskAgent(one, [latest, older])!;
      expect(pick.agent.agentId).toBe("a");
      expect(pick.why).toBe("contact");
      expect(pick.escalationId).toBe(2);
    }
    expect(pickWords(pickTaskAgent(task, [older, latest])!)).toBe(
      "直近のエスカレーション (!2) の連絡先",
    );
    // A withdrawn question no longer asks: the one before it does.
    const gone = withdrawEscalation(asked(2, "a", 400), "要らない", 460);
    expect(pickTaskAgent(task, [gone, older])!.agent.agentId).toBe("c");
    // Another task's question is not this task's.
    expect(pickTaskAgent(task, [{ ...older, taskId: 9 }])!.agent.agentId).toBe(
      "b",
    );
  });

  it("falls back to the one bound last, and narrows to the candidates asked for", () => {
    const task = withAgents();
    expect(pickTaskAgent(task, [])).toMatchObject({
      agent: { agentId: "c" },
      why: "bound",
    });
    // Bound again: to the end.
    const again = bindAgent(task, { agentId: "a", name: "agent a" }, 200);
    expect(pickTaskAgent(again, [])!.agent.agentId).toBe("a");
    // Among the open ones only: the contact is passed over when stopped.
    const worked = withAgents({ a: 500, b: 900 });
    expect(
      pickTaskAgent(worked, [asked(1, "c", 100)], (one) => one.agentId !== "c")!
        .agent.agentId,
    ).toBe("b");
    expect(pickTaskAgent(made(), [])).toBeUndefined();
  });

  it("keeps workedAt through an observation, and reads it back", () => {
    const task = markWorked(withAgents(), "b", 700);
    expect(markWorked(task, "zz", 800)).toBe(task);
    const entry = task.agents.find((one) => one.agentId === "b")!;
    const seen = observedAgent(
      entry,
      {
        agentId: "b",
        name: "agent b",
        named: false,
        profileId: "p",
        kind: "claude",
        presentation: "gui",
        machine: "local",
        folder: "/w",
      },
      900,
    );
    expect(seen.workedAt).toBe(700);
    const file = tasksFromJson(
      JSON.parse(
        JSON.stringify({
          version: 2,
          nextTask: 2,
          nextEscalation: 1,
          tasks: [task],
          escalations: [],
          gates: [],
          nextGate: 1,
          edges: [],
        }),
      ),
    );
    expect(
      file.tasks[0]!.agents.find((one) => one.agentId === "b")!.workedAt,
    ).toBe(700);
  });
});

describe("a met gate (withGateMet)", () => {
  it("is deleted on load when a file kept it met, its record moved to the tasks after it", () => {
    const task = (id: number) => ({
      ...createTask(id, { title: `t${String(id)}` }, 100),
    });
    const file = tasksFromJson(
      JSON.parse(
        JSON.stringify({
          version: 2,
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
        }),
      ),
    );
    expect(file.gates.map((one) => one.id)).toEqual([6]);
    expect(file.edges).toEqual([{ from: "g6", to: "t2" }]);
    expect(file.emptiedGates).toEqual([
      {
        gate: 5,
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

describe("one Issue per task", () => {
  const OTHER = "https://github.com/acme/app/issues/129";
  const PR = "https://github.com/acme/app/pull/130";

  it("refuses a second Issue, naming the one the task links, saying to split the work, and keeps pull requests", () => {
    const task = linkTask(made(), [ISSUE, PR], undefined, 2);
    expect(() => linkTask(task, [OTHER], undefined, 3)).toThrow(
      `%1 already links the Issue ${ISSUE}, and a task links one Issue: ${OTHER} would be a second. Its pull requests go under that Issue, as many as there are. Split the work: one task per Issue`,
    );
    expect(() => made({ links: [ISSUE, OTHER] })).toThrow(
      `a task links one Issue, and this one would link ${ISSUE} and also ${OTHER}`,
    );
    // --under an Issue that is not the task's is a second Issue too.
    expect(() => linkTask(task, [PR], undefined, 3, { under: OTHER })).toThrow(
      `%1 already links the Issue ${ISSUE}`,
    );
    // The same Issue again, and its pull requests, are fine.
    expect(
      linkTask(
        task,
        [ISSUE, "https://github.com/acme/app/pull/131"],
        undefined,
        3,
      ).links,
    ).toHaveLength(3);
  });
});
