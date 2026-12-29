/**
 * Troubles (`docs/orchestrator.md`, "困りごと"): **a report that
 * DevHub is wrong** — not an escalation. Their own store
 * (`TasksFile.troubles`), their own numbers (`trouble N`, `devhub:trouble/N`),
 * no draft, no hour, and it stands while the leader checks it
 * (`model/screening.ts`). A task may hold several, but one
 * stands at a time (the oldest; `model/forMaster.ts`). **Stronger than an
 * escalation**: never beside one — raised on a task, what is shown there
 * goes back to the task's draft (held, never withdrawn), and nothing else
 * is shown on the task while it stands.
 *
 * - **Blocking** (`blocking`): on the task with the problem, its error
 *   state — nothing is told about the task and no rung moves while it
 *   stands (`judge`). The ladder's master rung raises one by rule
 *   (`ranOut`, for the event's row); an agent that cannot
 *   go on raises one with `--blocking`; DevHub raises one when it could not
 *   correct a member (an interrupt or a wait check that failed, words its
 *   CLI never took), while a member stands stopped (`stopKey`: not
 *   signed in, its provider or CLI failed, DevHub could not read it), and
 *   while a close or drop it decided stays held at work left in the
 *   task's worktrees past the leader (`cleanup_leftovers`). Those that say a
 *   task stands still hold nothing (`holdsNothing`): its own
 *   (`"task_stalled"`), and the one of a cause several tasks share
 *   (`causeOf`) — held by it, nothing would ever get them going.
 * - **On several tasks** (`tasks`): the report of a shared cause stands on
 *   each task the cause stops (`troubleOn`), as one report: one alert, one
 *   number, and either button acts for all of them. It ends only once each of
 *   its tasks was shown free of the cause (`over`): neither button closes it.
 *   The person says that they know (`seen`), and it is before them no more.
 * - **Separate**: on a task of its own (`Task.tracking`), naming the task
 *   it came from (`about`): the work goes on. An agent's report is
 *   separate by default; a task-less event's master rung is one too.
 * - **One DevHub raised for a condition** (`condition`: an event its ladder
 *   ran out on, a member's stop, a cleanup's hold, …) stands only while that
 *   reads true: it ends by its reading (`over`), or with the task the
 *   condition is about; closed by the person while it holds, it is raised
 *   again (one stands per condition).
 * - **Any other** — an agent's or the person's, a failure of DevHub's that
 *   happened once — ends by the person (`handled`: 「再試行」 or 「閉じる」, its
 *   two buttons). A separate report's task closes when the report is
 *   handled, never before.
 * - **Anyone may revise its words** (`trouble edit`, `reviseTrouble`): the words
 *   it had are kept (`revisions`).
 *
 * Pure: no clock (every operation is handed `now`), no I/O.
 */

import { isTask } from "./subject.js";
import type { WordsChanges } from "./escalationRules.js";
import { quoted } from "./markdownQuote.js";
import { RETRY_LABEL } from "./noticeWords.js";
import { saysMore } from "./refusal.js";
import { troubleRef } from "./raised.js";
import type { Condition } from "./condition.js";
import {
  TITLE_LIMIT,
  checkTitle,
  checkMarkdown,
  refuse,
} from "./escalationChecks.js";
import { cutTo } from "./cutText.js";
import {
  taskTag,
  taskMark,
  type TitledTask,
  type TaskId,
  type TroubleId,
  type TaskIdOrNone,
} from "./orchestrationIds.js";
import type { Reason } from "./refusal.js";
import {
  type ReportActor,
  type Reported,
  unreleased,
  type ReportAct,
} from "./screening.js";
import { sameCondition } from "./condition.js";

const MOVING_DOES_NOT_HELP = "別のタスクに移しても作業は進みません。";

/**
 * How the person handled it: one of the two buttons a report has
 * (`troubleButtons`), each carried out in main by rule. The master's words
 * about a report are neither: they go by its task's own bar, to whoever
 * receives the master's words for that task, as any instruction does.
 * - `retry` 「再試行」: the report closes and what it says failed is done
 *   again (`troubleRetry`): its event read again and, still holding, told
 *   again from its first responder; DevHub's failed operation run again (a
 *   wait check, a stopped member got going on its session, a held
 *   cleanup run again, discarding nothing); an agent's
 *   report, the raiser asked by the master's words to try again. Failing
 *   again, it is reported again.
 * - `close` 「閉じる」: the report as if it had never been raised:
 *   nothing else is done by rule, and
 *   nothing it did stays in what drives the work — the rules it held back
 *   take over by themselves (what is held under it shown, the nags and
 *   DevHub's raises again, a member that can run runs); a rule-raised
 *   one's event, still holding, is told again from its first responder
 *   (its ladder kept by nothing); what DevHub reads each pass and still
 *   holds is reported again. The handled report stays as history only.
 * - `over` (DevHub's, not a button): the condition it stands for
 *   (`Trouble.condition`) read false, or the task that is about closed.
 * - `resolved` (the leader's, `trouble screen … answer`): it found it a
 *   misunderstanding or settled it; the raiser is told how. One DevHub
 *   raised, only once what it was raised for is over.
 */
