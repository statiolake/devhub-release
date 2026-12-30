/**
 * Troubles: reports that DevHub is wrong (`docs/orchestrator.md`, "困りごと";
 * those on several tasks, "One cause, one report").
 */

import { type InRegister } from "./settingsProblems.js";
import { isTask } from "./subject.js";
import type { WordsChanges } from "./escalationRules.js";
import { quoted } from "./markdownQuote.js";
import { RETRY_LABEL } from "./noticeWords.js";
import { saysMore, type Reason } from "./refusal.js";
import { troubleRef } from "./raised.js";
import { type Condition, sameCondition } from "./condition.js";
import {
  TITLE_LIMIT,
  checkTitle,
  checkMarkdown,
  refuse,
} from "./escalationChecks.js";
import { cutTo } from "./cutText.js";
import type { TaskId, TroubleId } from "./ids.js";
import {
  type TaskNumber,
  taskTag,
  taskMark,
  type TitledTask,
  type TroubleNumber,
} from "./orchestrationNumbers.js";
import {
  type ReportActor,
  type Reported,
  unreleased,
  type ReportAct,
} from "./screening.js";

const MOVING_DOES_NOT_HELP = "別のタスクに移しても作業は進みません。";

/**
 * How a report ended: by a button (`troubleButtons`; what each does is in
 * `docs/orchestrator.md`, "困りごと"), or by one of the two below that are
 * none.
 * - `over`: DevHub's; the condition it stands for (`Trouble.condition`) read
 *   false, or the task that is about closed.
 * - `resolved`: the leader's (`trouble screen … answer`).
 */
export type TroubleHandling = "retry" | "close" | "over" | "resolved";

/** How long a report's alert waits for the leader's check before it goes to the person by itself. */
export const TROUBLE_SCREENING_MS = 10 * 60_000;

export function inScreening(one: Trouble): boolean {
  return troubleOpen(one) && unreleased(one);
}

export interface TroubleRevision
  extends ReportAct,
    Pick<Trouble, "title" | "markdown"> {}

export interface TroubleMove extends ReportAct {
  readonly reason?: string;
}

export interface Trouble extends Reported {
  readonly id: TroubleId;
  /** Counted apart from the escalations; never reused. */
  readonly number: TroubleNumber;
  /**
   * The task with the problem (blocking), or its own (separate). Absent: it is
   * about none (a trouble of DevHub's own).
   */
  readonly taskId?: TaskId;
  /**
   * Every task it stands on, `taskId` the first of them: the report of a cause
   * they share (`causeOf`), be it one. Absent: any other report.
   */
  readonly taskIds?: readonly TaskId[];
  /**
   * The tasks it stood on that do not stand still now — at work, held by
   * something else — while nothing has shown its cause gone for them: it is
   * not on them, and is on them again, saying nothing anew, when they stand
   * still on the cause again. Absent: none.
   */
  readonly restingIds?: readonly TaskId[];
  /**
   * The person knows of its cause (「知らせを止める」, of a report on a shared
   * cause): it stands before them no more — not counted, not alerted, holding
   * nothing back — for as long as it is open. Its tasks go on saying the
   * cause, and offering 「再試行」.
   */
  readonly seen?: { readonly at: number };
  /** A separate report's task of origin, when it came from one. */
  readonly aboutId?: TaskId;
  readonly blocking: boolean;
  readonly title: string;
  /** For the person; an Agent reads `troubleText`. */
  readonly markdown: string;
  /**
   * The section its body ends with (`troubleReadingSection`), apart from the
   * report's own words.
   */
  readonly reading?: string;
  /**
   * What it rests on: the facts read, who was told what, their words. The
   * person has it under 「詳細」. Absent: `markdown` is all of it.
   */
  readonly record?: string;
  /** The failure it reports, of which `markdown` quotes the person's words. */
  readonly reason?: Reason;
  /**
   * The condition it stands for, read each pass (`Conditions.reads`). Absent:
   * a report of something that happened, standing until the person handles it.
   */
  readonly condition?: Condition;
  readonly at: number;
  readonly moved?: TroubleMove;
  readonly handled?: {
    readonly at: number;
    readonly how: TroubleHandling;
    /** The leader's, when it settled it. */
    readonly reason?: string;
  };
  /**
   * Oldest first: the words it had, so the raiser's are never replaced without
   * trace.
   */
  readonly revisions?: readonly TroubleRevision[];
}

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
  const { taskId: _closed, ...rest } = given;
  void _closed;
  return {
    ...rest,
    blocking: false,
    markdown: `> ${taskTag(task)}(もう閉じています) から\n\n${given.markdown}`,
  };
}

