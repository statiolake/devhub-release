/**
 * What was named by its number before version 12 of the tasks file, named by
 * its id.
 */

import { type GateId, mintId, type TaskId } from "../../ids.js";
import { isNumbered } from "../../orchestrationNumbers.js";
import { jsonIn } from "../../jsonValue.js";
import { isRecord } from "../../record.js";
import type { Stored } from "./values.js";

type Kind = "task" | "escalation" | "trouble" | "gate";

/** What is no number of one stays as it is, for the reader to set aside. */
export type IdOf = (kind: Kind, number: unknown) => unknown;

export function idsByNumber(): IdOf {
  const ids = new Map<string, string>();
  return (kind, number) => {
    if (!isNumbered(number)) return number;
    const key = `${kind} ${String(number)}`;
    const id = ids.get(key) ?? mintId<TaskId | GateId>();
    ids.set(key, id);
    return id;
  };
}

/** `one` with `key` said as `to`, what it held turned by `turn`; as it was where it has none. */
export function moved(
  one: Stored,
  key: string,
  to: string,
  turn: (value: unknown) => unknown,
): Stored {
  if (one[key] === undefined) return one;
  const { [key]: value, ...rest } = one;
  return { ...rest, [to]: turn(value) };
}

export const each =
  (turn: (one: Stored) => Stored) =>
  (value: unknown): unknown =>
    Array.isArray(value)
      ? value.map((one: unknown) => (isRecord(one) ? turn(one) : one))
      : value;

export const within =
  (turn: (one: Stored) => Stored) =>
  (value: unknown): unknown =>
    isRecord(value) ? turn(value) : value;

/** The archive's lines turned by `turn`. One that does not read stays as it was written. */
export function eachLine(text: string, turn: (one: Stored) => Stored): string {
  return text
    .split("\n")
    .map((line) => {
      const one = line.trim() === "" ? undefined : jsonIn(line);
      return isRecord(one) ? JSON.stringify(turn(one)) : line;
    })
    .join("\n");
}

const allOf =
  (turn: (value: unknown) => unknown) =>
  (value: unknown): unknown =>
    Array.isArray(value) ? value.map(turn) : value;

/** Its number apart from its id. */
export const identified = (kind: Kind, one: Stored, idOf: IdOf): Stored => ({
  ...one,
  id: idOf(kind, one["id"]),
  number: one["id"],
});

export function conditionByIds(one: Stored, idOf: IdOf): Stored {
  const { kind, subject, marks } = one;
  const [, what, number] =
    typeof subject === "string"
      ? (/^(task|gate) (\d+)$/u.exec(subject) ?? [])
      : [];
  return {
    ...one,
    ...(what === undefined
      ? {}
      : { subject: `${what} ${String(idOf(what as Kind, Number(number)))}` }),
    ...(typeof marks === "string"
      ? { marks: marksByIds(kind, marks, idOf) }
      : {}),
  };
}

function marksByIds(kind: unknown, marks: string, idOf: IdOf): string {
  switch (kind) {
    case "screening":
      return marks.replace(
        /^!(\d+)$/u,
        (_all, number) =>
          `escalation ${String(idOf("escalation", Number(number)))}`,
      );
    case "shared_issue": {
      const [issue = "", ...tasks] = marks.split(" ");
      return [
        issue,
        ...tasks.map((one) => String(idOf("task", Number(one)))),
      ].join(" ");
    }
    case "dependency_sync":
      return marks.replace(
        /^(untracked blocker \S+) %(\d+)$/u,
        (_all, said, number) =>
          `${String(said)} ${String(idOf("task", Number(number)))}`,
      );
    default:
      return marks;
  }
}

const raisedById = (one: Stored, idOf: IdOf): Stored => ({
  ...one,
  id: idOf(one["kind"] === "trouble" ? "trouble" : "escalation", one["id"]),
});

/** What an answer on its way to the leader names. */
export function answerByIds(answer: Stored, idOf: IdOf): Stored {
  return [
    (of: Stored) => ({ ...of, number: of["escalation"] }),
    (of: Stored) =>
      moved(of, "escalation", "escalationId", (id) => idOf("escalation", id)),
    (of: Stored) => moved(of, "contact", "contactId", (id) => id),
    (of: Stored) =>
      moved(
        of,
        "others",
        "others",
        each((other) => ({
          ...identified("escalation", other, idOf),
          taskId: idOf("task", other["taskId"]),
          taskNumber: other["taskId"],
        })),
      ),
  ].reduce((of, step) => step(of), answer);
}

export function taskByIds(task: Stored, idOf: IdOf): Stored {
  const escalationId = (value: unknown) => idOf("escalation", value);
  return [
    (of: Stored) => identified("task", of, idOf),
    (of: Stored) => moved(of, "primary", "memberId", (id) => id),
    (of: Stored) =>
      moved(
        of,
        "approvals",
        "approvals",
        within((approvals) =>
          Object.fromEntries(
            Object.entries(approvals).map(([step, one]) => [
              step,
              isRecord(one)
                ? moved(one, "escalation", "escalationId", escalationId)
                : one,
            ]),
          ),
        ),
      ),
    (of: Stored) =>
      moved(
        of,
        "suppressed",
        "suppressed",
        each((one) =>
          moved(
            one,
            "by",
            "by",
            within((by) => raisedById(by, idOf)),
          ),
        ),
      ),
    (of: Stored) =>
      moved(
        of,
        "escalationAnswers",
        "escalationAnswers",
        each((one) => answerByIds(one, idOf)),
      ),
  ].reduce((of, step) => step(of), task);
}

const withCondition = (one: Stored, idOf: IdOf): Stored =>
  moved(
    one,
    "condition",
    "condition",
    within((condition) => conditionByIds(condition, idOf)),
  );

export function escalationByIds(one: Stored, idOf: IdOf): Stored {
  return moved(
    withCondition(
      {
        ...identified("escalation", one, idOf),
        taskId: idOf("task", one["taskId"]),
      },
      idOf,
    ),
    "draft",
    "draft",
    within((draft) =>
      moved(
        draft,
        "held",
        "held",
        within((held) =>
          moved(
            held,
            "under",
            "under",
            within((under) => raisedById(under, idOf)),
          ),
        ),
      ),
    ),
  );
}

export function troubleByIds(one: Stored, idOf: IdOf): Stored {
  const taskId = (value: unknown) => idOf("task", value);
  const { taskId: on, ...rest } = withCondition(
    identified("trouble", one, idOf),
    idOf,
  );
  return [
    (of: Stored) => moved(of, "tasks", "taskIds", allOf(taskId)),
    (of: Stored) => moved(of, "resting", "restingIds", allOf(taskId)),
    (of: Stored) => moved(of, "about", "aboutId", taskId),
  ].reduce(
    (of, step) => step(of),
    // 0: it was about none.
    on === 0 ? rest : { ...rest, taskId: taskId(on) },
  );
}

export const gateByIds = (one: Stored, idOf: IdOf): Stored =>
  moved(
    identified("gate", one, idOf),
    "by",
    "by",
    within((by) => moved(by, "task", "taskId", (task) => idOf("task", task))),
  );

/** A node as the edges named it: `t12`, `g3`. Undefined: it is none. */
export function nodeThen(
  node: unknown,
): { readonly kind: "task" | "gate"; readonly number: number } | undefined {
  const [, letter, digits] =
    typeof node === "string" ? (/^([tg])(\d+)$/u.exec(node) ?? []) : [];
  const number = Number(digits);
  return letter === undefined || !isNumbered(number)
    ? undefined
    : { kind: letter === "t" ? "task" : "gate", number };
}
