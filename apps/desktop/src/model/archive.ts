/**
 * The archive (statiolake/project-items#207): what leaves the tasks file
 * for good — a task done or dropped, an escalation closed past the kept
 * ones, a handled bug report past the kept ones — is kept apart, never
 * edited again, so that a reference to it (`%N`, `!N`, `bug N`, a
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
 * Pure.
 */

import type { BugReport } from "./bugReports.js";
import { closedAt, escalationState, type Escalation } from "./escalations.js";
import type { Task } from "./tasks.js";

/** The archive's file, beside the tasks file. */
export const ARCHIVE_FILE = "orchestrator-archive.jsonl";

/** How a task ended. */
export type TaskEnd = "完了" | "外す";

/** A task done or dropped. */
export interface ClosedTask {
  readonly kind: "task";
  readonly id: number;
  readonly title: string;
  readonly how: TaskEnd;
  /** When it ended. */
  readonly at: number;
  /** Why, as it was decided (`Task.cleanupHold`, `done.note`). */
  readonly why?: string;
  /** The task as it was stored when it left. */
  readonly record: unknown;
}

/** An escalation closed (answered or withdrawn). */
export interface ClosedEscalation {
  readonly kind: "escalation";
  readonly id: number;
  readonly taskId: number;
  readonly title: string;
  /** "answered" or "withdrawn" (`escalationState`). */
  readonly state: string;
  readonly at: number;
  /** The answer's words, or why it was withdrawn. */
  readonly how?: string;
  readonly record: unknown;
}

/** A bug report handled. */
export interface ClosedBug {
  readonly kind: "bug";
  readonly id: number;
  readonly taskId: number;
  readonly title: string;
  /** "retry", "close" or "over" (`BugReportHandling`). */
  readonly handled: string;
  readonly at: number;
  readonly record: unknown;
}

export type Closed = ClosedTask | ClosedEscalation | ClosedBug;

/**
 * A task leaving the tasks file: how it ended, read off what it records —
 * its close or drop as decided (`decided`: `Task.cleanupHold`, as it stood
 * before the close took it off).
 */
export function closedTask(
  task: Task,
  now: number,
  decided: Task["cleanupHold"] = task.cleanupHold,
): ClosedTask {
  const how: TaskEnd =
    task.done !== undefined
      ? "完了"
      : decided?.what === "完了"
        ? "完了"
        : "外す";
  const why = decided?.why ?? task.done?.note;
  return {
    kind: "task",
    id: task.id,
    title: task.title,
    how,
    at: task.done?.at ?? decided?.at ?? now,
    ...(why === undefined ? {} : { why }),
    record: task,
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
    record: escalation,
  };
}

export function closedBug(report: BugReport, now: number): ClosedBug {
  return {
    kind: "bug",
    id: report.id,
    taskId: report.taskId,
    title: report.title,
    handled: report.handled?.how ?? "over",
    at: report.handled?.at ?? now,
    record: report,
  };
}

/** One record as its line in the archive. */
export function archiveLine(one: Closed): string {
  return `${JSON.stringify(one)}\n`;
}

/** Where a record is found: its kind and number. */
export function closedKey(kind: Closed["kind"], id: number): string {
  return `${kind} ${String(id)}`;
}

/**
 * The archive read: each record by `closedKey` (a number twice: the last
 * line wins), and the lines that do not read (`unread`, counted: said
 * wherever a lookup finds nothing, never dropped in silence).
 */
export function readArchive(text: string): {
  readonly records: ReadonlyMap<string, Closed>;
  readonly unread: number;
} {
  const records = new Map<string, Closed>();
  let unread = 0;
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    const one = closedFrom(line);
    if (one === undefined) unread += 1;
    else records.set(closedKey(one.kind, one.id), one);
  }
  return { records, unread };
}

