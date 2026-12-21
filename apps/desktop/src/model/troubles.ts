/**
 * Troubles (`docs/orchestrator.md`, "困りごと"): **a report that
 * DevHub is wrong** — not an escalation. Their own store
 * (`TasksFile.troubles`), their own numbers (`trouble N`, `devhub:trouble/N`),
 * no draft, no screening, no hour. A task may hold several, but one
 * stands at a time (the oldest; `model/forMaster.ts`). **Stronger than an
 * escalation**: never beside one — raised on a task, what is shown there
 * goes back to the task's draft (held, never withdrawn), and nothing else
 * is shown on the task while it stands.
 *
 * - **Blocking** (`blocking`): on the task with the problem, its error
 *   state — nothing is told about the task and no rung moves while it
 *   stands (`judge`). The ladder's master rung raises one by rule
 *   (`origin: "rule"`, its `ladder` the event's row); an agent that cannot
 *   go on raises one with `--blocking`; DevHub raises one when it could not
 *   correct a member (an interrupt or a wait check that failed, words its
 *   CLI never took), while a member stands stopped (`stopKey`: not
 *   signed in, its provider or CLI failed, DevHub could not read it), and
 *   while a close or drop it decided stays held at work left in the
 *   task's worktrees past the leader (`cleanup_leftovers`, #206).
 * - **Separate**: on a task of its own (`Task.tracking`), naming the task
 *   it came from (`about`): the work goes on. An agent's report is
 *   separate by default; a task-less event's master rung is one too.
 * - **It ends by the person** (`handled`: 「再試行」 or 「閉じる」, the two
 *   buttons of every report), never by its member running or a timer; and
 *   one raised for a condition (`condition`: a member's stop, a cleanup's
 *   hold) also by its reading (`over`): the pass it reads false, or its
 *   task closing; closed by the person while it holds, the next pass
 *   raises it again (one stands per condition). A rule-raised one reports
 *   that a ladder ran out (`ladder`), which happened: it stands until
 *   handled. A separate report's task closes when the report is handled,
 *   never before (#172).
 * - **Anyone may revise its words** (`trouble edit`, `reviseTrouble`): the words
 *   it had are kept (`revisions`).
 *
 * Pure: no clock (every operation is handed `now`), no I/O.
 */

import { taskSubject } from "./subject.js";

/** Who raised it: the ladder's master rung, an agent (`devhub --tell trouble new`), or DevHub on a failure it saw. */
export type TroubleOrigin = "rule" | "agent" | "devhub";

/**
 * How the person handled it: one of the two buttons every report has
 * (`TROUBLE_ACTIONS`), each carried out in main by rule. The master's words
 * about a report are neither: they go by its task's own bar, to whoever
 * receives the master's words for that task, as any instruction does.
 * - `retry` 「再試行」: the report closes and what it says failed is done
 *   again (`troubleRetry`): its event read again and, still holding, told
 *   again from its first responder; DevHub's failed operation run again (a
 *   wait check, a stopped member got going on its session, a held
 *   cleanup run again, discarding nothing); an agent's
 *   report, the raiser asked by the master's words to try again. Failing
 *   again, it is reported again.
 * - `close` 「閉じる」: the report as if it had never been raised
 *   (statiolake/project-items#392): nothing else is done by rule, and
 *   nothing it did stays in what drives the work — the rules it held back
 *   take over by themselves (what is held under it shown, the nags and
 *   DevHub's raises again, a member that can run runs); a rule-raised
 *   one's event, still holding, is told again from its first responder
 *   (its ladder kept by nothing); what DevHub reads each pass and still
 *   holds is reported again. The handled report stays as history only.
 * - `over` (DevHub's, not a button): the condition it stands for
 *   (`Trouble.condition`) read false — a member's stop that no longer
 *   reads, a cleanup no longer held — or its task closed.
 * - `resolved` (the leader's, `trouble resolve`): its review found it a
 *   misunderstanding or settled it; the raiser is told how.
 */
export type TroubleHandling = "retry" | "close" | "over" | "resolved";

