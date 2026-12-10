/**
 * What stands on a task for the master (`docs/orchestrator.md`, "What
 * stands on a task: one, the strongest"): **never an escalation and a bug
 * report both** (the owner: 「不具合はエスカレより強いんでエスカレ踏み潰して
 * 出していい。そのへんは今までのルールと同じ。２つ出る状況はおかしい。」).
 *
 * **The precedence rule** is the one DevHub already applied when something
 * stronger stands on a task than its escalation — its member running
 * (「メンバーが動いているときにエスカレが上がっているという状況を不整合と
 * して排除します」) — with a bug report as the strongest:
 *
 * - **What is shown gives way**: an escalation shown on a task where
 *   something stronger stands is withdrawn into the past, its note saying
 *   why (`overrideNote`), its raiser told to raise it again if it still
 *   needs the master; DevHub's own is told to nobody — its rule raises it
 *   again while its condition holds. Closed, it never comes back by
 *   itself.
 * - **What is on its way meanwhile waits**: an agent's raise is the
 *   task's draft, not shown while the stronger thing stands; DevHub's is
 *   not raised (its condition is read again each pass, and raised once
 *   nothing stronger stands).
 * - **Running** overrides the kinds whose premise a run changes (not
 *   `KindCard.standsWhileRunning`), shown or in the leader's screening.
 *   **An open bug report on the task** overrides every kind shown to the
 *   master — the member's live requests included, which stay where they
 *   are (the CLI's prompt in its conversation, the `browser ask` in the
 *   browser) and are raised again by their rule once the report is
 *   handled; a member's escalation in the leader's screening is not
 *   before the master yet: it waits, its screening not given while the
 *   report stands (a report about that very screening is tried again by
 *   its 「再試行」).
 *
 * A report counts on the task it is on (`BugReport.taskId`): a blocking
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

import { bugOpen, bugRef, type BugReport } from "./bugReports.js";
import {
  KIND_CARDS,
  isDraft,
  isOpen,
  isPending,
  withdrawEscalation,
  type Escalation,
} from "./escalations.js";
import type { TasksFile } from "./tasks.js";

/** What stands on a task for the master: its open bug reports, or else its escalations. */
export interface Stands<E, B> {
  /** Its open bug reports: when there is one, they alone stand. */
  readonly bugs: readonly B[];
  /** Its escalations shown (or in screening): none while a bug report stands. */
  readonly escalations: readonly E[];
}

/**
 * The precedence, on any shapes (the store's records, the wire's): of a
 * task's open `escalations` and open `bugs`, the bug reports alone when
 * there is one, else the escalations — never both.
 */
export function whatStands<E, B>(
  escalations: readonly E[],
  bugs: readonly B[],
): Stands<E, B> {
  return bugs.length > 0 ? { bugs, escalations: [] } : { bugs, escalations };
}

/**
 * What stands on task `taskId` for the master, of `escalations` and
 * `reports` (anyone's: those on the task are read): its open bug reports
 * (`bugOpen`), else its pending escalations (`isPending`: on the board, or
 * in the leader's screening — never a draft, never closed).
 */
export function forMaster(
  taskId: number,
  escalations: readonly Escalation[],
  reports: readonly BugReport[],
): Stands<Escalation, BugReport> {
  return whatStands(
    escalations.filter((one) => one.taskId === taskId && isPending(one)),
    reports.filter((one) => one.taskId === taskId && bugOpen(one)),
  );
}

/**
 * Whether what stands waits on the master's answer now (回答待ち: the
 * task's state, the board's grouping, its header and the Sidebar's
 * count): a bug report, or an escalation on the board (one in the
 * leader's screening is the leader's yet).
 */
export function awaitsMaster(stands: Stands<Escalation, BugReport>): boolean {
  return stands.bugs.length > 0 || stands.escalations.some(isOpen);
}

/** Whether anything stands at all: the task's slot is taken (a draft waits). */
export function standsAny(stands: Stands<unknown, unknown>): boolean {
  return stands.bugs.length > 0 || stands.escalations.length > 0;
}

/** What overrides an escalation on its task (the precedence rule, above). */
export type Override =
  /** An open bug report on the task: the strongest, every kind. */
  | { readonly by: "bug"; readonly bug: number }
  /** Its member running: the kinds whose premise a run changes. */
  | { readonly by: "running" };

/**
 * What overrides pending escalation `one` on its task now, given what
 * stands there (`bugs`: the task's reports, any) and whether its member
 * runs; undefined: it stands (or, in screening under a bug report, waits).
 */
export function overrideOf(
  one: Escalation,
  on: { readonly bugs: readonly BugReport[]; readonly running: boolean },
): Override | undefined {
  if (!isPending(one)) return undefined;
  const bug = on.bugs.find(
    (each) => each.taskId === one.taskId && bugOpen(each),
  );
  if (bug !== undefined && isOpen(one)) return { by: "bug", bug: bug.id };
  if (on.running && KIND_CARDS[one.kind].standsWhileRunning !== true)
    return { by: "running" };
  return undefined;
}

/** The note an escalation withdrawn by `override` carries (its past, `escalation show`). */
export function overrideNote(override: Override): string {
  return override.by === "bug"
    ? `不具合報告 ${bugRef(override.bug)} が立ったので取り下げ`
    : "メンバーが動き出したので取り下げ";
}

/**
 * The open bug report that keeps anything else from being raised on task
 * `taskId` of `file` (DevHub's raise is not made; an agent's draft is not
 * shown), if any.
 */
export function overridingBug(
  file: Pick<TasksFile, "bugReports">,
  taskId: number,
): BugReport | undefined {
  return forMaster(taskId, [], file.bugReports ?? []).bugs[0];
}

/**
 * `file` with the precedence applied once, on load: each escalation
 * shown on a task where a bug report stands withdrawn (`overrideNote`),
 * each said. Its raiser is not told from here: it raises it again if it
 * still needs the master; DevHub's own rule raises its own again once the
 * report is handled. A draft, or one in the leader's screening, is left
 * as it is: it waits.
 */
export function withPrecedence(
  file: TasksFile,
  now: number,
): { readonly file: TasksFile; readonly said: readonly string[] } {
  const said: string[] = [];
  const escalations = file.escalations.map((one) => {
    if (isDraft(one)) return one;
    const override = overrideOf(one, {
      bugs: file.bugReports ?? [],
      running: false,
    });
    if (override?.by !== "bug") return one;
    said.push(
      `!${String(one.id)}「${one.title}」 on %${String(one.taskId)} was withdrawn: ${bugRef(override.bug)} stands on that task, and a bug report overrides an escalation there (never both); its raiser raises it again if it still needs the master.`,
    );
    return withdrawEscalation(one, overrideNote(override), now);
  });
  return said.length === 0
    ? { file, said }
    : { file: { ...file, escalations }, said };
}
