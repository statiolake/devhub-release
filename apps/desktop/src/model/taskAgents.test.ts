import { THIS_MACHINE } from "./machineId.js";
import { sessionId } from "./ids.js";
import { anAgentId, aNumberedAgentId } from "./ids.testKit.js";
import { shortId } from "./idNames.js";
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
import { reread } from "./tasksStorage/stored.testKit.js";
import { fileWith, made } from "./tasks.testKit.js";

const [A, B, C, A2, A3, B2, D] = [
  aNumberedAgentId(1),
  aNumberedAgentId(2),
  aNumberedAgentId(3),
  aNumberedAgentId(4),
  aNumberedAgentId(5),
  aNumberedAgentId(6),
  aNumberedAgentId(7),
];

/** `task` written to the tasks file and read back. */
function throughFile(task: Task): Task {
  return reread({ ...fileWith(1), tasks: [task] }).tasks[0]!;
}

describe("the task's member (memberAgentOf)", () => {
  function withAgents(worked: Record<string, number> = {}): Task {
    let task = made();
    for (const [index, id] of [A, B, C].entries())
      task = bindAgent(task, { agentId: id, name: `agent ${id}` }, 110 + index);
    for (const [id, at] of Object.entries(worked))
      task = markWorked(task, anAgentId(id), at);
    return task;
  }

  it("is the agent bound last, whoever worked last", () => {
    const task = withAgents({ [A]: 100, [B]: 900, [C]: 300 });
    expect(task.memberId).toBe(C);
    const pick = memberAgentOf(task)!;
    expect(pick.agent.agentId).toBe(C);
    expect(pick.others.map((one) => one.agentId)).toEqual([B, A]);
    const again = bindAgent(task, { agentId: B, name: "agent b" }, 200);
    expect(memberAgentOf(again)!.agent.agentId).toBe(B);
    expect(again.agents.map((one) => one.agentId)).toEqual([A, C, B]);
  });

  it("is the same agent by the id it had before a resume (agentNow)", () => {
    const now = { agentId: D, name: "agent c" };
    const task = succeedAgent(withAgents(), C, now, 200);
    expect(agentNow([task], C)).toBe(D);
    expect(agentNow([task], D)).toBeUndefined();
    const other = bindAgent(made(), { agentId: C, name: "c" }, 1);
    expect(agentNow([task, other], C)).toBeUndefined();
    expect(isMember(task, D)).toBe(true);
    expect(isMember(task, A)).toBe(false);
    expect(isMember(made(), A)).toBe(false);
  });

  it("is none when none is recorded, and none when `among` does not allow it", () => {
    const task = withAgents();
    expect(memberAgentOf(task, (one) => one.agentId !== C)).toBeUndefined();
    expect(memberAgentOf(made())).toBeUndefined();
  });

  it("is in the way of another while it is open, never of itself", () => {
    const task = withAgents();
    const all = () => true;
    expect(memberInTheWay(task, all)).toMatch(/1 体です/u);
    expect(memberInTheWay(task, all, A)).toMatch(
      `agent stop ${shortId(C)} で止めます`,
    );
    expect(memberInTheWay(task, all, C)).toBeUndefined();
    expect(memberInTheWay(task, (id) => id !== C)).toBeUndefined();
    expect(memberInTheWay(made(), all)).toBeUndefined();
  });

  it("goes with its agent when it is unbound: the task has none, never another", () => {
    const task = unbindAgent(withAgents(), C, 300);
    expect(task.memberId).toBeUndefined();
    expect(unbindAgent(withAgents(), B, 300).memberId).toBe(C);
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
        one.agentId === A
          ? { ...one, sessions: [sessionId("s1")], stoppedAt: 150 }
          : one,
      ),
    };
    const next = succeedAgent(
      stopped,
      A,
      { agentId: A2, name: "agent a" },
      200,
    );
    expect(next.memberId).toBe(A2);
    expect(next.agents.map((one) => one.agentId)).toEqual([B, C, A2]);
    const entry = next.agents.at(-1)!;
    expect(entry.sessions).toEqual(["s1"]);
    expect(entry.ranAs).toEqual([A]);
    expect(entry.stoppedAt).toBeUndefined();
    expect(
      succeedAgent(stopped, B, { agentId: B2, name: "b" }, 200).memberId,
    ).toBe(B2);
  });

  it("drops an entry provably superseded — stopped, its conversation gone on with by a later one — its role going along", () => {
    const task = {
      ...withAgents(),
      agents: [
        {
          agentId: A,
          name: "a",
          sessions: [sessionId("s1")],
          boundAt: 100,
          stoppedAt: 150,
        },
        {
          agentId: B,
          name: "b",
          sessions: [sessionId("s9")],
          boundAt: 110,
          stoppedAt: 150,
        },
        {
          agentId: A2,
          name: "a",
          sessions: [sessionId("s1")],
          boundAt: 160,
        },
      ],
      memberId: A,
    };
    const next = withoutSuperseded(task);
    expect(next.agents.map((one) => one.agentId)).toEqual([B, A2]);
    expect(next.agents.map((one) => one.ranAs)).toEqual([undefined, [A]]);
    expect(next.memberId).toBe(A2);
    const kept = { ...task, agents: task.agents.slice(0, 2) };
    expect(withoutSuperseded(kept)).toBe(kept);
  });

  it("knows the ids an agent ran under before (earlierRuns): its record's, and the record's whose conversation it goes on with", () => {
    const stopped = {
      ...withAgents(),
      agents: withAgents().agents.map((one) =>
        one.agentId === A
          ? {
              ...one,
              sessions: [sessionId("s0"), sessionId("s1")],
              stoppedAt: 150,
            }
          : one,
      ),
    };
    // Resumed by the person: its record does not name the new id yet.
    expect(earlierRuns(stopped.agents, A2, sessionId("s1"))).toEqual([A]);
    expect(earlierRuns(stopped.agents, A2, sessionId("s0"))).toEqual([]);
    // `agent resume` gives the record the new id before the start.
    const once = succeedAgent(stopped, A, { agentId: A2, name: "a" }, 200);
    expect(earlierRuns(once.agents, A2, sessionId("s1"))).toEqual([A]);
    const twice = succeedAgent(once, A2, { agentId: A3, name: "a" }, 300);
    expect(earlierRuns(twice.agents, A3, sessionId("s1"))).toEqual([A, A2]);
    expect(earlierRuns(twice.agents, anAgentId("x"), sessionId("s7"))).toEqual(
      [],
    );
    const kept = throughFile(twice);
    expect(earlierRuns(kept.agents, A3, sessionId("s1"))).toEqual([A, A2]);
  });

  it("keeps workedAt through an observation, and reads it back", () => {
    const task = markWorked(withAgents(), B, 700);
    expect(markWorked(task, anAgentId("zz"), 800)).toBe(task);
    const entry = task.agents.find((one) => one.agentId === B)!;
    const seen = observedAgent(
      entry,
      agentAs({ id: B, name: "agent b", named: false }),
      () => ({ machine: THIS_MACHINE, folder: "/w" }),
      900,
    );
    expect(seen.workedAt).toBe(700);
    const kept = throughFile(task);
    expect(kept.agents.find((one) => one.agentId === B)!.workedAt).toBe(700);
  });
});
