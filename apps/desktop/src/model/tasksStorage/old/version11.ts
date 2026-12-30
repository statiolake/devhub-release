/**
 * Version 11 of the tasks file, and the archive beside it, in today's form.
 * There a task, an escalation, a trouble and a gate were each named by its
 * number everywhere. Each number is given an id here, once, the same in both
 * files, those of what closed long ago too.
 */

import { jsonIn } from "../../jsonValue.js";
import { isNumbered } from "../../orchestrationNumbers.js";
import { isRecord } from "../../record.js";
import type { ToldTasks } from "../../tasksFile.js";
import { tasksFromJson } from "../current/file.js";
import {
  type IdOf,
  conditionByIds,
  each,
  escalationByIds,
  gateByIds,
  identified,
  moved,
  nodeThen,
  taskByIds,
  troubleByIds,
  within,
} from "./byIds.js";
import { unparsedRows } from "../current/ledger.js";
import { unparsedMemory } from "../current/memory.js";
import { escalationToday, taskToday, todaysForm } from "./records.js";
import type { Stored } from "./values.js";

function nodeByIds(node: unknown, idOf: IdOf): unknown {
  const then = nodeThen(node);
  return then === undefined
    ? node
    : { kind: then.kind, id: idOf(then.kind, then.number) };
}

function fileByIds(file: Stored, idOf: IdOf): Stored {
  const {
    nextTask,
    nextEscalation,
    nextTrouble,
    nextGate,
    primary: _none,
    ...kept
  } = file;
  void _none;
  const from = (one: Stored) =>
    moved(one, "from", "fromId", (id) => idOf("escalation", id));
  const list =
    (key: string, turn: (one: Stored) => Stored) =>
    (of: Stored): Stored =>
      moved(of, key, key, each(turn));
  const steps: readonly ((of: Stored) => Stored)[] = [
    list("tasks", (one) => taskByIds(one, idOf)),
    list("escalations", (one) => escalationByIds(one, idOf)),
    list("troubles", (one) => troubleByIds(one, idOf)),
    list("gates", (one) => gateByIds(one, idOf)),
    list("edges", (one) => ({
      from: nodeByIds(one["from"], idOf),
      to: nodeByIds(one["to"], idOf),
    })),
    list("emptiedGates", ({ gate, ...one }) => ({
      ...one,
      gateId: idOf("gate", gate),
      number: gate,
    })),
    list("standings", (one) => conditionByIds(one, idOf)),
    list("lessons", from),
    (of: Stored) => moved(of, "lessonFailure", "lessonFailure", within(from)),
  ];
  return steps.reduce<Stored>((of, step) => step(of), {
    ...kept,
    version: 12,
    nextNumbers: {
      task: nextTask,
      escalation: nextEscalation,
      trouble: nextTrouble,
      gate: nextGate,
    },
  });
}

/** A line that does not read stays as it was written. */
export function archiveByIds(text: string, idOf: IdOf): string {
  return text
    .split("\n")
    .map((line) => {
      const one = line.trim() === "" ? undefined : jsonIn(line);
      return isRecord(one) ? JSON.stringify(closedByIds(one, idOf)) : line;
    })
    .join("\n");
}

function closedByIds(one: Stored, idOf: IdOf): Stored {
  const { taskId, record } = one;
  // Before version 11 a closed 困りごと was a line of kind `bug`.
  const kind = one["kind"] === "bug" ? "trouble" : one["kind"];
  if (
    (kind !== "task" && kind !== "escalation" && kind !== "trouble") ||
    !isNumbered(one["id"])
  )
    return one;
  const turned = (was: Stored): Stored => {
    switch (kind) {
      case "task":
        return taskByIds(taskToday(was, []), idOf);
      case "escalation":
        return escalationByIds(escalationToday(was, []), idOf);
      case "trouble":
        return troubleByIds(was, idOf);
    }
  };
  const { taskId: _on, ...rest } = identified(kind, one, idOf);
  void _on;
  return {
    ...rest,
    kind,
    ...(isNumbered(taskId)
      ? { taskId: idOf("task", taskId), taskNumber: taskId }
      : {}),
    ...(isRecord(record) ? { record: turned(record) } : {}),
  };
}

export function migrateTasksV11(value: Stored, idOf: IdOf): ToldTasks {
  const said: string[] = [];
  const v12 = fileByIds(todaysForm(value, said), idOf);
  return {
    file: tasksFromJson(v12),
    said: [...said, ...unparsedRows(v12), ...unparsedMemory(v12)],
  };
}