export const troubleBody = (
  one: Pick<Trouble, "markdown" | "reading">,
): string => `${one.markdown}${one.reading ?? ""}`;

/** Report `one` as the file and a command's `--json` have it. */
export function troubleJson<T extends Trouble>(one: T): Omit<T, "reading"> {
  const { reading: _reading, ...rest } = one;
  void _reading;
  return { ...rest, markdown: troubleBody(one) };
}

/**
 * Report `one`'s body as an Agent reads it: with its record, and the failure in
 * full where the person's words of it say less.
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

export function troubleOpen(one: Trouble): boolean {
  return one.handled === undefined;
}

export function troubleStandsFor(one: Trouble, condition: Condition): boolean {
  return troubleOpen(one) && sameCondition(one.condition, condition);
}

/** The one place that says whether `one` is on task `taskId`. */
export function troubleOn(
  one: Pick<Trouble, "taskId" | "taskIds">,
  taskId: TaskId,
): boolean {
  return one.taskIds === undefined
    ? one.taskId === taskId
    : one.taskIds.includes(taskId);
}

/** Whichever tasks it is on now. */
export function troubleRaisedOn(
  one: Pick<Trouble, "condition">,
  taskId: TaskId,
): boolean {
  return one.condition !== undefined && isTask(one.condition.subject, taskId);
}

/** The task report `one` speaks of: the one it stops, or, moved to a task of its own, the one it came from. Undefined: none. */
export function troubleTaskId(one: Trouble): TaskId | undefined {
  return one.blocking ? one.taskId : (one.aboutId ?? one.taskId);
}

export function handledAlready(one: Pick<Trouble, "number">): Reason {
  return {
    message: `${troubleRef(one.number)} はもう扱い済みです。`,
    shown: "この困りごとはもう扱い済みです。",
  };
}

/**
 * Why report `one` may not be moved to a task of its own (`trouble
 * separate`); undefined: it may. A separate report lets the work go on: a
 * stopped member's cannot (it stands on the task while the stop reads), nor
 * that of a cause several tasks share.
 */
export function separateRefusal(
  one: Trouble,
  markOf: (id: TaskId) => string,
): Reason | undefined {
  const ref = troubleRef(one.number);
  const retry = `「${TROUBLE_BUTTONS.retry}」`;
  if (!troubleOpen(one)) return handledAlready(one);
  if (!one.blocking)
    return {
      message: `${ref} is separate already${one.taskId === undefined ? "" : ` (on ${markOf(one.taskId)})`}.`,
      shown: "この困りごとはもう別のタスクになっています。",
    };
  if (one.condition?.kind === "member_stopped") {
    const why = `タスクのメンバーが止まっていることの報告です。${MOVING_DOES_NOT_HELP}${retry}でメンバーをまた動かせます。`;
    return { message: `${ref} は${why}`, shown: `この困りごとは${why}` };
  }
  if (one.taskIds !== undefined) {
    const why = `同じ原因で止まっていることの報告です。${MOVING_DOES_NOT_HELP}${CLOSES_BY_ITSELF}${retry}で、止まっているタスクすべてをいま試せます。`;
    return {
      message: `${ref} は ${one.taskIds.map(markOf).join(", ")} が${why}`,
      shown: `この困りごとは、いくつかのタスクが${why}`,
    };
  }
  return undefined;
}

/**
 * Report `one`, of a cause several tasks share, on tasks `ids` now and resting
 * on `resting`; undefined: on none any more, it is over.
 */
