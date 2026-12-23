/** The plan's stored gates and edges (`model/plan.ts`) read back. */

import { agentIdWritten } from "../../ids.js";
import { gateId, isNumbered, taskId } from "../../orchestrationIds.js";
import {
  CMD_MIN_EVERY_MS,
  type GateTerm,
  type ItemChange,
  type Satisfier,
} from "../../gateTerms.js";
import { type Gate, parseNodeRef, type PlanEdge } from "../../plan.js";

/**
 * A gate read back; undefined when it, or any of its conditions, does not
 * read. Never read in part: a condition left out would let the gate's
 * tasks go on the rest.
 */
export function gateFrom(value: unknown): Gate | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const record = value as Record<string, unknown>;
  const id = record["id"];
  if (!isNumbered(id)) return undefined;
  if (!Array.isArray(record["conditions"])) return undefined;
  const conditions = record["conditions"].map((one: unknown) =>
    conditionFrom(one),
  );
  if (conditions.some((one) => one === undefined)) return undefined;
  const by = satisfierFrom(record["by"]);
  const createdAt = record["createdAt"];
  if (conditions.length === 0 || by === undefined) return undefined;
  if (typeof createdAt !== "number" || !Number.isFinite(createdAt))
    return undefined;
  const num = (key: string) =>
    typeof record[key] === "number" && Number.isFinite(record[key])
      ? { [key]: record[key] }
      : {};
  return {
    id: gateId(id),
    conditions,
    by,
    ...(typeof record["note"] === "string" && record["note"] !== ""
      ? { note: record["note"] }
      : {}),
    ...num("expectMs"),
    ...num("expectAt"),
    ...num("conditionsAt"),
    // A per-gate `checkEveryMs` stored before is the loader's to drop, said
    // (`withoutLeftovers`): one cadence.
    ...(typeof record["checked"] === "object" &&
    record["checked"] !== null &&
    typeof (record["checked"] as Record<string, unknown>)["at"] === "number"
      ? {
          checked: {
            at: (record["checked"] as Record<string, number>)["at"]!,
            note: String(
              (record["checked"] as Record<string, unknown>)["note"] ?? "",
            ),
          },
        }
      : {}),
    createdAt,
  } as Gate;
}

/**
 * An edge read back; undefined when it does not read (no node at an end,
 * or one node at both). Never left out by the reader: an edge dropped
 * would let the node after it go.
 */
export function edgeFrom(value: unknown): PlanEdge | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const record = value as Record<string, unknown>;
  const from = parseNodeRef(String(record["from"] ?? ""));
  const to = parseNodeRef(String(record["to"] ?? ""));
  if (from === undefined || to === undefined || from === to) return undefined;
  return { from, to };
}

/** One condition read back from the file; undefined when it does not read. */
export function conditionFrom(value: unknown): GateTerm | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const record = value as Record<string, unknown>;
  const kind = record["kind"];
  if (kind === "cmd") {
    const command = record["command"];
    const everyMs = record["everyMs"];
    return typeof command === "string" &&
      command.trim() !== "" &&
      typeof everyMs === "number" &&
      everyMs >= CMD_MIN_EVERY_MS
      ? { kind, command, everyMs }
      : undefined;
  }
  if (kind === "time") {
    const at = record["at"];
    return typeof at === "number" && Number.isFinite(at)
      ? { kind, at }
      : undefined;
  }
  if (kind === "external") {
    const what = record["what"];
    return typeof what === "string" && what.trim() !== ""
      ? { kind, what }
      : undefined;
  }
  // Its change counted from the first reading of the item once it is armed.
  if (kind === "changed") {
    const item = record["item"];
    if (typeof item !== "string" || !/^https:\/\/github\.com\//u.test(item))
      return undefined;
    const since = changeFrom(record["since"]);
    return { kind, item, ...(since === undefined ? {} : { since }) };
  }
  return undefined;
}

function changeFrom(value: unknown): ItemChange | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const record = value as Record<string, unknown>;
  const strings = (one: unknown) =>
    Array.isArray(one) ? one.filter((each) => typeof each === "string") : [];
  if (typeof record["state"] !== "string") return undefined;
  return {
    state: record["state"],
    ...(typeof record["updatedAt"] === "string"
      ? { updatedAt: record["updatedAt"] }
      : {}),
    ...(typeof record["review"] === "string"
      ? { review: record["review"] }
      : {}),
    ...(typeof record["unresolved"] === "number"
      ? { unresolved: record["unresolved"] }
      : {}),
    ...(typeof record["checks"] === "string"
      ? { checks: record["checks"] }
      : {}),
    assignees: strings(record["assignees"]),
    lanes: strings(record["lanes"]),
  };
}

/** A satisfier read back; undefined when it does not read. */
export function satisfierFrom(value: unknown): Satisfier | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const record = value as Record<string, unknown>;
  switch (record["kind"]) {
    case "task":
      return isNumbered(record["task"])
        ? { kind: "task", task: taskId(record["task"]) }
        : undefined;
    case "agent": {
      const agentId = agentIdWritten(record["agentId"]);
      return agentId === undefined
        ? undefined
        : {
            kind: "agent",
            agentId,
            ...(typeof record["name"] === "string"
              ? { name: record["name"] }
              : {}),
          };
    }
    case "party":
      return typeof record["name"] === "string" && record["name"].trim() !== ""
        ? { kind: "party", name: record["name"] }
        : undefined;
    case "clock":
      return { kind: "clock" };
    default:
      return undefined;
  }
}
