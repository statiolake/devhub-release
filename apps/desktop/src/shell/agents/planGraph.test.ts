import { describe, expect, it } from "vitest";
import { EMPTY_BOARD, type GateWire, type TaskWire } from "../../ipc/contract";
import { NODE_HEIGHT, crossings, planGraph } from "./planGraph";
import { askingTask, taskWire } from "./taskFixture";

const after = (ref: string, satisfied = false) => ({
  ref,
  kind: ref.startsWith("t") ? ("task" as const) : ("gate" as const),
  satisfied,
  short: ref,
  words: ref,
});

function task(
  id: number,
  preds: string[] = [],
  patch: Partial<TaskWire> = {},
): TaskWire {
  return taskWire({
    id,
    title: `T${String(id)}`,
    status: preds.length === 0 ? "in_progress" : "waiting",
    ...patch,
    plan: {
      state: preds.length === 0 ? "runnable" : "waiting",
      after: preds.map((one) => after(one)),
      before: [],
      ...patch.plan,
    },
  });
}

function gate(
  id: number,
  preds: string[] = [],
  patch: Partial<GateWire> = {},
): GateWire {
  return {
    id,
    ref: `g${String(id)}`,
    state: preds.length === 0 ? "open" : "waiting",
    conditions: [{ words: "issue-closed acme/web#1", short: "#1 が閉じたら" }],
    by: "upstream maintainer",
    after: preds,
    before: [],
    ...patch,
  };
}

function graph(tasks: TaskWire[], gates: GateWire[] = []) {
  return planGraph({
    ...EMPTY_BOARD,
    inProgress: tasks.filter((one) => one.status !== "waiting"),
    waiting: tasks.filter((one) => one.status === "waiting"),
    plan: { gates },
  });
}

describe("the plan's diagram", () => {
  it("puts the roots on top and each node at its longest path from a root, a join below the deeper of what it waits on", () => {
    const drawn = graph([
      task(1),
      task(2, ["t1"]),
      task(3, ["t2"]),
      task(4, ["t1", "t3"]),
    ]);
    const layer = Object.fromEntries(
      drawn.nodes.map((one) => [one.ref, one.layer]),
    );
    expect(layer).toEqual({ t1: 0, t2: 1, t3: 2, t4: 3 });
    expect(drawn.edges.map((one) => `${one.from}>${one.to}`).sort()).toEqual([
      "t1>t2",
      "t1>t4",
      "t2>t3",
      "t3>t4",
    ]);
    // Layers go down the page.
    const y = (ref: string) => drawn.nodes.find((one) => one.ref === ref)!.y;
    expect(y("t2") - y("t1")).toBeGreaterThan(NODE_HEIGHT);
  });

  it("leaves done tasks and met gates out, and what waited only on them is a root", () => {
    const drawn = graph(
      [task(2, ["t1", "g1"])],
      [gate(1, [], { state: "met" })],
    );
    expect(drawn.nodes.map((one) => [one.ref, one.layer])).toEqual([["t2", 0]]);
    expect(drawn.edges).toEqual([]);
  });

  it("draws a gate with its satisfier, and a task's state at a glance", () => {
    const drawn = planGraph({
      ...EMPTY_BOARD,
      answer: [askingTask(5)],
      inProgress: [
        task(6, [], {
          agents: [
            {
              agentId: "a",
              name: "a",
              live: true,
              status: "working",
              resumable: false,
            },
          ],
        }),
        task(7, [], {
          plan: { state: "runnable", after: [], before: [], risk: "stalled" },
        }),
        task(8, [], {
          plan: { state: "runnable", after: [], before: [], unplaced: true },
        }),
      ],
      waiting: [
        task(9, ["g2"], {
          plan: {
            state: "waiting",
            after: [after("g2")],
            before: [],
            risk: "late",
          },
        }),
      ],
      plan: { gates: [gate(2, [], { stalled: true })] },
    });
    const node = (ref: string) => drawn.nodes.find((one) => one.ref === ref)!;
    expect(node("t5").state).toBe("escalation");
    expect(node("t6").state).toBe("working");
    expect(node("t7")).toMatchObject({ state: "runnable", stalled: true });
    expect(node("t9")).toMatchObject({
      state: "waiting",
      risk: "late",
      layer: 1,
    });
    expect(node("g2")).toMatchObject({
      state: "gate",
      by: "upstream maintainer",
      stalled: true,
      layer: 0,
    });
    // Unplaced tasks are roots, after the others.
    expect(node("t8")).toMatchObject({ unplaced: true, layer: 0 });
    const roots = drawn.nodes
      .filter((one) => one.layer === 0)
      .map((one) => one.ref);
    expect(roots.at(-1)).toBe("t8");
  });

  it("orders each layer by the barycenter of what it hangs from, so lines do not cross needlessly", () => {
    // Children listed against their parents' order: 13 under 1, 12 under 2.
    const drawn = graph([
      task(1),
      task(2),
      task(12, ["t2"]),
      task(13, ["t1"]),
      task(20, ["t12", "t13"]),
    ]);
    expect(crossings(drawn)).toBe(0);
    const order = (ref: string) =>
      drawn.nodes.find((one) => one.ref === ref)!.order;
    expect(order("t13")).toBeLessThan(order("t12"));
  });

  it("is empty with nothing open", () => {
    expect(graph([])).toMatchObject({ nodes: [], edges: [] });
  });
});
