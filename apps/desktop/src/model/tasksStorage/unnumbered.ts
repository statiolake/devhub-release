/**
 * The records of a stored tasks file whose number is none of a record
 * (`isNumbered`), or is another's: each is set aside whole before anything
 * reads the file, so one damaged record is that one lost to the board and
 * never the rest. The tasks file goes on with what was set aside
 * (`TasksFile.unread`), and is copied aside as it was.
 */

import { isRecord, listIn } from "../record.js";
import { agentIdWritten } from "../ids.js";
import { isNumbered } from "../orchestrationIds.js";
import { type Stored } from "./old/values.js";

/** One record set aside. */
export interface SetAside {
  /** Which it is, and why: a clause for the log. */
  readonly why: string;
  /** Which it is, as the person is told it. */
  readonly shown: string;
  /** It, as it was stored. */
  readonly record: unknown;
}

const named = (one: unknown, noun: string): string =>
  isRecord(one) && typeof one["title"] === "string"
    ? `${noun}「${one["title"]}」`
    : noun;

const numberOf = (one: unknown): unknown =>
  isRecord(one) ? one["id"] : undefined;

/** A node of the plan as stored (`t5`, `g2`), as the person reads it. */
const drawnRef = (ref: string): string =>
  ref.replace(/^t/u, "%").replace(/^g/u, "ゲート ");

/** How a record of `noun` numbered `id` is set aside, for `why`. */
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
    return `its number ${JSON.stringify(id)} is not a positive whole number`;
  return seen.has(id) ? `its number ${String(id)} is another's too` : undefined;
}

/** The lists of troubles, as a file of any version names them. */
export const TROUBLE_LISTS = ["bugReports", "troubles"] as const;

/** The file `value`, of any version, without the records no number names, and those. */
export function withoutUnnumbered(value: Stored): {
  readonly value: Stored;
  readonly left: readonly SetAside[];
} {
  const left: SetAside[] = [];
  /** What was set aside with nothing kept under its number: `t0`, `g-1`. */
  const gone = new Set<string>();
  const kept: Record<string, unknown> = {};
  const readList = (
    key: string,
    noun: string,
    letter: string,
    more: (one: Stored) => string | undefined = () => undefined,
  ): void => {
    const all = value[key];
    if (!Array.isArray(all)) return;
    const seen = new Set<number>();
    const out = all.filter((one: unknown) => {
      const id = numberOf(one);
      const why = isRecord(one)
        ? (badNumber(id, seen) ?? more(one))
        : "it is no record";
      if (why === undefined) {
        seen.add(id as number);
        return true;
      }
      left.push(setAsideAs(one, noun, id, why));
      if (!isNumbered(id) || !seen.has(id)) gone.add(`${letter}${String(id)}`);
      return false;
    });
    for (const id of seen) gone.delete(`${letter}${String(id)}`);
    kept[key] = out;
  };
  /** Why what is about task `id` is of no use; undefined: there may be one. */
  const badTask = (id: unknown): string | undefined =>
    !isNumbered(id)
      ? `its task's number ${JSON.stringify(id)} is not a positive whole number`
      : gone.has(`t${String(id)}`)
        ? `its task ${String(id)} was set aside`
        : undefined;
  readList("tasks", "タスク", "t");
  // One about no task was kept to version 7, with no `taskId` at all.
  const taskless = Number(value["version"]) < 8;
  readList("escalations", "エスカレーション", "e", ({ taskId }) =>
    taskId === undefined && taskless ? undefined : badTask(taskId),
  );
  for (const key of TROUBLE_LISTS)
    readList(key, "困りごと", "b", ({ taskId }) =>
      taskId === 0 ? undefined : badTask(taskId),
    );
  readList("gates", "ゲート", "g", ({ by }) =>
    isRecord(by) && by["kind"] === "task" && !isNumbered(by["task"])
      ? `the task that meets it, ${JSON.stringify(by["task"])}, is none`
      : undefined,
  );
  if (Array.isArray(value["edges"]))
    kept["edges"] = value["edges"].filter((edge: unknown) => {
      if (!isRecord(edge)) return true;
      const ends = [edge["from"], edge["to"]].map(String);
      const bad = ends.find(
        (end) =>
          gone.has(end) ||
          (/^[tg]-?[\d.]+$/u.test(end) && !isNumbered(Number(end.slice(1)))),
      );
      if (bad === undefined) return true;
      left.push({
        why: `the order of ${ends.join(" → ")} was set aside: there is no ${bad}`,
        shown: `前後関係（${drawnRef(ends[0]!)} のあとに ${drawnRef(ends[1]!)}）`,
        record: edge,
      });
      return false;
    });
  if (Array.isArray(kept["tasks"]))
    kept["tasks"] = kept["tasks"].map((task: unknown) =>
      isRecord(task) ? withoutBadParts(task, badTask, taskless, left) : task,
    );
  return { value: { ...value, ...kept }, left };
}

/** `task` without its waits on a task that is none (version 1), and its answers of an escalation that is none. */
function withoutBadParts(
  task: Stored,
  badTask: (id: unknown) => string | undefined,
  taskless: boolean,
  left: SetAside[],
): Stored {
  const ref = `%${String(task["id"])}`;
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
    if (isNumbered(one["escalation"])) return true;
    left.push({
      why: `${ref}'s answer for the leader was set aside: its escalation's number ${JSON.stringify(one["escalation"])} is not a positive whole number`,
      shown: `${ref} の、リーダーに届く前の${named(one, "回答")}`,
      record: one,
    });
    return false;
  });
  /** `answer` without whom it is to be talked over with, where that is no Agent. */
  const reachable = (answer: unknown): unknown => {
    if (!isRecord(answer)) return answer;
    const { contact, ...rest } = answer as Stored;
    if (contact === undefined || agentIdWritten(contact) !== undefined)
      return answer;
    left.push({
      why: `the contact of ${ref}'s answer for the leader was set aside: ${JSON.stringify(contact)} is no Agent's id`,
      shown: `${ref} の${named(answer, "回答")}の連絡先のエージェント`,
      record: contact,
    });
    return rest;
  };
  const naming = answers["escalationAnswers"]?.map(reachable).map((one) =>
    isRecord(one) && Array.isArray(one["others"])
      ? {
          ...one,
          others: one["others"].filter((other: unknown) => {
            if (!isRecord(other)) return true;
            const why =
              badNumber(other["id"], new Set()) ??
              (other["taskId"] === undefined && taskless
                ? undefined
                : badTask(other["taskId"]));
            if (why === undefined) return true;
            left.push(
              setAsideAs(
                other,
                `${ref} の回答が挙げるエスカレーション`,
                other["id"],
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
    ...(naming === undefined ? {} : { escalationAnswers: naming }),
  };
}
