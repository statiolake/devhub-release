/** The plan's stored gates and edges (`model/plan.ts`) read back. */

import { finiteNumber } from "../../jsonValue.js";
import { isRecord, stringsIn } from "../../record.js";
import { agentIdWritten } from "../../ids.js";
import {
  CHECKS_STATES,
  gitHubItemUrl,
  isItemState,
  parseGitHubItemUrl,
  REVIEW_DECISIONS,
  stateSansDraft,
} from "../../github.js";
import { isOneOf } from "../../oneOf.js";
import { gateId, isNumbered, taskId } from "../../orchestrationIds.js";
import {
  type GateTerm,
  type ItemChange,
  type Satisfier,
} from "../../gateTerms.js";
import {
  type Gate,
  expectationOf,
  parseNodeRef,
  type PlanEdge,
} from "../../plan.js";

/**
 * A gate read back; undefined when it, or any of its conditions, does not
 * read. Never read in part: a condition left out would let the gate's
 * tasks go on the rest.
 */
export function gateFrom(value: unknown): Gate | undefined {
  if (!isRecord(value)) return undefined;
  const record = value as Record<string, unknown>;
  const id = record["id"];
  if (!isNumbered(id)) return undefined;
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
    id: gateId(id),
    conditions,
    by,
    ...(typeof record["note"] === "string" && record["note"] !== ""
      ? { note: record["note"] }
      : {}),
    ...(expect === undefined ? {} : { expect }),
    ...num("conditionsAt"),
    ...num("freedAt"),
    // A per-gate `checkEveryMs` stored before is the loader's to drop, said
    // (`withoutLeftovers`): one cadence.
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

/**
 * `gate` as it is stored: the item of a `changed:` condition by URL, and when
 * it is expected as `expectMs` or `expectAt`.
 */
export function gateJson({ expect, ...gate }: Gate): object {
  return {
    ...gate,
    ...(expect === undefined
      ? {}
      : expect.kind === "within"
        ? { expectMs: expect.ms }
        : { expectAt: expect.at }),
    conditions: gate.conditions.map((one) =>
      one.kind === "changed" ? { ...one, item: gitHubItemUrl(one.item) } : one,
    ),
  };
}

/**
 * An edge read back; undefined when it does not read (no node at an end,
 * or one node at both). Never left out by the reader: an edge dropped
 * would let the node after it go.
 */
export function edgeFrom(value: unknown): PlanEdge | undefined {
  if (!isRecord(value)) return undefined;
  const record = value as Record<string, unknown>;
  const from = parseNodeRef(String(record["from"] ?? ""));
  const to = parseNodeRef(String(record["to"] ?? ""));
  if (from === undefined || to === undefined || from === to) return undefined;
  return { from, to };
}

/** One condition read back from the file; undefined when it does not read. */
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

/** A satisfier read back; undefined when it does not read. */
export function satisfierFrom(value: unknown): Satisfier | undefined {
  if (!isRecord(value)) return undefined;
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
