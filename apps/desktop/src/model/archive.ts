/**
 * The archive: what leaves the tasks file
 * for good — a task done or dropped, an escalation closed past the kept
 * ones, a handled trouble past the kept ones — is kept apart, never
 * edited again, so that a reference to it (`%N`, `!N`, `trouble N`, a
 * `devhub:` link) still says what it was instead of nothing.
 *
 * - **Apart.** One line of JSON each, appended in the order they left, in
 *   a file of its own beside the tasks file (`ARCHIVE_FILE`). The tasks
 *   file and the loop hold only what is open, as before: the loop never
 *   reads the archive; a lookup does, the first time one is asked.
 * - **Read only.** A record is what was stored when it left, with what
 *   was decided of it (done or dropped, why, when). Nothing writes to it
 *   again: a write that names one is refused with what it was
 *   (`closedRefusal`).
 * - **Numbers** are never given again: the counters are the tasks file's,
 *   and only ever grow.
 *
 * How a line is written and read is the storage's
 * (`tasksStorage/archive.ts`).
 *
 * Pure.
 */

import { raisedOnJson } from "./tasksStorage/current/condition.js";
import type { CleanupHold, TaskEnd, Task } from "./tasks.js";
import { taskMark, type TitledTask } from "./orchestrationIds.js";
import { troubleJson, type Trouble, type TroubleHandling } from "./troubles.js";
import {
  closedAt,
  escalationState,
  type Escalation,
  type EscalationState,
} from "./escalations.js";
import { type Raised, raisedRef } from "./raised.js";
import { taskJson } from "./tasksStorage/current/task.js";

/** The archive's file, beside the tasks file. */
export const ARCHIVE_FILE = "orchestrator-archive.jsonl";

/** A task done or dropped. */
export interface ClosedTask extends TitledTask {
  readonly kind: "task";
  readonly what: TaskEnd;
  /** When it ended. */
  readonly at: number;
  /** Why, as it was decided (`Task.cleanupHold`), else the note it was closed with. */
  readonly why?: string;
  /** The task when it left; absent: its record does not read. */
  readonly was?: Task;
  /** The same as stored, to be shown as it is (`closedRecordLines`). */
  readonly record: unknown;
}

/** An escalation closed (answered or withdrawn). */
export interface ClosedEscalation
  extends Pick<Escalation, "id" | "taskId" | "title"> {
  readonly kind: "escalation";
  readonly state: EscalationState;
  readonly at: number;
  /** The answer's words, or why it was withdrawn. */
  readonly how?: string;
  /** The escalation when it left; absent: its record does not read. */
  readonly was?: Escalation;
  /** The same as stored, to be shown as it is (`closedRecordLines`). */
  readonly record: unknown;
}

/** A trouble handled. */
export interface ClosedTrouble
  extends Pick<Trouble, "id" | "taskId" | "title"> {
  readonly kind: "trouble";
  readonly handled: TroubleHandling;
  readonly at: number;
  /** The trouble as stored, to be shown as it is. */
  readonly record: unknown;
}

export type Closed = ClosedTask | ClosedEscalation | ClosedTrouble;

/** How a task is closed: 完了 or 外す, and the note given with it. */
export type TaskClose = Pick<CleanupHold, "what" | "note">;

/**
 * `task`, as it stood last, leaving the tasks file at `now` by `close`: why is
 * what was decided on it (`Task.cleanupHold`), else the note.
 */
export function closedTask(
  task: Task,
  { what, note }: TaskClose,
  now: number,
): ClosedTask {
  const why = task.cleanupHold?.why ?? note;
  return {
    kind: "task",
    id: task.id,
    title: task.title,
    what,
    at: now,
    ...(why === undefined ? {} : { why }),
    was: task,
    record: taskJson(task),
  };
}

export function closedEscalation(
  escalation: Escalation,
  now: number,
): ClosedEscalation {
  const how = escalation.answer?.markdown ?? escalation.withdrawn?.note;
  return {
    kind: "escalation",
    id: escalation.id,
    taskId: escalation.taskId,
    title: escalation.title,
    state: escalationState(escalation),
    at: closedAt(escalation) ?? now,
    ...(how === undefined ? {} : { how }),
    was: escalation,
    record: raisedOnJson(escalation),
  };
}

export function closedTrouble(report: Trouble, now: number): ClosedTrouble {
  return {
    kind: "trouble",
    id: report.id,
    taskId: report.taskId,
    title: report.title,
    handled: report.handled?.how ?? "over",
    at: report.handled?.at ?? now,
    record: raisedOnJson(troubleJson(report)),
  };
}

