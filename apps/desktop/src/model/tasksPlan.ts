/**
 * The plan (`plan.ts`) on the tasks file: read off its tasks, gates and
 * edges, and the edits of those — an edge added or taken away, a gate met, a
 * gate that holds nothing gone — each with the tasks it touches.
 */

import { termShort } from "./gateTerms.js";
import { type GateId, taskId, type TaskId } from "./orchestrationIds.js";
import {
  Plan,
  checkEdge,
  isTaskRef,
  refId,
  refWords,
  gateRef,
  type PlanEdge,
  type Ownership,
} from "./plan.js";
import {
  type TasksFile,
  EMPTIED_GATES_MAX,
  type EmptiedGate,
} from "./tasksFile.js";
import { defaultPriority } from "./priority.js";
import {
  type NewTask,
  type Task,
  bumped,
  createTask,
  refuse,
} from "./tasks.js";

/**
 * The file with every **empty** gate deleted: one that holds nothing — no
 * open task after it, and no gate after it that holds something (its tasks
 * done, its edges out removed, an escalation releasing it, its successors
 * gone) — or one with no condition left. Repeated until none is: a gate
 * whose only successor was an empty gate is empty in turn. Each one goes
 * with its edges and its record on the file (`emptiedGates`). Plan
 * bookkeeping and nothing more: no task's `rev` moves, and nothing is
 * said of it — it held nothing.
 */
export function withoutEmptyGates(
  file: TasksFile,
  now: number,
  _before?: TasksFile,
): TasksFile {
  let next = file;
  for (;;) {
    const open = new Set(
      next.tasks.filter((one) => one.done === undefined).map((one) => one.id),
    );
    const gateIds = new Set(next.gates.map((one) => one.id));
    const empty = next.gates.find((gate) => {
      if (gate.conditions.length === 0) return true;
      const ref = gateRef(gate.id);
      return !next.edges.some(
        (edge) =>
          edge.from === ref &&
          (isTaskRef(edge.to)
            ? open.has(refId(edge.to))
            : gateIds.has(refId(edge.to))),
      );
    });
    if (empty === undefined) return next;
    const ref = gateRef(empty.id);
    const words = empty.conditions.map(termShort).join(" / ");
    next = {
      ...next,
      gates: next.gates.filter((one) => one.id !== empty.id),
      edges: next.edges.filter((edge) => edge.from !== ref && edge.to !== ref),
      emptiedGates: [
        ...next.emptiedGates,
        { gate: empty.id, words, at: now },
      ].slice(-EMPTIED_GATES_MAX),
    };
  }
}

// --- the plan, on the file ------------------------------------------------------

/** The plan the file holds (`model/plan.ts`). */
export function planOf(file: TasksFile, ownership?: Ownership): Plan {
  return new Plan({
    tasks: file.tasks,
    gates: file.gates,
    edges: file.edges,
    ...ownership,
  });
}

/** Whether open task `task` is waiting in the file's plan. */
export function waitingIn(file: TasksFile, task: Task): boolean {
  return planOf(file).taskState(task.id) === "waiting";
}

/**
 * The file with the task `request` asks for made in it, and its id; at
 * `priority`, or below the lowest open task.
 */
export function withTask(
  file: TasksFile,
  request: NewTask,
  now: number,
  priority: number = defaultPriority(file.tasks),
): { readonly file: TasksFile; readonly id: TaskId } {
  const id = taskId(file.nextTask);
  return {
    id,
    file: {
      ...file,
      nextTask: id + 1,
      tasks: [...file.tasks, { ...createTask(id, request, now), priority }],
    },
  };
}

/**
 * The file with edges `from → to` added (each refused when it names a
 * node not there or closes a cycle, the earlier ones of the call
 * included), and every task an edge touches counted as moved (`rev`).
 */
export function withEdges(
  file: TasksFile,
  edges: readonly PlanEdge[],
  now: number,
): TasksFile {
  let next = file;
  for (const edge of edges) {
    if (next.edges.some((one) => one.from === edge.from && one.to === edge.to))
      continue;
    checkEdge(planOf(next), edge.from, edge.to);
    next = touch({ ...next, edges: [...next.edges, edge] }, edge, now);
  }
  return next;
}

/**
 * The file with gate `id` met and deleted (a met gate holds nothing):
 * the gate and its edges out of the plan, its record on the file
 * (`emptiedGates`, with what met it), each task after it counted as moved
 * for a plan edit (`rev`, not `premiseRev`: plan bookkeeping), so a task
 * it alone held is a root. If
 * the orchestrator needs to wait again, it adds a new gate.
 */
export function withGateMet(
  file: TasksFile,
  id: GateId,
  how: string,
  now: number,
  /** False on load: a record moved, nothing changed since it was read. */
  count = true,
): TasksFile {
  const gate = file.gates.find((one) => one.id === id);
  if (gate === undefined) return file;
  const ref = gateRef(id);
  const after = new Set(
    file.edges
      .filter((edge) => edge.from === ref)
      .map((edge) => edge.to)
      .filter(isTaskRef)
      .map((to) => refId(to)),
  );
  const record: EmptiedGate = {
    gate: id,
    words: gate.conditions.map(termShort).join(" / "),
    at: now,
    how,
  };
  return {
    ...file,
    gates: file.gates.filter((one) => one.id !== id),
    edges: file.edges.filter((edge) => edge.from !== ref && edge.to !== ref),
    tasks: file.tasks.map((one) => {
      if (!after.has(one.id)) return one;
      const task = count ? bumped(one, now) : one;
      return {
        ...task,
        metWaits: [...new Set([...(one.metWaits ?? []), record.words])],
      };
    }),
    emptiedGates: [...file.emptiedGates, record].slice(-EMPTIED_GATES_MAX),
  };
}

/** The file without edges `edges` (refused for one not there). */
export function withoutEdges(
  file: TasksFile,
  edges: readonly PlanEdge[],
  now: number,
): TasksFile {
  let next = file;
  for (const edge of edges) {
    if (!next.edges.some((one) => one.from === edge.from && one.to === edge.to))
      refuse(
        `${refWords(edge.to)} is not after ${refWords(edge.from)} in the plan.`,
      );
    next = touch(
      {
        ...next,
        edges: next.edges.filter(
          (one) => one.from !== edge.from || one.to !== edge.to,
        ),
      },
      edge,
      now,
    );
  }
  return next;
}

function touch(file: TasksFile, edge: PlanEdge, now: number): TasksFile {
  const ids = new Set(
    [edge.from, edge.to].filter(isTaskRef).map((ref) => refId(ref)),
  );
  return {
    ...file,
    tasks: file.tasks.map((one) => (ids.has(one.id) ? bumped(one, now) : one)),
  };
}
