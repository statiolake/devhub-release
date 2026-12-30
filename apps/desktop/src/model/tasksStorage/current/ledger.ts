/** The stored rows of the ledger (`model/row.ts`) read back. */

import { isRecord } from "../../record.js";
import { type AgentId, readId } from "../../ids.js";
import { type Condition, isRowKind, type RowKind } from "../../condition.js";
import { conditionFrom, conditionJson } from "./condition.js";
import { isAddressee, type RungTold, type Row } from "../../row.js";

/**
 * `unparsed`: the stored rows that do not read, as stored: left out, and said
 * by the store's load, never dropped in silence.
 */
export function readRows(value: unknown): {
  readonly rows: readonly Row[];
  readonly unparsed: readonly unknown[];
} {
  if (value === undefined) return { rows: [], unparsed: [] };
  if (!Array.isArray(value)) return { rows: [], unparsed: [value] };
  const unparsed: unknown[] = [];
  const rows = value.flatMap((one: unknown): Row[] => {
    const read = rowFrom(one);
    if (read === undefined) unparsed.push(one);
    return read === undefined ? [] : [read];
  });
  return { rows, unparsed };
}

export const rowJson = (row: Row): object => conditionJson(row);

function isOfRow(condition: Condition): condition is Condition<RowKind> {
  return isRowKind(condition.kind);
}

function rowFrom(one: unknown): Row | undefined {
  if (!isRecord(one)) return undefined;
  const record = one as Record<string, unknown>;
  const { text, shown, at, count, until, rungs } = record;
  const condition = conditionFrom(record);
  // A row of the person's board before version 7 (`board`, `answered`,
  // `note`): an escalation now, converted once on load — never read as a
  // row and its number dropped in silence.
  if ("board" in record || "answered" in record || "note" in record)
    return undefined;
  if (
    condition === undefined ||
    !isOfRow(condition) ||
    typeof text !== "string" ||
    typeof at !== "number"
  )
    return undefined;
  const told = Array.isArray(rungs)
    ? rungs.flatMap((one: unknown): RungTold[] => {
        if (!isRecord(one)) return [];
        const rung = one as Record<string, unknown>;
        const agentId = readId<AgentId>(rung["agentId"]);
        return isAddressee(rung["to"]) &&
          typeof rung["at"] === "number" &&
          typeof rung["text"] === "string"
          ? [
              {
                to: rung["to"],
                at: rung["at"],
                text: rung["text"],
                ...(rung["failed"] === true ? { failed: true as const } : {}),
                ...(agentId === undefined ? {} : { agentId }),
                ...(typeof rung["said"] === "string"
                  ? { said: rung["said"] }
                  : {}),
                ...(typeof rung["did"] === "string"
                  ? { did: rung["did"] }
                  : {}),
              },
            ]
          : [];
      })
    : [];
  return {
    ...condition,
    text,
    ...(typeof shown === "string" ? { shown } : {}),
    at,
    ...(typeof count === "number" ? { count } : {}),
    ...(typeof until === "number" ? { until } : {}),
    ...(told.length === 0 ? {} : { rungs: told }),
    ...(record["quiet"] === true ? { quiet: true as const } : {}),
  };
}

/**
 * The load's line for each row of the ledger in a tasks file (`value`, as
 * parsed) that does not read.
 */
export function unparsedRows(value: unknown): readonly string[] {
  if (!isRecord(value)) return [];
  return readRows(value["standings"]).unparsed.map(
    (one) =>
      `a stored row of the ledger does not read and was left out: ${JSON.stringify(one)}`,
  );
}