export type TroubleHandling = "retry" | "close" | "over" | "resolved";

/** How long a report's alert waits for the leader's check before it goes to the person by itself. */
export const TROUBLE_SCREENING_MS = 10 * 60_000;

/** Whether report `one` waits for the leader's check: the person not alerted yet. */
export function inScreening(one: Trouble): boolean {
  return troubleOpen(one) && unreleased(one);
}

/** A report's text as it stood before a revision (`trouble edit`), and who revised it, when. */
export interface TroubleRevision
  extends ReportAct,
    Pick<Trouble, "title" | "markdown"> {}

/** A trouble taken off the task it blocked: by whom, why. */
export interface TroubleMove extends ReportAct {
  readonly reason?: string;
}

export interface Trouble extends Reported {
  /** Its number (`trouble N`): a count of its own, apart from the escalations. */
  readonly id: TroubleId;
  /** The task it is on: the task with the problem (blocking), or its own (separate). */
  readonly taskId: TaskIdOrNone;
  /**
   * Every task it stands on, `taskId` the first of them: the report of a cause
   * they share (`causeOf`), be it one. Absent: `taskId` alone, any
   * other report.
   */
  readonly tasks?: readonly TaskId[];
  /**
   * The tasks it stood on that do not stand still now — at work, held by
   * something else — while nothing has shown its cause gone for them: it is
   * not on them, and is on them again, saying nothing anew, when they stand
   * still on the cause again. Absent: none.
   */
  readonly resting?: readonly TaskId[];
  /**
   * The person knows of its cause (「知らせを止める」, of a report on a shared
   * cause): it stands before them no more — not counted, not alerted, holding
   * nothing back — for as long as it is open. Its tasks go on saying the
   * cause, and offering 「再試行」.
   */
  readonly seen?: { readonly at: number };
  /** A separate report's task of origin, when it came from one. */
  readonly about?: TaskId;
  readonly blocking: boolean;
  readonly title: string;
  /** Its body, the person's to read; an Agent reads `troubleText`. */
  readonly markdown: string;
  /**
   * A quick reading of it, a guess (`troubleReadingSection`): the section
   * its body ends with (`troubleBody`), apart from the report's own words.
   */
  readonly reading?: string;
  /**
   * What it rests on — the facts read, who was told what, their words —
   * apart from what the person is told and can do (`markdown`): theirs under
   * 「詳細」, an Agent's in `troubleText`. Absent: `markdown` is all of it.
   */
  readonly record?: string;
  /** The failure it reports, of which `markdown` quotes the person's words. */
  readonly reason?: Reason;
  /**
   * The condition it stands for, read each pass (principle 1, "Level",
   * `Conditions.reads`): of a rule-raised one, the ledger
   * row neither the member nor the leader settled, whose ladder starts again
   * from its first responder once the report ends. Closed by DevHub (`over`)
   * the pass it reads false. Absent: a report of something that happened,
   * standing until the person handles it.
   */
  readonly condition?: Condition;
  readonly at: number;
  /** Moved to a separate task (`trouble separate`, by anyone): by whom, why. */
  readonly moved?: TroubleMove;
  readonly handled?: {
    readonly at: number;
    readonly how: TroubleHandling;
    /** Why, when the leader settled it (`trouble screen … answer`). */
    readonly reason?: string;
  };
  /**
   * Its revisions, oldest first (`trouble edit`): anyone may revise a report's
   * words into a better one, and the words it had are kept here, with who
   * and when, so the raiser's are never replaced without trace.
   */
  readonly revisions?: readonly TroubleRevision[];
}

/** An agent's report, as `trouble new` raises it (`Troubles.raiseTrouble`). */
export type TroubleFiling = Pick<
  Trouble,
  "taskId" | "blocking" | "title" | "markdown" | "origin" | "raisedBy"
>;

/**
 * `given`, which names the closed task `task`, as it is filed: a closed task
 * holds no report and stops for none, so it goes separate, about no task, and
 * says in its body which it came from.
 */
export function filedApart(
  given: TroubleFiling,
  task: TitledTask,
): TroubleFiling {
  return {
    ...given,
    taskId: 0,
    blocking: false,
    markdown: `> ${taskTag(task)}(もう閉じています) から\n\n${given.markdown}`,
  };
}

/** Report `one`'s whole body: its words, then the reading of it. */
export const troubleBody = (
  one: Pick<Trouble, "markdown" | "reading">,
): string => `${one.markdown}${one.reading ?? ""}`;

