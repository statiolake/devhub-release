/**
 * The archive's text (`model/archive.ts`), one line of JSON each.
 */

import { closedKept, type Closed } from "../archive.js";
import { type Escalation, isEscalationState } from "../escalations.js";
import {
  type EscalationId,
  readId,
  type TaskId,
  type TroubleId,
} from "../ids.js";
import { jsonIn } from "../jsonValue.js";
import {
  type EscalationNumber,
  isNumbered,
  type TaskNumber,
  type TroubleNumber,
} from "../orchestrationNumbers.js";
import { isRecord } from "../record.js";
import { isTaskEnd, type Task } from "../tasks.js";
import { isTroubleHandling } from "../troubles.js";
import { escalationFrom } from "./current/escalation.js";
import { taskFrom } from "./current/task.js";

export function archiveLine(one: Closed): string {
  return `${JSON.stringify(closedKept(one))}\n`;
}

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

/** A closed task as it was, where its record reads. */
export const taskWas = (record: unknown): { readonly was?: Task } =>
  was(record, (one) => taskFrom(one, 0));

const escalationWas = (record: unknown): { readonly was?: Escalation } =>
  was(record, (one) => escalationFrom(one, "a closed escalation"));

/**
 * The archive read: each record by its id (one twice: the last line
 * wins), and the lines that do not read (`unread`, counted: said
 * wherever a lookup finds nothing, never dropped in silence).
 */
export interface ArchiveRead {
  readonly records: Map<Closed["id"], Closed>;
  readonly unread: number;
}

export function readArchive(text: string): ArchiveRead {
  const records = new Map<Closed["id"], Closed>();
  let unread = 0;
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    const one = closedFrom(line);
    if (one === undefined) unread += 1;
    else records.set(one.id, one);
  }
  return { records, unread };
}

function closedFrom(line: string): Closed | undefined {
  const value = jsonIn(line);
  if (!isRecord(value)) return undefined;
  const { kind, number, title, at, how, why, state, handled, record } = value;
  if (
    !isNumbered(number) ||
    typeof title !== "string" ||
    typeof at !== "number" ||
    !("record" in value)
  )
    return undefined;
  const taskId = readId<TaskId>(value["taskId"]);
  const { taskNumber } = value;
  const on =
    taskId === undefined || !isNumbered(taskNumber)
      ? undefined
      : { taskId, taskNumber: taskNumber as TaskNumber };
  switch (kind) {
    case "task": {
      const id = readId<TaskId>(value["id"]);
      return id === undefined || !isTaskEnd(how)
        ? undefined
        : {
            kind,
            id,
            number: number as TaskNumber,
            title,
            what: how,
            at,
            ...(typeof why === "string" ? { why } : {}),
            record,
            ...taskWas(record),
          };
    }
    case "escalation": {
      const id = readId<EscalationId>(value["id"]);
      return id === undefined || on === undefined || !isEscalationState(state)
        ? undefined
        : {
            kind,
            id,
            number: number as EscalationNumber,
            ...on,
            title,
            state,
            at,
            ...(typeof how === "string" ? { how } : {}),
            record,
            ...escalationWas(record),
          };
    }
    case "trouble": {
      const id = readId<TroubleId>(value["id"]);
      return id === undefined || !isTroubleHandling(handled)
        ? undefined
        : {
            kind,
            id,
            number: number as TroubleNumber,
            ...on,
            title,
            handled,
            at,
            record,
          };
    }
    default:
      return undefined;
  }
}
