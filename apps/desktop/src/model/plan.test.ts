import { typedNode } from "./tellArguments.js";
import {
  aGateId,
  aNode,
  aTaskId,
  numberOf,
  aGateNumber,
} from "./ids.testKit.js";
import { itemAt } from "./github.testKit.js";
import { aGate } from "./plan.testKit.js";
import type { TaskId, GateId } from "./ids.js";
import {
  parseGateNumber,
  parseMarkedTaskNumber,
} from "./orchestrationNumbers.js";
import { describe, expect, it } from "vitest";
import {
  checkEdge,
  type Gate,
  GATE_EXPECT_MS,
  normalizeScope,
  Plan,
  type PlanEdge,
  PlanError,
  type PlanTask,
  scopesOverlap,
  ESTIMATE_UNIT_MS,
  readNodeRef,
} from "./plan.js";
import { gateFrom } from "./tasksStorage/current/plan.js";
import { GATE_CHECK_EVERY_MS } from "./gateTerms.js";

const H = 3_600_000;

function task(id: TaskId, patch: Partial<PlanTask> = {}): PlanTask {
  return {
    id,
    number: numberOf(id),
    title: `T${String(numberOf(id))}`,
    createdAt: 0,
    ...patch,
  };
}

function gate(id: GateId, patch: Partial<Gate> = {}): Gate {
  return aGate({
    id,
    conditions: [
      { kind: "changed", item: itemAt("https://github.com/acme/web/issues/1") },
    ],
    by: { kind: "party", name: "upstream maintainer" },
    ...patch,
  });
}

type Name = Parameters<typeof aNode>[0];

function edge(from: Name, to: Name): PlanEdge {
  return { from: aNode(from), to: aNode(to) };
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
    for (const text of ["12", "%12", "#12", "t12"])
      expect(typedNode(text, "--after")).toEqual({ kind: "task", number: 12 });
    for (const text of ["%12", "#12", "T12", "t12", "task=12"])
      expect(parseMarkedTaskNumber(text)).toBe(12);
    expect(parseMarkedTaskNumber("12")).toBeUndefined();
    for (const text of ["g3", "gate=3"])
      expect(typedNode(text, "--after")).toEqual({ kind: "gate", number: 3 });
    expect(() => typedNode("x", "--after")).toThrow(/計画のノード/u);
    // As typed, any of these; as DevHub writes it, one.
    for (const text of ["g3", "gate=3", "3", "g03"])
      expect(parseGateNumber(text)).toBe(3);
    for (const text of ["g0", "t3", "gate="])
      expect(parseGateNumber(text)).toBeUndefined();
    // Stored, by its id: one object for each node, and no other is one.
    for (const ref of [aNode("t3"), aNode("g3")])
      expect(readNodeRef(JSON.parse(JSON.stringify(ref)))).toBe(ref);
    for (const value of [
      "g3",
      { kind: "task", id: 3 },
      { kind: "x", id: aTaskId(3) },
    ])
      expect(readNodeRef(value)).toBeUndefined();
  });

  it("takes joins (several predecessors) and a forest (disconnected trees)", () => {
    const p = plan(
      [
        task(aTaskId(1)),
        task(aTaskId(2)),
        task(aTaskId(3)),
        task(aTaskId(4)),
        task(aTaskId(5)),
      ],
      [edge("t1", "t3"), edge("t2", "t3"), edge("t4", "t5")],
    );
    expect(p.preds(aNode("t3"))).toEqual([aNode("t1"), aNode("t2")]);
    expect(p.unordered(aNode("t3"), aNode("t5"))).toBe(true);
    expect(p.reaches(aNode("t1"), aNode("t3"))).toBe(true);
    expect(p.reaches(aNode("t3"), aNode("t1"))).toBe(false);
  });

  it("refuses an edge that closes a cycle, naming it, and one to a node not there", () => {
    const p = plan(
      [task(aTaskId(1)), task(aTaskId(2)), task(aTaskId(3))],
      [edge("t1", "t2"), edge("t2", "t3")],
    );
    expect(() => {
      checkEdge(p, aNode("t3"), aNode("t1"));
    }).toThrow(
      "%3 の後に %1 を置くと循環になります: %1 → %2 → %3 → %1 (互いにいつまでも待ちます)。",
    );
    expect(() => {
      checkEdge(p, aNode("t1"), aNode("t1"));
    }).toThrow(PlanError);
    expect(() => {
      checkEdge(p, aNode("t1"), aNode("t9"));
    }).toThrow(/閉じたタスクは計画にありません/u);
    expect(() => {
      checkEdge(p, aNode("t1"), aNode("t3"));
    }).not.toThrow();
  });
});