/**
 * An agent's report under the leader's review (`Trouble.review`): raised
 * and standing as any (a blocking one holds its task), but the master is
 * not alerted until the leader passes it (`trouble pass`) or resolves it
 * (`trouble resolve`). A review not done in `TROUBLE_REVIEW_MS`, or with no
 * leader to do it, passes by itself: no report waits on the leader.
 */
export interface TroubleReview {
  readonly at: number;
  /** Passed to the master: by whom (`leader`, `devhub`), why. */
  readonly passed?: {
    readonly at: number;
    readonly by: string;
    readonly reason: string;
  };
}

/** How long a report waits for the leader's review before it passes by itself. */
export const TROUBLE_REVIEW_MS = 10 * 60_000;

/** Whether report `one` waits for the leader's review: the master not alerted yet. */
export function underReview(one: Trouble): boolean {
  return (
    one.handled === undefined &&
    one.review !== undefined &&
    one.review.passed === undefined
  );
}

/** A report's text as it stood before a revision (`trouble edit`), and who revised it, when. */
export interface TroubleRevision {
  readonly at: number;
  /** Who revised it: an agent's id, `leader`, or `person`. */
  readonly by: string;
  /** The title and body before this revision. */
  readonly title: string;
  readonly markdown: string;
}

export interface Trouble {
  /** Its number (`trouble N`): a count of its own, apart from the escalations. */
  readonly id: number;
  /** The task it is on: the task with the problem (blocking), or its own (separate). */
  readonly taskId: number;
  /** A separate report's task of origin, when it came from one. */
  readonly about?: number;
  readonly blocking: boolean;
  readonly origin: TroubleOrigin;
  /** The agent that raised it (`origin: "agent"`). */
  readonly agentId?: string;
  readonly title: string;
  readonly markdown: string;
  /**
   * The condition it stands for, read each pass (principle 1, "Level"): a
   * member's stop (`stopCondition`), or a close held at work left in its
   * task's worktrees (`cleanup_leftovers`, read off `Task.cleanupHold`). Closed by DevHub (`over`) the pass it
   * reads false. Absent: a report of something that happened, standing
   * until the person handles it.
   */
  readonly condition?: ReportCondition;
  /**
   * A rule-raised report's notice whose ladder ran out (`origin: "rule"`):
   * the ledger row neither the member nor the leader settled. What it
   * reports happened — nobody settled it, which may be DevHub misreading —
   * so it is no condition it stands for: it stands until the person
   * handles it, the row gone or not, its task closed or not (never
   * swallowed). The row names the ladder either button starts again from
   * its first responder.
   */
  readonly ladder?: ReportCondition;
  /**
   * A report DevHub raised on a failure it saw (`origin: "devhub"`): what
   * failed and about what — one stands per key.
   */
  readonly key?: string;
  readonly at: number;
  /** Moved to a separate task (`trouble separate`, by anyone): by whom, why. */
  readonly moved?: {
    readonly at: number;
    readonly by: string;
    readonly reason?: string;
  };
  readonly handled?: {
    readonly at: number;
    readonly how: TroubleHandling;
    /** Why, when the leader resolved it (`trouble resolve`). */
    readonly reason?: string;
  };
  /** The leader's review of an agent's report (`TroubleReview`). */
  readonly review?: TroubleReview;
  /**
   * Its revisions, oldest first (`trouble edit`): anyone may revise a report's
   * words into a better one, and the words it had are kept here, with who
   * and when, so the raiser's are never replaced without trace.
   */
  readonly revisions?: readonly TroubleRevision[];
}

/** Whether `one` still stands: not handled. */
export function troubleOpen(one: Trouble): boolean {
  return one.handled === undefined;
}

/** What a report stands for (`Trouble.condition`): subject, kind and marks, as the ledger keys a row. */
export interface ReportCondition {
  readonly subject: string;
  readonly kind: string;
  readonly marks: string;
}

/** The condition kind of a member's stop (`stopCondition`). */
export const STOP_CONDITION = "member_stopped";

/**
 * What the report DevHub raises while task `taskId`'s member `agentId`
 * stands stopped stands for: the stop, read each pass (`LiveAgent.stop`).
 */
