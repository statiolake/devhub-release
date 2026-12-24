/**
 * What stands on a task for the master (`docs/orchestrator.md`, "What
 * stands on a task: one, the strongest"): **at most one thing, ever** —
 * one escalation (a CLI's permission prompt included) or one trouble,
 * never two, and the draft kept for what waits (「権限プロンプトがある
 * からエスカレの下書きの構造は維持してね」).
 *
 * **The order** (`PRECEDENCE`, `precedes`), the one place it is said:
 *
 * 1. **A trouble** (「不具合はエスカレより強いんでエスカレ踏み潰して出して
 *    いい」): DevHub is wrong about the task, and nothing it would show
 *    there can be trusted until the person has handled it.
 * 2. **A member's live request** (`isLiveRequest`: what DevHub raised on a
 *    live condition of the member's — a CLI's permission prompt or
 *    question, a usage limit, a `browser ask`, a question about a secret,
 *    a question the leader
 *    forwards): the member is stopped on it now, and nothing moves until
 *    the person answers; it cannot wait as a draft the way an ask can.
 * 3. **Any other escalation** (an agent's or the leader's ask: a question,
 *    a step's `approval`, `done`, `suppress_event`): it was raised as a
 *    draft and can wait as one.
 *
 * Of two of one rank, **the older** (the lower number) stands. Everything
 * else on the task waits:
 *
 * - **What is shown and outranked is held** (`applyPrecedence`, every
 *   write of the store and on load): pending on the board or in the
 *   leader's screening, any kind and raiser, it goes back to the task's
 *   draft (`holdEscalation`), kept as it was, told to nobody — the way troubles
 *   displaced one when they were handled inside the escalations (the
 *   owner: 「今まで不具合についてエスカレの枠組みの中で扱ってたときは「下書き
 *   として…」みたいなこと言ってたじゃん。エスカレ外を明確化しつつこれと同じ
 *   扱いをやってほしいってだけ。」). A live request raised where one already
 *   stands is held at once, the same way. The re-check does not take a
 *   draft.
 * - **It comes back by the draft's promotion** once nothing stands on the
 *   task, if a draft may be shown then by the rules every draft is shown
 *   by (`ShownEscalations.promoteDrafts`) — of several drafts, in this same order: a
 *   member's to the leader's screening again, any other to the board, its
 *   hour from then.
 * - **Its member running** still overrides it as it did while shown: what
 *   stands for no condition it can read (an agent's words: not
 *   `standsForCondition`) is withdrawn, shown or held, its raiser told as
 *   ever; what stands for a condition goes when that reads false.
 * - **Under a trouble, what is on its way waits too**: an agent's raise
 *   is the task's draft; DevHub's is not raised (its condition read again
 *   each pass).
 *
 * A trouble the person said they know of (`Trouble.seen`) is before them no
 * more, so it stands on no task here: nothing is held back for it.
 *
 * A report counts on the task it is on (`Trouble.taskId`): a blocking
 * one on the task with the problem; a separate one on its own task, never
 * on the task it came from (`about`).
 *
 * `forMaster` is the one answer to "what stands on this task for the
 * master": the judgment, the board, the popover, the task's page, the
 * Sidebar's count and the CLI's listings read it (the window through the
 * wire, and `whatStands` on the wire's own shapes).
 *
 * Pure.
 */

import { type Condition, sameCondition } from "./condition.js";
import { type Raised, raisedRef, escalationRef } from "./raised.js";
import { taskMark, type TaskId } from "./orchestrationIds.js";
import { troubleOn, troubleOpen, type Trouble } from "./troubles.js";
import {
  escalationState,
  holdEscalation,
  isDraft,
  isHeld,
  isOpen,
  isPending,
  standsForCondition,
  type Escalation,
  standsFor,
} from "./escalations.js";
import type { TasksFile } from "./tasksFile.js";

/** What stands on a task for the master: one trouble, or else one escalation. */
export interface Stands<E, B> {
  /** The trouble that stands, alone: at most one (the oldest open). */
  readonly troubles: readonly B[];
  /** The escalation shown (or in screening): at most one, none while a trouble stands. */
  readonly escalations: readonly E[];
}

