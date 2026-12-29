import { THIS_MACHINE } from "./machineId.js";
import { sessionId } from "./ids.js";
import { anAgentId } from "./ids.testKit.js";
import { agentAs } from "./agents.testKit.js";
import { describe, expect, it } from "vitest";
import {
  bindAgent,
  markWorked,
  observedAgent,
  memberAgentOf,
  memberInTheWay,
  earlierRuns,
  isMember,
  agentNow,
  succeedAgent,
  withoutSuperseded,
  TASK_AGENTS_MAX,
  unbindAgent,
} from "./taskAgents.js";
import type { Task } from "./tasks.js";
import {
  tasksFromJson,
  TASKS_FILE_VERSION,
} from "./tasksStorage/current/file.js";
import { made } from "./tasks.testKit.js";

describe("the task's member (memberAgentOf)", () => {
  /** Task 1 with agents a, b and c, each bound in the place of the one before. */
  function withAgents(worked: Record<string, number> = {}): Task {
    let task = made();
    for (const [index, id] of [
      anAgentId("a"),
      anAgentId("b"),
      anAgentId("c"),
    ].entries())
      task = bindAgent(task, { agentId: id, name: `agent ${id}` }, 110 + index);
    for (const [id, at] of Object.entries(worked))
      task = markWorked(task, anAgentId(id), at);
    return task;
  }

  it("is the agent bound last, whoever worked last", () => {
    const task = withAgents({ a: 100, b: 900, c: 300 });
    expect(task.member).toBe("c");
    const pick = memberAgentOf(task)!;
    expect(pick.agent.agentId).toBe("c");
    expect(pick.others.map((one) => one.agentId)).toEqual(["b", "a"]);
    // One of them bound again is the member again.
    const again = bindAgent(
      task,
      { agentId: anAgentId("b"), name: "agent b" },
      200,
    );
    expect(memberAgentOf(again)!.agent.agentId).toBe("b");
    expect(again.agents.map((one) => one.agentId)).toEqual(["a", "c", "b"]);
  });

  it("is the same agent by the id it had before a resume (agentNow)", () => {
    const now = { agentId: anAgentId("d"), name: "agent c" };
    const task = succeedAgent(withAgents(), anAgentId("c"), now, 200);
    expect(agentNow([task], "c")).toBe("d");
    expect(agentNow([task], "d")).toBeUndefined();
    // An id somebody goes by now is theirs, whoever had it before.
    const other = bindAgent(made(), { agentId: anAgentId("c"), name: "c" }, 1);
    expect(agentNow([task, other], "c")).toBeUndefined();
    expect(isMember(task, anAgentId("d"))).toBe(true);
    expect(isMember(task, anAgentId("a"))).toBe(false);
    expect(isMember(made(), anAgentId("a"))).toBe(false);
  });

  it("is none when none is recorded, and none when `among` does not allow it", () => {
    const task = withAgents();
    expect(memberAgentOf(task, (one) => one.agentId !== "c")).toBeUndefined();
    expect(memberAgentOf(made())).toBeUndefined();
  });

  it("is in the way of another while it is open, never of itself", () => {
    const task = withAgents();
    const all = () => true;
    expect(memberInTheWay(task, all)).toMatch(/1 体です/u);
    expect(memberInTheWay(task, all, anAgentId("a"))).toMatch(
      /agent stop c で止めます/u,
    );
    expect(memberInTheWay(task, all, anAgentId("c"))).toBeUndefined();
    expect(memberInTheWay(task, (id) => id !== "c")).toBeUndefined();
    expect(memberInTheWay(made(), all)).toBeUndefined();
  });

  it("goes with its agent when it is unbound: the task has none, never another", () => {
    const task = unbindAgent(withAgents(), anAgentId("c"), 300);
    expect(task.member).toBeUndefined();
    expect(unbindAgent(withAgents(), anAgentId("b"), 300).member).toBe("c");
  });

  it("stays when the oldest are dropped past TASK_AGENTS_MAX", () => {
    let task = made();
    for (let at = 0; at < TASK_AGENTS_MAX + 2; at += 1)
      task = bindAgent(
        task,
        { agentId: anAgentId(`s${String(at)}`), name: "s" },
        101 + at,
      );
    expect(task.agents).toHaveLength(TASK_AGENTS_MAX);
    expect(memberAgentOf(task)!.agent).toBe(task.agents.at(-1));
  });

  it("follows its conversation: a resume under a new id takes the entry's place (succeedAgent)", () => {
    const task = withAgents();
    const stopped = {
      ...task,
      agents: task.agents.map((one) =>
        one.agentId === "a"
          ? { ...one, sessions: [sessionId("s1")], stoppedAt: 150 }
          : one,
      ),
    };
    const next = succeedAgent(
      stopped,
      anAgentId("a"),
      { agentId: anAgentId("a2"), name: "agent a" },
      200,
    );
    expect(next.member).toBe("a2");
    expect(next.agents.map((one) => one.agentId)).toEqual(["b", "c", "a2"]);
    const entry = next.agents.at(-1)!;
    expect(entry.sessions).toEqual(["s1"]);
    expect(entry.ranAs).toEqual(["a"]);
    expect(entry.stoppedAt).toBeUndefined();
    // One before the member, gone on with, is the member from then on.
    expect(
      succeedAgent(
        stopped,
        anAgentId("b"),
        { agentId: anAgentId("b2"), name: "b" },
        200,
      ).member,
    ).toBe("b2");
  });

  it("drops an entry provably superseded — stopped, its conversation gone on with by a later one — its role going along", () => {
    const task = {
      ...withAgents(),
      agents: [
        {
          agentId: anAgentId("a"),
          name: "a",
          sessions: [sessionId("s1")],
          boundAt: 100,
          stoppedAt: 150,
        },
        {
          agentId: anAgentId("b"),
          name: "b",
          sessions: [sessionId("s9")],
          boundAt: 110,
          stoppedAt: 150,
        },
        {
          agentId: anAgentId("a2"),
          name: "a",
          sessions: [sessionId("s1")],
          boundAt: 160,
        },
      ],
      member: anAgentId("a"),
    } as Task;
    const next = withoutSuperseded(task);
    expect(next.agents.map((one) => one.agentId)).toEqual(["b", "a2"]);
    expect(next.agents.map((one) => one.ranAs)).toEqual([undefined, ["a"]]);
    expect(next.member).toBe("a2");
    // Nothing provable: the same task.
    const kept = { ...task, agents: task.agents.slice(0, 2) } as Task;
    expect(withoutSuperseded(kept)).toBe(kept);
  });

  it("knows the ids an agent ran under before (earlierRuns): its record's, and the record's whose conversation it goes on with", () => {
    const stopped = {
      ...withAgents(),
      agents: withAgents().agents.map((one) =>
        one.agentId === "a"
          ? {
              ...one,
              sessions: [sessionId("s0"), sessionId("s1")],
              stoppedAt: 150,
            }
          : one,
      ),
    };
    // Resumed by the person: its record does not name the new id yet.
    expect(
      earlierRuns(stopped.agents, anAgentId("a2"), sessionId("s1")),
    ).toEqual(["a"]);
    // One of its earlier sessions is no conversation of the record's.
    expect(
      earlierRuns(stopped.agents, anAgentId("a2"), sessionId("s0")),
    ).toEqual([]);
    // `agent resume` gives the record the new id before the start.
    const once = succeedAgent(
      stopped,
      anAgentId("a"),
      { agentId: anAgentId("a2"), name: "a" },
      200,
    );
    expect(earlierRuns(once.agents, anAgentId("a2"), sessionId("s1"))).toEqual([
      "a",
    ]);
    const twice = succeedAgent(
      once,
      anAgentId("a2"),
      { agentId: anAgentId("a3"), name: "a" },
      300,
    );
    expect(earlierRuns(twice.agents, anAgentId("a3"), sessionId("s1"))).toEqual(
      ["a", "a2"],
    );
    // An agent of no record has none.
    expect(earlierRuns(twice.agents, anAgentId("x"), sessionId("s7"))).toEqual(
      [],
    );
    // Kept through the file.
    const file = tasksFromJson(
      JSON.parse(
        JSON.stringify({
          version: TASKS_FILE_VERSION,
          nextTask: 2,
          nextEscalation: 1,
          tasks: [twice],
          escalations: [],
          gates: [],
          nextGate: 1,
          edges: [],
        }),
      ),
    );
    expect(
      earlierRuns(file.tasks[0]!.agents, anAgentId("a3"), sessionId("s1")),
    ).toEqual(["a", "a2"]);
  });

  it("keeps workedAt through an observation, and reads it back", () => {
    const task = markWorked(withAgents(), anAgentId("b"), 700);
    expect(markWorked(task, anAgentId("zz"), 800)).toBe(task);
    const entry = task.agents.find((one) => one.agentId === "b")!;
    const seen = observedAgent(
      entry,
      agentAs({ id: anAgentId("b"), name: "agent b", named: false }),
      () => ({ machine: THIS_MACHINE, folder: "/w" }),
      900,
    );
    expect(seen.workedAt).toBe(700);
    const file = tasksFromJson(
      JSON.parse(
        JSON.stringify({
          version: TASKS_FILE_VERSION,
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
