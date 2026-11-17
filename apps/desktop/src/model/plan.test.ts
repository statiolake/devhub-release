import { describe, expect, it } from "vitest";
import {
  GATE_EXPECT_MS,
  Plan,
  PlanError,
  STALL_TASK_MS,
  UNIT_MS,
  checkEdge,
  normalizeScope,
  parseNodeRef,
  scopesOverlap,
  type Gate,
  type NodeRef,
  type PlanEdge,
  type PlanTask,
  type TaskActivity,
} from "./plan.js";

const H = 3_600_000;

function task(id: number, patch: Partial<PlanTask> = {}): PlanTask {
  return { id, title: `T${String(id)}`, createdAt: 0, ...patch };
}

function gate(id: number, patch: Partial<Gate> = {}): Gate {
  return {
    id,
    conditions: [
      { kind: "issue-closed", item: "https://github.com/acme/web/issues/1" },
    ],
    by: { kind: "party", name: "upstream maintainer" },
    createdAt: 0,
    ...patch,
  };
}

function edge(from: string, to: string): PlanEdge {
  return { from: from as NodeRef, to: to as NodeRef };
}

function plan(
  tasks: PlanTask[],
  edges: PlanEdge[] = [],
  gates: Gate[] = [],
): Plan {
  return new Plan({ tasks, gates, edges });
}

describe("the plan is a DAG", () => {
  it("names nodes: a task by number, a gate by g", () => {
    expect(parseNodeRef("12")).toBe("t12");
    expect(parseNodeRef("task=12")).toBe("t12");
    expect(parseNodeRef("#12")).toBe("t12");
    expect(parseNodeRef("g3")).toBe("g3");
    expect(parseNodeRef("gate=3")).toBe("g3");
    expect(parseNodeRef("x")).toBeUndefined();
  });

  it("takes joins (several predecessors) and a forest (disconnected trees)", () => {
    const p = plan(
      [task(1), task(2), task(3), task(4), task(5)],
      [edge("t1", "t3"), edge("t2", "t3"), edge("t4", "t5")],
    );
    expect(p.preds("t3")).toEqual(["t1", "t2"]);
    expect(p.unordered("t3", "t5")).toBe(true);
    expect(p.reaches("t1", "t3")).toBe(true);
    expect(p.reaches("t3", "t1")).toBe(false);
  });

  it("refuses an edge that closes a cycle, naming it, and one to a node not there", () => {
    const p = plan(
      [task(1), task(2), task(3)],
      [edge("t1", "t2"), edge("t2", "t3")],
    );
    expect(() => {
      checkEdge(p, "t3", "t1");
    }).toThrow(
      "task=1 after task=3 makes a cycle: task=1 → task=2 → task=3 → task=1 (each would wait on the next for ever).",
    );
    expect(() => {
      checkEdge(p, "t1", "t1");
    }).toThrow(PlanError);
    expect(() => {
      checkEdge(p, "t1", "t9");
    }).toThrow(/there is no task=9/u);
    expect(() => {
      checkEdge(p, "t1", "t3");
    }).not.toThrow();
  });
});

describe("waiting is derived", () => {
  it("is waiting while a predecessor is unsatisfied, runnable once all are", () => {
    const tasks = [task(1), task(2), task(3)];
    const edges = [edge("t1", "t3"), edge("t2", "t3")];
    expect(plan(tasks, edges).taskState(3)).toBe("waiting");
    const oneDone = [task(1, { done: { at: 5 } }), task(2), task(3)];
    expect(plan(oneDone, edges).taskState(3)).toBe("waiting");
    const bothDone = [
      task(1, { done: { at: 5 } }),
      task(2, { done: { at: 6 } }),
      task(3),
    ];
    expect(plan(bothDone, edges).taskState(3)).toBe("runnable");
    expect(plan(bothDone, edges).taskState(1)).toBe("done");
  });

  it("arms a gate once what is before it is satisfied, and it holds what is after it until met", () => {
    const tasks = [task(1), task(2)];
    const edges = [edge("t1", "g1"), edge("g1", "t2")];
    const p = plan(tasks, edges, [gate(1)]);
    expect(p.gateState(1)).toBe("waiting");
    expect(p.armedAt(1)).toBeUndefined();
    const armed = plan([task(1, { done: { at: 50 } }), task(2)], edges, [
      gate(1),
    ]);
    expect(armed.gateState(1)).toBe("open");
    expect(armed.armedAt(1)).toBe(50);
    expect(armed.taskState(2)).toBe("waiting");
    const met = plan([task(1, { done: { at: 50 } }), task(2)], edges, [
      gate(1, { satisfied: { at: 60, how: "issue-closed" } }),
    ]);
    expect(met.gateState(1)).toBe("met");
    expect(met.taskState(2)).toBe("runnable");
  });
});

