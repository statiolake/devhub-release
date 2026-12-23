import { THIS_MACHINE } from "./machineId.js";
import { sessionId } from "./ids.js";
import { anAgentId } from "./ids.testKit.js";
import { agentAs } from "./agents.testKit.js";
import { describe, expect, it } from "vitest";
import {
  bindAgent,
  markWorked,
  observedAgent,
  primaryOf,
  choosePrimary,
  earlierRuns,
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

describe("the task's primary member (primaryOf)", () => {
  /** Task 1 with agents a (primary), b and c (secondary) bound in that order. */
  function withAgents(worked: Record<string, number> = {}): Task {
    let task = made();
    for (const [index, id] of [
      anAgentId("a"),
      anAgentId("b"),
      anAgentId("c"),
    ].entries())
      task = bindAgent(
        task,
        { agentId: id, name: `agent ${id}` },
        110 + index,
        index === 0 ? "primary" : "secondary",
      );
    for (const [id, at] of Object.entries(worked))
      task = markWorked(task, anAgentId(id), at);
    return task;
  }

  it("is the agent bound --primary, whoever worked last or was bound last", () => {
    const task = withAgents({ a: 100, b: 900, c: 300 });
    expect(task.primary).toBe("a");
    const pick = primaryOf(task)!;
    expect(pick.agent.agentId).toBe("a");
    expect(pick.others.map((one) => one.agentId)).toEqual(["c", "b"]);
    // Bound again as secondary: the primary is unchanged.
    const again = bindAgent(
      task,
      { agentId: anAgentId("b"), name: "agent b" },
      200,
      "secondary",
    );
    expect(primaryOf(again)!.agent.agentId).toBe("a");
  });

  it("is none when none is recorded, and none when `among` does not allow it", () => {
    const task = bindAgent(
      made(),
      { agentId: anAgentId("a"), name: "agent a" },
      110,
      "secondary",
    );
    expect(task.primary).toBeUndefined();
    expect(primaryOf(task)).toBeUndefined();
    const primary = withAgents();
    expect(primaryOf(primary, (one) => one.agentId !== "a")).toBeUndefined();
    expect(primaryOf(made())).toBeUndefined();
  });

  it("moves with --primary: the one before stays, secondary", () => {
    const task = bindAgent(
      withAgents(),
      { agentId: anAgentId("d"), name: "agent d" },
      200,
      "primary",
    );
    expect(task.primary).toBe("d");
    expect(task.agents.map((one) => one.agentId)).toEqual(["a", "b", "c", "d"]);
  });

  it("is chosen among the task's agents (task primary), refused for another", () => {
    const task = withAgents();
    expect(choosePrimary(task, anAgentId("c"), 300).primary).toBe("c");
    expect(choosePrimary(task, anAgentId("a"), 300)).toBe(task);
    expect(() => choosePrimary(task, anAgentId("zz"), 300)).toThrow(
      /エージェント zz は %1 に付いていません/u,
    );
  });

  it("goes with its agent when it is unbound: the task has none, never another", () => {
    const task = unbindAgent(withAgents(), anAgentId("a"), 300);
    expect(task.primary).toBeUndefined();
    expect(unbindAgent(withAgents(), anAgentId("b"), 300).primary).toBe("a");
  });

  it("is never the one dropped past TASK_AGENTS_MAX", () => {
    let task = bindAgent(
      made(),
      { agentId: anAgentId("p"), name: "p" },
      100,
      "primary",
    );
    for (let at = 0; at < TASK_AGENTS_MAX + 2; at += 1)
      task = bindAgent(
        task,
        { agentId: anAgentId(`s${String(at)}`), name: "s" },
        101 + at,
        "secondary",
      );
    expect(task.agents).toHaveLength(TASK_AGENTS_MAX);
    expect(task.agents.some((one) => one.agentId === "p")).toBe(true);
    expect(primaryOf(task)!.agent.agentId).toBe("p");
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
      "a",
      { agentId: anAgentId("a2"), name: "agent a" },
      200,
    );
    expect(next.primary).toBe("a2");
    expect(next.agents.map((one) => one.agentId)).toEqual(["b", "c", "a2"]);
    const entry = next.agents.at(-1)!;
    expect(entry.sessions).toEqual(["s1"]);
    expect(entry.ranAs).toEqual(["a"]);
    expect(entry.stoppedAt).toBeUndefined();
    // A secondary keeps its role too.
    expect(
      succeedAgent(stopped, "b", { agentId: anAgentId("b2"), name: "b" }, 200)
        .primary,
    ).toBe("a");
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
      primary: anAgentId("a"),
    } as Task;
    const next = withoutSuperseded(task);
    expect(next.agents.map((one) => one.agentId)).toEqual(["b", "a2"]);
    expect(next.agents.map((one) => one.ranAs)).toEqual([undefined, ["a"]]);
    expect(next.primary).toBe("a2");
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
      "a",
      { agentId: anAgentId("a2"), name: "a" },
      200,
    );
    expect(earlierRuns(once.agents, anAgentId("a2"), sessionId("s1"))).toEqual([
      "a",
    ]);
    const twice = succeedAgent(
      once,
      "a2",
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