/**
 * The ranks of what may stand on a task, the stronger first (see the
 * module): a trouble, a member's live request, any other escalation.
 */
export const PRECEDENCE = ["trouble", "live", "ask"] as const;

/** A rank of `PRECEDENCE`. */
export type Rank = (typeof PRECEDENCE)[number];

/**
 * Whether `one` is a member's live request: DevHub raised it on a live
 * condition (`Escalation.condition`: a CLI's prompt or question, a usage
 * limit, a `browser ask`, a question the leader forwards).
 */
export function isLiveRequest(one: Pick<Escalation, "condition">): boolean {
  return one.condition !== undefined;
}

/** The rank of escalation `one` (`PRECEDENCE`). */
export function rankOf(one: Pick<Escalation, "condition">): Rank {
  return isLiveRequest(one) ? "live" : "ask";
}

/**
 * The order on a task's escalations, the stronger first: by rank
 * (`PRECEDENCE`), then the older (the lower number). A comparator.
 */
export function precedes(
  a: Pick<Escalation, "id" | "condition">,
  b: Pick<Escalation, "id" | "condition">,
): number {
  return (
    PRECEDENCE.indexOf(rankOf(a)) - PRECEDENCE.indexOf(rankOf(b)) || a.id - b.id
  );
}

/**
 * The precedence, on any shapes (the store's records, the wire's): of a
 * task's pending `escalations` (the stronger first) and open `troubles`
 * (oldest first), the first trouble alone when there is one the person has not
 * seen (`Trouble.seen`), else the first escalation — never both, never two.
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

/**
 * What stands on task `taskId` for the master, of `escalations` and
 * `reports` (anyone's: those on the task are read): its oldest open trouble
 * report (`troubleOpen`), else the strongest of its pending escalations
 * (`isPending`: on the board, or in the leader's screening — never a
 * draft, never closed; `precedes`).
 */
export function forMaster(
  taskId: TaskId,
  escalations: readonly Escalation[],
  reports: readonly Trouble[],
): Stands<Escalation, Trouble> {
  return whatStands(
    escalations
      .filter((one) => one.taskId === taskId && isPending(one))
      .sort(precedes),
    reports
      .filter((one) => troubleOn(one, taskId) && troubleOpen(one))
      .sort((a, b) => a.id - b.id),
  );
}

/**
 * The open reports on task `taskId`, of `reports`: the one that stands before
 * the person, then those they said they know of, which still stop the task.
 */
export function openTroublesOn(
  taskId: TaskId,
  reports: readonly Trouble[],
): readonly Trouble[] {
  return [
    ...forMaster(taskId, [], reports).troubles,
    ...reports.filter(
      (one) =>
        troubleOn(one, taskId) && troubleOpen(one) && one.seen !== undefined,
    ),
  ];
}

/**
 * Of a task's `escalations`, those that are shown: its past ones, and the one
 * that stands before the person (`stands`). Never a draft.
 */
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
 * Whether what stands waits on the master's answer now (回答待ち: the
 * task's state, the board's grouping, its header and the Sidebar's
 * count): a trouble, or an escalation on the board (one in the
 * leader's screening is the leader's yet).
 */
export function awaitsMaster(stands: Stands<Escalation, Trouble>): boolean {
  return stands.troubles.length > 0 || stands.escalations.some(isOpen);
}

/**
 * Of a task's `escalations`, the one that is not before the person yet: the
 * one in screening, else its first draft (`precedes`); undefined: none is.
 */
export function unshownOf(
  escalations: readonly Escalation[],
): Escalation | undefined {
  return (
    escalations.find((one) => escalationState(one) === "screening") ??
    escalations.filter(isDraft).sort(precedes)[0]
  );
}

/** Whether anything stands at all: the task's slot is taken (a draft waits). */
export function standsAny(stands: Stands<unknown, unknown>): boolean {
  return stands.troubles.length > 0 || stands.escalations.length > 0;
}

/** What overrides an escalation on its task (the precedence rule, above). */
export type Override =
  /** Something stronger stands on the task: a pending one is held, back to its draft. */
  | { readonly by: "held"; readonly under: Raised }
  /** Its member running: the kinds whose premise a run changes, withdrawn. */
  | { readonly by: "running" };

