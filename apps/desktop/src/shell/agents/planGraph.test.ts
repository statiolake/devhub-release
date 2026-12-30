import {
  aGateWire,
  aTaskAgentWire,
  aPlanNodeWire,
} from "../../ipc/orchestratorBoard.testKit";
import { gateRef, nodeKey } from "../../model/plan";
import {
  aGateId,
  anAgentId,
  aTaskId,
  numberOf,
  aNode,
  aMarkedNode,
} from "../../model/ids.testKit";
import type { TaskId, GateId } from "../../model/ids";
import { describe, expect, it } from "vitest";
import {
  EMPTY_BOARD,
  type GateWire,
  type TaskWire,
} from "../../ipc/orchestratorBoard";
import {
  NODE_HEIGHT,
  NODE_WIDTH,
  type GraphNode,
  planGraph,
  type PlanGraph,
} from "./planGraph";
import { askingTask, taskWire, type TaskOverrides } from "./task.fixture";

/** A node as the tests name it: `t1`, `g2`. */
type Name = `${"t" | "g"}${number}`;

const nameOf = ({ ref }: Pick<GraphNode, "ref">): Name =>
  ref.kind === "task" ? `t${numberOf(ref.id)}` : `g${numberOf(ref.id)}`;

const keyOf = (name: Name) => nodeKey(aNode(name));

const nodeIn = (drawn: PlanGraph, name: Name) =>
  drawn.nodes.find((one) => one.key === keyOf(name))!;

const after = (name: Name) =>
  aPlanNodeWire({ ref: aNode(name), short: name, words: name });

function task(
  id: TaskId,
  preds: Name[] = [],
  patch: TaskOverrides = {},
): TaskWire {
  return taskWire({
    id,
    title: `T${String(numberOf(id))}`,
    ...(preds.length === 0 ? {} : { state: "waiting" as const }),
    ...patch,
    plan: {
      after: preds.map(after),
      before: [],
      ...patch.plan,
    },
  });
}

function gate(
  id: GateId,
  preds: Name[] = [],
  patch: Partial<GateWire> = {},
): GateWire {
  return aGateWire({
    id,
    ref: gateRef(id),
    state: preds.length === 0 ? "open" : "waiting",
    conditions: [
      {
        words: "changed acme/web#1",
        short: "#1 が変わったら",
        full: "#1 が変わったら (changed acme/web#1)",
      },
    ],
    by: "upstream maintainer",
    after: preds.map(aMarkedNode),
    ...patch,
  });
}

function graph(
  tasks: TaskWire[],
  gates: GateWire[] = [],
  order: number[] = [],
) {
  return planGraph({
    ...EMPTY_BOARD,
    tasks: [
      ...tasks.filter((one) => one.state.kind !== "waiting"),
      ...tasks.filter((one) => one.state.kind === "waiting"),
    ],
    plan: {
      gates,
      run: { running: [], limit: 5, order: order.map(aTaskId) },
    },
  });
}

it("draws a node a quarter wider than the 208 it was", () => {
  expect(NODE_WIDTH).toBeGreaterThanOrEqual(256);
});

/** Of two adjacent layers. */
function crossings(graph: PlanGraph): number {
  const byKey = new Map(graph.nodes.map((one) => [one.key, one]));
  const spans = graph.edges
    .map((edge) => ({ from: byKey.get(edge.from)!, to: byKey.get(edge.to)! }))
    .filter((one) => one.to.layer === one.from.layer + 1);
  let count = 0;
  for (let i = 0; i < spans.length; i += 1)
    for (let j = i + 1; j < spans.length; j += 1) {
      const a = spans[i]!;
      const b = spans[j]!;
      if (a.from.layer !== b.from.layer) continue;
      if ((a.from.order - b.from.order) * (a.to.order - b.to.order) < 0)
        count += 1;
    }
  return count;
}

