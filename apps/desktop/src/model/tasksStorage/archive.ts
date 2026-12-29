/**
 * The archive's text (`model/archive.ts`), one line of JSON each: written
 * from what closed, and read back once, what each was in today's form with
 * it. A record is never rewritten, so one of an older DevHub's is turned into
 * today's here, by the same steps a tasks file's is (`old/records.ts`).
 *
 * Pure.
 */

import { finiteNumber, jsonIn } from "../jsonValue.js";
import { isRecord, listIn } from "../record.js";
import {
  escalationId,
  isNumbered,
  taskId,
  troubleId,
} from "../orchestrationIds.js";
import {
  closedKept,
  closedKey,
  type Closed,
  type ClosedTask,
} from "../archive.js";
import { isEscalationState, type Escalation } from "../escalations.js";
import { isTroubleHandling } from "../troubles.js";
import { isTaskEnd, type Task } from "../tasks.js";
import { taskRef, nodeText } from "../plan.js";
import { nextNumber } from "./current/file.js";
import { escalationFrom } from "./current/escalation.js";
import { taskFrom } from "./current/task.js";
import { escalationToday, taskToday } from "./old/records.js";
import type { ToldStored } from "./old/values.js";
import { TROUBLE_LISTS } from "./unnumbered.js";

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
 * `value`, a tasks file of any version, without the closed tasks an older
 * DevHub kept in it (`done`), nor an edge at one — what came after it waits on
 * it no more —, and those, as the archive keeps them. Said: how many, then
 * each whose title or time did not read.
 */
export function withoutEnded(
  value: Record<string, unknown>,
  now: number,
): ToldStored & { readonly ended: readonly ClosedTask[] } {
  const { tasks, edges } = value;
  if (!Array.isArray(tasks)) return { value, ended: [], said: [] };
  const ended: ClosedTask[] = [];
  const said: string[] = [];
  /** The agents of those: who raised a trouble there was a member (`old/records.ts`). */
  const members = new Set<unknown>();
  const open = tasks.filter((one: unknown) => {
    if (!isRecord(one) || !isRecord(one["done"]) || !isNumbered(one["id"]))
      return true;
    const { title } = one;
    const { at: written, note } = one["done"];
    const at = finiteNumber(written);
    const timed = at !== undefined;
    if (!timed || typeof title !== "string")
      said.push(
        `closed task %${String(one["id"])}'s ${timed ? "title" : "time of completion"} did not read: ${JSON.stringify(timed ? title : written)}; the archive has its record as it was.`,
      );
    for (const agent of listIn(one["agents"]))
      if (isRecord(agent)) members.add(agent["agentId"]);
    ended.push({
      kind: "task",
      id: taskId(one["id"]),
      title: typeof title === "string" ? title : "",
      what: "完了",
      at: at ?? now,
      ...(typeof note === "string" && note !== "" ? { why: note } : {}),
      record: one,
      ...was(one, taskThen),
    });
    return false;
  });
  if (ended.length === 0) return { value, ended, said };
  const last = Math.max(...ended.map((one) => one.id));
  const gone = new Set<unknown>(ended.map((one) => nodeText(taskRef(one.id))));
  return {
    value: {
      ...value,
      tasks: open,
      // Their numbers are given no more.
      nextTask: nextNumber(value["nextTask"], last),
      ...Object.fromEntries(
        TROUBLE_LISTS.filter((key) => Array.isArray(value[key])).map((key) => [
          key,
          listIn(value[key]).map((one) =>
            isRecord(one) &&
            one["origin"] === "agent" &&
            members.has(one["agentId"])
              ? { ...one, origin: "member", raisedBy: one["agentId"] }
              : one,
          ),
        ]),
      ),
      ...(Array.isArray(edges)
        ? {
            edges: edges.filter(
              (edge: unknown) =>
                !isRecord(edge) ||
                (!gone.has(edge["from"]) && !gone.has(edge["to"])),
            ),
          }
        : {}),
    },
    ended,
    said: [
      `${String(ended.length)} closed task(s) went to the archive.`,
      ...said,
    ],
  };
}

/**
 * The archive read: each record by `closedKey` (a number twice: the last
 * line wins), and the lines that do not read (`unread`, counted: said
 * wherever a lookup finds nothing, never dropped in silence).
 */
export interface ArchiveRead {
  readonly records: Map<string, Closed>;
  readonly unread: number;
}

/** `text`, the archive, read. */
export function readArchive(text: string): ArchiveRead {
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
  const value = jsonIn(line);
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
      return isTaskEnd(how)
        ? {
            kind,
            id: taskId(id),
            title,
            what: how,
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
