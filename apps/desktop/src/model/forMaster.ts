/**
 * What stands on a task for the master, and what is held back for it
 * (`docs/orchestrator.md`, "What stands on a task: one, the strongest").
 *
 * A trouble the person said they know of (`Trouble.seen`) is before them no
 * more, so it stands on no task here: nothing is held back for it.
 *
 * Pure.
 */

import { taskMark } from "./orchestrationNumbers.js";
import type { TaskMoment } from "./taskMoment.js";
import { type Condition } from "./condition.js";
import {
  type Raised,
  type RaisedLabel,
  escalationTag,
  raisedRef,
} from "./raised.js";
import type { TaskId } from "./ids.js";
import {
  troubleOn,
  troubleOpen,
  type Trouble,
  troubleStandsFor,
} from "./troubles.js";
import {
  holdEscalation,
  isDraft,
  isOpen,
  isPending,
  standsForCondition,
  type Escalation,
  standsFor,
  isAsked,
  isScreened,
} from "./escalations.js";
import {
  type TasksFile,
  escalationsTold,
  type ToldTasks,
} from "./tasksFile.js";

export interface Stands<E, B> {
  /** The oldest open one, if any. */
  readonly troubles: readonly B[];
  /** The one shown, or in screening; none while a trouble stands. */
  readonly escalations: readonly E[];
}

export const PRECEDENCE = ["trouble", "live", "ask"] as const;

export type Rank = (typeof PRECEDENCE)[number];

export function isLiveRequest(one: Pick<Escalation, "condition">): boolean {
  return one.condition !== undefined;
}

export function rankOf(one: Pick<Escalation, "condition">): Rank {
  return isLiveRequest(one) ? "live" : "ask";
}

/** Of two of one rank, the older (the lower number). */
export function precedes(
  a: Pick<Escalation, "number" | "condition">,
  b: Pick<Escalation, "number" | "condition">,
): number {
  return (
    PRECEDENCE.indexOf(rankOf(a)) - PRECEDENCE.indexOf(rankOf(b)) ||
    a.number - b.number
  );
}

/**
 * On any shapes (the store's records, the wire's): of a task's pending
 * `escalations` (the stronger first) and open `troubles` (oldest first).
 */
export function whatStands<E, B extends Pick<Trouble, "seen">>(
  escalations: readonly E[],
  troubles: readonly B[],
): Stands<E, B> {
  const unseen = troubles.filter((one) => one.seen === undefined).slice(0, 1);
  return unseen.length > 0
    ? { troubles: unseen, escalations: [] }
    : { troubles: [], escalations: escalations.slice(0, 1) };
}

/** `escalations` and `reports` may be anyone's: those on the task are read. */
export function forMaster(
  taskId: TaskId,
  escalations: readonly Escalation[],
  reports: readonly Trouble[],
): Stands<Escalation, Trouble> {
  return whatStands(
    escalations
      .filter((one) => one.taskId === taskId && isPending(one))
      .sort(precedes),
    openOn(taskId, reports).sort((a, b) => a.number - b.number),
  );
}

function openOn(taskId: TaskId, reports: readonly Trouble[]): Trouble[] {
  return reports.filter((one) => troubleOn(one, taskId) && troubleOpen(one));
}

/**
 * The one that stands before the person, then those they said they know of,
 * which still stop the task.
 */
export function openTroublesOn(
  taskId: TaskId,
  reports: readonly Trouble[],
): readonly Trouble[] {
  return [
    ...forMaster(taskId, [], reports).troubles,
    ...openOn(taskId, reports).filter((one) => one.seen !== undefined),
  ];
}

/** A task's past ones, and the one that stands before the person. */
export function escalationsShown(
  escalations: readonly Escalation[],
  stands: Stands<Escalation, Trouble>,
): readonly Escalation[] {
  return escalations.filter(
    (one) =>
      !isDraft(one) && (!isOpen(one) || stands.escalations.includes(one)),
  );
}

/**
 * 回答待ち: the task's state, the board's grouping, its header and the
 * Sidebar's count. One in the leader's screening is the leader's yet.
 */
