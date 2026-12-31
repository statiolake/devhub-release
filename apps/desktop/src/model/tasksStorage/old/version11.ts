/**
 * Version 11 of the tasks file, and the archive beside it, in version 12's form.
 * There a task, an escalation, a trouble and a gate were each named by its
 * number everywhere. Each number is given an id here, once, the same in both
 * files, those of what closed long ago too.
 */

import { isNumbered } from "../../orchestrationNumbers.js";
import { isRecord } from "../../record.js";
import type { ToldTasks } from "../../tasksFile.js";
import {
  type IdOf,
  conditionByIds,
  each,
  eachLine,
  escalationByIds,
  gateByIds,
  identified,
  moved,
  nodeThen,
  taskByIds,
  troubleByIds,
  within,
} from "./byIds.js";
import { escalationToday, taskToday, todaysForm } from "./records.js";
import type { Stored } from "./values.js";
import { archiveV12, migrateTasksV12 } from "./version12.js";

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

export function archiveV11(text: string, idOf: IdOf): string {
  return archiveV12(eachLine(text, (one) => closedByIds(one, idOf)));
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
  const converted = migrateTasksV12(fileByIds(todaysForm(value, said), idOf));
  return { file: converted.file, said: [...said, ...converted.said] };
}
