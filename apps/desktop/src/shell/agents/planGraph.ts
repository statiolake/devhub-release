/**
 * The plan as a diagram (the Orchestrator screen's グラフ tab): which open
 * node sits where, and the lines between them (`docs/orchestrator.md`,
 * "The plan"; `docs/agent-gui.md`, "The Orchestrator screen").
 *
 * - **Nodes** are the open tasks and the gates not met yet; done tasks and
 *   met gates are gone from the diagram.
 * - **Left to right.** The first column is the roots — a node with no open
 *   predecessor: what can be worked on now (a runnable task, a gate being
 *   waited on). Every other node sits in the
 *   column of its longest path from a root, so a join sits right of the
 *   deeper of what it waits on. The columns are the plan's depth (few);
 *   the roots grow downward, so the wheel scrolls through them.
 * - **The roots are the one ordered column**: the tasks by their place in
 *   the plan order (highest priority first), whatever each is doing, then the gates
 *   by the highest-placed task each holds. They are not re-sorted.
 * - **Long lines.** A line over more than one column gets a virtual point
 *   in each column it passes (Sugiyama's dummy nodes), ordered with the
 *   nodes, and runs through them: in a gap between the nodes, never
 *   through one.
 * - **Order in the other columns** keeps crossings low with the barycenter
 *   heuristic, seeded from the ordered roots: each column sorted by the
 *   mean position of its predecessors (a sweep right), then of its
 *   successors (a sweep left, the roots kept), then right again.
 * - **Heights**: the roots packed from the top; every other item placed
 *   as near the median height of what it hangs from as its order and the
 *   gaps allow (pushed down, pushed up, the mean of the two), so a chain is
 *   straight and nothing overlaps.
 * - **Lines** go from a node's right side to the left side of each node
 *   after it, each at a point of its own on both ends, and end in an
 *   arrowhead.
 *
 * Pure: the board in, positions out.
 */

import { median } from "../../model/median";
import { joinedShort } from "../../model/gateTerms";
import {
  taskRef,
  type DeadlineRisk,
  type NodeText,
  nodeText,
  type NodeRef,
} from "../../model/plan";
import {
  taskMark,
  type GateId,
  type TaskId,
} from "../../model/orchestrationIds";
import type { FailureShown } from "../../model/failedAct";
import type { TaskStateKind } from "../../model/taskState";
import type {
  GateWire,
  OrchestratorBoardWire,
  TaskWire,
} from "../../ipc/orchestratorBoard";

/** What a gate is called. */
export const gateWords = (id: number): string => `ゲート ${String(id)}`;

/**
 * What a node is, at a glance: a task's state (`model/taskState.ts`, by
 * the one function), or a gate. `none`: a task with no state (a DevHub bug
 * being repaired): no word.
 */
export type GraphNodeState = TaskStateKind | "gate" | "none";

export interface GraphNode {
  /** `t12`, `g3`. */
  readonly ref: NodeText;
  readonly kind: NodeRef["kind"];
  /** The task's id; absent for a gate. */
  readonly taskId?: TaskId;
  readonly label: string;
  readonly title: string;
  readonly state: GraphNodeState;
  /** A gate's satisfier. */
  readonly by?: string;
  /**
   * A gate DevHub cannot check: its last check (and what it found) and its
   * next, as the review asks it.
   */
  readonly check?: GateWire["check"];
  readonly stalled: boolean;
  /** Runnable with no agent: the leader is asked for one (`task.notice`). */
  readonly unowned?: true;
  /** A task's state in full (`TaskWire.state`): its words are read off it. */
  readonly place?: TaskWire["state"];
  /** 処理中 held for a member's run slot (`TaskWire.queued`): marked Queued. */
  readonly queued?: true;
  /** What DevHub failed to do for it and tries again (`TaskWire.retry`): marked with when. */
  readonly retry?: FailureShown;
  /**
   * Its close or drop held at work left in its worktrees
   * (`TaskWire.cleanupHold`), whatever its state: marked until the leader
   * settles it.
   */
  readonly cleanupHeld?: true;
  /** Its deadline at risk. */
  readonly risk?: DeadlineRisk;
  /** Pinned by the person (`TaskWire.pinned`): goes as in full in any mode. */
  readonly pinned?: true;
  /** Gates before it that wait only on its own work: they hold nothing. */
  readonly voidGates?: readonly GateId[];
  /** Its own deadline, else the latest finish derived for it. */
  readonly due?: number;
  readonly layer: number;
  /** Its place in its layer, from the left. */
  readonly order: number;
  readonly x: number;
  readonly y: number;
}