export function stopCondition(
  taskId: number,
  agentId: string,
): ReportCondition {
  return {
    subject: taskSubject(taskId),
    kind: STOP_CONDITION,
    marks: `agent=${agentId}`,
  };
}

/**
 * The key of the report DevHub raises while a task's member stands
 * stopped (`AgentStop`: not signed in, its provider or CLI failed, DevHub
 * could not read it): one per stopped agent, standing while the stop reads.
 */
export function stopKey(agentId: string): string {
  return `member_stopped agent=${agentId}`;
}

/**
 * The operation a report DevHub raised on its own reading (`key`)
 * records, which 「再試行」 runs again:
 * - `wait_check <agent>`: the look at a member's long turn, run again now
 *   on the turn as it is then (a judgment read fresh);
 * - `member_stopped agent=<agent>` (`stopKey`): the stopped member got
 *   going again on its session, going on from where it stopped.
 * Others (words its member never took, an anomaly in DevHub's records, an
 * interrupt that failed) are read again by the next pass by themselves:
 * nothing to run here.
 */
export function troubleKeyRetry(
  key: string | undefined,
):
  | { readonly kind: "wait_check" | "member_stopped"; readonly agentId: string }
  | undefined {
  const check = /^wait_check (\S+)$/u.exec(key ?? "");
  if (check !== null) return { kind: "wait_check", agentId: check[1]! };
  const stop = /^member_stopped agent=(\S+)$/u.exec(key ?? "");
  if (stop !== null) return { kind: "member_stopped", agentId: stop[1]! };
  return undefined;
}

/** The most revisions a report keeps (`Trouble.revisions`), the oldest going first. */
export const REVISIONS_KEPT = 20;

/**
 * Report `one` revised by `by` (`trouble edit`): its title and body replaced
 * where given, the words it had kept as a revision. Anyone may: a report
 * is revised into a better one (the owner, #195). It stays as it was
 * otherwise — open, its number, its place in the order.
 */
export function reviseTrouble(
  one: Trouble,
  change: { readonly title?: string; readonly markdown?: string },
  by: string,
  now: number,
): Trouble {
  const title = change.title?.trim();
  const markdown = change.markdown?.replace(/\s+$/u, "");
  if (title === undefined && markdown === undefined)
    throw new Error("trouble edit needs --title or --body.");
  if (title === "") throw new Error("a trouble's title is empty.");
  if (markdown !== undefined && markdown.trim() === "")
    throw new Error("a trouble's body is empty.");
  if (
    (title ?? one.title) === one.title &&
    (markdown ?? one.markdown) === one.markdown
  )
    throw new Error(
      `${troubleRef(one.id)} says that already: nothing to revise.`,
    );
  return {
    ...one,
    title: title ?? one.title,
    markdown: markdown ?? one.markdown,
    revisions: [
      ...(one.revisions ?? []),
      { at: now, by, title: one.title, markdown: one.markdown },
    ].slice(-REVISIONS_KEPT),
  };
}

/** The handled reports the store keeps, newest last (the open ones are all kept). */
export const HANDLED_TROUBLES_KEPT = 50;

/** `reports` with the handled ones past the newest `HANDLED_TROUBLES_KEPT` let go. */
export function keptTroubles(reports: readonly Trouble[]): readonly Trouble[] {
  const handled = reports
    .filter((one) => !troubleOpen(one))
    .sort((a, b) => (a.handled?.at ?? 0) - (b.handled?.at ?? 0));
  const gone = new Set(
    handled
      .slice(0, Math.max(0, handled.length - HANDLED_TROUBLES_KEPT))
      .map((one) => one.id),
  );
  return reports.filter((one) => !gone.has(one.id));
}

/** `trouble N`, as said in the CLI and the agents' texts. */
export function troubleRef(id: number): string {
  return `trouble ${String(id)}`;
}

/** 「困りごと N」, as the person reads it: the board, a desktop notification. */
export function troubleMark(id: number): string {
  return `困りごと ${String(id)}`;
}

/** The person's buttons on a report: what each does is `TroubleHandling`'s. */
export const TROUBLE_BUTTONS = {
  retry: "再試行",
  close: "閉じる",
} as const;

