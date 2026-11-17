/**
 * The plan as a diagram (the Orchestrator screen's グラフ tab): which open
 * node sits where, and the lines between them (`docs/orchestrator.md`,
 * "The plan"; `docs/agent-gui.md`, "The Orchestrator screen").
 *
 * - **Nodes** are the open tasks and the gates not met yet; done tasks and
 *   met gates are gone from the diagram.
 * - **Layers.** The top row is the roots — a node with no open predecessor:
 *   what can be worked on now (a runnable task, a gate being waited on) and
 *   the unplaced tasks. Every other node sits at the layer of its longest
 *   path from a root, so a join sits below the deeper of what it waits on.
 * - **Order in a layer** keeps crossings low with the barycenter heuristic:
 *   each layer sorted by the mean position of its predecessors (a sweep
 *   down), then of its successors (a sweep up), then down again. Roots
 *   start unplaced last, then by id.
 * - **Lines** go from a node's bottom to the top of each node after it.
 *
 * Pure: the board in, positions out.
 */

import type {
  GateWire,
  OrchestratorBoardWire,
  TaskWire,
} from "../../ipc/contract";

/** What a node is, at a glance. */
export type GraphNodeState =
  /** An open question to the person (回答待ち). */
  | "escalation"
  /** An agent bound to it is at work. */
  | "working"
  /** Something before it is not satisfied. */
  | "waiting"
  /** Nothing before it, nobody on it. */
  | "runnable"
  /** A gate, being waited on or waiting itself. */
  | "gate";

export interface GraphNode {
  /** `t12`, `g3`. */
  readonly ref: string;
  readonly kind: "task" | "gate";
  /** The task's id; absent for a gate. */
  readonly taskId?: number;
  readonly label: string;
  readonly title: string;
  readonly state: GraphNodeState;
  /** A gate's satisfier. */
  readonly by?: string;
  readonly stalled: boolean;
  /** Its deadline at risk. */
  readonly risk?: "behind" | "late" | "overdue";
  readonly unplaced: boolean;
  /** Its own deadline, else the latest finish derived for it. */
  readonly due?: number;
  readonly layer: number;
  /** Its place in its layer, from the left. */
  readonly order: number;
  readonly x: number;
  readonly y: number;
}

export interface GraphEdge {
  readonly from: string;
  readonly to: string;
  /** An SVG path: a curve from `from`'s bottom to `to`'s top. */
  readonly path: string;
}

export interface PlanGraph {
  readonly nodes: readonly GraphNode[];
  readonly edges: readonly GraphEdge[];
  readonly width: number;
  readonly height: number;
}

export const NODE_WIDTH = 168;
export const NODE_HEIGHT = 66;
const GAP_X = 16;
const GAP_Y = 46;
const PAD = 16;

const AT_WORK = new Set(["working", "background"]);

function taskState(task: TaskWire): GraphNodeState {
  if (task.status === "answer") return "escalation";
  if (task.agents.some((one) => one.live && AT_WORK.has(one.status ?? "")))
    return "working";
  return task.plan.state === "waiting" ? "waiting" : "runnable";
}

interface Draft {
  readonly ref: string;
  readonly node: Omit<GraphNode, "layer" | "order" | "x" | "y">;
  readonly preds: string[];
}

