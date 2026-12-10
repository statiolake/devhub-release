/**
 * Bug reports (`docs/orchestrator.md`, "Bug reports"): **a report that
 * DevHub is wrong** — not an escalation. Their own store
 * (`TasksFile.bugReports`), their own numbers (`bug N`, `devhub:bug/N`),
 * no draft, no screening, no hour, no slot: a task may hold any number of
 * them. **Stronger than an escalation** (`model/forMaster.ts`): never
 * beside one — raised on a task, it overrides what is shown there
 * (withdrawn, as its member running would), and nothing else is shown
 * on the task while it stands.
 *
 * - **Blocking** (`blocking`): on the task with the problem, its error
 *   state — nothing is told about the task and no rung moves while it
 *   stands (`judge`). The ladder's master rung raises one by rule
 *   (`origin: "rule"`, its `condition` the event's); an agent that cannot
 *   go on raises one with `--blocking`; DevHub raises one when it could not
 *   correct a member (an interrupt or a wait check that failed, words its
 *   CLI never took).
 * - **Separate**: on a task of its own (`Task.tracking`), naming the task
 *   it came from (`about`): the work goes on. An agent's report is
 *   separate by default; a task-less event's master rung is one too.
 * - **It ends only by the person** (`handled`): never by its member
 *   running, by its condition read false, or by a timer. A separate
 *   report's task closes when the report is handled, never before (#172).
 *
 * Pure: no clock (every operation is handed `now`), no I/O.
 */

import type { Condition } from "./standing.js";

/** Who raised it: the ladder's master rung, an agent (`devhub --tell bug`), or DevHub on a failure it saw. */
export type BugReportOrigin = "rule" | "agent" | "devhub";

/**
 * How the person handled it: the report's special actions, each carried out
 * in main by rule, as an escalation's special buttons are (`KIND_CARDS`).
 * The master's words about a report are none of these: they go by its
 * task's own bar, to whoever receives the master's words for that task, as
 * any instruction does.
 * - `retry` 「再試行」 (a report with something to try again,
 *   `bugRetries`): the event nobody resolved is read again and, still
 *   holding, told again from its first responder, as a new event.
 * - `close` 「閉じる」 (every report): closed quietly — no agent turn, nothing
 *   sent to anyone. A rule-raised report's event is left told on the
 *   master's rung (`RungTold`): not told again while it stands as it is.
 * - `mute` 「既知: 通知しない」: the event's subject and kind are muted until
 *   its condition is read false once (`Task.suppressed`).
 */
export type BugReportHandling = "retry" | "close" | "mute";

export interface BugReport {
  /** Its number (`bug N`): a count of its own, apart from the escalations. */
  readonly id: number;
  /** The task it is on: the task with the problem (blocking), or its own (separate). */
  readonly taskId: number;
  /** A separate report's task of origin, when it came from one. */
  readonly about?: number;
  readonly blocking: boolean;
  readonly origin: BugReportOrigin;
  /** The agent that raised it (`origin: "agent"`). */
  readonly agentId?: string;
  readonly title: string;
  readonly markdown: string;
  /** A rule-raised report's event: the ledger row's condition. */
  readonly condition?: Pick<Condition, "subject" | "kind" | "marks">;
  /**
   * A report DevHub raised on a failure it saw (`origin: "devhub"`): what
   * failed and about what — one stands per key.
   */
  readonly key?: string;
  readonly at: number;
  /** Moved to a separate task (「別タスクに移す」, `bug separate`): by whom, why. */
  readonly moved?: {
    readonly at: number;
    readonly by: string;
    readonly reason?: string;
  };
  readonly handled?: {
    readonly at: number;
    readonly how: BugReportHandling;
  };
}

/** Whether `one` still stands: not handled. */
export function bugOpen(one: BugReport): boolean {
  return one.handled === undefined;
}

/**
 * Whether `one` has something DevHub can try again (「再試行」): it was raised
 * on an event (`condition`, the ladder's master rung) — the event is read
 * again and told from its first responder. An agent's report has none (what
 * failed was the agent's own act: the master's words go by the task's bar),
 * nor one DevHub raised on its own failure (`key`: what it observes is read
 * again by every pass, or the step was a one-off that has gone its way).
 */
export function bugRetries(one: Pick<BugReport, "condition">): boolean {
  return one.condition !== undefined;
}

/** The handled reports the store keeps, newest last (the open ones are all kept). */
export const HANDLED_BUG_REPORTS_KEPT = 50;

