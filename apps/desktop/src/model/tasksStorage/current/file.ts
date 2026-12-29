/**
 * The tasks file's JSON in today's form read into a `TasksFile`
 * (`model/tasksFile.ts`): refused whole, as the corrupt file it is, or
 * accepted whole. An older form is turned into today's first (`../old/`).
 */

import { finiteNumber, isWhole } from "../../jsonValue.js";
import { refuse } from "../../escalationChecks.js";
import { isRecord } from "../../record.js";
import { TASKS_FILE } from "../../tasksFile.js";
import {
  isNumbered,
  gateId,
  taskMark,
  type TaskId,
} from "../../orchestrationIds.js";
import { agentIdWritten } from "../../ids.js";
import type { IssuePair } from "../../issueDependencies.js";
import {
  isTaskRef,
  type NodeRef,
  type PlanEdge,
  refId,
  sameEdge,
} from "../../plan.js";
import { rowsStanding } from "../../row.js";
import {
  EMPTIED_GATES_MAX,
  type EmptiedGate,
  type TasksFile,
  type UnreadRecord,
} from "../../tasksFile.js";
import { escalationFrom } from "./escalation.js";
import { readRows } from "./ledger.js";
import { lessonFailureFrom, memoryGivenFrom, readLessons } from "./memory.js";
import { edgeFrom, gateFrom } from "./plan.js";
import { taskFrom, taskJson } from "./task.js";
import { troubleFrom } from "./trouble.js";

/** The version of the stored form this DevHub writes; every older one is `../old/`'s to turn into it. */
export const TASKS_FILE_VERSION = 11;

/** `file` as it is written: its version first, the ledger under `standings`, a list with nothing in it left out. */
export function tasksJson(file: TasksFile): Record<string, unknown> {
  const {
    tasks,
    rows,
    troubles,
    emptiedGates,
    issueDependencies,
    lessons,
    unread,
    ...rest
  } = file;
  const lists = {
    troubles,
    emptiedGates,
    issueDependencies,
    standings: rows,
    lessons,
    unread,
  };
  return {
    version: TASKS_FILE_VERSION,
    ...rest,
    tasks: tasks.map(taskJson),
    ...Object.fromEntries(
      Object.entries(lists).filter(([, list]) => list.length > 0),
    ),
  };
}