/** The open tasks and unmet gates of `board`, laid out (see the module). */
export function planGraph(
  board: Pick<
    OrchestratorBoardWire,
    "answer" | "inProgress" | "waiting" | "plan"
  >,
): PlanGraph {
  const tasks = [...board.answer, ...board.inProgress, ...board.waiting];
  const gates = board.plan.gates.filter((one) => one.state !== "met");
  const drafts = new Map<string, Draft>();
  for (const task of tasks) {
    const ref = `t${String(task.id)}`;
    const risk = task.plan.risk;
    const due = task.plan.deadline?.at ?? task.plan.latestFinish?.at;
    drafts.set(ref, {
      ref,
      node: {
        ref,
        kind: "task",
        taskId: task.id,
        label: `#${String(task.id)}`,
        title: task.title,
        state: taskState(task),
        stalled: risk === "stalled",
        ...(risk === "behind" || risk === "late" || risk === "overdue"
          ? { risk }
          : {}),
        unplaced: task.plan.unplaced === true,
        ...(due === undefined ? {} : { due }),
      },
      preds: task.plan.after.map((one) => one.ref),
    });
  }
  for (const gate of gates) drafts.set(gate.ref, gateDraft(gate));
  // Only what is on the diagram: done tasks and met gates are gone.
  for (const draft of drafts.values())
    draft.preds.splice(
      0,
      draft.preds.length,
      ...draft.preds.filter((ref) => drafts.has(ref) && ref !== draft.ref),
    );
  const succs = new Map<string, string[]>();
  for (const draft of drafts.values())
    for (const pred of draft.preds)
      succs.set(pred, [...(succs.get(pred) ?? []), draft.ref]);
  // The layer of the longest path from a root.
  const layers = new Map<string, number>();
  const visiting = new Set<string>();
  const layerOf = (ref: string): number => {
    const known = layers.get(ref);
    if (known !== undefined) return known;
    // A cycle in a file edited by hand: cut where it closes.
    if (visiting.has(ref)) return 0;
    visiting.add(ref);
    const preds = drafts.get(ref)!.preds;
    const layer = preds.length === 0 ? 0 : Math.max(...preds.map(layerOf)) + 1;
    visiting.delete(ref);
    layers.set(ref, layer);
    return layer;
  };
  for (const ref of drafts.keys()) layerOf(ref);
  const depth = Math.max(-1, ...layers.values()) + 1;
  const rows: string[][] = Array.from({ length: depth }, () => []);
  for (const [ref, layer] of layers) rows[layer]!.push(ref);
  const idOf = (ref: string) =>
    Number(ref.slice(1)) + (ref.startsWith("g") ? 1e9 : 0);
  rows[0]?.sort((a, b) => {
    const unplaced = (ref: string) => (drafts.get(ref)!.node.unplaced ? 1 : 0);
    return unplaced(a) - unplaced(b) || idOf(a) - idOf(b);
  });
  for (const row of rows.slice(1)) row.sort((a, b) => idOf(a) - idOf(b));
  const position = new Map<string, number>();
  const place = () => {
    for (const row of rows)
      row.forEach((ref, index) => position.set(ref, index));
  };
  place();
  const barycenter = (refs: readonly string[], fallback: number) =>
    refs.length === 0
      ? fallback
      : refs.reduce((sum, ref) => sum + position.get(ref)!, 0) / refs.length;
  const sweep = (
    row: string[],
    neighbours: (ref: string) => readonly string[],
  ) => {
    const keyed = row.map((ref) => ({
      ref,
      key: barycenter(neighbours(ref), position.get(ref)!),
    }));
    keyed.sort(
      (a, b) => a.key - b.key || position.get(a.ref)! - position.get(b.ref)!,
    );
    row.splice(0, row.length, ...keyed.map((one) => one.ref));
    row.forEach((ref, index) => position.set(ref, index));
  };
  for (let pass = 0; pass < 2; pass += 1) {
    for (const row of rows.slice(1))
      sweep(row, (ref) => drafts.get(ref)!.preds);
    for (const row of [...rows].reverse().slice(1))
      sweep(row, (ref) => succs.get(ref) ?? []);
  }
  for (const row of rows.slice(1)) sweep(row, (ref) => drafts.get(ref)!.preds);
  const widest = Math.max(0, ...rows.map((row) => row.length));
  const width = PAD * 2 + widest * NODE_WIDTH + Math.max(0, widest - 1) * GAP_X;
  const height = PAD * 2 + depth * NODE_HEIGHT + Math.max(0, depth - 1) * GAP_Y;
  const nodes: GraphNode[] = [];
  const at = new Map<string, GraphNode>();
  rows.forEach((row, layer) => {
    const span = row.length * NODE_WIDTH + Math.max(0, row.length - 1) * GAP_X;
    const left = (width - span) / 2;
    row.forEach((ref, order) => {
      const node: GraphNode = {
        ...drafts.get(ref)!.node,
        layer,
        order,
        x: left + order * (NODE_WIDTH + GAP_X),
        y: PAD + layer * (NODE_HEIGHT + GAP_Y),
      };
      nodes.push(node);
      at.set(ref, node);
    });
  });
  const edges: GraphEdge[] = [];
  for (const node of nodes)
    for (const pred of drafts.get(node.ref)!.preds) {
      const from = at.get(pred)!;
      const x1 = from.x + NODE_WIDTH / 2;
      const y1 = from.y + NODE_HEIGHT;
      const x2 = node.x + NODE_WIDTH / 2;
      const y2 = node.y;
      const bend = Math.max(18, (y2 - y1) / 2);
      edges.push({
        from: pred,
        to: node.ref,
        path: `M ${String(x1)} ${String(y1)} C ${String(x1)} ${String(y1 + bend)}, ${String(x2)} ${String(y2 - bend)}, ${String(x2)} ${String(y2)}`,
      });
    }
  return { nodes, edges, width, height };
}

function gateDraft(gate: GateWire): Draft {
  return {
    ref: gate.ref,
    node: {
      ref: gate.ref,
      kind: "gate",
      label: `gate ${String(gate.id)}`,
      title: gate.conditions.map((one) => one.short).join(" / "),
      state: "gate",
      by: gate.by,
      stalled: gate.stalled === true,
      unplaced: false,
      ...(gate.expectAt === undefined ? {} : { due: gate.expectAt }),
    },
    preds: [...gate.after],
  };
}

/** How many pairs of lines cross between two adjacent layers (for tests). */
export function crossings(graph: PlanGraph): number {
  const byRef = new Map(graph.nodes.map((one) => [one.ref, one]));
  const spans = graph.edges
    .map((edge) => ({ from: byRef.get(edge.from)!, to: byRef.get(edge.to)! }))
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