describe("the plan's diagram", () => {
  it("puts the roots in the first column and each node at its longest path from a root, a join right of the deeper of what it waits on", () => {
    const drawn = graph([
      task(aTaskId(1)),
      task(aTaskId(2), ["t1"]),
      task(aTaskId(3), ["t2"]),
      task(aTaskId(4), ["t1", "t3"]),
    ]);
    const layer = Object.fromEntries(
      drawn.nodes.map((one) => [nameOf(one), one.layer]),
    );
    expect(layer).toEqual({ t1: 0, t2: 1, t3: 2, t4: 3 });
    const names = new Map(drawn.nodes.map((one) => [one.key, nameOf(one)]));
    expect(
      drawn.edges
        .map((one) => `${names.get(one.from)!}>${names.get(one.to)!}`)
        .sort(),
    ).toEqual(["t1>t2", "t1>t4", "t2>t3", "t3>t4"]);
    const at = (name: Name) => nodeIn(drawn, name);
    expect(at("t2").x - at("t1").x).toBeGreaterThan(NODE_WIDTH);
    expect(at("t2").y).toBe(at("t1").y);
    const line = drawn.edges.find(
      (one) => one.from === keyOf("t1") && one.to === keyOf("t2"),
    )!;
    const [start, end] = [sample(line.path)[0]!, sample(line.path).at(-1)!];
    expect(start[0]).toBe(at("t1").x + NODE_WIDTH);
    expect(end[0]).toBeLessThan(at("t2").x);
    expect(at("t2").x - end[0]).toBeLessThanOrEqual(5);
  });

  it("stacks the roots top to bottom: the tasks in the plan order, then the gates", () => {
    const drawn = graph(
      [
        task(aTaskId(1)),
        task(aTaskId(2)),
        task(aTaskId(3)),
        task(aTaskId(4)),
        task(aTaskId(5), ["g7"]),
        task(aTaskId(6), ["t2"]),
      ],
      [gate(aGateId(7))],
      [3, 5, 1, 2, 6, 4],
    );
    const roots = drawn.nodes
      .filter((one) => one.layer === 0)
      .sort((a, b) => a.y - b.y)
      .map(nameOf);
    expect(roots).toEqual(["t3", "t1", "t2", "t4", "g7"]);
    const again = graph(
      [task(aTaskId(1)), task(aTaskId(2)), task(aTaskId(3))],
      [],
      [2, 3, 1],
    ).nodes.map(nameOf);
    expect(again).toEqual(["t2", "t3", "t1"]);
  });

  it("leaves done tasks out (a met gate is deleted from the plan), and what waited only on them is a root", () => {
    const drawn = graph([task(aTaskId(2), ["t1", "g1"])], []);
    expect(drawn.nodes.map((one) => [nameOf(one), one.layer])).toEqual([
      ["t2", 0],
    ]);
    expect(drawn.edges).toEqual([]);
  });

  it("draws a gate with its satisfier, and a task's state at a glance", () => {
    const drawn = planGraph({
      ...EMPTY_BOARD,
      tasks: [
        askingTask(aTaskId(5)),
        task(aTaskId(6), [], {
          agents: [
            aTaskAgentWire({
              agentId: anAgentId("a"),
              name: "a",
              live: true,
              status: "working",
            }),
          ],
        }),
        task(aTaskId(7), [], {
          plan: { after: [], before: [] },
        }),
        task(aTaskId(8), [], {
          plan: { after: [], before: [] },
        }),
        task(aTaskId(9), ["g2"], {
          plan: { after: [after("g2")], before: [] },
        }),
      ],
      plan: { gates: [gate(aGateId(2), [])] },
    });
    const node = (name: Name) => nodeIn(drawn, name);
    expect(node("t5").state).toBe("answer");
    expect(node("t6").state).toBe("processing");
    expect(node("t7").state).toBe("checking");
    expect(node("t9")).toMatchObject({ state: "waiting", layer: 1 });
    expect(node("g2")).toMatchObject({
      state: "gate",
      by: "upstream maintainer",
      layer: 0,
    });
    expect(node("t8").layer).toBe(0);
    const roots = drawn.nodes
      .filter((one) => one.layer === 0)
      .sort((a, b) => a.y - b.y)
      .map(nameOf);
    expect(roots.slice(-2)).toEqual(["t8", "g2"]);
  });

  it("orders each layer by the barycenter of what it hangs from, so lines do not cross needlessly", () => {
    // Listed against their parents' order: 13 is under 1, 12 under 2.
    const drawn = graph([
      task(aTaskId(1)),
      task(aTaskId(2)),
      task(aTaskId(12), ["t2"]),
      task(aTaskId(13), ["t1"]),
      task(aTaskId(20), ["t12", "t13"]),
    ]);
    expect(crossings(drawn)).toBe(0);
    const order = (name: Name) => nodeIn(drawn, name).order;
    expect(order("t13")).toBeLessThan(order("t12"));
  });

  it("is empty with nothing open", () => {
    expect(graph([])).toMatchObject({ nodes: [], edges: [] });
  });

  it("brings each line into a join at a point of its own, in the order of where they come from", () => {
    const drawn = graph([
      task(aTaskId(1)),
      task(aTaskId(2)),
      task(aTaskId(3)),
      task(aTaskId(4), ["t1", "t2", "t3"]),
    ]);
    const end = (from: Name) => {
      const path = drawn.edges.find((one) => one.from === keyOf(from))!.path;
      return Number(/(\S+)$/u.exec(path)![1]);
    };
    const ys = (["t1", "t2", "t3"] as const).map(end);
    expect(new Set(ys).size).toBe(3);
    expect([...ys].sort((a, b) => a - b)).toEqual(ys);
  });

  it("routes a line over more than one layer beside the nodes it passes, never through one", () => {
    // 18 → 21 passes 23's layer, 17 → 20 and the gates' lines too.
    const drawn = graph(
      [
        task(aTaskId(15)),
        task(aTaskId(16)),
        task(aTaskId(17)),
        task(aTaskId(24)),
        task(aTaskId(18), ["t15", "g4"]),
        task(aTaskId(19), ["t16", "g5"]),
        task(aTaskId(20), ["t17"]),
        task(aTaskId(23), ["t18", "t24"]),
        task(aTaskId(21), ["t18", "t19", "t23"]),
        task(aTaskId(25), ["t15", "t21"]),
      ],
      [gate(aGateId(4), ["t15"]), gate(aGateId(5))],
    );
    const boxes = drawn.nodes;
    expect(
      boxes
        .filter((one) => one.layer === 0)
        .sort((a, b) => a.y - b.y)
        .map((one) => nameOf(one)[0])
        .join(""),
    ).toMatch(/^t+g+$/u);
    for (const layer of new Set(boxes.map((one) => one.layer))) {
      const ys = boxes
        .filter((one) => one.layer === layer)
        .map((one) => one.y)
        .sort((a, b) => a - b);
      for (let at = 1; at < ys.length; at += 1)
        expect(ys[at]! - ys[at - 1]!).toBeGreaterThanOrEqual(NODE_HEIGHT + 13);
    }
    for (const edge of drawn.edges)
      for (const [x, y] of sample(edge.path))
        for (const box of boxes) {
          if (box.key === edge.from || box.key === edge.to) continue;
          const inside =
            x > box.x + 0.5 &&
            x < box.x + NODE_WIDTH - 0.5 &&
            y > box.y + 0.5 &&
            y < box.y + NODE_HEIGHT - 0.5;
          expect({
            edge: `${edge.from}>${edge.to}`,
            through: inside ? box.key : null,
          }).toEqual({
            edge: `${edge.from}>${edge.to}`,
            through: null,
          });
        }
  });
});