describe("deadlines: weights, the backward pass, unplaced", () => {
  it("weighs tasks by estimate (M when none) and a time gate by its real time", () => {
    const p = plan(
      [task(1, { estimate: "S" }), task(2), task(3, { estimate: "L" })],
      [edge("t1", "t2"), edge("t2", "t3")],
    );
    expect(p.remaining("t3", 0)).toBe(3.5 * UNIT_MS);
    const gated = plan(
      [task(1), task(2)],
      [edge("t1", "g1"), edge("g1", "t2")],
      [
        gate(1, {
          conditions: [{ kind: "time", at: 10 * H }],
          by: { kind: "clock" },
        }),
      ],
    );
    // max(the chain of estimates, the gate's opening then the work after it)
    expect(gated.remaining("t2", 0)).toBe(10 * H + UNIT_MS);
    expect(gated.remaining("t2", 7 * H)).toBe(3 * H + UNIT_MS);
    // Past the gate's time, the estimates are the longer path.
    expect(gated.remaining("t2", 20 * H)).toBe(2 * UNIT_MS);
  });

  it("gives each node before a deadline its latest finish, the time split by estimate at the frozen pace", () => {
    // 1 → 2 → 3 (goal, deadline in 20h, set at 0 with W0 = 3 units = 6h):
    // pace = 20h / 6h; each unit is given 20/3 h.
    const deadline = { at: 20 * H, setAt: 0, weight0: 3 * UNIT_MS };
    const p = plan(
      [task(1), task(2), task(3, { deadline })],
      [edge("t1", "t2"), edge("t2", "t3")],
    );
    const latest = p.latestFinish();
    expect(latest.get("t3")).toEqual({ at: 20 * H, from: 3 });
    expect(latest.get("t2")!.at).toBeCloseTo((20 * 2 * H) / 3);
    expect(latest.get("t1")!.at).toBeCloseTo((20 * H) / 3);
    expect(p.unplaced()).toEqual([]);
  });

  it("takes the earliest latest finish over every deadline after a node, and the longest path to each", () => {
    // 1 → 2 → 4 and 1 → 3 → 4: a join; and 1 → 5 with its own deadline.
    const p = plan(
      [
        task(1),
        task(2, { estimate: "L" }),
        task(3),
        task(4, { deadline: { at: 10 * H, setAt: 0, weight0: 4 * UNIT_MS } }),
        task(5, { deadline: { at: 3 * H, setAt: 0, weight0: 2 * UNIT_MS } }),
      ],
      [
        edge("t1", "t2"),
        edge("t1", "t3"),
        edge("t2", "t4"),
        edge("t3", "t4"),
        edge("t1", "t5"),
      ],
    );
    const latest = p.latestFinish();
    // From 4: pace 10/8; 1 must leave room for 2 (L) and 4: (2 + 1) units.
    // From 5: pace 3/4; 1 leaves room for 5 (1 unit).
    const from4 = 10 * H - (10 / 8) * 3 * UNIT_MS;
    const from5 = 3 * H - (3 / 4) * UNIT_MS;
    expect(latest.get("t1")).toEqual({ at: Math.min(from4, from5), from: 5 });
  });

  it("says a task with neither its own deadline nor a derived one is unplaced", () => {
    const p = plan(
      [
        task(1),
        task(2, { deadline: { at: 9, setAt: 0, weight0: UNIT_MS } }),
        task(3),
      ],
      [edge("t1", "t2")],
    );
    expect(p.unplaced()).toEqual([3]);
  });

  it("calls a deadline infeasible when a time gate before it opens after its latest finish", () => {
    const p = plan(
      [task(1, { deadline: { at: 5 * H, setAt: 0, weight0: UNIT_MS } })],
      [edge("g1", "t1")],
      [
        gate(1, {
          conditions: [{ kind: "time", at: 100 * H }],
          by: { kind: "clock" },
        }),
      ],
    );
    expect(p.urgency(1, 0)?.infeasible).toBe("g1");
  });
});

