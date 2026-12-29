/** A stored trouble (`model/troubles.ts`) read back. */

import { asRecord, isRecord } from "../../record.js";
import { conditionFrom } from "./condition.js";
import { isNumbered, taskId, troubleId } from "../../orchestrationIds.js";
import {
  type Trouble,
  isTroubleHandling,
  type TroubleHandling,
  type TroubleRevision,
} from "../../troubles.js";
import { readTroubleBody } from "../../troubleReading.js";
import { reasonFrom } from "./failure.js";
import { reportActorWritten, isRaisedBy } from "../../screening.js";
import { reportedFrom } from "./screening.js";

/** A stored report read back; undefined when it does not read. */
export function troubleFrom(value: unknown): Trouble | undefined {
  if (!isRecord(value)) return undefined;
  const one = value as Record<string, unknown>;
  const { id, taskId: task, about, blocking, title, markdown } = one;
  const origin = one["origin"];
  const at = one["at"];
  if (
    !isNumbered(id) ||
    (task !== 0 && !isNumbered(task)) ||
    typeof blocking !== "boolean" ||
    !isRaisedBy(origin) ||
    typeof title !== "string" ||
    typeof markdown !== "string" ||
    typeof at !== "number"
  )
    return undefined;
  const condition =
    one["condition"] === undefined
      ? undefined
      : conditionFrom(one["condition"]);
  if (one["condition"] !== undefined && condition === undefined)
    return undefined;
  const moved = asRecord(one["moved"]);
  const seen = asRecord(one["seen"]);
  const reason = reasonFrom(one["reason"]);
  const handled = asRecord(one["handled"]);
  // A handling that does not read would read the report as open again.
  const how = handled?.["how"];
  if (
    one["handled"] !== undefined &&
    (handled === undefined ||
      typeof handled["at"] !== "number" ||
      !isTroubleHandling(how))
  )
    return undefined;
  const revisions = Array.isArray(one["revisions"])
    ? one["revisions"].flatMap((each: unknown): TroubleRevision[] => {
        if (!isRecord(each)) return [];
        const r = each as Record<string, unknown>;
        const by = reportActorWritten(r["by"]);
        return typeof r["at"] === "number" &&
          by !== undefined &&
          typeof r["title"] === "string" &&
          typeof r["markdown"] === "string"
          ? [
              {
                at: r["at"],
                by,
                title: r["title"],
                markdown: r["markdown"],
              },
            ]
          : [];
      })
    : [];
  const movedBy = reportActorWritten(moved?.["by"]);
  const numbers = (key: "tasks" | "resting") => {
    const list = one[key];
    return Array.isArray(list) && list.every(isNumbered)
      ? { [key]: list.map(taskId) }
      : {};
  };
  return {
    id: troubleId(id),
    taskId: task === 0 ? 0 : taskId(task),
    ...numbers("tasks"),
    ...numbers("resting"),
    ...(typeof seen?.["at"] === "number" ? { seen: { at: seen["at"] } } : {}),
    ...(isNumbered(about) ? { about: taskId(about) } : {}),
    blocking,
    origin,
    title,
    ...readTroubleBody(markdown),
    ...(typeof one["record"] === "string" ? { record: one["record"] } : {}),
    ...(reason === undefined ? {} : { reason }),
    ...(condition === undefined ? {} : { condition }),
    at,
    ...(moved !== undefined &&
    typeof moved["at"] === "number" &&
    movedBy !== undefined
      ? {
          moved: {
            at: moved["at"],
            by: movedBy,
            ...(typeof moved["reason"] === "string"
              ? { reason: moved["reason"] }
              : {}),
          },
        }
      : {}),
    ...(handled === undefined
      ? {}
      : {
          handled: {
            at: handled["at"] as number,
            how: how as TroubleHandling,
            ...(typeof handled["reason"] === "string"
              ? { reason: handled["reason"] }
              : {}),
          },
        }),
    ...reportedFrom(one),
    ...(revisions.length === 0 ? {} : { revisions }),
  };
}