describe("the diagram's coordinates", () => {
  const y = (drawn: ReturnType<typeof graph>, name: Name) =>
    nodeIn(drawn, name).y;

  it("lays a chain out at one height: its lines straight across", () => {
    const drawn = graph([
      task(aTaskId(1)),
      task(aTaskId(2), ["t1"]),
      task(aTaskId(3), ["t2"]),
    ]);
    expect(y(drawn, "t2")).toBe(y(drawn, "t1"));
    expect(y(drawn, "t3")).toBe(y(drawn, "t1"));
    for (const edge of drawn.edges) {
      const ys = sample(edge.path).map(([, at]) => at);
      expect(Math.max(...ys) - Math.min(...ys)).toBeLessThan(1);
    }
  });

  it("puts a root's two children around its height, apart, rather than packed at the top", () => {
    const drawn = graph([
      task(aTaskId(1)),
      task(aTaskId(2)),
      task(aTaskId(3)),
      task(aTaskId(4), ["t2"]),
      task(aTaskId(5), ["t2"]),
    ]);
    const root = y(drawn, "t2") + NODE_HEIGHT / 2;
    const [a, b] = [y(drawn, "t4"), y(drawn, "t5")].sort((p, q) => p - q);
    expect(b! - a!).toBeGreaterThanOrEqual(NODE_HEIGHT);
    expect((a! + b! + NODE_HEIGHT) / 2).toBeCloseTo(root, 0);
  });

  it("orders the roots by the plan order alone, whatever each task is doing, the gates below by the highest task each holds", () => {
    const drawn = planGraph({
      ...EMPTY_BOARD,
      tasks: [
        askingTask(aTaskId(3), { plan: { after: [], before: [] } }),
        task(aTaskId(1), [], {
          agents: [
            aTaskAgentWire({
              agentId: anAgentId("a"),
              name: "a",
              live: true,
              status: "working",
            }),
          ],
        }),
        task(aTaskId(2), [], {
          plan: {
            after: [],
            before: [],
          },
        }),
        task(aTaskId(4), ["g8"]),
        task(aTaskId(5), ["g9"]),
      ],
      plan: {
        gates: [gate(aGateId(8)), gate(aGateId(9))],
        run: {
          running: [aTaskId(1)],
          limit: 5,
          order: [2, 5, 3, 1, 4].map(aTaskId),
        },
      },
    });
    const roots = drawn.nodes
      .filter((one) => one.layer === 0)
      .sort((a, b) => a.y - b.y)
      .map(nameOf);
    // g9 holds #5 (2nd), g8 holds #4 (5th).
    expect(roots).toEqual(["t2", "t3", "t1", "g9", "g8"]);
  });
});

