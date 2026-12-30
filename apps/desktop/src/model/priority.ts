/** Task priority (`docs/orchestrator.md`, "Priority: the one order"). */

import type { TaskId } from "./ids.js";
import { taskMark } from "./orchestrationNumbers.js";
import { Refusal } from "./refusal.js";
import type { Task } from "./tasks.js";

export type Prioritized = Pick<Task, "id" | "number" | "priority">;

export type PriorityPlace =
  | { readonly kind: "value"; readonly value: number }
  /** Beside an open task, `taskId`. */
  | { readonly kind: "before"; readonly taskId: TaskId }
  | { readonly kind: "after"; readonly taskId: TaskId };

export type BesideTask = Exclude<PriorityPlace, { readonly kind: "value" }>;

export class PriorityError extends Refusal {}

export function priorityWords(value: number): string {
  return String(value);
}

/** A task without one goes last. */
export function priorityOrder(tasks: readonly Prioritized[]): TaskId[] {
  return [...tasks]
    .sort(
      (a, b) =>
        (b.priority ?? -Infinity) - (a.priority ?? -Infinity) ||
        a.number - b.number,
    )
    .map((one) => one.id);
}

/** Refused unless `order` names each open task once. */
export function prioritiesOf(
  tasks: readonly Prioritized[],
  order: readonly TaskId[],
): ReadonlyMap<TaskId, number> {
  const open = priorityOrder(tasks);
  const priorities = new Map(
    order.map((id, index) => [id, order.length - index]),
  );
  if (
    priorities.size !== order.length ||
    open.length !== order.length ||
    open.some((id) => !priorities.has(id))
  )
    throw new PriorityError(
      "開いているタスクをすべて 1 回ずつ渡してください。task plan で読んでからやり直してください。",
    );
  return priorities;
}

export function defaultPriority(tasks: readonly Prioritized[]): number {
  const values = openValues(tasks, undefined);
  return values.length === 0 ? 0 : Math.floor(Math.min(...values)) - 1;
}

function openValues(
  tasks: readonly Prioritized[],
  except: TaskId | undefined,
): number[] {
  return tasks
    .filter((one) => one.id !== except && one.priority !== undefined)
    .map((one) => one.priority!);
}

function between(low: number | undefined, high: number | undefined): number {
  if (low === undefined && high === undefined) return 0;
  if (low === undefined) return Math.floor(high!) - 1;
  if (high === undefined) return Math.floor(low) + 1;
  const mid = (low + high) / 2;
  if (!(mid > low && mid < high))
    throw new PriorityError(
      `${priorityWords(low)} と ${priorityWords(high)} の間に入る数がもうありません。先にどちらかの優先度を変えてください。`,
    );
  // A round one when the gap allows it: easier to read and type.
  return high - low > 2 ? Math.round(mid) : mid;
}

/**
 * `id` is undefined for a new task. A value another open task has is refused,
 * naming free ones next to it.
 */
export function resolvePriority(
  tasks: readonly Prioritized[],
  id: TaskId | undefined,
  place: PriorityPlace,
): number {
  const others = openValues(tasks, id).sort((a, b) => a - b);
  const above = (value: number) =>
    between(value, others[others.indexOf(value) + 1]);
  const below = (value: number) =>
    between(others[others.indexOf(value) - 1], value);
  if (place.kind === "value") {
    const value = place.value;
    if (!Number.isFinite(value))
      throw new PriorityError(
        `優先度は有限の数です (${String(value)} は使えません)。`,
      );
    const holder = tasks.find((one) => one.id !== id && one.priority === value);
    if (holder !== undefined) {
      throw new PriorityError(
        `優先度 ${priorityWords(value)} は ${taskMark(holder.number)} のものです。開いているタスクの優先度は重ねられません。空いているのは ${priorityWords(above(value))} (${taskMark(holder.number)} のすぐ上) か ${priorityWords(below(value))} (すぐ下) です。'task new … --priority-before ${String(holder.number)}' か 'task new … --priority-after ${String(holder.number)}' でも置けます。`,
      );
    }
    return value;
  }
  const anchor = tasks.find((one) => one.id === place.taskId);
  if (anchor === undefined || anchor.priority === undefined)
    throw new PriorityError(
      "隣に置く先のタスクは、もう開いていません。開いているタスクは task plan で確かめてください。",
    );
  if (anchor.id === id)
    throw new PriorityError(
      `${taskMark(anchor.number)} を自分自身の隣には置けません。ほかの開いているタスクを指定してください。`,
    );
  const value = anchor.priority;
  return place.kind === "before" ? above(value) : below(value);
}
