/**
 * The archive: a task done or dropped, an escalation closed and a trouble
 * handled, once it has left the tasks file (`docs/orchestrator.md`, "Tasks").
 * How a line is written and read is the storage's (`tasksStorage/archive.ts`).
 */

import { raisedOnJson } from "./tasksStorage/current/condition.js";
import type { CleanupHold, TaskEnd, Task } from "./tasks.js";
import { taskMark, taskTag, type TaskNumber } from "./orchestrationNumbers.js";
import { troubleJson, type Trouble, type TroubleHandling } from "./troubles.js";
import {
  closedAt,
  escalationState,
  type Escalation,
  type EscalationState,
} from "./escalations.js";
import {
  type Raised,
  type RaisedLabel,
  raisedRef,
  raisedTag,
} from "./raised.js";
import { taskJson } from "./tasksStorage/current/task.js";

export const ARCHIVE_FILE = "orchestrator-archive.jsonl";

export interface ClosedTask extends Pick<Task, "id" | "number" | "title"> {
  readonly kind: "task";
  readonly what: TaskEnd;
  readonly at: number;
  /** Why, as it was decided (`Task.cleanupHold`), else the note it was closed with. */
  readonly why?: string;
  /** The task when it left; absent: its record does not read. */
  readonly was?: Task;
  readonly record: unknown;
}

export interface ClosedEscalation
  extends Pick<Escalation, "id" | "number" | "taskId" | "title"> {
  readonly kind: "escalation";
  readonly taskNumber: TaskNumber;
  readonly state: EscalationState;
  readonly at: number;
  /** The answer's words, or why it was withdrawn. */
  readonly how?: string;
  readonly was?: Escalation;
  readonly record: unknown;
}

export interface ClosedTrouble
  extends Pick<Trouble, "id" | "number" | "taskId" | "title"> {
  readonly kind: "trouble";
  /** Absent as `taskId` is. */
  readonly taskNumber?: TaskNumber;
  readonly handled: TroubleHandling;
  readonly at: number;
  readonly record: unknown;
}

export type Closed = ClosedTask | ClosedEscalation | ClosedTrouble;

export type TaskClose = Pick<CleanupHold, "what" | "note">;

/** `task`, as it stood last, leaving the tasks file at `now` by `close`. */
export function closedTask(
  task: Task,
  { what, note }: TaskClose,
  now: number,
): ClosedTask {
  const why = task.cleanupHold?.why ?? note;
  return {
    kind: "task",
    id: task.id,
    number: task.number,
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
  taskNumber: TaskNumber,
  now: number,
): ClosedEscalation {
  const how = escalation.answer?.markdown ?? escalation.withdrawn?.note;
  return {
    kind: "escalation",
    id: escalation.id,
    number: escalation.number,
    taskId: escalation.taskId,
    taskNumber,
    title: escalation.title,
    state: escalationState(escalation),
    at: closedAt(escalation) ?? now,
    ...(how === undefined ? {} : { how }),
    was: escalation,
    record: raisedOnJson(escalation),
  };
}

export function closedTrouble(
  report: Trouble,
  taskNumber: TaskNumber | undefined,
  now: number,
): ClosedTrouble {
  return {
    kind: "trouble",
    id: report.id,
    number: report.number,
    ...(report.taskId === undefined ? {} : { taskId: report.taskId }),
    ...(taskNumber === undefined ? {} : { taskNumber }),
    title: report.title,
    handled: report.handled?.how ?? "over",
    at: report.handled?.at ?? now,
    record: raisedOnJson(troubleJson(report)),
  };
}

/**
 * What is kept of `one`: its line in the archive, and the data it is shown
 * with.
 */
export function closedKept(one: Closed): object {
  if (one.kind === "trouble") return one;
  const { was: _was, ...kept } = one;
  if (kept.kind === "escalation") return kept;
  const { kind, id, number, title, what, ...rest } = kept;
  return { kind, id, number, title, how: what, ...rest };
}

/** What the Orchestrator keeps, as a person and an Agent name it. */
export type KeptLabel = RaisedLabel | Pick<ClosedTask, "kind" | "number">;

export type KeptRef = Raised | Pick<ClosedTask, "kind" | "id">;

export function closedRef(one: KeptLabel): string {
  return one.kind === "task" ? taskMark(one.number) : raisedRef(one);
}

export function closedLine(one: Closed): string {
  const at = new Date(one.at).toISOString();
  switch (one.kind) {
    case "task":
      return `${taskTag(one)}: ${at} に ${one.what} で閉じました${one.why === undefined ? "" : ` (${one.why})`}`;
    case "escalation":
      return `${raisedTag(one)} (${taskMark(one.taskNumber)}): ${at} に ${one.state} で閉じました`;
    case "trouble":
      return `${raisedTag(one)}${one.taskNumber === undefined ? "" : ` (${taskMark(one.taskNumber)})`}: ${at} に ${one.handled} で閉じました`;
  }
}

export function closedReading(one: Closed): string {
  switch (one.kind) {
    case "task":
      return `記録: 'task show ${String(one.number)}'`;
    case "escalation":
      return `記録: 'escalation show ${String(one.number)}'`;
    case "trouble":
      return one.taskNumber === undefined
        ? "タスクはなし"
        : `タスク: 'task show ${String(one.taskNumber)}'`;
  }
}

/** What the person is told of one there is none of any more. */
export const NOT_HELD_SHOWN: Readonly<Record<Closed["kind"], string>> = {
  task: "このタスクはもうありません。",
  escalation: "このエスカレーションはもうありません。",
  trouble: "この困りごとはもうありません。",
};

/**
 * A closed one shown: what it was in one line, how it ended, where its log is,
 * and the record as it was stored when it closed.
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

const ESCALATION_CLOSED_WORDS: Readonly<
  Partial<Record<EscalationState, string>>
> = {
  answered: "回答済み",
  withdrawn: "取り下げ",
};

export type ClosedLink = (
  | Pick<ClosedTask, "kind" | "number" | "title" | "at">
  | Pick<ClosedEscalation, "kind" | "number" | "title" | "at" | "taskNumber">
) & {
  /** How it closed, in the person's words (`TaskEnd`, `ESCALATION_CLOSED_WORDS`). */
  readonly how: string;
};

export type BoardRef = Exclude<KeptLabel, { kind: "trouble" }>;

export type ClosedKind = BoardRef["kind"];

export function closedLink(one: Closed): ClosedLink | undefined {
  switch (one.kind) {
    case "task":
      return {
        kind: "task",
        number: one.number,
        title: one.title,
        how: one.what,
        at: one.at,
      };
    case "escalation":
      return {
        kind: "escalation",
        number: one.number,
        title: one.title,
        how: ESCALATION_CLOSED_WORDS[one.state] ?? one.state,
        at: one.at,
        taskNumber: one.taskNumber,
      };
    case "trouble":
      return undefined;
  }
}
