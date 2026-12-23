/** A stored trouble (`model/troubles.ts`) read back. */

import { conditionFrom } from "./condition.js";
import { isNumbered, taskId, troubleId } from "../../orchestrationIds.js";
import {
  type Trouble,
  type TroubleHandling,
  type TroubleRevision,
} from "../../troubles.js";
import { reasonFrom } from "./failure.js";
import { originFrom, reportedFrom } from "./screening.js";

/** A stored report read back; undefined when it does not read. */
export function troubleFrom(value: unknown): Trouble | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const one = value as Record<string, unknown>;
  const { id, taskId: task, about, blocking, title, markdown } = one;
  const origin = originFrom(one["origin"]);
  const at = one["at"];
  if (
    !isNumbered(id) ||
    (task !== 0 && !isNumbered(task)) ||
    typeof blocking !== "boolean" ||
    origin === undefined ||
    typeof title !== "string" ||
    typeof markdown !== "string" ||
    typeof at !== "number"
  )
    return undefined;
  const record = (key: string): Record<string, unknown> | undefined => {
    const field = one[key];
    return typeof field === "object" && field !== null
      ? (field as Record<string, unknown>)
      : undefined;
  };
  const condition =
    one["condition"] === undefined
      ? undefined
      : conditionFrom(one["condition"]);
  if (one["condition"] !== undefined && condition === undefined)
    return undefined;
  const moved = record("moved");
  const seen = record("seen");
  const reason = reasonFrom(one["reason"]);
  const handled = record("handled");
  // A handling that does not read would read the report as open again.
  const how = handled?.["how"];
  if (
    one["handled"] !== undefined &&
    (handled === undefined ||
      typeof handled["at"] !== "number" ||
      (how !== "retry" &&
        how !== "close" &&
        how !== "over" &&
        how !== "resolved"))
  )
    return undefined;
  const revisions = Array.isArray(one["revisions"])
    ? one["revisions"].flatMap((each: unknown): TroubleRevision[] => {
        if (typeof each !== "object" || each === null) return [];
        const r = each as Record<string, unknown>;
        return typeof r["at"] === "number" &&
          typeof r["by"] === "string" &&
          typeof r["title"] === "string" &&
          typeof r["markdown"] === "string"
          ? [
              {
                at: r["at"],
                by: r["by"],
                title: r["title"],
                markdown: r["markdown"],
              },
            ]
          : [];
      })
    : [];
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
    markdown,
    ...(typeof one["record"] === "string" ? { record: one["record"] } : {}),
    ...(reason === undefined ? {} : { reason }),
    ...(condition === undefined ? {} : { condition }),
    at,
    ...(moved !== undefined &&
    typeof moved["at"] === "number" &&
    typeof moved["by"] === "string"
      ? {
          moved: {
            at: moved["at"],
            by: moved["by"],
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
