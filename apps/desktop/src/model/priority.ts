/**
 * Task priority (`docs/orchestrator.md`, "Priority: the one order"): every open task has
 * one, a real number, unique among the open tasks. Higher goes first —
 * the run queue (whose agent starts next), the checks that walk the tasks
 * and every list and the graph's roots all read the open tasks in
 * descending priority (`priorityOrder`). Nothing else orders them.
 */

/** A task as priority reads it. */
export interface Prioritized {
  readonly id: number;
  readonly priority?: number;
  readonly done?: unknown;
}

/** Where a priority goes: a value, or just ahead of / behind an open task. */
export type PriorityPlace =
  | { readonly value: number }
  | { readonly before: number }
  | { readonly after: number };

/** A refusal about priority, said to the caller as it is. */
export class PriorityError extends Error {}

/** `3`, `2.5`: a priority as it is shown and typed. */
export function priorityWords(value: number): string {
  return String(value);
}

/**
 * The open tasks' ids, highest priority first. A task without one (only
 * while a file is being migrated) goes last, by id; equal ones (never
 * stored) by id.
 */
export function priorityOrder(tasks: readonly Prioritized[]): number[] {
  return tasks
    .filter((one) => one.done === undefined)
    .sort(
      (a, b) =>
        (b.priority ?? -Infinity) - (a.priority ?? -Infinity) || a.id - b.id,
    )
    .map((one) => one.id);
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
    .filter(
      (one) =>
        one.done === undefined &&
        one.id !== except &&
        one.priority !== undefined,
    )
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
    const holder = tasks.find(
      (one) =>
        one.done === undefined && one.id !== id && one.priority === value,
    );
    if (holder !== undefined) {
      const at = others.indexOf(value);
      const above = between(value, others[at + 1]);
      const below = between(others[at - 1], value);
      throw new PriorityError(
        `priority ${priorityWords(value)} is %${String(holder.id)}'s: priorities are unique among open tasks. Free next to it: ${priorityWords(above)} (just above %${String(holder.id)}) or ${priorityWords(below)} (just below), or 'task priority ${id === undefined ? "<t>" : String(id)} --before ${String(holder.id)}' / '--after ${String(holder.id)}'.`,
      );
    }
    return value;
  }
  const anchorId = "before" in place ? place.before : place.after;
  if (anchorId === id)
    throw new PriorityError(
      `%${String(anchorId)} cannot be placed next to itself.`,
    );
  const anchor = tasks.find((one) => one.id === anchorId);
  if (
    anchor === undefined ||
    anchor.done !== undefined ||
    anchor.priority === undefined
  )
    throw new PriorityError(
      `%${String(anchorId)} is not an open task: there is no place next to it.`,
    );
  const value = anchor.priority;
  const at = others.indexOf(value);
  return "before" in place
    ? between(value, others[at + 1])
    : between(others[at - 1], value);
}

/**
 * Priorities for the open tasks that have none, in `legacy` order (an old
 * file's run-queue list, then by id): below every one that has a value.
 * The tasks that have one keep it.
 */
export function withPriorities<T extends Prioritized>(
  tasks: readonly T[],
  legacy: readonly number[],
): T[] {
  const missing = tasks.filter(
    (one) => one.done === undefined && one.priority === undefined,
  );
  if (missing.length === 0) return [...tasks];
  const place = new Map(legacy.map((id, at) => [id, at]));
  missing.sort(
    (a, b) =>
      (place.get(a.id) ?? legacy.length) - (place.get(b.id) ?? legacy.length) ||
      a.id - b.id,
  );
  const values = openValues(tasks, undefined);
  let next =
    values.length === 0 ? missing.length : Math.floor(Math.min(...values)) - 1;
  const given = new Map<number, number>();
  for (const one of missing) given.set(one.id, next--);
  return tasks.map((one) =>
    given.has(one.id) ? { ...one, priority: given.get(one.id)! } : one,
  );
}