describe("waiting is derived", () => {
  it("is waiting while a predecessor is unsatisfied, runnable once all are", () => {
    const tasks = [task(aTaskId(1)), task(aTaskId(2)), task(aTaskId(3))];
    const edges = [edge("t1", "t3"), edge("t2", "t3")];
    expect(plan(tasks, edges).taskState(aTaskId(3))).toBe("waiting");
    // Task 1 is closed.
    const oneDone = [task(aTaskId(2)), task(aTaskId(3))];
    expect(plan(oneDone, [edge("t2", "t3")]).taskState(aTaskId(3))).toBe(
      "waiting",
    );
    expect(plan([task(aTaskId(3))], []).taskState(aTaskId(3))).toBe("runnable");
  });

  it("arms a gate once what is before it is satisfied, and it holds what is after it until met", () => {
    const tasks = [task(aTaskId(1)), task(aTaskId(2))];
    const edges = [edge("t1", "g1"), edge("g1", "t2")];
    const p = plan(tasks, edges, [gate(aGateId(1))]);
    expect(p.gateState(aGateId(1))).toBe("waiting");
    expect(p.armedAt(aGateId(1))).toBeUndefined();
    const armed = plan(
      [task(aTaskId(2))],
      [edge("g1", "t2")],
      [gate(aGateId(1), { createdAt: 50 })],
    );
    expect(armed.gateState(aGateId(1))).toBe("open");
    expect(armed.armedAt(aGateId(1))).toBe(50);
    expect(armed.taskState(aTaskId(2))).toBe("waiting");
    // What was before it closed later.
    const freed = plan(
      [task(aTaskId(2))],
      [edge("g1", "t2")],
      [gate(aGateId(1), { createdAt: 50, freedAt: 60 })],
    );
    expect(freed.armedAt(aGateId(1))).toBe(60);
    // The gate is met.
    const met = plan([task(aTaskId(2))], []);
    expect(met.taskState(aTaskId(2))).toBe("runnable");
  });
});

