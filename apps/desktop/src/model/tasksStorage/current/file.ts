/**
 * The tasks file's JSON in today's form read into a `TasksFile`
 * (`model/tasksFile.ts`): refused whole, as the corrupt file it is, or
 * accepted whole. An older form is turned into today's first (`../old/`).
 */

import { isNumbered, gateId } from "../../orchestrationIds.js";
import { agentIdWritten } from "../../ids.js";
import { isRecord } from "../../escalationChecks.js";
import type { IssuePair } from "../../issueDependencies.js";
import { isTaskRef, type NodeRef, type PlanEdge, refId } from "../../plan.js";
import { taskSubject } from "../../subject.js";
import { refuse } from "../../tasks.js";
import {
  EMPTIED_GATES_MAX,
  type EmptiedGate,
  type TasksFile,
} from "../../tasksFile.js";
import { escalationFrom } from "./escalation.js";
import { readRows } from "./ledger.js";
import { lessonFailureFrom, memoryGivenFrom, readLessons } from "./memory.js";
import { edgeFrom, gateFrom } from "./plan.js";
import { taskFrom } from "./task.js";
import { troubleFrom } from "./trouble.js";

/** The version of the stored form this DevHub writes; every older one is `../old/`'s to turn into it. */
export const TASKS_FILE_VERSION = 11;

/** `file` as it is written: its version first, the ledger under `standings`, a list with nothing in it left out. */
export function tasksJson(file: TasksFile): Record<string, unknown> {
  const { rows, troubles, emptiedGates, issueDependencies, lessons, ...rest } =
    file;
  const lists = {
    troubles,
    emptiedGates,
    issueDependencies,
    standings: rows,
    lessons,
  };
  return {
    version: TASKS_FILE_VERSION,
    ...rest,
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
  const seen = new Map<number, number>();
  for (const one of tasks) {
    if (one.done !== undefined || one.priority === undefined) continue;
    const other = seen.get(one.priority);
    if (other !== undefined)
      refuse(
        `tasks #${String(other)} and #${String(one.id)} are open with one priority, ${String(one.priority)}.`,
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
  const reviewedAt = value["reviewedAt"];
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
    if (!edges.some((kept) => kept.from === edge.from && kept.to === edge.to))
      edges.push(edge);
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
    ...(typeof reviewedAt === "number" && Number.isFinite(reviewedAt)
      ? { reviewedAt }
      : {}),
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
    rows: (() => {
      // A row about a task that is not open is gone with it.
      const open = new Set(
        tasks
          .filter((one) => one.done === undefined)
          .map((one) => taskSubject(one.id)),
      );
      return readRows(value["standings"]).rows.filter(
        (one) => !one.subject.startsWith("task ") || open.has(one.subject),
      );
    })(),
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
  return typeof value === "number" && Number.isInteger(value) && value > highest
    ? value
    : highest + 1;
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
