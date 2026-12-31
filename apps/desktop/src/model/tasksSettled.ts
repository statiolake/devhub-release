/** The tasks file as the store holds it after any write (`settled`). */

import type { TaskId } from "./ids.js";
import { escalationRef } from "./raised.js";
import { rowsStanding } from "./row.js";
import {
  closedAt,
  TASK_CLOSED_NOTE,
  withdrawEscalation,
  type Escalation,
  requireEscalationTask,
  isUnsettled,
} from "./escalations.js";
import { latestMoment, type TasksFile, type ToldTasks } from "./tasksFile.js";
import { isTaskRef, type NodeRef } from "./plan.js";
import { CLOSED_ESCALATIONS_KEPT } from "./escalationRules.js";
import { applyPrecedence } from "./forMaster.js";
import { withAgentsNow } from "./resumedAgents.js";
import { withGatesFreed, withoutEmptyGates, withTask } from "./tasksPlan.js";
import {
  keptTroubles,
  onTasks,
  troubleOpen,
  troubleTaskTitle,
  type Trouble,
  troubleTaskId,
} from "./troubles.js";

/**
 * `file` without the closed escalations past the last
 * `CLOSED_ESCALATIONS_KEPT`, but for those whose answer the main leader is
 * still owed (`Escalation.leaderCopy`).
 */
function withoutClosed(file: TasksFile): {
  readonly file: TasksFile;
  readonly closed: readonly Escalation[];
} {
  const closedOnes = file.escalations
    .filter((one) => closedAt(one) !== undefined)
    .sort((a, b) => closedAt(b)! - closedAt(a)! || b.number - a.number);
  const kept = new Set(
    closedOnes.slice(0, CLOSED_ESCALATIONS_KEPT).map((one) => one.id),
  );
  const closed = closedOnes.filter(
    (one) => !kept.has(one.id) && one.leaderCopy === undefined,
  );
  if (closed.length === 0) return { file, closed };
  const gone = new Set(closed.map((one) => one.id));
  return {
    closed,
    file: {
      ...file,
      escalations: file.escalations.filter((one) => !gone.has(one.id)),
    },
  };
}

/**
 * `file` without the tasks `gone`: each takes its edges and its place in
 * the queue with it — an edge from it is satisfied, one into it ends at
 * something no longer held.
 */
export function withoutTasks(
  file: TasksFile,
  gone: ReadonlySet<TaskId>,
): TasksFile {
  if (gone.size === 0) return file;
  const held = (ref: NodeRef) => !isTaskRef(ref) || !gone.has(ref.id);
  return {
    ...file,
    tasks: file.tasks.filter((one) => !gone.has(one.id)),
    edges: file.edges.filter((edge) => held(edge.from) && held(edge.to)),
  };
}

export function withTrouble(file: TasksFile, next: Trouble): TasksFile {
  return {
    ...file,
    troubles: keptTroubles(
      file.troubles.map((one) => (one.id === next.id ? next : one)),
    ),
  };
}

/**
 * Trouble `one` put on a tracking task of its own made in `file`, naming the
 * task it came from (DevHub's own about none names none).
 */
export function separated(
  file: TasksFile,
  one: Trouble,
  now: number,
): { readonly file: TasksFile; readonly trouble: Trouble } {
  const made = withTask(
    file,
    { title: troubleTaskTitle(one), tracking: true },
    now,
  );
  const aboutId = troubleTaskId(one);
  return {
    file: made.file,
    trouble: {
      ...one,
      blocking: false,
      taskId: made.id,
      ...(aboutId === undefined ? {} : { aboutId }),
    },
  };
}

/**
 * Open trouble `one` once tasks `ids` close, put back in `file`: what DevHub
 * raised, on one of them or for a condition of one, is about that task alone
 * and closes with it (`over`); one on several tasks (`Trouble.taskIds`) stays
 * on the others, and is over with the last. What an agent reported means
 * something without the task (docs/orchestrator.md, "困りごと"): it goes to a
 * task of its own, as `trouble separate` puts it, and stays until the master
 * handles it.
 */
function withTroubleLeft(
  file: TasksFile,
  one: Trouble,
  ids: ReadonlySet<TaskId>,
  now: number,
): TasksFile {
  const over = { ...one, handled: { at: now, how: "over" as const } };
  const about = one.condition?.subject;
  if (about?.kind === "task" && ids.has(about.id))
    return withTrouble(file, over);
  if (one.taskIds !== undefined) {
    const left = one.taskIds.filter((id) => !ids.has(id));
    const resting = (one.restingIds ?? []).filter((id) => !ids.has(id));
    return left.length === one.taskIds.length &&
      resting.length === (one.restingIds ?? []).length
      ? file
      : withTrouble(file, onTasks(one, left, resting) ?? over);
  }
  if (one.taskId === undefined || !ids.has(one.taskId)) return file;
  if (one.origin === "devhub") return withTrouble(file, over);
  const apart = separated(file, one, now);
  return withTrouble(apart.file, {
    ...apart.trouble,
    moved: { at: now, by: { kind: "devhub" }, reason: "タスクが閉じた" },
  });
}

/**
 * `file` with what is open on tasks `ids`, about to close, settled in the same
 * write: the one rule of what a task done or dropped takes with it.
 */
export function withTasksClosed(
  file: TasksFile,
  ids: ReadonlySet<TaskId>,
  now: number,
): TasksFile {
  const withdrawn: TasksFile = {
    ...file,
    escalations: file.escalations.map((one) =>
      ids.has(one.taskId) && isUnsettled(one)
        ? withdrawEscalation(one, TASK_CLOSED_NOTE, now)
        : one,
    ),
  };
  return file.troubles
    .filter(troubleOpen)
    .reduce((made, one) => withTroubleLeft(made, one, ids, now), withdrawn);
}

function withoutClosedRows(file: TasksFile): TasksFile {
  const rows = rowsStanding(file.rows, file.tasks);
  return rows.length === file.rows.length ? file : { ...file, rows };
}

/**
 * When a write held what it outranked (`applyPrecedence`): the latest moment
 * the file records, for a hold names no time of its own.
 */
function precedenceMoment(file: TasksFile): number {
  return Math.max(
    latestMoment(file),
    ...file.escalations.map((one) => one.createdAt),
    ...file.troubles.map((one) => one.at),
  );
}

/**
 * `file`, a write over `before`, as the store holds it, with the lines the
 * precedence said. `closedAt`: when it closed a task.
 */
export function settled(
  file: TasksFile,
  before: TasksFile,
  closedAt = 0,
): ToldTasks {
  file = withAgentsNow(file);
  for (const one of file.escalations)
    requireEscalationTask(one.taskId, escalationRef(one.number));
  const ordered = applyPrecedence(file, precedenceMoment(file));
  file = ordered.file;
  const now = Math.max(latestMoment(file), closedAt);
  // What frees a gate is a task closed or a gate met: the latest of either.
  const next = withGatesFreed(
    withoutEmptyGates(file, now),
    before,
    Math.max(now, file.emptiedGates.at(-1)?.at ?? 0),
  );
  return {
    file: withoutClosedRows(withoutClosed(next).file),
    said: ordered.said,
  };
}