describe("deadlines: weights, the backward pass, optional deadlines", () => {
  it("weighs tasks by estimate (M when none) and a time gate by its real time", () => {
    const p = plan(
      [
        task(aTaskId(1), { estimate: "S" }),
        task(aTaskId(2)),
        task(aTaskId(3), { estimate: "L" }),
      ],
      [edge("t1", "t2"), edge("t2", "t3")],
    );
    expect(p.remaining(aNode("t3"), 0)).toBe(3.5 * ESTIMATE_UNIT_MS);
    const gated = plan(
      [task(aTaskId(1)), task(aTaskId(2))],
      [edge("t1", "g1"), edge("g1", "t2")],
      [
        gate(aGateId(1), {
          conditions: [{ kind: "time", at: 10 * H }],
          by: { kind: "clock" },
        }),
      ],
    );
    // max(the chain of estimates, the gate's opening then the work after it)
    expect(gated.remaining(aNode("t2"), 0)).toBe(10 * H + ESTIMATE_UNIT_MS);
    expect(gated.remaining(aNode("t2"), 7 * H)).toBe(3 * H + ESTIMATE_UNIT_MS);
    // Past the gate's time, the estimates are the longer path.
    expect(gated.remaining(aNode("t2"), 20 * H)).toBe(2 * ESTIMATE_UNIT_MS);
  });

  it("gives each node before a deadline its latest finish, the time split by estimate at the frozen pace", () => {
    // 1 → 2 → 3 (goal, deadline in 20h, set at 0 with W0 = 3 units = 6h):
    // pace = 20h / 6h; each unit is given 20/3 h.
    const deadline = { at: 20 * H, setAt: 0, weight0: 3 * ESTIMATE_UNIT_MS };
    const p = plan(
      [task(aTaskId(1)), task(aTaskId(2)), task(aTaskId(3), { deadline })],
      [edge("t1", "t2"), edge("t2", "t3")],
    );
    const latest = p.latestFinish();
    expect(latest.get(aNode("t3"))).toEqual({ at: 20 * H, fromId: aTaskId(3) });
    expect(latest.get(aNode("t2"))!.at).toBeCloseTo((20 * 2 * H) / 3);
    expect(latest.get(aNode("t1"))!.at).toBeCloseTo((20 * H) / 3);
  });

  it("shares the window over the work as it is now once it grew past W0: no latest finish before the deadline was set", () => {
    // A 5-day deadline on 4, set at 0 when 1, 2, 3 → 4 weighed 2 units
    // (M, M); then 4 was estimated L and the others too: 4 units now.
    const D = 5 * 24 * H;
    const deadline = { at: D, setAt: 0, weight0: 2 * ESTIMATE_UNIT_MS };
    const p = plan(
      [
        task(aTaskId(1), { estimate: "L" }),
        task(aTaskId(2), { estimate: "M" }),
        task(aTaskId(3), { estimate: "S" }),
        task(aTaskId(4), { estimate: "L", deadline }),
      ],
      [edge("t1", "t4"), edge("t2", "t4"), edge("t3", "t4")],
    );
    const latest = p.latestFinish();
    // The frozen pace (D / 2 units) would give 4 alone the whole window:
    // 1, 2 and 3 due at 0 — "now", overdue. Over 4 units: half each.
    for (const ref of [aNode("t1"), aNode("t2"), aNode("t3")] as const)
      expect(latest.get(ref)!.at).toBeCloseTo(D / 2);
    expect(latest.get(aNode("t4"))!.at).toBe(D);
    // The growth is risk: behind, never overdue or infeasible.
    expect(p.urgency(aTaskId(4), 0)).toMatchObject({
      behind: true,
      overdue: false,
    });
    expect(p.urgency(aTaskId(4), 0)!.infeasible).toBeUndefined();
    const asSet = plan(
      [
        task(aTaskId(1), { estimate: "L" }),
        task(aTaskId(2), { estimate: "M" }),
        task(aTaskId(3), { estimate: "S" }),
        task(aTaskId(4), {
          estimate: "L",
          deadline: { ...deadline, weight0: 4 * ESTIMATE_UNIT_MS },
        }),
      ],
      [edge("t1", "t4"), edge("t2", "t4"), edge("t3", "t4")],
    );
    expect(asSet.urgency(aTaskId(4), 0)!.behind).toBe(false);
    // With 1 done the chain is 3 units (2, then 4); the window stays shared
    // over 4.
    const done = plan(
      [
        task(aTaskId(2), { estimate: "M" }),
        task(aTaskId(4), {
          estimate: "L",
          deadline: { ...deadline, weight0: 4 * ESTIMATE_UNIT_MS },
        }),
      ],
      [edge("t2", "t4")],
    );
    expect(done.latestFinish().get(aNode("t2"))!.at).toBeCloseTo(D / 2);
  });

  it("takes the earliest latest finish over every deadline after a node, and the longest path to each", () => {
    // 1 → 2 → 4 and 1 → 3 → 4: a join; and 1 → 5 with its own deadline.
    const p = plan(
      [
        task(aTaskId(1)),
        task(aTaskId(2), { estimate: "L" }),
        task(aTaskId(3)),
        task(aTaskId(4), {
          deadline: { at: 10 * H, setAt: 0, weight0: 4 * ESTIMATE_UNIT_MS },
        }),
        task(aTaskId(5), {
          deadline: { at: 3 * H, setAt: 0, weight0: 2 * ESTIMATE_UNIT_MS },
        }),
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
    const from4 = 10 * H - (10 / 8) * 3 * ESTIMATE_UNIT_MS;
    const from5 = 3 * H - (3 / 4) * ESTIMATE_UNIT_MS;
    expect(latest.get(aNode("t1"))).toEqual({
      at: Math.min(from4, from5),
      fromId: aTaskId(5),
    });
  });

  it("gives a task with no deadline, own or after it, no latest finish and no risk: a deadline is optional", () => {
    const p = plan(
      [
        task(aTaskId(1)),
        task(aTaskId(2), {
          deadline: { at: 9, setAt: 0, weight0: ESTIMATE_UNIT_MS },
        }),
        task(aTaskId(3)),
      ],
      [edge("t1", "t2")],
    );
    const latest = p.latestFinish();
    expect(new Set(latest.keys())).toEqual(new Set([aNode("t1"), aNode("t2")]));
    expect(p.urgency(aTaskId(3), 100 * H)).toBeUndefined();
  });

  it("calls a deadline infeasible when a time gate before it opens after its latest finish", () => {
    const p = plan(
      [
        task(aTaskId(1), {
          deadline: { at: 5 * H, setAt: 0, weight0: ESTIMATE_UNIT_MS },
        }),
      ],
      [edge("g1", "t1")],
      [
        gate(aGateId(1), {
          conditions: [{ kind: "time", at: 100 * H }],
          by: { kind: "clock" },
        }),
      ],
    );
    expect(p.urgency(aTaskId(1), 0)?.infeasible).toBe(aNode("g1"));
  });
});

describe("urgency: remaining weight / W0 against remaining time / R0", () => {
  // Two tasks of one unit before a goal of one: W0 = 3 units.
  const deadline = { at: 30 * H, setAt: 0, weight0: 3 * ESTIMATE_UNIT_MS };
  const chain = (
    patch: Partial<PlanTask>[] = [{}, {}, {}],
    extra: PlanTask[] = [],
    more: PlanEdge[] = [],
  ) =>
    plan(
      [
        task(aTaskId(1), patch[0]),
        task(aTaskId(2), patch[1]),
        task(aTaskId(3), { deadline, ...patch[2] }),
        ...extra,
      ],
      [edge("t1", "t2"), edge("t2", "t3"), ...more],
    );

  it("is not behind when set, and computes the moment it will be: half a step of time without the step", () => {
    const urgency = chain().urgency(aTaskId(3), 0)!;
    expect(urgency.behind).toBe(false);
    // (W − h)/W0 = (3 − 0.5)/3 > (D − t)/R0 ⇔ t > 30h × 0.5/3 = 5h.
    expect(urgency.at).toBe(5 * H + 1);
    expect(chain().urgency(aTaskId(3), 5 * H + 1)!.behind).toBe(true);
    expect(chain().urgency(aTaskId(3), 5 * H - 1)!.behind).toBe(false);
  });

  it("moves the moment as work is done (the numerator is current)", () => {
    const one = plan(
      [task(aTaskId(2)), task(aTaskId(3), { deadline })],
      [edge("t2", "t3")],
    );
    // W = 2 units: (2 − 0.5)/3 = 0.5 > (30 − t)/30 ⇔ t > 15h.
    expect(one.urgency(aTaskId(3), 2 * H)!.at).toBe(15 * H + 1);
  });

  it("comes sooner when nodes are added later, the denominators frozen", () => {
    const added = chain(
      [{}, {}, {}],
      [task(aTaskId(4), { estimate: "L" })],
      [edge("t4", "t3")],
    );
    // W = max(3, 3) units still: the new branch is no longer than the chain.
    expect(added.urgency(aTaskId(3), 0)!.at).toBe(5 * H + 1);
    const longer = chain(
      [{}, {}, {}],
      [
        task(aTaskId(4), { estimate: "L" }),
        task(aTaskId(5), { estimate: "L" }),
      ],
      [edge("t4", "t5"), edge("t5", "t3")],
    );
    // W = 5 units against W0 = 3: behind at once.
    expect(longer.urgency(aTaskId(3), 0)!.behind).toBe(true);
  });

  it("is overdue once the deadline has passed with the task open", () => {
    const urgency = chain().urgency(aTaskId(3), 31 * H)!;
    expect(urgency.overdue).toBe(true);
    expect(urgency.behind).toBe(true);
  });

  it("solves the crossing when a time gate is the longer path (the work side falls with time too)", () => {
    // 1 → gate(opens at 10h) → 2 (goal): W(t) = max(2u, 10h + 1u − t).
    const p = plan(
      [
        task(aTaskId(1)),
        task(aTaskId(2), {
          deadline: {
            at: 40 * H,
            setAt: 0,
            weight0: 10 * H + ESTIMATE_UNIT_MS,
          },
        }),
      ],
      [edge("t1", "g1"), edge("g1", "t2")],
      [
        gate(aGateId(1), {
          conditions: [{ kind: "time", at: 10 * H }],
          by: { kind: "clock" },
        }),
      ],
    );
    const urgency = p.urgency(aTaskId(2), 0)!;
    expect(urgency.behind).toBe(false);
    const at = urgency.at!;
    expect(p.urgency(aTaskId(2), at)!.behind).toBe(true);
    expect(p.urgency(aTaskId(2), at - 2)!.behind).toBe(false);
  });
});

describe("root causes: the deepest stalled node, never the waiters", () => {
  it("leaves a runnable task nobody drives to the invariant: only gates are the plan's stalls", () => {
    // 3 waits on 2, which waits on 1, which is runnable.
    const p = plan(
      [task(aTaskId(1)), task(aTaskId(2)), task(aTaskId(3))],
      [edge("t1", "t2"), edge("t2", "t3")],
    );
    expect(p.stalledRoots(100 * H)).toEqual([]);
    expect(p.nextStallAt(0)).toBeUndefined();
  });

  it("nudges the deepest open gate past its expected time", () => {
    const edges = [edge("g1", "t2"), edge("t2", "t3")];
    const p = plan(
      [task(aTaskId(1)), task(aTaskId(2)), task(aTaskId(3))],
      edges,
      [gate(aGateId(1))],
    );
    const expect3d = GATE_EXPECT_MS.item;
    expect(p.expectAt(aGateId(1))).toBe(expect3d);
    expect(p.stalledRoots(expect3d - 1)).toEqual([]);
    expect(p.stalledRoots(expect3d + 1)).toEqual([
      expect.objectContaining({
        ref: aNode("g1"),
        blockedIds: [aTaskId(2), aTaskId(3)],
      }),
    ]);
    expect(p.nextStallAt(0)).toBe(expect3d);
  });

  it("asks about a gate DevHub cannot check every interval, on the wall clock's slots, re-armed by each answer; never a stall for it", () => {
    const external = gate(aGateId(1), {
      conditions: [{ kind: "external", what: "Bob の承認" }],
      by: { kind: "party", name: "human: Bob" },
      expect: { kind: "within", ms: 30 * 86_400_000 },
    });
    const p = plan([task(aTaskId(1))], [edge("g1", "t1")], [external]);
    const every = GATE_CHECK_EVERY_MS;
    expect(every).toBe(30 * 60_000);
    expect(p.checkEvery(aGateId(1))).toBe(every);
    // Armed at its creation (0).
    expect(p.checkDueAt(aGateId(1))).toBe(every);
    expect(p.nextCheckAt(0)).toBe(every);
    expect(p.stalledRoots(10 * every)).toEqual([]);
    expect(p.nextStallAt(0)).toBe(30 * 86_400_000);
    // A "still not" at 40m: half an interval on is 55m, and the next slot is
    // 60m.
    const answered = plan(
      [task(aTaskId(1))],
      [edge("g1", "t1")],
      [{ ...external, checked: { at: 40 * 60_000, note: "まだ" } }],
    );
    expect(answered.checkDueAt(aGateId(1))).toBe(2 * every);
    // Two gates armed at different minutes fall due in the same slot.
    const two = plan(
      [task(aTaskId(1))],
      [edge("g1", "t1"), edge("g2", "t1")],
      [
        { ...external, createdAt: 5 * 60_000 },
        {
          ...external,
          id: aGateId(2),
          number: aGateNumber(2),
          createdAt: 12 * 60_000,
        },
      ],
    );
    expect(two.checkDueAt(aGateId(1))).toBe(every);
    expect(two.checkDueAt(aGateId(2))).toBe(every);
    // An interval a gate kept from before is not its own.
    const hourly = plan(
      [task(aTaskId(1))],
      [edge("g1", "t1")],
      [gateFrom({ ...external, checkEveryMs: H })!],
    );
    expect(hourly.gate(aGateId(1))).not.toHaveProperty("checkEveryMs");
    expect(hourly.checkDueAt(aGateId(1))).toBe(every);
    // A gate DevHub reads itself.
    const mechanical = plan(
      [task(aTaskId(1))],
      [edge("g1", "t1")],
      [gate(aGateId(1))],
    );
    expect(mechanical.checkEvery(aGateId(1))).toBeUndefined();
    expect(mechanical.checkDueAt(aGateId(1))).toBeUndefined();
    // Not armed yet: something before it is open.
    const later = plan(
      [task(aTaskId(1)), task(aTaskId(2))],
      [edge("t2", "g1"), edge("g1", "t1")],
      [external],
    );
    expect(later.checkDueAt(aGateId(1))).toBeUndefined();
  });

  it("expects a gate by --expect when given, and a time gate when it opens", () => {
    const p = plan(
      [task(aTaskId(1))],
      [edge("g1", "t1"), edge("g2", "t1")],
      [
        gate(aGateId(1), { expect: { kind: "within", ms: H } }),
        gate(aGateId(2), {
          conditions: [{ kind: "time", at: 5 * H }],
          by: { kind: "clock" },
        }),
      ],
    );
    expect(p.expectAt(aGateId(1))).toBe(H);
    expect(p.expectAt(aGateId(2))).toBe(5 * H + GATE_EXPECT_MS.timeGrace);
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
    // A site in DevHub's browser.
    expect(scopesOverlap("browser:github.com", "browser:github.com")).toBe(
      true,
    );
    expect(scopesOverlap("browser:github.com", "browser:")).toBe(true);
    expect(scopesOverlap("browser", "browser:acme.test")).toBe(true);
    expect(scopesOverlap("browser:github.com", "browser:acme.test")).toBe(
      false,
    );
    expect(scopesOverlap("browser:github.com", "apps/desktop")).toBe(false);
    expect(scopesOverlap("docs/orchestrator.md", "docs/orchestrator.md")).toBe(
      true,
    );
    expect(() => normalizeScope(" ")).toThrow(/空にはできません/u);
  });

  it("flags two open tasks that may run at once on the same paths, until an edge orders them — directly or through a task between", () => {
    const scoped = (
      id: TaskId,
      scope: string[],
      patch: Partial<PlanTask> = {},
    ) => task(id, { scope, ...patch });
    const a = scoped(aTaskId(1), ["apps/desktop/src/main/orchestrator"]);
    const b = scoped(aTaskId(2), [
      "apps/desktop/src/main/orchestrator/events.ts",
    ]);
    const c = scoped(aTaskId(3), ["docs"]);
    expect(plan([a, b, c]).scopeConflicts()).toEqual([
      {
        taskIds: [aTaskId(1), aTaskId(2)],
        scopes: ["apps/desktop/src/main/orchestrator/events.ts"],
      },
    ]);
    expect(plan([a, b, c], [edge("t1", "t2")]).scopeConflicts()).toEqual([]);
    // An integration: an ordinary task between the two.
    expect(
      plan(
        [a, b, c, task(aTaskId(4))],
        [edge("t1", "t4"), edge("t4", "t2")],
      ).scopeConflicts(),
    ).toEqual([]);
    expect(plan([a, c]).scopeConflicts()).toEqual([]);
  });
});

describe("gates and the deadline's risk", () => {
  const D = 24 * H;
  const timeGate = (id: GateId, at: number) =>
    gate(id, { conditions: [{ kind: "time", at }], by: { kind: "clock" } });

  it("is not late for a time gate that opens in an hour, three days before the deadline — however the pace stretches the work", () => {
    const now = 10 * H;
    // The deadline set before the gate: W0 is the work alone (one unit).
    const p = plan(
      [
        task(aTaskId(1), {
          deadline: {
            at: now + 3 * D,
            setAt: now - H,
            weight0: ESTIMATE_UNIT_MS,
          },
        }),
      ],
      [edge("g1", "t1")],
      [timeGate(aGateId(1), now + H)],
    );
    const urgency = p.urgency(aTaskId(1), now)!;
    expect(urgency.infeasible).toBeUndefined();
    expect(urgency.behind).toBe(false);
  });

  it("is late for a time gate that opens after the deadline minus the work after it", () => {
    const now = 0;
    // One unit (2h) after the gate; it opens 1h before the deadline.
    const p = plan(
      [
        task(aTaskId(1), {
          deadline: { at: 3 * D, setAt: 0, weight0: ESTIMATE_UNIT_MS },
        }),
      ],
      [edge("g1", "t1")],
      [timeGate(aGateId(1), 3 * D - H)],
    );
    expect(p.urgency(aTaskId(1), now)?.infeasible).toBe(aNode("g1"));
    // Opening exactly when the work after it must start: still in time.
    const edge0 = plan(
      [
        task(aTaskId(1), {
          deadline: { at: 3 * D, setAt: 0, weight0: ESTIMATE_UNIT_MS },
        }),
      ],
      [edge("g1", "t1")],
      [timeGate(aGateId(1), 3 * D - ESTIMATE_UNIT_MS)],
    );
    expect(edge0.urgency(aTaskId(1), now)?.infeasible).toBeUndefined();
  });

  it("adds no weight for a gate on another party, whatever its expected time: not late nor behind from it alone", () => {
    const now = 0;
    const p = plan(
      [
        task(aTaskId(1), {
          deadline: { at: 3 * D, setAt: 0, weight0: ESTIMATE_UNIT_MS },
        }),
      ],
      [edge("g1", "t1")],
      [
        gate(aGateId(1), {
          conditions: [{ kind: "external", what: "Bob の承認" }],
          by: { kind: "party", name: "human: Bob" },
          expect: { kind: "within", ms: 2 * D },
        }),
      ],
    );
    const urgency = p.urgency(aTaskId(1), now)!;
    expect(urgency.infeasible).toBeUndefined();
    expect(urgency.behind).toBe(false);
    expect(urgency.remaining).toBe(ESTIMATE_UNIT_MS);
  });

  it("counts a time gate's wait from now in the behind ratio: max(work, opens − now + work after it)", () => {
    const now = 0;
    const p = plan(
      [
        task(aTaskId(1), {
          deadline: { at: 30 * H, setAt: 0, weight0: 10 * H },
        }),
      ],
      [edge("g1", "t1")],
      [timeGate(aGateId(1), 8 * H)],
    );
    const urgency = p.urgency(aTaskId(1), now)!;
    // W = max(2h, 8h − 0 + 2h) = 10h; half a step (1h) off: 9/10 vs 30/30.
    expect(urgency.remaining).toBe(10 * H);
    expect(urgency.workShare).toBeCloseTo(9 / 10);
    expect(urgency.timeShare).toBe(1);
    expect(urgency.behind).toBe(false);
    // Six hours on, the gate is 2h off: W = 4h, 3/10 against 24/30.
    expect(p.urgency(aTaskId(1), 6 * H)!.remaining).toBe(4 * H);
    expect(p.urgency(aTaskId(1), 6 * H)!.behind).toBe(false);
  });
});