/**
 * What is kept of `one`: its line in the archive, and the data it is shown
 * with. A task's end (`ClosedTask.what`) is `how` there.
 */
export function closedKept(one: Closed): object {
  if (one.kind === "trouble") return one;
  const { was: _was, ...kept } = one;
  if (kept.kind === "escalation") return kept;
  const { kind, id, title, what, ...rest } = kept;
  return { kind, id, title, how: what, ...rest };
}

/** Where a record is found: its kind and number. */
export function closedKey({ kind, id }: Numbered): string {
  return `${kind} ${String(id)}`;
}

/** A number of one of the rows: a task's, an escalation's, a trouble's. */
export type Numbered = Raised | Pick<ClosedTask, "kind" | "id">;

/** How one is named: `%N`, `!N`, `trouble N`. */
export function closedRef(one: Numbered): string {
  return one.kind === "task" ? taskMark(one.id) : raisedRef(one);
}

/** What it was, in one line: number, title, and how and when it closed. */
export function closedLine(one: Closed): string {
  const at = new Date(one.at).toISOString();
  switch (one.kind) {
    case "task":
      return `${closedRef(one)} 「${one.title}」: ${at} に ${one.what} で閉じました${one.why === undefined ? "" : ` (${one.why})`}`;
    case "escalation":
      return `${closedRef(one)} 「${one.title}」 (${taskMark(one.taskId)}): ${at} に ${one.state} で閉じました`;
    case "trouble":
      return `${closedRef(one)} 「${one.title}」 (${taskMark(one.taskId)}): ${at} に ${one.handled} で閉じました`;
  }
}

/** Where its record is read (`task show`, `escalation show`). */
export function closedReading(one: Closed): string {
  switch (one.kind) {
    case "task":
      return `記録: 'task show ${String(one.id)}'`;
    case "escalation":
      return `記録: 'escalation show ${String(one.id)}'`;
    case "trouble":
      return `タスク: 'task show ${String(one.taskId)}'`;
  }
}

/** What the person is told of one there is none of any more. */
export const NOT_HELD_SHOWN: Readonly<Record<Closed["kind"], string>> = {
  task: "このタスクはもうありません。",
  escalation: "このエスカレーションはもうありません。",
  trouble: "この困りごとはもうありません。",
};

/**
 * A closed one shown (`task show`, `escalation show` of one the archive
 * keeps): what it was in one line, how it ended, where its log is, and the
 * record as it was stored when it closed.
 */
export function closedRecordLines(one: Closed): readonly string[] {
  return [
    closedLine(one),
    ...(one.kind === "escalation" && one.how !== undefined
      ? [`${one.state === "answered" ? "answer" : "withdrawn"}: ${one.how}`]
      : []),
    `読むだけ (アーカイブ): ${closedReading(one)}`,
    "",
    "閉じたときの記録:",
    JSON.stringify(one.record, null, 1),
  ];
}

/** How a closed escalation's state reads on a link: 回答済み / 取り下げ. */
const ESCALATION_CLOSED_WORDS: Readonly<
  Partial<Record<EscalationState, string>>
> = {
  answered: "回答済み",
  withdrawn: "取り下げ",
};

/**
 * A task or escalation closed, as a `devhub:` link to it shows it: what it
 * was and how and when it closed.
 */
export type ClosedLink = (
  | Pick<ClosedTask, "kind" | "id" | "title" | "at">
  | Pick<ClosedEscalation, "kind" | "id" | "title" | "at" | "taskId">
) & {
  /** How it closed: 完了 / 外す (a task), 回答済み / 取り下げ (an escalation). */
  readonly how: string;
};

/** A task (`%N`) or an escalation (`!N`) by its number: what of the board a link names, closed or not. */
export type BoardRef = Exclude<Numbered, { kind: "trouble" }>;

export type ClosedKind = BoardRef["kind"];

/**
 * A closed task or escalation as a `devhub:` link shows it (`ClosedLink`):
 * what it was, how and when it closed. A trouble has no link of its own.
 */
export function closedLink(one: Closed): ClosedLink | undefined {
  switch (one.kind) {
    case "task":
      return {
        kind: "task",
        id: one.id,
        title: one.title,
        how: one.what,
        at: one.at,
      };
    case "escalation":
      return {
        kind: "escalation",
        id: one.id,
        title: one.title,
        how: ESCALATION_CLOSED_WORDS[one.state] ?? one.state,
        at: one.at,
        taskId: one.taskId,
      };
    case "trouble":
      return undefined;
  }
}