describe("urgency: remaining weight / W0 against remaining time / R0", () => {
  // Two tasks of one unit before a goal of one: W0 = 3 units.
  const deadline = { at: 30 * H, setAt: 0, weight0: 3 * UNIT_MS };
  const chain = (
    patch: Partial<PlanTask>[] = [{}, {}, {}],
    extra: PlanTask[] = [],
    more: PlanEdge[] = [],
  ) =>
    plan(
      [
        task(1, patch[0]),
        task(2, patch[1]),
        task(3, { deadline, ...patch[2] }),
        ...extra,
      ],
      [edge("t1", "t2"), edge("t2", "t3"), ...more],
    );

  it("is not behind when set, and computes the moment it will be: half a step of time without the step", () => {
    const urgency = chain().urgency(3, 0)!;
    expect(urgency.behind).toBe(false);
    // (W − h)/W0 = (3 − 0.5)/3 > (D − t)/R0 ⇔ t > 30h × 0.5/3 = 5h.
    expect(urgency.at).toBe(5 * H + 1);
    expect(chain().urgency(3, 5 * H + 1)!.behind).toBe(true);
    expect(chain().urgency(3, 5 * H - 1)!.behind).toBe(false);
  });

  it("moves the moment as work is done (the numerator is current)", () => {
    const one = chain([{ done: { at: 1 } }, {}, {}]);
    // W = 2 units: (2 − 0.5)/3 = 0.5 > (30 − t)/30 ⇔ t > 15h.
    expect(one.urgency(3, 2 * H)!.at).toBe(15 * H + 1);
  });

  it("comes sooner when nodes are added later, the denominators frozen", () => {
    const added = chain(
      [{}, {}, {}],
      [task(4, { estimate: "L" })],
      [edge("t4", "t3")],
    );
    // W = max(3, 3) units still: the new branch is no longer than the chain.
    expect(added.urgency(3, 0)!.at).toBe(5 * H + 1);
    const longer = chain(
      [{}, {}, {}],
      [task(4, { estimate: "L" }), task(5, { estimate: "L" })],
      [edge("t4", "t5"), edge("t5", "t3")],
    );
    // W = 5 units against W0 = 3: behind at once.
    expect(longer.urgency(3, 0)!.behind).toBe(true);
  });

  it("is overdue once the deadline has passed with the task open", () => {
    const urgency = chain().urgency(3, 31 * H)!;
    expect(urgency.overdue).toBe(true);
    expect(urgency.behind).toBe(true);
  });

  it("solves the crossing when a time gate is the longer path (the work side falls with time too)", () => {
    // 1 → gate(opens at 10h) → 2 (goal): W(t) = max(2u, 10h + 1u − t).
    const p = plan(
      [
        task(1),
        task(2, {
          deadline: { at: 40 * H, setAt: 0, weight0: 10 * H + UNIT_MS },
        }),
      ],
      [edge("t1", "g1"), edge("g1", "t2")],
      [
        gate(1, {
          conditions: [{ kind: "time", at: 10 * H }],
          by: { kind: "clock" },
        }),
      ],
    );
    const urgency = p.urgency(2, 0)!;
    expect(urgency.behind).toBe(false);
    const at = urgency.at!;
    expect(p.urgency(2, at)!.behind).toBe(true);
    expect(p.urgency(2, at - 2)!.behind).toBe(false);
  });
});