export interface GraphEdge {
  readonly from: NodeText;
  readonly to: NodeText;
  /** An SVG path: a curve from `from`'s right side to `to`'s left. */
  readonly path: string;
}

export interface PlanGraph {
  readonly nodes: readonly GraphNode[];
  readonly edges: readonly GraphEdge[];
  readonly width: number;
  readonly height: number;
}

/** One beat of the ripple of a node awaiting an answer (`--ripple-beat`, planGraph.css). */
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
type Dummy = Omit<GraphEdge, "path">;
/** What stands in a column. */
type Item = NodeText | Dummy;

interface Draft {
  readonly ref: NodeText;
  /** The number of the task or gate: the order among those of a kind. */
  readonly id: number;
  readonly node: Omit<GraphNode, "layer" | "order" | "x" | "y">;
  readonly preds: NodeText[];
}

/** What of the board the plan is drawn from. */
export type PlannedBoard = Pick<OrchestratorBoardWire, "tasks" | "plan">;

/** The open tasks and unmet gates of `board`, laid out (see the module). */
export function planGraph(board: PlannedBoard): PlanGraph {
  const tasks = board.tasks;
  const gates = board.plan.gates;
  const drafts = new Map<NodeText, Draft>();
  for (const task of tasks) {
    const ref = nodeText(taskRef(task.id));
    const risk = task.plan.risk;
    const due = task.plan.deadline?.at ?? task.plan.latestFinish?.at;
    drafts.set(ref, {
      ref,
      id: task.id,
      node: {
        ref,
        kind: "task",
        taskId: task.id,
        label: taskMark(task.id),
        title: task.title,
        // Its state, by the one function (`taskStateOf`), as main read it.
        state: task.state.kind,
        stalled: false,
        ...(risk !== undefined && risk !== "scope_conflict" ? { risk } : {}),
        ...(task.pinned === true ? { pinned: true as const } : {}),
        ...(task.plan.voidGates === undefined
          ? {}
          : { voidGates: task.plan.voidGates }),
        ...(due === undefined ? {} : { due }),
        ...(task.queued === true ? { queued: true as const } : {}),
        ...(task.retry === undefined ? {} : { retry: task.retry }),
        ...(task.cleanupHold === undefined
          ? {}
          : { cleanupHeld: true as const }),
        place: task.state,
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
  // The layer of the longest path from a root.
  const layers = new Map<NodeText, number>();
  const visiting = new Set<NodeText>();
  const layerOf = (ref: NodeText): number => {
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
  // The lines between real nodes, and a virtual point on each layer a line
  // passes over (Sugiyama's dummy nodes): ordered with the nodes, so a long
  // line runs in a gap of its own beside the nodes it passes, not through
  // them.
  const pairs = [...drafts.values()].flatMap((draft) =>
    draft.preds.map((pred) => ({ from: pred, to: draft.ref })),
  );
  const rows: Item[][] = Array.from({ length: depth }, () => []);
  for (const [ref, layer] of layers) rows[layer]!.push(ref);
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
      const dummy: Dummy = { from, to };
      rows[layer]!.push(dummy);
      chain.push(dummy);
    }
    chain.push(to);
    for (let index = 1; index < chain.length; index += 1)
      link(chain[index - 1]!, chain[index]!);
    return { from, to, chain };
  });
  const isDummy = (item: Item): item is Dummy => typeof item !== "string";
  const taskOf = (ref: Item) =>
    isDummy(ref) ? undefined : drafts.get(ref)?.node.taskId;
  const groupOf = (ref: Item) => (taskOf(ref) === undefined ? 1 : 0);
  const idOf = (ref: Item) =>
    isDummy(ref) ? 2e9 : drafts.get(ref)!.id + groupOf(ref) * 1e9;
  // The roots are the one column with an order (the person: 「順位つけてるのは
  // ルートだけ」): the tasks purely by their place in the plan order
  // (priority, every open task's) — not by the run queue, nor by what
  // they are doing — then every gate below them, each by the
  // highest-placed task it holds (so its line leaves near that task).
  // The other columns are free: ordered and placed for the simplest lines.
  const order = board.plan.run?.order ?? [];
  const rankOf = (ref: Item): number => {
    const task = taskOf(ref);
    if (task !== undefined) {
      const at = order.indexOf(task);
      return at < 0 ? order.length : at;
    }
    return Math.min(order.length, ...(down.get(ref) ?? []).map(rankOf));
  };
  rows[0]?.sort((a, b) => {
    return (
      groupOf(a) - groupOf(b) || rankOf(a) - rankOf(b) || idOf(a) - idOf(b)
    );
  });
  for (const row of rows.slice(1)) row.sort((a, b) => idOf(a) - idOf(b));
  const position = new Map<Item, number>();
  for (const row of rows) row.forEach((ref, index) => position.set(ref, index));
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
    row.forEach((ref, index) => position.set(ref, index));
  };
  const above = (ref: Item) => up.get(ref) ?? [];
  const below = (ref: Item) => down.get(ref) ?? [];
  for (let pass = 0; pass < 2; pass += 1) {
    for (const row of rows.slice(1)) sweep(row, above);
    // The roots keep the plan order.
    for (const row of rows.slice(1, -1).reverse()) sweep(row, below);
  }
  for (const row of rows.slice(1)) sweep(row, above);
  // Where each item is: a node its height, a virtual point a narrow slot.
  const heightOf = (item: Item) => (isDummy(item) ? DUMMY_HEIGHT : NODE_HEIGHT);
  const width = PAD * 2 + depth * NODE_WIDTH + Math.max(0, depth - 1) * GAP_X;
  const leftOf = (layer: number) => PAD + layer * (NODE_WIDTH + GAP_X);
  // Coordinate assignment (the priority method, run down the columns): the
  // roots packed from the top in their order; every other item as near the
  // median of what it hangs from as the order and the gaps allow, so a chain
  // is one straight line and a node's children sit around it, not packed at
  // the top with their lines climbing. Each column: pushed down from the
  // wanted places, pushed up from them, and the mean of the two — both keep
  // the order and the gaps, so their mean does too.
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
      if (isDummy(item)) continue;
      nodes.push({
        ...drafts.get(item)!.node,
        layer,
        order,
        x: leftOf(layer),
        y: topOf.get(item)!,
      });
      order += 1;
    }
  });
  // Each line leaves its source and enters its target at a point of its
  // own, spread along the node's side in the order of the next point the
  // other lines go to, so lines into a join stay apart to the end.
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
    return { from, to, path: parts.join(" ") };
  });
  return { nodes, edges, width, height };
}

function gateDraft(gate: GateWire): Draft {
  return {
    ref: gate.ref,
    id: gate.id,
    node: {
      ref: gate.ref,
      kind: "gate",
      label: gateWords(gate.id),
      title: joinedShort(gate.conditions.map((one) => one.short)),
      state: "gate",
      by: gate.by,
      stalled: gate.stalled === true,
      ...(gate.expectAt === undefined ? {} : { due: gate.expectAt }),
      ...(gate.check === undefined ? {} : { check: gate.check }),
    },
    preds: [...gate.after],
  };
}