/**
 * The buttons every report offers, in their order (the owner:
 * 「全ての不具合報告はリトライと閉じるを用意しておけばいいよ」): the board's
 * quick replies and `task show`'s `actions:` line.
 */
export const TROUBLE_ACTIONS: readonly (keyof typeof TROUBLE_BUTTONS)[] = [
  "retry",
  "close",
];

/** The title of a separate report's own task. */
export function troubleTaskTitle(report: Pick<Trouble, "title">): string {
  return `困りごと: ${report.title}`.slice(0, 200);
}

/** A stored report read back; undefined when it does not read. */
export function troubleFrom(value: unknown): Trouble | undefined {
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
  // A rule-raised report kept its ladder's row as `condition` before a
  // report raised for a condition was level (a member's stop): the same
  // row, read as its `ladder`.
  const stored = record("condition");
  const ladder = record("ladder") ?? (origin === "rule" ? stored : undefined);
  const condition = origin === "rule" ? undefined : stored;
  const moved = record("moved");
  const handled = record("handled");
  // Words for the leader and 「直した・読み直して」 were ways of handling it
  // that are gone (`readTasksFile` converts them, said); a handling that
  // does not read would read the report as open again. Neither is read past.
  // 「既知: 通知しない」 (`mute`) was a button before every report had the
  // two (#195): its mute is the task's (`Task.suppressed`), and the report
  // it handled reads as closed.
  const how = handled?.["how"] === "mute" ? "close" : handled?.["how"];
  if (
    "answer" in one ||
    (one["handled"] !== undefined &&
      (handled === undefined ||
        typeof handled["at"] !== "number" ||
        (how !== "retry" &&
          how !== "close" &&
          how !== "over" &&
          how !== "resolved")))
  )
    return undefined;
  const revisions = Array.isArray(one["revisions"])
    ? one["revisions"].flatMap((each: unknown): TroubleRevision[] => {
        if (typeof each !== "object" || each === null) return [];
        const r = each as Record<string, unknown>;
        return typeof r["at"] === "number" &&
          typeof r["by"] === "string" &&
          typeof r["title"] === "string" &&
          typeof r["markdown"] === "string"
          ? [
              {
                at: r["at"],
                by: r["by"],
                title: r["title"],
                markdown: r["markdown"],
              },
            ]
          : [];
      })
    : [];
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
            kind: condition["kind"],
            marks: condition["marks"],
          },
        }
      : // A stop's report stored before it carried its condition: the
        // same stop, read as it is now.
        typeof one["key"] === "string" &&
          troubleKeyRetry(one["key"])?.kind === "member_stopped"
        ? {
            condition: stopCondition(
              taskId,
              troubleKeyRetry(one["key"])!.agentId,
            ),
          }
        : {}),
    ...(ladder !== undefined &&
    typeof ladder["subject"] === "string" &&
    typeof ladder["kind"] === "string" &&
    typeof ladder["marks"] === "string"
      ? {
          ladder: {
            subject: ladder["subject"],
            kind: ladder["kind"],
            marks: ladder["marks"],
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
            how: how as TroubleHandling,
            ...(typeof handled["reason"] === "string"
              ? { reason: handled["reason"] }
              : {}),
          },
        }),
    ...reviewFrom(record("review")),
    ...(revisions.length === 0 ? {} : { revisions }),
  };
}

/** A stored review read back (`Trouble.review`); nothing when it does not read. */
function reviewFrom(review: Record<string, unknown> | undefined): {
  readonly review?: TroubleReview;
} {
  if (review === undefined || typeof review["at"] !== "number") return {};
  const passed = review["passed"];
  const p =
    typeof passed === "object" && passed !== null
      ? (passed as Record<string, unknown>)
      : undefined;
  return {
    review: {
      at: review["at"],
      ...(p !== undefined &&
      typeof p["at"] === "number" &&
      typeof p["by"] === "string" &&
      typeof p["reason"] === "string"
        ? { passed: { at: p["at"], by: p["by"], reason: p["reason"] } }
        : {}),
    },
  };
}
