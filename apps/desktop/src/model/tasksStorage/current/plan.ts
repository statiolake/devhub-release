/** The plan's stored gates and edges (`model/plan.ts`) read back. */

import { finiteNumber } from "../../jsonValue.js";
import { isRecord, stringsIn } from "../../record.js";
import { type AgentId, type GateId, readId, type TaskId } from "../../ids.js";
import {
  CHECKS_STATES,
  gitHubItemUrl,
  isItemState,
  parseGitHubItemUrl,
  REVIEW_DECISIONS,
  stateSansDraft,
} from "../../github.js";
import { isOneOf } from "../../oneOf.js";
import { type GateNumber, isNumbered } from "../../orchestrationNumbers.js";
import {
  type GateTerm,
  type ItemChange,
  type Satisfier,
} from "../../gateTerms.js";
import {
  type Gate,
  expectationOf,
  readNodeRef,
  type PlanEdge,
} from "../../plan.js";

/**
 * Never read in part: a condition left out would let the gate's tasks go on the
 * rest.
 */
export function gateFrom(value: unknown): Gate | undefined {
  if (!isRecord(value)) return undefined;
  const record = value as Record<string, unknown>;
  const id = readId<GateId>(record["id"]);
  const { number } = record;
  if (id === undefined || !isNumbered(number)) return undefined;
  if (!Array.isArray(record["conditions"])) return undefined;
  const conditions = record["conditions"].map((one: unknown) =>
    gateTermFrom(one),
  );
  if (conditions.some((one) => one === undefined)) return undefined;
  const by = satisfierFrom(record["by"]);
  const createdAt = finiteNumber(record["createdAt"]);
  if (conditions.length === 0 || by === undefined) return undefined;
  if (createdAt === undefined) return undefined;
  const expect = expectationOf({
    expectMs: finiteNumber(record["expectMs"]),
    expectAt: finiteNumber(record["expectAt"]),
  });
  const num = (key: string) =>
    finiteNumber(record[key]) === undefined ? {} : { [key]: record[key] };
  return {
    id,
    number: number as GateNumber,
    conditions,
    by,
    ...(typeof record["note"] === "string" && record["note"] !== ""
      ? { note: record["note"] }
      : {}),
    ...(expect === undefined ? {} : { expect }),
    ...num("conditionsAt"),
    ...num("freedAt"),
    ...(isRecord(record["checked"]) &&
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

export function gateJson({ expect, ...gate }: Gate): object {
  return {
    ...gate,
    ...(expect === undefined
      ? {}
      : expect.kind === "within"
        ? { expectMs: expect.ms }
        : { expectAt: expect.at }),
    conditions: gate.conditions.map(gateTermJson),
  };
}

export const gateTermJson = (one: GateTerm): object =>
  one.kind === "changed" ? { ...one, item: gitHubItemUrl(one.item) } : one;

export function edgeFrom(value: unknown): PlanEdge | undefined {
  if (!isRecord(value)) return undefined;
  const record = value as Record<string, unknown>;
  const from = readNodeRef(record["from"]);
  const to = readNodeRef(record["to"]);
  if (from === undefined || to === undefined || from === to) return undefined;
  return { from, to };
}

export function gateTermFrom(value: unknown): GateTerm | undefined {
  if (!isRecord(value)) return undefined;
  const record = value as Record<string, unknown>;
  const kind = record["kind"];
  if (kind === "time") {
    const at = finiteNumber(record["at"]);
    return at === undefined ? undefined : { kind, at };
  }
  if (kind === "external") {
    const what = record["what"];
    return typeof what === "string" && what.trim() !== ""
      ? { kind, what }
      : undefined;
  }
  // Its change counted from the first reading of the item once it is armed.
  if (kind === "changed") {
    const item = parseGitHubItemUrl(String(record["item"]));
    if (item === undefined) return undefined;
    const since = changeFrom(record["since"]);
    return { kind, item, ...(since === undefined ? {} : { since }) };
  }
  return undefined;
}

function changeFrom(value: unknown): ItemChange | undefined {
  if (!isRecord(value)) return undefined;
  const record = value as Record<string, unknown>;
  const strings = (one: unknown) => stringsIn(one);
  const { state, review, checks } = record;
  if (!isItemState(state)) return undefined;
  return {
    // A file kept by an older DevHub has a draft pull request's own state.
    state: stateSansDraft(state),
    ...(typeof record["updatedAt"] === "string"
      ? { updatedAt: record["updatedAt"] }
      : {}),
    ...(isOneOf([...REVIEW_DECISIONS, "none"] as const, review)
      ? { review }
      : {}),
    ...(typeof record["unresolved"] === "number"
      ? { unresolved: record["unresolved"] }
      : {}),
    ...(isOneOf([...CHECKS_STATES, "none"] as const, checks) ? { checks } : {}),
    assignees: strings(record["assignees"]),
    lanes: strings(record["lanes"]),
  };
}

export function satisfierFrom(value: unknown): Satisfier | undefined {
  if (!isRecord(value)) return undefined;
  const record = value as Record<string, unknown>;
  switch (record["kind"]) {
    case "task": {
      const taskId = readId<TaskId>(record["taskId"]);
      return taskId === undefined ? undefined : { kind: "task", taskId };
    }
    case "agent": {
      const agentId = readId<AgentId>(record["agentId"]);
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