/** A file read back: refused whole, as the corrupt file it is, or accepted whole. */
export function tasksFromJson(value: unknown): TasksFile {
  if (!isRecord(value)) refuse("the tasks file is not a JSON object.");
  if (value["version"] !== TASKS_FILE_VERSION)
    refuse(
      `the tasks file is version ${String(value["version"])}, and this DevHub reads ${String(TASKS_FILE_VERSION)}.`,
    );
  if (!Array.isArray(value["tasks"]) || !Array.isArray(value["escalations"]))
    refuse("the tasks file has no list of tasks and escalations.");
  const tasks = value["tasks"].map(taskFrom);
  const seen = new Map<number, TaskId>();
  for (const one of tasks) {
    if (one.priority === undefined) continue;
    const other = seen.get(one.priority);
    if (other !== undefined)
      refuse(
        `tasks ${taskMark(other)} and ${taskMark(one.id)} are open with one priority, ${String(one.priority)}.`,
      );
    seen.set(one.priority, one.id);
  }
  const escalations = value["escalations"].map((one: unknown, at: number) =>
    escalationFrom(one, `escalation ${String(at + 1)}`),
  );
  const taskIds = new Set(tasks.map((one) => one.id));
  if (taskIds.size !== tasks.length)
    refuse("the tasks file has two tasks with one id.");
  const escalationIds = new Set(escalations.map((one) => one.id));
  if (escalationIds.size !== escalations.length)
    refuse("the tasks file has two escalations with one id.");
  // A trouble that does not read refuses the file: one left out would
  // let a task its blocking report holds go.
  const troubles = (() => {
    const raw = value["troubles"];
    if (raw === undefined) return [];
    if (!Array.isArray(raw))
      refuse("the tasks file's troubles are not a list.");
    return raw.map((one: unknown, at: number) => {
      const read = troubleFrom(one);
      if (read === undefined)
        refuse(
          `trouble ${String(at + 1)} of the tasks file does not read: ${JSON.stringify(one)}`,
        );
      return read;
    });
  })();
  const troubleIds = new Set(troubles.map((one) => one.id));
  if (troubleIds.size !== troubles.length)
    refuse("the tasks file has two troubles with one id.");
  // Every escalation is on a task (`escalationFrom` refuses one on none:
  // version 7's are converted, `migrateTasksV7`); a closed one may name a
  // task no longer held. What the board held apart before version 7 is
  // not here (`migrateTasksV6`).
  if (value["pastAlarms"] !== undefined)
    refuse(
      "the tasks file has `pastAlarms`, which version 7 keeps as escalations: a file of an older DevHub is converted when it is read.",
    );
  if (Array.isArray(value["standings"]))
    for (const row of value["standings"])
      if (
        isRecord(row) &&
        (row["board"] !== undefined ||
          row["answered"] !== undefined ||
          row["note"] !== undefined)
      )
        refuse(
          `a row of the ledger is on the person's board (${JSON.stringify(row)}), which version 7 keeps as an escalation: a file of an older DevHub is converted when it is read.`,
        );
  const orchestrator = agentIdWritten(value["orchestratorAgentId"]);
  if (value["orchestratorAgentId"] !== undefined && orchestrator === undefined)
    refuse("the tasks file's orchestrator is not an agent id.");
  const reviewedAt = finiteNumber(value["reviewedAt"]);
  const devhubVersion = value["devhubVersion"];
  // A gate or an edge that does not read refuses the file: one left out
  // would let the tasks after it go.
  const listed = (key: string): readonly unknown[] => {
    const one = value[key];
    if (one === undefined) return [];
    if (!Array.isArray(one)) refuse(`the tasks file's ${key} are not a list.`);
    return one;
  };
  const gates = listed("gates").map((one, at) => {
    const gate = gateFrom(one);
    if (gate === undefined)
      refuse(
        `gate ${String(at + 1)} of the tasks file does not read: ${JSON.stringify(one)}`,
      );
    return gate;
  });
  const gateIds = new Set(gates.map((one) => one.id));
  if (gateIds.size !== gates.length)
    refuse("the tasks file has two gates with one id.");
  const there = (ref: NodeRef) =>
    isTaskRef(ref) ? taskIds.has(refId(ref)) : gateIds.has(refId(ref));
  const edges: PlanEdge[] = [];
  for (const one of listed("edges")) {
    const edge = edgeFrom(one);
    if (edge === undefined || !there(edge.from) || !there(edge.to))
      refuse(
        `an edge of the tasks file ${edge === undefined ? "does not read" : "names a node that is not there"}: ${JSON.stringify(one)}`,
      );
    if (!edges.some((kept) => sameEdge(kept, edge))) edges.push(edge);
  }
  return {
    nextTask: nextNumber(value["nextTask"], Math.max(0, ...taskIds)),
    nextEscalation: nextNumber(
      value["nextEscalation"],
      Math.max(0, ...escalationIds),
    ),
    ...(orchestrator === undefined
      ? {}
      : { orchestratorAgentId: orchestrator }),
    ...(typeof devhubVersion === "string" ? { devhubVersion } : {}),
    // A time that is not one is left out: the next review is due.
    ...(reviewedAt === undefined ? {} : { reviewedAt }),
    unread: unreadFrom(value["unread"]),
    tasks,
    escalations,
    troubles,
    nextTrouble: nextNumber(value["nextTrouble"], Math.max(0, ...troubleIds)),
    gates,
    nextGate: nextNumber(value["nextGate"], Math.max(0, ...gateIds)),
    edges,
    emptiedGates: emptiedFrom(value["emptiedGates"]),
    issueDependencies: (() => {
      const raw = value["issueDependencies"];
      return Array.isArray(raw)
        ? raw.flatMap((one: unknown): IssuePair[] =>
            isRecord(one) &&
            typeof one["blocked"] === "string" &&
            typeof one["blocker"] === "string"
              ? [
                  {
                    blocked: one["blocked"],
                    blocker: one["blocker"],
                    ...(one["left"] === true ? { left: true as const } : {}),
                  },
                ]
              : [],
          )
        : [];
    })(),
    rows: rowsStanding(readRows(value["standings"]).rows, tasks),
    lessons: readLessons(value["lessons"]).lessons,
    ...(() => {
      const given = memoryGivenFrom(value["memoryGiven"]);
      return given === undefined ? {} : { memoryGiven: given };
    })(),
    ...(() => {
      const failure = lessonFailureFrom(value["lessonFailure"]);
      return failure === undefined ? {} : { lessonFailure: failure };
    })(),
  };
}

/**
 * The counter of a row of numbers: `value`, or the first free one where what
 * is written is no number past the `highest` in use.
 */
export function nextNumber(value: unknown, highest: number): number {
  return isWhole(value, highest + 1) ? value : highest + 1;
}

/** What did not read, read back: one whose own words do not is still kept, as what it is. */
function unreadFrom(value: unknown): UnreadRecord[] {
  if (value === undefined) return [];
  return (Array.isArray(value) ? value : [value]).map(
    (one: unknown): UnreadRecord =>
      isRecord(one) &&
      typeof one["shown"] === "string" &&
      typeof one["file"] === "string" &&
      typeof one["copy"] === "string"
        ? {
            shown: one["shown"],
            file: one["file"],
            copy: one["copy"],
            ...("record" in one ? { record: one["record"] } : {}),
          }
        : {
            shown: "読めなかったものの控え",
            file: TASKS_FILE,
            copy: TASKS_FILE,
            record: one,
          },
  );
}

/** `emptiedGates`, read back; an entry that does not read is left out. */
function emptiedFrom(value: unknown): EmptiedGate[] {
  if (!Array.isArray(value)) return [];
  return (value as unknown[])
    .flatMap((one): EmptiedGate[] =>
      isRecord(one) && isNumbered(one["gate"]) && typeof one["at"] === "number"
        ? [
            {
              gate: gateId(one["gate"]),
              words: typeof one["words"] === "string" ? one["words"] : "",
              at: one["at"],
              ...(typeof one["how"] === "string" ? { how: one["how"] } : {}),
            },
          ]
        : [],
    )
    .slice(-EMPTIED_GATES_MAX);
}