/** Report `one` as the file and a command's `--json` have it: its whole body in `markdown`. */
export function troubleJson<T extends Trouble>(one: T): Omit<T, "reading"> {
  const { reading: _reading, ...rest } = one;
  void _reading;
  return { ...rest, markdown: troubleBody(one) };
}

/**
 * Report `one`'s body as an Agent reads it: with its record, and the failure it reports in
 * full, where the person's words of it say less.
 */
export function troubleText(
  one: Pick<Trouble, "markdown" | "reading" | "record" | "reason">,
): string {
  const { record, reason } = one;
  const markdown = troubleBody(one);
  const whole = record === undefined ? markdown : `${markdown}\n\n${record}`;
  const more = reason === undefined ? undefined : saysMore(reason);
  return more === undefined
    ? whole
    : [whole, "", "## 失敗の内容", quoted(more)].join("\n");
}

/** Whether `one` still stands: not handled. */
export function troubleOpen(one: Trouble): boolean {
  return one.handled === undefined;
}

/** Whether `one` is the open trouble raised on `condition` (`standsFor`, of an escalation). */
export function troubleStandsFor(one: Trouble, condition: Condition): boolean {
  return troubleOpen(one) && sameCondition(one.condition, condition);
}

/** Whether report `one` is on task `taskId`: the one place that says it. */
export function troubleOn(
  one: Pick<Trouble, "taskId" | "tasks">,
  taskId: TaskId,
): boolean {
  return one.tasks === undefined
    ? one.taskId === taskId
    : one.tasks.includes(taskId);
}

/** Whether report `one` was raised on something of task `taskId` itself, whichever tasks it is on now. */
export function troubleRaisedOn(
  one: Pick<Trouble, "condition">,
  taskId: TaskId,
): boolean {
  return one.condition !== undefined && isTask(one.condition.subject, taskId);
}

/** The task report `one` speaks of: the one it stops, or, moved to a task of its own, the one it came from. */
export function troubleTask(one: Trouble): TaskIdOrNone {
  return one.blocking ? one.taskId : (one.about ?? one.taskId);
}

/** The refusal of a press on a report that is not open any more. */
export function handledAlready(id: TroubleId): Reason {
  return {
    message: `${troubleRef(id)} はもう扱い済みです。`,
    shown: "この困りごとはもう扱い済みです。",
  };
}

/**
 * Why report `one` may not be moved to a task of its own (`trouble
 * separate`); undefined: it may. A separate report lets the work go on: a
 * stopped member's cannot (it stands on the task while the stop reads), nor
 * that of a cause several tasks share.
 */
export function separateRefusal(one: Trouble): Reason | undefined {
  const ref = troubleRef(one.id);
  const retry = `「${TROUBLE_BUTTONS.retry}」`;
  if (!troubleOpen(one)) return handledAlready(one.id);
  if (!one.blocking)
    return {
      message: `${ref} is separate already (on ${taskMark(one.taskId)}).`,
      shown: "この困りごとはもう別のタスクになっています。",
    };
  if (one.condition?.kind === "member_stopped") {
    const why = `タスクのメンバーが止まっていることの報告です。${MOVING_DOES_NOT_HELP}${retry}でメンバーをまた動かせます。`;
    return { message: `${ref} は${why}`, shown: `この困りごとは${why}` };
  }
  if (one.tasks !== undefined) {
    const why = `同じ原因で止まっていることの報告です。${MOVING_DOES_NOT_HELP}${CLOSES_BY_ITSELF}${retry}で、止まっているタスクすべてをいま試せます。`;
    return {
      message: `${ref} は ${one.tasks.map(taskMark).join(", ")} が${why}`,
      shown: `この困りごとは、いくつかのタスクが${why}`,
    };
  }
  return undefined;
}

/**
 * Report `one`, of a cause several tasks share, on tasks `ids` now and resting
 * on `resting` (`Trouble.resting`), in their order; undefined: on none any
 * more, it is over.
 */
export function onTasks(
  one: Trouble,
  ids: readonly TaskId[],
  resting: readonly TaskId[] = [],
): Trouble | undefined {
  const inOrder = (all: readonly TaskId[]) => [...all].sort((a, b) => a - b);
  const tasks = inOrder(ids);
  const rest = inOrder(resting);
  const first = tasks[0] ?? rest[0];
  if (first === undefined) return undefined;
  const { resting: _was, ...kept } = one;
  void _was;
  return {
    ...kept,
    taskId: first,
    tasks,
    ...(rest.length === 0 ? {} : { resting: rest }),
  };
}

/**
 * Whether report `one` holds nothing on task `taskId`: it says that this task
 * stands still, so the passes go on trying under it, and what they find is
 * read as if it were not there. Moved to a task of its own (`trouble
 * separate`), it holds that one, as any separate report.
 */
