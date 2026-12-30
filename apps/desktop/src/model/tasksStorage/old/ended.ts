/** The closed tasks an older DevHub kept in the tasks file (`done`), which the archive keeps now. */

import type { ClosedTask } from "../../archive.js";
import { finiteNumber } from "../../jsonValue.js";
import type { TaskId } from "../../ids.js";
import { isNumbered, type TaskNumber } from "../../orchestrationNumbers.js";
import { isRecord, listIn } from "../../record.js";
import { taskWas } from "../archive.js";
import { nextNumber } from "../current/file.js";
import { TROUBLE_LISTS } from "../setAside.js";
import { taskToday } from "./records.js";
import type { ToldStored } from "./values.js";
import { type IdOf, taskByIds } from "./byIds.js";

/**
 * `value`, a tasks file of an older version, without its closed tasks, nor an
 * edge at one — what came after it waits on it no more —, and those, as the
 * archive keeps them.
 */
export function withoutEnded(
  value: Record<string, unknown>,
  now: number,
  idOf: IdOf,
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
    const record = taskByIds(taskToday(one, []), idOf);
    ended.push({
      kind: "task",
      id: idOf("task", one["id"]) as TaskId,
      number: one["id"] as TaskNumber,
      title: typeof title === "string" ? title : "",
      what: "完了",
      at: at ?? now,
      ...(typeof note === "string" && note !== "" ? { why: note } : {}),
      record,
      ...taskWas(record),
    });
    return false;
  });
  if (ended.length === 0) return { value, ended, said };
  const gone = new Set<unknown>(ended.map((one) => `t${String(one.number)}`));
  return {
    value: {
      ...value,
      tasks: open,
      nextTask: nextNumber(
        value["nextTask"],
        ended.map((one) => one.number),
      ),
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
