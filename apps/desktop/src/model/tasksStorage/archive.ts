/**
 * The archive's text (`model/archive.ts`), one line of JSON each: written
 * from what closed, and read back once, what each was in today's form with
 * it. A record is never rewritten, so one of an older DevHub's is turned into
 * today's here, by the same steps a tasks file's is (`old/records.ts`).
 *
 * Pure.
 */

import {
  escalationId,
  isNumbered,
  taskId,
  troubleId,
} from "../orchestrationIds.js";
import { closedKept, closedKey, type Closed } from "../archive.js";
import { isEscalationState, type Escalation } from "../escalations.js";
import { isTroubleHandling } from "../troubles.js";
import type { Task } from "../tasks.js";
import { isRecord } from "../escalationChecks.js";
import { escalationFrom } from "./current/escalation.js";
import { taskFrom } from "./current/task.js";
import { escalationToday, taskToday } from "./old/records.js";

/** `one` as its line. */
export function archiveLine(one: Closed): string {
  return `${JSON.stringify(closedKept(one))}\n`;
}

const taskThen = (record: Record<string, unknown>): Task =>
  taskFrom(taskToday(record, []), 0);

// What it leaves out is nowhere lost: the archive's line stays as it was
// written, and what closed is under nobody's watch.
const escalationThen = (record: Record<string, unknown>): Escalation =>
  escalationFrom(escalationToday(record, []), "a closed escalation");

/** `record` as `read` reads it; nothing, for one it refuses: the line still says what closed. */
function was<T>(
  record: unknown,
  read: (record: Record<string, unknown>) => T,
): { readonly was?: T } {
  if (!isRecord(record)) return {};
  try {
    return { was: read(record) };
  } catch {
    return {};
  }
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
    else records.set(closedKey(one), one);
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
  if (!isRecord(value)) return undefined;
  const { kind, id, title, at, how, why, state, handled, record } = value;
  if (
    !isNumbered(id) ||
    typeof title !== "string" ||
    typeof at !== "number" ||
    !("record" in value)
  )
    return undefined;
  const on = value["taskId"];
  switch (kind) {
    case "task":
      return how === "完了" || how === "外す"
        ? {
            kind,
            id: taskId(id),
            title,
            how,
            at,
            ...(typeof why === "string" ? { why } : {}),
            record,
            ...was(record, taskThen),
          }
        : undefined;
    case "escalation":
      return isNumbered(on) && isEscalationState(state)
        ? {
            kind,
            id: escalationId(id),
            taskId: taskId(on),
            title,
            state,
            at,
            ...(typeof how === "string" ? { how } : {}),
            record,
            ...was(record, escalationThen),
          }
        : undefined;
    case "trouble":
      return (on === 0 || isNumbered(on)) && isTroubleHandling(handled)
        ? {
            kind,
            id: troubleId(id),
            taskId: on === 0 ? on : taskId(on),
            title,
            handled,
            at,
            record,
          }
        : undefined;
    default:
      return undefined;
  }
}