/** Of M, L and C commands. */
function sample(path: string): [number, number][] {
  const tokens = path.split(/[\s,]+/u).filter((one) => one !== "");
  const points: [number, number][] = [];
  let at: [number, number] = [0, 0];
  for (let index = 0; index < tokens.length; ) {
    const command = tokens[index++]!;
    const read = (): [number, number] => [
      Number(tokens[index++]),
      Number(tokens[index++]),
    ];
    if (command === "M") {
      at = read();
      points.push(at);
    } else if (command === "L") {
      const to = read();
      for (let step = 1; step <= 20; step += 1) {
        const t = step / 20;
        points.push([at[0] + (to[0] - at[0]) * t, at[1] + (to[1] - at[1]) * t]);
      }
      at = to;
    } else if (command === "C") {
      const [c1, c2, to] = [read(), read(), read()];
      for (let step = 1; step <= 40; step += 1) {
        const t = step / 40;
        const u = 1 - t;
        const coord = (k: 0 | 1) =>
          u * u * u * at[k] +
          3 * u * u * t * c1[k] +
          3 * u * t * t * c2[k] +
          t * t * t * to[k];
        points.push([coord(0), coord(1)]);
      }
      at = to;
    } else throw new Error(`unknown command ${command}`);
  }
  return points;
}
