/**
 * The records of a stored tasks file that cannot be told apart, their name none
 * (a number up to version 11, an id since) or another's: each is set aside
 * whole before anything reads the file, so one damaged record is that one lost
 * to the board and never the rest. Each goes on with the file
 * (`TasksFile.unread`).
 */

import { isRecord, listIn } from "../record.js";
import { type AgentId, isId, readId } from "../ids.js";
import {
  type GateNumber,
  gateWords,
  isNumbered,
  taskMark,
  type TaskNumber,
} from "../orchestrationNumbers.js";
import { type Stored } from "./old/values.js";

export interface SetAside {
  /** Which it is, and why: a clause for the log. */
  readonly why: string;
  /** Which it is, as the person is told it. */
  readonly shown: string;
  readonly record: unknown;
}

const named = (one: unknown, noun: string): string =>
  isRecord(one) && typeof one["title"] === "string"
    ? `${noun}「${one["title"]}」`
    : noun;

/** How a version names its records: by their numbers up to 11, by ids since. */
interface Naming {
  readonly isName: (value: unknown) => boolean;
  /** What a name is called, and what one that is none is. */
  readonly noun: string;
  readonly wrong: string;
  readonly keys: {
    readonly task: string;
    readonly escalation: string;
    readonly contact: string;
  };
  /** A trouble's `taskId` where it is about no task. */
  readonly noTask: unknown;
  /** A node of the plan; undefined: it is none, and the reader says so. */
  readonly node: (end: unknown) => { kind: string; name: unknown } | undefined;
}

const BY_NUMBER: Naming = {
  isName: isNumbered,
  noun: "number",
  wrong: "is not a positive whole number",
  keys: { task: "task", escalation: "escalation", contact: "contact" },
  noTask: 0,
  node: (end) => {
    const [, letter, number] = /^([tg])(-?[\d.]+)$/u.exec(String(end)) ?? [];
    return letter === undefined
      ? undefined
      : { kind: letter === "t" ? "task" : "gate", name: Number(number) };
  },
};

const BY_ID: Naming = {
  isName: isId,
  noun: "id",
  wrong: "is none",
  keys: { task: "taskId", escalation: "escalationId", contact: "contactId" },
  noTask: undefined,
  node: (end) =>
    isRecord(end) ? { kind: String(end["kind"]), name: end["id"] } : undefined,
};

export function setAsideAs(
  one: unknown,
  noun: string,
  id: unknown,
  why: string,
): SetAside {
  const what = named(one, noun);
  return {
    why: `${what} was set aside: ${why}`,
    shown: id === undefined ? what : `${what}（番号 ${String(id)}）`,
    record: one,
  };
}

/** Why `id`, beside those `seen`, is no number of a record of its own; undefined: it is. */
export function badNumber(
  id: unknown,
  seen: { has: (id: number) => boolean },
): string | undefined {
  if (!isNumbered(id))
    return `its number ${JSON.stringify(id)} ${BY_NUMBER.wrong}`;
  return seen.has(id) ? `its number ${String(id)} is another's too` : undefined;
}

/** The lists of troubles, as a file of any version names them. */
export const TROUBLE_LISTS = ["bugReports", "troubles"] as const;