/** `reports` with the handled ones past the newest `HANDLED_BUG_REPORTS_KEPT` let go. */
export function keptBugReports(
  reports: readonly BugReport[],
): readonly BugReport[] {
  const handled = reports
    .filter((one) => !bugOpen(one))
    .sort((a, b) => (a.handled?.at ?? 0) - (b.handled?.at ?? 0));
  const gone = new Set(
    handled
      .slice(0, Math.max(0, handled.length - HANDLED_BUG_REPORTS_KEPT))
      .map((one) => one.id),
  );
  return reports.filter((one) => !gone.has(one.id));
}

/** `bug N`, as said in the CLI, the texts and the board. */
export function bugRef(id: number): string {
  return `bug ${String(id)}`;
}

/** The person's buttons on a report: what each does is `BugReportHandling`'s. */
export const BUG_BUTTONS = {
  retry: "再試行",
  close: "閉じる",
  mute: "既知: 通知しない",
  separate: "別タスクに移す",
} as const;

/**
 * The buttons a report offers, in their order, each where it has something
 * to do: 「再試行」 when there is something to try again, 「閉じる」 always,
 * 「既知: 通知しない」 for one raised on an event, 「別タスクに移す」 for a
 * blocking one. The one list the board's quick replies and `task show`'s
 * `actions:` line are both made from.
 */
export function bugButtons(report: {
  readonly retry?: true;
  readonly event?: string;
  readonly blocking: boolean;
}): readonly (keyof typeof BUG_BUTTONS)[] {
  return [
    ...(report.retry === true ? (["retry"] as const) : []),
    "close",
    ...(report.event === undefined ? [] : (["mute"] as const)),
    ...(report.blocking ? (["separate"] as const) : []),
  ];
}

/** The title of a separate report's own task. */
export function bugTaskTitle(report: Pick<BugReport, "title">): string {
  return `DevHub の不具合: ${report.title}`.slice(0, 200);
}

/** A stored report read back; undefined when it does not read. */
export function bugReportFrom(value: unknown): BugReport | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const one = value as Record<string, unknown>;
  const { id, taskId, about, blocking, origin, agentId, title, markdown } = one;
  const at = one["at"];
  if (
    typeof id !== "number" ||
    typeof taskId !== "number" ||
    typeof blocking !== "boolean" ||
    (origin !== "rule" && origin !== "agent" && origin !== "devhub") ||
    typeof title !== "string" ||
    typeof markdown !== "string" ||
    typeof at !== "number"
  )
    return undefined;
  const record = (key: string): Record<string, unknown> | undefined => {
    const field = one[key];
    return typeof field === "object" && field !== null
      ? (field as Record<string, unknown>)
      : undefined;
  };
  const condition = record("condition");
  const moved = record("moved");
  const handled = record("handled");
  // Words for the leader and 「直した・読み直して」 were ways of handling it
  // that are gone (`readTasksFile` converts them, said); a handling that
  // does not read would read the report as open again. Neither is read past.
  if (
    "answer" in one ||
    (one["handled"] !== undefined &&
      (handled === undefined ||
        typeof handled["at"] !== "number" ||
        (handled["how"] !== "retry" &&
          handled["how"] !== "close" &&
          handled["how"] !== "mute")))
  )
    return undefined;
  return {
    id,
    taskId,
    ...(typeof about === "number" ? { about } : {}),
    blocking,
    origin,
    ...(typeof agentId === "string" ? { agentId } : {}),
    title,
    markdown,
    ...(condition !== undefined &&
    typeof condition["subject"] === "string" &&
    typeof condition["kind"] === "string" &&
    typeof condition["marks"] === "string"
      ? {
          condition: {
            subject: condition["subject"],
            kind: condition["kind"] as Condition["kind"],
            marks: condition["marks"],
          },
        }
      : {}),
    ...(typeof one["key"] === "string" ? { key: one["key"] } : {}),
    at,
    ...(moved !== undefined &&
    typeof moved["at"] === "number" &&
    typeof moved["by"] === "string"
      ? {
          moved: {
            at: moved["at"],
            by: moved["by"],
            ...(typeof moved["reason"] === "string"
              ? { reason: moved["reason"] }
              : {}),
          },
        }
      : {}),
    ...(handled === undefined
      ? {}
      : {
          handled: {
            at: handled["at"] as number,
            how: handled["how"] as BugReportHandling,
          },
        }),
  };
}