export function holdsNothing(
  one: Pick<Trouble, "condition">,
  taskId: TaskId,
): boolean {
  const { condition } = one;
  return (
    condition?.kind === "shared_cause" ||
    (condition?.kind === "task_stalled" && isTask(condition.subject, taskId))
  );
}

/** The most revisions a report keeps (`Trouble.revisions`), the oldest going first. */
export const REVISIONS_KEPT = 20;

/** `title` as a trouble's, checked as a task's and an escalation's are. */
export const troubleTitle = (title: string): string =>
  checkTitle(title, "困りごと");

/** What of a report's words is written again; the rest stays. */
export type TroubleChanges = Pick<WordsChanges, "title" | "markdown">;

/**
 * Report `one` revised by `by` (`trouble edit`): its title and body replaced
 * where given, the words it had kept as a revision. Anyone may: a report
 * is revised into a better one. It stays as it was
 * otherwise — open, its number, its place in the order.
 */
export function reviseTrouble(
  one: Trouble,
  change: TroubleChanges,
  by: ReportActor,
  now: number,
): Trouble {
  if (change.title === undefined && change.markdown === undefined)
    refuse(
      "trouble edit には --title か --body を付けてください。何も変えていません。",
    );
  const title = troubleTitle(change.title ?? one.title);
  const was = troubleBody(one);
  const written =
    change.markdown === undefined ? undefined : checkMarkdown(change.markdown);
  if (title === one.title && (written === undefined || written === was))
    refuse(`${troubleRef(one.id)} はもうその文面です。何も変えていません。`);
  // A body written again is written whole, in place of the reading too.
  const { reading, ...rest } = one;
  return {
    ...rest,
    title,
    ...(written !== undefined
      ? { markdown: written }
      : reading === undefined
        ? {}
        : { reading }),
    revisions: [
      ...(one.revisions ?? []),
      { at: now, by, title: one.title, markdown: was },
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

/** Whose words raised a trouble no Agent did: a notice that ran out (`TroubleWire.ranOut`). */
export const RAN_OUT = "メンバーとリーダーで片づかなかった通知";

/** Whom the words typed at the foot of a trouble's card go to. */
export const BAR_GOES_TO = "メンバー（いなければリーダー）";
export const BAR_REACHES = `下のバーで言葉を送れば、${BAR_GOES_TO}に届く。`;

/** When a trouble DevHub raised closes with no one closing it. */
export const CLOSES_BY_ITSELF =
  "原因がなくなれば、この報告はひとりでに閉じます。";

/**
 * The person's buttons on a report: what `retry` and `close` do is
 * `TroubleHandling`'s; `seen` is `Trouble.seen`.
 */
export const TROUBLE_BUTTONS = {
  retry: RETRY_LABEL,
  close: "閉じる",
  seen: "知らせを止める",
} as const;

export type TroubleButton = keyof typeof TROUBLE_BUTTONS;

export function isTroubleButton(value: unknown): value is TroubleButton {
  return typeof value === "string" && Object.hasOwn(TROUBLE_BUTTONS, value);
}

/**
 * The buttons report `one` offers now, in their order: the board's quick
 * replies and `task show`'s `actions:` line. One on a shared cause (`tasks`)
 * is not the person's to close: it ends with its cause, and what they can say
 * is that they know, once.
 */
export function troubleButtons(
  one: Pick<Trouble, "tasks" | "seen">,
): readonly TroubleButton[] {
  if (one.tasks === undefined) return ["retry", "close"];
  return one.seen === undefined ? ["retry", "seen"] : ["retry"];
}

const closedBy = (button: keyof typeof TROUBLE_BUTTONS): string =>
  `「${TROUBLE_BUTTONS[button]}」で閉じました`;

/** How a handled report ended, as its task's history says it. */
export const TROUBLE_ENDED: Readonly<Record<TroubleHandling, string>> = {
  retry: closedBy("retry"),
  close: closedBy("close"),
  over: "原因がなくなったので、ひとりでに閉じました",
  resolved: "リーダーが確かめて閉じました",
};

export function isTroubleHandling(value: unknown): value is TroubleHandling {
  return typeof value === "string" && Object.hasOwn(TROUBLE_ENDED, value);
}

/** The title of a separate report's own task. */
export function troubleTaskTitle(report: Pick<Trouble, "title">): string {
  return cutTo(`困りごと: ${report.title}`, TITLE_LIMIT);
}

/** The tasks a report's one cause holds, where it holds more than its own. */
export function heldTogether(
  one: Pick<Trouble, "tasks">,
): readonly TaskId[] | undefined {
  return one.tasks === undefined || one.tasks.length < 2
    ? undefined
    : one.tasks;
}
