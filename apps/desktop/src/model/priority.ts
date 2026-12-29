/**
 * Task priority (`docs/orchestrator.md`, "Priority: the one order"): every open task has
 * one, a real number, unique among the open tasks. Higher goes first —
 * the run queue (whose agent starts next), the checks that walk the tasks
 * and every list and the graph's roots all read the open tasks in
 * descending priority (`priorityOrder`). Nothing else orders them.
 */

import { taskMark, type TaskId } from "./orchestrationIds.js";
import { Refusal } from "./refusal.js";

/** An open task as priority reads it. */
export interface Prioritized {
  readonly id: TaskId;
  readonly priority?: number;
}

/** Where a priority goes: a value, or just ahead of / behind an open task. */
export type PriorityPlace =
  | { readonly value: number }
  | { readonly before: TaskId }
  | { readonly after: TaskId };

/** A refusal about priority, said to the caller as it is. */
export class PriorityError extends Refusal {}

/** `3`, `2.5`: a priority as it is shown and typed. */
export function priorityWords(value: number): string {
  return String(value);
}

/**
 * The open tasks' ids, highest priority first. A task without one goes
 * last, by id; equal ones (never stored) by id.
 */
export function priorityOrder(tasks: readonly Prioritized[]): TaskId[] {
  return [...tasks]
    .sort(
      (a, b) =>
        (b.priority ?? -Infinity) - (a.priority ?? -Infinity) || a.id - b.id,
    )
    .map((one) => one.id);
}

/**
 * The priorities that put the open tasks in `order`, highest first; refused
 * unless it names each of them once.
 */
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

/** A new task's default: below the lowest open one (0 with none open). */
export function defaultPriority(tasks: readonly Prioritized[]): number {
  const values = openValues(tasks, undefined);
  return values.length === 0 ? 0 : Math.floor(Math.min(...values)) - 1;
}

function openValues(
  tasks: readonly Prioritized[],
  except: number | undefined,
): number[] {
  return tasks
    .filter((one) => one.id !== except && one.priority !== undefined)
    .map((one) => one.priority!);
}

/** A value strictly between `low` and `high` (either may be absent). */
function between(low: number | undefined, high: number | undefined): number {
  if (low === undefined && high === undefined) return 0;
  if (low === undefined) return Math.floor(high!) - 1;
  if (high === undefined) return Math.floor(low) + 1;
  const mid = (low + high) / 2;
  if (!(mid > low && mid < high))
    throw new PriorityError(
      `there is no number left between ${priorityWords(low)} and ${priorityWords(high)}: give one of them another priority first.`,
    );
  // A round one when the gap allows it: easier to read and type.
  return high - low > 2 ? Math.round(mid) : mid;
}

/**
 * The value `place` gives task `id` (`undefined`: a new task), checked:
 * finite, and held by no other open task — refused, naming free values
 * next to it, when it is taken. `before T` is just above T (between it and
 * the next higher), `after T` just below.
 */
export function resolvePriority(
  tasks: readonly Prioritized[],
  id: number | undefined,
  place: PriorityPlace,
): number {
  const others = openValues(tasks, id).sort((a, b) => a - b);
  if ("value" in place) {
    const value = place.value;
    if (!Number.isFinite(value))
      throw new PriorityError(
        `a priority is a finite number, not ${String(value)}.`,
      );
    const holder = tasks.find((one) => one.id !== id && one.priority === value);
    if (holder !== undefined) {
      const at = others.indexOf(value);
      const above = between(value, others[at + 1]);
      const below = between(others[at - 1], value);
      throw new PriorityError(
        `priority ${priorityWords(value)} is ${taskMark(holder.id)}'s: priorities are unique among open tasks. Free next to it: ${priorityWords(above)} (just above ${taskMark(holder.id)}) or ${priorityWords(below)} (just below), or 'task new … --priority-before ${String(holder.id)}' / 'task new … --priority-after ${String(holder.id)}'.`,
      );
    }
    return value;
  }
  const anchorId = "before" in place ? place.before : place.after;
  if (anchorId === id)
    throw new PriorityError(
      `${taskMark(anchorId)} cannot be placed next to itself.`,
    );
  const anchor = tasks.find((one) => one.id === anchorId);
  if (anchor === undefined || anchor.priority === undefined)
    throw new PriorityError(
      `${taskMark(anchorId)} is not an open task: there is no place next to it.`,
    );
  const value = anchor.priority;
  const at = others.indexOf(value);
  return "before" in place
    ? between(value, others[at + 1])
    : between(others[at - 1], value);
}