function closedFrom(line: string): Closed | undefined {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (typeof value !== "object" || value === null) return undefined;
  const one = value as Record<string, unknown>;
  const number = (key: string) =>
    typeof one[key] === "number" && Number.isInteger(one[key]);
  if (
    !number("id") ||
    typeof one["title"] !== "string" ||
    typeof one["at"] !== "number" ||
    !("record" in one)
  )
    return undefined;
  switch (one["kind"]) {
    case "task":
      return one["how"] === "完了" || one["how"] === "外す"
        ? (one as unknown as ClosedTask)
        : undefined;
    case "escalation":
      return number("taskId") && typeof one["state"] === "string"
        ? (one as unknown as ClosedEscalation)
        : undefined;
    case "bug":
      return number("taskId") && typeof one["handled"] === "string"
        ? (one as unknown as ClosedBug)
        : undefined;
    default:
      return undefined;
  }
}

/** How a closed one is named: `%N`, `!N`, `bug N`. */
export function closedRef(one: Pick<Closed, "kind" | "id">): string {
  switch (one.kind) {
    case "task":
      return `%${String(one.id)}`;
    case "escalation":
      return `!${String(one.id)}`;
    case "bug":
      return `bug ${String(one.id)}`;
  }
}

/** What it was, in one line: number, title, and how and when it closed. */
export function closedLine(one: Closed): string {
  const at = new Date(one.at).toISOString();
  switch (one.kind) {
    case "task":
      return `${closedRef(one)} 「${one.title}」 closed: ${one.how} at ${at}${one.why === undefined ? "" : ` (${one.why})`}`;
    case "escalation":
      return `${closedRef(one)} 「${one.title}」 on %${String(one.taskId)} closed: ${one.state} at ${at}`;
    case "bug":
      return `${closedRef(one)} 「${one.title}」 on %${String(one.taskId)} closed: ${one.handled} at ${at}`;
  }
}

/** Where its record and its log are read (`task show`, `decisions search`). */
export function closedReading(one: Closed): string {
  switch (one.kind) {
    case "task":
      return `its record: 'devhub --tell task show ${String(one.id)}'; its log: 'devhub --tell decisions search %${String(one.id)}'`;
    case "escalation":
      return `its record: 'devhub --tell escalation show ${String(one.id)}'; its log: 'devhub --tell decisions search !${String(one.id)}'`;
    case "bug":
      return `its task: 'devhub --tell task show ${String(one.taskId)}'`;
  }
}

/**
 * The answer to a write that names a closed one: what it was, that it is
 * read only and nothing changed, and where to read it. New work goes in a
 * new task.
 */
export function closedRefusal(one: Closed): string {
  return `${closedLine(one)}. What is closed is read only: nothing changed (${closedReading(one)}).${one.kind === "task" ? ` Work that goes on is a new task: 'devhub --tell task new'.` : ""}`;
}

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
    `read only (in the archive): ${closedReading(one)}`,
    "",
    "as stored when it closed:",
    JSON.stringify(one.record, null, 1),
  ];
}

/** A closed escalation's question as it was asked (`escalation show --body`). */
export function closedQuestion(one: ClosedEscalation): string | undefined {
  const record = one.record as { question?: { markdown?: unknown } } | null;
  const markdown = record?.question?.markdown;
  return typeof markdown === "string" ? markdown : undefined;
}

/** How a closed escalation's state reads on a link: 回答済み / 取り下げ. */
const ESCALATION_CLOSED_WORDS: Readonly<Record<string, string>> = {
  answered: "回答済み",
  withdrawn: "取り下げ",
};

/**
 * A closed task or escalation as a `devhub:` link shows it (`ClosedLinkWire`):
 * what it was, how and when it closed. A bug report has no link of its own.
 */
export function closedLink(one: Closed):
  | {
      readonly kind: "task" | "escalation";
      readonly id: number;
      readonly title: string;
      readonly how: string;
      readonly at: number;
      readonly taskId?: number;
    }
  | undefined {
  switch (one.kind) {
    case "task":
      return {
        kind: "task",
        id: one.id,
        title: one.title,
        how: one.how,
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
    case "bug":
      return undefined;
  }
}