describe("root causes: the deepest stalled node, never the waiters", () => {
  const idle = (since: number): TaskActivity => ({
    active: false,
    answering: false,
    lastProgressAt: since,
  });

  it("follows a chain of waiting to the runnable task nobody drives", () => {
    // 3 waits on 2, which waits on 1; 1 is runnable with no agent.
    const p = plan(
      [task(1), task(2), task(3)],
      [edge("t1", "t2"), edge("t2", "t3")],
    );
    const roots = p.stalledRoots(STALL_TASK_MS + 10, () => idle(0));
    expect(roots).toEqual([
      expect.objectContaining({ ref: "t1", blocks: [2, 3] }),
    ]);
    // Not before the threshold, and not while an agent is at work on it.
    expect(p.stalledRoots(STALL_TASK_MS - 10, () => idle(0))).toEqual([]);
    expect(
      p.stalledRoots(STALL_TASK_MS + 10, () => ({ ...idle(0), active: true })),
    ).toEqual([]);
    // Waiting on the person (an open question) is not a stall.
    expect(
      p.stalledRoots(STALL_TASK_MS + 10, () => ({
        ...idle(0),
        answering: true,
      })),
    ).toEqual([]);
    expect(p.nextStallAt(0, () => idle(0))).toBe(STALL_TASK_MS);
  });

  it("nudges an open gate past its expected time, and follows its satisfier task", () => {
    const edges = [edge("g1", "t2")];
    const p = plan([task(1), task(2)], edges, [gate(1)]);
    const expect3d = GATE_EXPECT_MS.item;
    expect(p.expectAt(1)).toBe(expect3d);
    expect(p.stalledRoots(expect3d - 1, () => idle(Infinity))).toEqual([]);
    expect(p.stalledRoots(expect3d + 1, () => idle(Infinity))).toEqual([
      expect.objectContaining({ ref: "g1", blocks: [2] }),
    ]);
    // Satisfied by task 1, which nobody drives: task 1 is the root too.
    const byTask = plan([task(1), task(2)], edges, [
      gate(1, { by: { kind: "task", task: 1 } }),
    ]);
    const refs = byTask
      .stalledRoots(expect3d + 1, () => idle(0))
      .map((one) => one.ref);
    expect(refs).toEqual(["g1", "t1"]);
  });

  it("expects a gate by --expect when given, and a time gate when it opens", () => {
    const p = plan(
      [task(1)],
      [edge("g1", "t1"), edge("g2", "t1")],
      [
        gate(1, { expectMs: H }),
        gate(2, {
          conditions: [{ kind: "time", at: 5 * H }],
          by: { kind: "clock" },
        }),
      ],
    );
    expect(p.expectAt(1)).toBe(H);
    expect(p.expectAt(2)).toBe(5 * H + GATE_EXPECT_MS.timeGrace);
    expect(p.nextGateTime(0)).toBe(5 * H);
  });
});

describe("scopes and conflicts", () => {
  it("normalizes a scope and overlaps a path with what is inside it", () => {
    expect(normalizeScope("./apps/desktop//src/")).toBe("apps/desktop/src");
    expect(
      scopesOverlap("apps/desktop/src", "apps/desktop/src/model/plan.ts"),
    ).toBe(true);
    expect(scopesOverlap("apps/desktop/src", "apps/desktop/srcx")).toBe(false);
    expect(scopesOverlap("docs/orchestrator.md", "docs/orchestrator.md")).toBe(
      true,
    );
    expect(() => normalizeScope(" ")).toThrow(/not empty/u);
  });

  it("flags two open tasks that may run at once on the same paths, until an edge or an integration task orders them", () => {
    const scoped = (
      id: number,
      scope: string[],
      patch: Partial<PlanTask> = {},
    ) => task(id, { scope, ...patch });
    const a = scoped(1, ["apps/desktop/src/main/orchestrator"]);
    const b = scoped(2, ["apps/desktop/src/main/orchestrator/events.ts"]);
    const c = scoped(3, ["docs"]);
    expect(plan([a, b, c]).scopeConflicts()).toEqual([
      { a: 1, b: 2, scopes: ["apps/desktop/src/main/orchestrator/events.ts"] },
    ]);
    expect(plan([a, b, c], [edge("t1", "t2")]).scopeConflicts()).toEqual([]);
    const integration = task(4, { integrates: [1, 2] });
    expect(plan([a, b, c, integration]).scopeConflicts()).toEqual([]);
    expect(
      plan([
        a,
        scoped(2, b.scope as string[], { done: { at: 1 } }),
        c,
      ]).scopeConflicts(),
    ).toEqual([]);
  });
});