export function onTasks(
  one: Trouble,
  ids: readonly TaskId[],
  resting: readonly TaskId[] = [],
): Trouble | undefined {
  const first = ids[0] ?? resting[0];
  if (first === undefined) return undefined;
  const { restingIds: _was, ...kept } = one;
  void _was;
  return {
    ...kept,
    taskId: first,
    taskIds: ids,
    ...(resting.length === 0 ? {} : { restingIds: resting }),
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

export const REVISIONS_KEPT = 20;

export const troubleTitle = (title: string): string =>
  checkTitle(title, "困りごと");

export type TroubleChanges = Pick<WordsChanges, "title" | "markdown">;

/** Otherwise it stays as it was: open, its number, its place in the order. */
export function reviseTrouble(
  one: Trouble,
  change: TroubleChanges,
  by: ReportActor,
  now: number,
): Trouble {
  const title = troubleTitle(change.title ?? one.title);
  const was = troubleBody(one);
  const written =
    change.markdown === undefined ? undefined : checkMarkdown(change.markdown);
  if (title === one.title && (written === undefined || written === was))
    refuse(
      `${troubleRef(one.number)} はもうその文面です。何も変えていません。`,
    );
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

/** The open ones are all kept. */
export const HANDLED_TROUBLES_KEPT = 50;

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

/** Whose words raised a trouble no Agent did: a notice that ran out. */
export const RAN_OUT = "メンバーとリーダーで片づかなかった通知";

/** Whom the words typed at the foot of a trouble's card go to. */
export const BAR_GOES_TO = "メンバー（いなければリーダー）";
export const BAR_REACHES = `下のバーで言葉を送れば、${BAR_GOES_TO}に届く。`;

/** When a trouble DevHub raised closes with no one closing it. */
export const CLOSES_ITSELF: InRegister = {
  message: "この報告はひとりでに閉じます。",
  note: "この報告はひとりでに閉じる。",
};
export const CLOSES_BY_ITSELF = `原因がなくなれば、${CLOSES_ITSELF.message}`;

export const TROUBLE_BUTTONS = {
  retry: RETRY_LABEL,
  close: "閉じる",
  seen: "知らせを止める",
} as const;

export const CLOSES_THE_REPORT = `「${TROUBLE_BUTTONS.close}」: この報告を閉じるだけ。`;

export type TroubleButton = keyof typeof TROUBLE_BUTTONS;

export function isTroubleButton(value: unknown): value is TroubleButton {
  return typeof value === "string" && Object.hasOwn(TROUBLE_BUTTONS, value);
}

/**
 * The buttons report `one` offers now, in their order. One on a shared cause
 * (`taskIds`) is not the person's to close: it ends with its cause, and what they
 * can say is that they know, once.
 */
export function troubleButtons(
  one: Pick<Trouble, "taskIds" | "seen">,
): readonly TroubleButton[] {
  if (one.taskIds === undefined) return ["retry", "close"];
  return one.seen === undefined ? ["retry", "seen"] : ["retry"];
}

const closedBy = (button: keyof typeof TROUBLE_BUTTONS): string =>
  `「${TROUBLE_BUTTONS[button]}」で閉じました`;

/** As its task's history says it. */
const TROUBLE_ENDED: Readonly<Record<TroubleHandling, string>> = {
  retry: closedBy("retry"),
  close: closedBy("close"),
  over: "原因がなくなったので、ひとりでに閉じました",
  resolved: "リーダーが確かめて閉じました",
};

export function troubleEndWords(
  one: Pick<NonNullable<Trouble["handled"]>, "how" | "reason">,
): string {
  return `${TROUBLE_ENDED[one.how]}${one.reason === undefined ? "" : `: ${one.reason}`}`;
}

export function isTroubleHandling(value: unknown): value is TroubleHandling {
  return typeof value === "string" && Object.hasOwn(TROUBLE_ENDED, value);
}

export function troubleTaskTitle(report: Pick<Trouble, "title">): string {
  return cutTo(`困りごと: ${report.title}`, TITLE_LIMIT);
}

/** Undefined: it holds no more than its own. */
export function heldTogether(
  one: Pick<Trouble, "taskIds">,
): readonly TaskId[] | undefined {
  return one.taskIds === undefined || one.taskIds.length < 2
    ? undefined
    : one.taskIds;
}

/** `together`: those of `heldTogether`. */
export function holdsWords(
  together: readonly TaskNumber[] | undefined,
): string {
  return together === undefined
    ? "タスクを止めている"
    : `同じ原因で ${together.map(taskMark).join("、")} を止めている`;
}