/** The note on an escalation its member running withdrew (its past, `escalation show`). */
export const RUNNING_NOTE = "メンバーが動き出したので取り下げ";

/**
 * The note on what stood for a condition withdrawn once the condition read
 * false (principle 1, "Level": its past, `escalation show`).
 */
export const CONDITION_GONE_NOTE =
  "上げたときの条件がもう成り立たないので取り下げ";

/**
 * What stands on task `taskId` of `on` that outranks pending escalation
 * `one` there (`forMaster`): the trouble, or the stronger escalation;
 * undefined when `one` is what stands.
 */
function outranking(
  one: Escalation,
  on: {
    readonly escalations: readonly Escalation[];
    readonly troubles: readonly Trouble[];
  },
): Raised | undefined {
  const stands = forMaster(one.taskId, on.escalations, on.troubles);
  const trouble = stands.troubles[0];
  if (trouble !== undefined) return { kind: "trouble", id: trouble.id };
  const first = stands.escalations[0];
  return first === undefined || first.id === one.id
    ? undefined
    : { kind: "escalation", id: first.id };
}

/**
 * What overrides escalation `one` on its task now — pending, or held
 * (`isHeld`) — given the task's escalations and reports (any: those on
 * its task are read) and whether its member runs; undefined: it stands
 * (or, held, waits). Running first: what a run withdraws shown it
 * withdraws held.
 */
export function overrideOf(
  one: Escalation,
  on: {
    readonly escalations: readonly Escalation[];
    readonly troubles: readonly Trouble[];
    readonly running: boolean;
  },
): Override | undefined {
  if (!isPending(one) && !isHeld(one)) return undefined;
  if (on.running && !standsForCondition(one)) return { by: "running" };
  if (!isPending(one)) return undefined;
  const under = outranking(one, on);
  return under === undefined ? undefined : { by: "held", under };
}

/**
 * The open trouble that stands on task `taskId` of `file` and keeps
 * anything else from being shown there (DevHub's raise is not made; an
 * escalation is held, a draft not shown), if any.
 */
export function overridingTrouble(
  file: Pick<TasksFile, "troubles">,
  taskId: TaskId,
): Trouble | undefined {
  return forMaster(taskId, [], file.troubles).troubles[0];
}

/**
 * `file` with the precedence applied: each escalation pending on a task
 * where something stronger stands (`overrideOf`, its member set aside)
 * put back to the task's draft (`holdEscalation`), each said; nobody is
 * told. Applied by the store on every write (`TaskStore`'s `#settled`)
 * and on load, so the store never holds two things standing on a task.
 * It is shown again by the draft's promotion once nothing stands there.
 */
export function applyPrecedence(
  file: TasksFile,
  now: number,
): { readonly file: TasksFile; readonly said: readonly string[] } {
  const said: string[] = [];
  const on = { escalations: file.escalations, troubles: file.troubles };
  const escalations = file.escalations.map((one) => {
    if (!isPending(one)) return one;
    const under = outranking(one, on);
    if (under === undefined) return one;
    said.push(
      `${escalationRef(one.id)}「${one.title}」 (${one.kind}) on ${taskMark(one.taskId)} was put back to its task's draft: ${raisedRef(under)} stands on that task, and a task shows one thing at a time; it is shown again once that is over.`,
    );
    return holdEscalation(one, under, now);
  });
  return said.length === 0
    ? { file, said }
    : { file: { ...file, escalations }, said };
}

/**
 * Whether an escalation or a report stands for `condition` now, of
 * `escalations` and `troubles`: before the person already, and not raised
 * twice. Not a hold: what else is told about its subject is `judge`'s.
 */
export function raisedFor(
  condition: Condition,
  escalations: readonly Escalation[],
  troubles: readonly Trouble[],
): boolean {
  return (
    escalations.some((one) => standsFor(one, condition)) ||
    troubles.some(
      (one) =>
        troubleOpen(one) &&
        one.condition !== undefined &&
        sameCondition(one.condition, condition),
    )
  );
}
