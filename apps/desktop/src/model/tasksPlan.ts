/**
 * The plan (`plan.ts`) on the tasks file: read off its tasks, gates and
 * edges, and the edits of those — an edge added or taken away, a gate met, a
 * gate that holds nothing gone — each with the tasks it touches.
 */

import { refuse } from "./escalationChecks.js";
import { termsShort } from "./gateTerms.js";
import { type GateId, taskId, type TaskId } from "./orchestrationIds.js";
import {
  Plan,
  checkEdge,
  isTaskRef,
  refWords,
  gateRef,
  type PlanEdge,
  type Ownership,
  sameEdge,
  type NodeRef,
  type Gate,
} from "./plan.js";
import {
  type TasksFile,
  EMPTIED_GATES_MAX,
  type EmptiedGate,
} from "./tasksFile.js";
import { defaultPriority } from "./priority.js";
import { type NewTask, type Task, bumped, createTask } from "./tasks.js";

/** The file without gate `id` and the edges at it: no task's `rev` moves. */
export function cutGate(file: TasksFile, id: GateId): TasksFile {
  const ref = gateRef(id);
  return {
    ...file,
    gates: file.gates.filter((one) => one.id !== id),
    edges: file.edges.filter((edge) => edge.from !== ref && edge.to !== ref),
  };
}

/**
 * `file`, written over `before` at `now`, with each gate whose last
 * predecessor went in the write (its task closed, its gate met, its edge
 * removed) armed from then (`Gate.freedAt`).
 */
export function withGatesFreed(
  file: TasksFile,
  before: TasksFile,
  now: number,
): TasksFile {
  const held = (edges: readonly PlanEdge[]) =>
    new Set(edges.map((edge) => edge.to));
  const [was, is] = [held(before.edges), held(file.edges)];
  const freed = (id: GateId) => was.has(gateRef(id)) && !is.has(gateRef(id));
  return file.gates.some((one) => freed(one.id))
    ? {
        ...file,
        gates: file.gates.map((one) =>
          freed(one.id) ? { ...one, freedAt: now } : one,
        ),
      }
    : file;
}

/** The records of the gates gone, `record` the newest: the last so many. */
function withEmptied(
  file: TasksFile,
  record: EmptiedGate,
): TasksFile["emptiedGates"] {
  return [...file.emptiedGates, record].slice(-EMPTIED_GATES_MAX);
}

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
export function withoutEmptyGates(file: TasksFile, now: number): TasksFile {
  let next = file;
  for (;;) {
    const open = new Set(next.tasks.map((one) => one.id));
    const gateIds = new Set(next.gates.map((one) => one.id));
    const empty = next.gates.find((gate) => {
      if (gate.conditions.length === 0) return true;
      const ref = gateRef(gate.id);
      return !next.edges.some(
        (edge) =>
          edge.from === ref &&
          (isTaskRef(edge.to) ? open.has(edge.to.id) : gateIds.has(edge.to.id)),
      );
    });
    if (empty === undefined) return next;
    next = {
      ...cutGate(next, empty.id),
      emptiedGates: withEmptied(next, {
        gate: empty.id,
        words: termsShort(empty.conditions),
        at: now,
      }),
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

/** The file with a task made in it, and that task's id. */
export interface FileWithTask {
  readonly file: TasksFile;
  readonly id: TaskId;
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
): FileWithTask {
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
    if (next.edges.some((one) => sameEdge(one, edge))) continue;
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
  const gate = gateIn(file, id);
  if (gate === undefined) return file;
  const ref = gateRef(id);
  const after = new Set(
    file.edges
      .filter((edge) => edge.from === ref)
      .map((edge) => edge.to)
      .filter(isTaskRef)
      .map((to) => to.id),
  );
  const record: EmptiedGate = {
    gate: id,
    words: termsShort(gate.conditions),
    at: now,
    how,
  };
  return {
    ...cutGate(file, id),
    tasks: file.tasks.map((one) => {
      if (!after.has(one.id)) return one;
      const task = count ? bumped(one, now) : one;
      return {
        ...task,
        metWaits: [...new Set([...(one.metWaits ?? []), record.words])],
      };
    }),
    emptiedGates: withEmptied(file, record),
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
    if (!next.edges.some((one) => sameEdge(one, edge)))
      refuse(
        `計画で ${refWords(edge.to)} は ${refWords(edge.from)} を待っていません。何も変えていません。`,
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

/** `tasks`, each that is among the plan's `refs` counted as moved (`bumped`). */
export function touched(
  tasks: readonly Task[],
  refs: readonly NodeRef[],
  now: number,
): readonly Task[] {
  const ids = new Set<number>(refs.filter(isTaskRef).map((ref) => ref.id));
  return tasks.map((one) => (ids.has(one.id) ? bumped(one, now) : one));
}

function touch(file: TasksFile, edge: PlanEdge, now: number): TasksFile {
  return { ...file, tasks: touched(file.tasks, [edge.from, edge.to], now) };
}

export function gateIn(
  file: Pick<TasksFile, "gates">,
  id: GateId,
): Gate | undefined {
  return file.gates.find((one) => one.id === id);
}