export function awaitsMaster(stands: Stands<Escalation, Trouble>): boolean {
  return stands.troubles.length > 0 || stands.escalations.some(isOpen);
}

/** The one in screening, else its first draft. */
export function unshownOf(
  escalations: readonly Escalation[],
): Escalation | undefined {
  return (
    escalations.find((one) => isScreened(one)) ??
    escalations.filter(isDraft).sort(precedes)[0]
  );
}

/** The task's slot is taken: a draft waits. */
export function standsAny(stands: Stands<unknown, unknown>): boolean {
  return stands.troubles.length > 0 || stands.escalations.length > 0;
}

export type Override =
  /** Something stronger stands on the task: it goes back to its draft. */
  | { readonly kind: "held"; readonly under: Raised }
  | { readonly kind: "running" };

/** The note on an escalation that its member running withdrew. */
export const RUNNING_NOTE = "メンバーが動き出したので取り下げ";

/** The note on what is withdrawn once its condition reads false (`ShownEscalations.closeGone`). */
export const CONDITION_GONE_NOTE =
  "上げたときの条件がもう成り立たないので取り下げ";

function outranking(
  one: Escalation,
  on: Pick<TaskMoment, "escalations" | "troubles">,
): { readonly under: Raised; readonly label: RaisedLabel } | undefined {
  const stands = forMaster(one.taskId, on.escalations, on.troubles);
  const trouble = stands.troubles[0];
  if (trouble !== undefined)
    return {
      under: { kind: "trouble", id: trouble.id },
      label: { kind: "trouble", number: trouble.number },
    };
  const first = stands.escalations[0];
  return first === undefined || first.id === one.id
    ? undefined
    : {
        under: { kind: "escalation", id: first.id },
        label: { kind: "escalation", number: first.number },
      };
}

/**
 * Of one pending, or held. Undefined: it stands (or, held, waits). Running
 * first: what a run withdraws shown it withdraws held.
 */
export function overrideOf(
  one: Escalation,
  on: Pick<TaskMoment, "escalations" | "troubles" | "running">,
): Override | undefined {
  if (!isAsked(one)) return undefined;
  if (on.running && !standsForCondition(one)) return { kind: "running" };
  if (!isPending(one)) return undefined;
  const over = outranking(one, on);
  return over === undefined ? undefined : { kind: "held", under: over.under };
}

/**
 * The trouble that stands on the task: DevHub's raise is not made there, an
 * escalation is held, a draft not shown.
 */
export function overridingTrouble(
  file: Pick<TasksFile, "troubles">,
  taskId: TaskId,
): Trouble | undefined {
  return forMaster(taskId, [], file.troubles).troubles[0];
}

/**
 * Each escalation put back is said; nobody is told. Applied by the store on
 * every write (`TaskStore`'s `#settled`) and on load, so the store never holds
 * two things standing on a task.
 */
export function applyPrecedence(file: TasksFile, now: number): ToldTasks {
  const said: string[] = [];
  const on = { escalations: file.escalations, troubles: file.troubles };
  const escalations = file.escalations.map((one) => {
    if (!isPending(one)) return one;
    const over = outranking(one, on);
    if (over === undefined) return one;
    const task = file.tasks.find(({ id }) => id === one.taskId);
    said.push(
      `${escalationTag(one)} (${one.kind})${task === undefined ? "" : ` on ${taskMark(task.number)}`} was put back to its task's draft: ${raisedRef(over.label)} stands on that task, and a task shows one thing at a time; it is shown again once that is over.`,
    );
    return holdEscalation(one, over.under, now);
  });
  return escalationsTold(file, escalations, said);
}

/**
 * Whether the person is asked about it already, so it is not raised twice. Not
 * a hold: what else is told about its subject is `judge`'s.
 */
export function raisedFor(
  condition: Condition,
  escalations: readonly Escalation[],
  troubles: readonly Trouble[],
): boolean {
  return (
    escalations.some((one) => standsFor(one, condition)) ||
    troubles.some((one) => troubleStandsFor(one, condition))
  );
}
