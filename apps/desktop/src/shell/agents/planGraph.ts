/**
 * The plan as a diagram: which open node sits where, and the lines between
 * them. The layout's rules are `docs/orchestrator.md`, "The screen: the board
 * and the leader" (グラフ).
 */

import { median } from "../../model/median";
import type { Size } from "../../model/geometry";
import { gateTitle } from "../../model/gateTerms";
import {
  gateRef,
  nodeKey,
  taskRef,
  type NodeKey,
  type NodeRef,
} from "../../model/plan";
import type { TaskId } from "../../model/ids";
import { gateWords, taskMark } from "../../model/orchestrationNumbers";
import type { FailureShown } from "../../model/failedAct";
import type { TaskStateKind } from "../../model/taskState";
import type {
  GateWire,
  OrchestratorBoardWire,
  TaskWire,
} from "../../ipc/orchestratorBoard";

/** `none`: a task with no state (a DevHub bug being repaired). */
export type GraphNodeState = TaskStateKind | "gate" | "none";

export interface GraphNode {
  readonly ref: NodeRef;
  readonly key: NodeKey;
  /** Absent for a gate. */
  readonly taskId?: TaskId;
  readonly label: string;
  readonly title: string;
  readonly state: GraphNodeState;
  readonly by?: string;
  readonly check?: GateWire["check"];
  readonly place?: TaskWire["state"];
  readonly queued?: true;
  readonly retry?: FailureShown;
  readonly pinned?: true;
  readonly layer: number;
  /** From the top of its layer. */
  readonly order: number;
  readonly x: number;
  readonly y: number;
}

export interface GraphEdge {
  readonly from: NodeKey;
  readonly to: NodeKey;
  readonly path: string;
}

export interface PlanGraph extends Size {
  readonly nodes: readonly GraphNode[];
  readonly edges: readonly GraphEdge[];
}

/**
 * One beat of the ripple of a node awaiting an answer (`--ripple-beat`,
 * planGraph.css).
 */
export const RIPPLE_MS = 2400;

export const NODE_WIDTH = 260;
export const NODE_HEIGHT = 60;
/** Between two nodes of a column. */
const GAP_Y = 14;
/** Between two columns: room for the lines. */
const GAP_X = 48;
/** The slot a line passing over a column takes there. */
const DUMMY_HEIGHT = 10;
const PAD = 16;

/** A virtual point on a layer the line `from` → `to` passes over. */
type Dummy = { readonly kind: "passing" };

interface Draft {
  readonly kind: "node";
  readonly key: NodeKey;
  /** What orders it among its like, before the plan does. */
  readonly number: number;
  readonly node: Omit<GraphNode, "layer" | "order" | "x" | "y">;
  readonly after: readonly NodeKey[];
}

type Item = Draft | Dummy;

export type PlannedBoard = Pick<OrchestratorBoardWire, "tasks" | "plan">;

