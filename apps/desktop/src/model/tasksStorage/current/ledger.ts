/** The stored rows of the ledger (`model/row.ts`) read back. */

import { isRecord } from "../../record.js";
import { agentIdWritten } from "../../ids.js";
import { type Condition, isRowKind, type RowKind } from "../../condition.js";
import { conditionFrom, conditionJson } from "./condition.js";
import { isAddressee, type RungTold, type Row } from "../../row.js";

/**
 * The ledger read back, and the stored rows that do not parse (`unparsed`,
 * as stored): left out, and said by the store's load, never dropped in
 * silence.
 */
export function readRows(value: unknown): {
  readonly rows: readonly Row[];
  readonly unparsed: readonly unknown[];
} {
  // Absent: none. Anything else that is not a list does not read, whole.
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

/** `row` as the file keeps it. */
export const rowJson = (row: Row): object => conditionJson(row);

/** Whether a row is kept of `condition`. */
function isOfRow(condition: Condition): condition is Condition<RowKind> {
  return isRowKind(condition.kind);
}

/** One stored row, read back; undefined when it does not read. */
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
        const agentId = agentIdWritten(rung["agentId"]);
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
 * The stored rows of the ledger in a tasks file (`value`, as parsed) that
 * do not read (`readRows`): one line each, for the load to say —
 * left out, never in silence.
 */
export function unparsedRows(value: unknown): readonly string[] {
  if (!isRecord(value)) return [];
  return readRows(value["standings"]).unparsed.map(
    (one) =>
      `a stored row of the ledger does not read and was left out: ${JSON.stringify(one)}`,
  );
}