/** `value`, a tasks file of any version, without the records that cannot be told apart. */
export function withoutUnnamed(value: Stored): {
  readonly value: Stored;
  readonly left: readonly SetAside[];
} {
  const naming = Number(value["version"]) < 12 ? BY_NUMBER : BY_ID;
  const left: SetAside[] = [];
  /** What was set aside with nothing kept under its name. */
  const gone = new Set<string>();
  const nameKey = (kind: string, name: unknown): string =>
    `${kind} ${String(name)}`;
  const kept: Record<string, unknown> = {};
  const readList = (
    key: string,
    noun: string,
    kind: string,
    more: (one: Stored) => string | undefined = () => undefined,
  ): void => {
    const all = value[key];
    if (!Array.isArray(all)) return;
    const seen = new Set<unknown>();
    const numbers = new Set<number>();
    const out = all.filter((one: unknown) => {
      const name = isRecord(one) ? one["id"] : undefined;
      const number =
        naming === BY_NUMBER || !isRecord(one) ? name : one["number"];
      const why = isRecord(one)
        ? ((naming.isName(name)
            ? undefined
            : `its ${naming.noun} ${JSON.stringify(name)} ${naming.wrong}`) ??
          badNumber(number, numbers) ??
          (seen.has(name) ? "its id is another's too" : undefined) ??
          more(one))
        : "it is no record";
      if (why === undefined) {
        seen.add(name);
        numbers.add(number as number);
        return true;
      }
      left.push(setAsideAs(one, noun, number, why));
      if (!seen.has(name)) gone.add(nameKey(kind, name));
      return false;
    });
    for (const name of seen) gone.delete(nameKey(kind, name));
    kept[key] = out;
  };
  /** Why what is about task `name` is of no use; undefined: there may be one. */
  const badTask = (name: unknown): string | undefined =>
    !naming.isName(name)
      ? `its task's ${naming.noun} ${JSON.stringify(name)} ${naming.wrong}`
      : gone.has(nameKey("task", name))
        ? `its task ${String(name)} was set aside`
        : undefined;
  readList("tasks", "タスク", "task");
  // One about no task was kept to version 7, with no `taskId` at all.
  const taskless = Number(value["version"]) < 8;
  readList("escalations", "エスカレーション", "escalation", ({ taskId }) =>
    taskId === undefined && taskless ? undefined : badTask(taskId),
  );
  for (const key of TROUBLE_LISTS)
    readList(key, "困りごと", "trouble", ({ taskId }) =>
      taskId === naming.noTask ? undefined : badTask(taskId),
    );
  readList("gates", "ゲート", "gate", ({ by }) =>
    isRecord(by) &&
    by["kind"] === "task" &&
    !naming.isName(by[naming.keys.task])
      ? `the task that meets it, ${JSON.stringify(by[naming.keys.task])}, is none`
      : undefined,
  );
  /** A node of the plan, as the person reads it. */
  const drawn = (end: unknown): string => {
    const node = naming.node(end);
    if (node === undefined) return String(end);
    const number =
      naming === BY_NUMBER
        ? node.name
        : listIn(value[node.kind === "gate" ? "gates" : "tasks"])
            .filter(isRecord)
            .find((one) => one["id"] === node.name)?.["number"];
    if (typeof number !== "number")
      return node.kind === "gate" ? "ゲート" : "タスク";
    return node.kind === "gate"
      ? gateWords(number as GateNumber)
      : taskMark(number as TaskNumber);
  };
  if (Array.isArray(value["edges"]))
    kept["edges"] = value["edges"].filter((edge: unknown) => {
      if (!isRecord(edge)) return true;
      const { from, to } = edge;
      const bad = [from, to].find((end) => {
        const node = naming.node(end);
        return (
          node !== undefined &&
          (!naming.isName(node.name) || gone.has(nameKey(node.kind, node.name)))
        );
      });
      if (bad === undefined) return true;
      left.push({
        why: `the order of ${drawn(from)} → ${drawn(to)} was set aside: there is no ${drawn(bad)}`,
        shown: `前後関係（${drawn(from)} のあとに ${drawn(to)}）`,
        record: edge,
      });
      return false;
    });
  if (Array.isArray(kept["tasks"]))
    kept["tasks"] = kept["tasks"].map((task: unknown) =>
      isRecord(task)
        ? withoutBadParts(task, naming, badTask, taskless, left)
        : task,
    );
  return { value: { ...value, ...kept }, left };
}

/**
 * `task` without its waits on a task that is none (version 1), and its answers
 * of an escalation that is none, each set aside in `left`.
 */
function withoutBadParts(
  task: Stored,
  naming: Naming,
  badTask: (name: unknown) => string | undefined,
  taskless: boolean,
  left: SetAside[],
): Stored {
  const ref = `%${String(naming === BY_NUMBER ? task["id"] : task["number"])}`;
  const { escalation, contact: contactKey } = naming.keys;
  const part = (key: string, keeps: (one: Stored) => boolean) =>
    Array.isArray(task[key])
      ? {
          [key]: listIn(task[key]).filter(
            (one) => !isRecord(one) || keeps(one),
          ),
        }
      : {};
  const waits = part("until", (one) => {
    const why = one["kind"] === "task-done" ? badTask(one["task"]) : undefined;
    if (why === undefined) return true;
    left.push({
      why: `${ref}'s wait on task ${String(one["task"])} was set aside: ${why}`,
      shown: `${ref} の待ち（タスク ${String(one["task"])} の完了）`,
      record: one,
    });
    return false;
  });
  const answers = part("escalationAnswers", (one) => {
    if (naming.isName(one[escalation])) return true;
    left.push({
      why: `${ref}'s answer for the leader was set aside: its escalation's ${naming.noun} ${JSON.stringify(one[escalation])} ${naming.wrong}`,
      shown: `${ref} の、リーダーに届く前の${named(one, "回答")}`,
      record: one,
    });
    return false;
  });
  /** `answer` without whom it is to be talked over with, where that is no Agent. */
  const reachable = (answer: unknown): unknown => {
    if (!isRecord(answer)) return answer;
    const { [contactKey]: contact, ...rest } = answer as Stored;
    if (contact === undefined || readId<AgentId>(contact) !== undefined)
      return answer;
    left.push({
      why: `the contact of ${ref}'s answer for the leader was set aside: ${JSON.stringify(contact)} is no Agent's id`,
      shown: `${ref} の${named(answer, "回答")}の連絡先のエージェント`,
      record: contact,
    });
    return rest;
  };
  const answered = answers["escalationAnswers"]?.map(reachable).map((one) =>
    isRecord(one) && Array.isArray(one["others"])
      ? {
          ...one,
          others: one["others"].filter((other: unknown) => {
            if (!isRecord(other)) return true;
            const why =
              (naming.isName(other["id"])
                ? undefined
                : `its ${naming.noun} ${JSON.stringify(other["id"])} ${naming.wrong}`) ??
              (other["taskId"] === undefined && taskless
                ? undefined
                : badTask(other["taskId"]));
            if (why === undefined) return true;
            left.push(
              setAsideAs(
                other,
                `${ref} の回答が挙げるエスカレーション`,
                naming === BY_NUMBER ? other["id"] : other["number"],
                why,
              ),
            );
            return false;
          }),
        }
      : one,
  );
  return {
    ...task,
    ...waits,
    ...(answered === undefined ? {} : { escalationAnswers: answered }),
  };
}