export function planGraph(board: PlannedBoard): PlanGraph {
  const tasks = board.tasks;
  const gates = board.plan.gates;
  const drafts = new Map<NodeKey, Draft>();
  const drafted = (draft: Draft) => drafts.set(draft.key, draft);
  for (const task of tasks) {
    const ref = taskRef(task.id);
    const key = nodeKey(ref);
    drafted({
      kind: "node",
      key,
      number: task.number,
      node: {
        ref,
        key,
        taskId: task.id,
        label: taskMark(task.number),
        title: task.title,
        state: task.state.kind,
        ...(task.pinned === true ? { pinned: true as const } : {}),
        ...(task.queued === true ? { queued: true as const } : {}),
        ...(task.retry === undefined ? {} : { retry: task.retry }),
        place: task.state,
      },
      after: task.plan.after.map((one) => nodeKey(one.ref)),
    });
  }
  for (const gate of gates) drafted(gateDraft(gate));
  const predsOf = (draft: Draft): readonly Draft[] =>
    draft.after.flatMap((key) => {
      const pred = drafts.get(key);
      return pred === undefined || pred === draft ? [] : [pred];
    });
  const layers = new Map<Draft, number>();
  const visiting = new Set<Draft>();
  const layerOf = (draft: Draft): number => {
    const known = layers.get(draft);
    if (known !== undefined) return known;
    // A cycle in a file edited by hand: cut where it closes.
    if (visiting.has(draft)) return 0;
    visiting.add(draft);
    const preds = predsOf(draft);
    const layer = preds.length === 0 ? 0 : Math.max(...preds.map(layerOf)) + 1;
    visiting.delete(draft);
    layers.set(draft, layer);
    return layer;
  };
  for (const draft of drafts.values()) layerOf(draft);
  const depth = Math.max(-1, ...layers.values()) + 1;
  const pairs = [...drafts.values()].flatMap((to) =>
    predsOf(to).map((from) => ({ from, to })),
  );
  const rows: Item[][] = Array.from({ length: depth }, () => []);
  for (const [draft, layer] of layers) rows[layer]!.push(draft);
  const up = new Map<Item, Item[]>();
  const down = new Map<Item, Item[]>();
  const link = (a: Item, b: Item) => {
    down.set(a, [...(down.get(a) ?? []), b]);
    up.set(b, [...(up.get(b) ?? []), a]);
  };
  const chains = pairs.map(({ from, to }) => {
    const chain: Item[] = [from];
    for (
      let layer = layers.get(from)! + 1;
      layer < layers.get(to)!;
      layer += 1
    ) {
      const dummy: Dummy = { kind: "passing" };
      rows[layer]!.push(dummy);
      chain.push(dummy);
    }
    chain.push(to);
    for (let index = 1; index < chain.length; index += 1)
      link(chain[index - 1]!, chain[index]!);
    return { from, to, chain };
  });
  const taskOf = (item: Item) =>
    item.kind === "node" ? item.node.taskId : undefined;
  const groupOf = (item: Item) => (taskOf(item) === undefined ? 1 : 0);
  const seatOf = (item: Item) =>
    item.kind === "node" ? item.number + groupOf(item) * 1e9 : 2e9;
  const order = board.plan.run?.order ?? [];
  const rankOf = (ref: Item): number => {
    const taskId = taskOf(ref);
    if (taskId !== undefined) {
      const at = order.indexOf(taskId);
      return at < 0 ? order.length : at;
    }
    return Math.min(order.length, ...(down.get(ref) ?? []).map(rankOf));
  };
  rows[0]?.sort((a, b) => {
    return (
      groupOf(a) - groupOf(b) || rankOf(a) - rankOf(b) || seatOf(a) - seatOf(b)
    );
  });
  for (const row of rows.slice(1)) row.sort((a, b) => seatOf(a) - seatOf(b));
  const position = new Map<Item, number>();
  const placed = (row: readonly Item[]) => {
    row.forEach((ref, index) => position.set(ref, index));
  };
  rows.forEach(placed);
  const barycenter = (refs: readonly Item[], fallback: number) =>
    refs.length === 0
      ? fallback
      : refs.reduce((sum, ref) => sum + position.get(ref)!, 0) / refs.length;
  const sweep = (row: Item[], neighbours: (ref: Item) => readonly Item[]) => {
    const keyed = row.map((ref) => ({
      ref,
      key: barycenter(neighbours(ref), position.get(ref)!),
    }));
    keyed.sort(
      (a, b) => a.key - b.key || position.get(a.ref)! - position.get(b.ref)!,
    );
    row.splice(0, row.length, ...keyed.map((one) => one.ref));
    placed(row);
  };
  const above = (ref: Item) => up.get(ref) ?? [];
  const below = (ref: Item) => down.get(ref) ?? [];
  for (let pass = 0; pass < 2; pass += 1) {
    for (const row of rows.slice(1)) sweep(row, above);
    for (const row of rows.slice(1, -1).reverse()) sweep(row, below);
  }
  for (const row of rows.slice(1)) sweep(row, above);
  const heightOf = (item: Item) =>
    item.kind === "passing" ? DUMMY_HEIGHT : NODE_HEIGHT;
  const width = PAD * 2 + depth * NODE_WIDTH + Math.max(0, depth - 1) * GAP_X;
  const leftOf = (layer: number) => PAD + layer * (NODE_WIDTH + GAP_X);
  // A column pushed down and one pushed up both keep the order and the gaps, so
  // their mean does too.
  const topOf = new Map<Item, number>();
  const centre = (item: Item) => topOf.get(item)! + heightOf(item) / 2;
  rows.forEach((row, layer) => {
    if (layer === 0) {
      let y = PAD;
      for (const item of row) {
        topOf.set(item, y);
        y += heightOf(item) + GAP_Y;
      }
      return;
    }
    const wanted = row.map((item) => {
      const from = median(
        above(item)
          .filter((one) => topOf.has(one))
          .map(centre),
      );
      return from === undefined ? PAD : from - heightOf(item) / 2;
    });
    const down = [...wanted];
    for (let at = 1; at < row.length; at += 1)
      down[at] = Math.max(
        down[at]!,
        down[at - 1]! + heightOf(row[at - 1]!) + GAP_Y,
      );
    const up = [...wanted];
    for (let at = row.length - 2; at >= 0; at -= 1)
      up[at] = Math.min(up[at]!, up[at + 1]! - heightOf(row[at]!) - GAP_Y);
    const tops = row.map((_, at) => (down[at]! + up[at]!) / 2);
    // Never above the padding: the column moves down as one.
    const lift = Math.max(0, PAD - Math.min(...tops));
    row.forEach((item, at) => topOf.set(item, Math.round(tops[at]! + lift)));
  });
  const height =
    PAD +
    Math.max(PAD, ...[...topOf].map(([item, top]) => top + heightOf(item)));
  const nodes: GraphNode[] = [];
  rows.forEach((row, layer) => {
    let order = 0;
    for (const item of row) {
      if (item.kind === "passing") continue;
      nodes.push({
        ...item.node,
        layer,
        order,
        x: leftOf(layer),
        y: topOf.get(item)!,
      });
      order += 1;
    }
  });
  // Spread along the node's side in the order of the next point the other lines
  // go to, virtual ones included.
  const port = (node: Item, ends: readonly Item[], other: Item) => {
    const sorted = [...ends].sort((a, b) => centre(a) - centre(b));
    const index = sorted.indexOf(other);
    const inset = 10;
    const span = NODE_HEIGHT - inset * 2;
    return (
      topOf.get(node)! + inset + (span * (index + 1)) / (sorted.length + 1)
    );
  };
  const curve = (xa: number, ya: number, xb: number, yb: number) => {
    const bend = Math.max(12, (xb - xa) / 2);
    return `C ${String(xa + bend)} ${String(ya)}, ${String(xb - bend)} ${String(yb)}, ${String(xb)} ${String(yb)}`;
  };
  const edges: GraphEdge[] = chains.map(({ from, to, chain }) => {
    const first = chain[1]!;
    const last = chain[chain.length - 2]!;
    let x = leftOf(layers.get(from)!) + NODE_WIDTH;
    let y = port(from, below(from), first);
    const parts = [`M ${String(x)} ${String(y)}`];
    for (const [at, dummy] of chain.slice(1, -1).entries()) {
      const layer = layers.get(from)! + 1 + at;
      const cy = centre(dummy);
      parts.push(curve(x, y, leftOf(layer), cy));
      parts.push(`L ${String(leftOf(layer) + NODE_WIDTH)} ${String(cy)}`);
      x = leftOf(layer) + NODE_WIDTH;
      y = cy;
    }
    // Short of the node: the arrowhead ends on its side.
    parts.push(
      curve(x, y, leftOf(layers.get(to)!) - 5, port(to, above(to), last)),
    );
    return { from: from.key, to: to.key, path: parts.join(" ") };
  });
  return { nodes, edges, width, height };
}

function gateDraft(gate: GateWire): Draft {
  const ref = gateRef(gate.id);
  const key = nodeKey(ref);
  return {
    kind: "node",
    key,
    number: gate.number,
    node: {
      ref,
      key,
      label: gateWords(gate.number),
      title: gateTitle(gate),
      state: "gate",
      by: gate.by,
      ...(gate.check === undefined ? {} : { check: gate.check }),
    },
    after: gate.after.map((one) => nodeKey(one.ref)),
  };
}
