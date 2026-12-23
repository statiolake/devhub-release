/** The stored rows of the ledger (`model/row.ts`) read back. */

import { agentIdWritten } from "../../ids.js";
import { isRowKind } from "../../condition.js";
import { isRecord } from "../../escalationChecks.js";
import { type RungTold, type Row } from "../../row.js";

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

/** One stored row, read back; undefined when it does not read. */
function rowFrom(one: unknown): Row | undefined {
  if (typeof one !== "object" || one === null) return undefined;
  const record = one as Record<string, unknown>;
  const { subject, kind, marks, text, shown, at, count, until, rungs } = record;
  // A row of the person's board before version 7 (`board`, `answered`,
  // `note`): an escalation now, converted once on load — never read as a
  // row and its number dropped in silence.
  if ("board" in record || "answered" in record || "note" in record)
    return undefined;
  if (
    typeof subject !== "string" ||
    typeof kind !== "string" ||
    !isRowKind(kind) ||
    typeof marks !== "string" ||
    typeof text !== "string" ||
    typeof at !== "number"
  )
    return undefined;
  const told = Array.isArray(rungs)
    ? rungs.flatMap((one: unknown): RungTold[] => {
        if (typeof one !== "object" || one === null) return [];
        const rung = one as Record<string, unknown>;
        const agentId = agentIdWritten(rung["agentId"]);
        return (rung["to"] === "member" || rung["to"] === "leader") &&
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
    subject,
    kind,
    marks,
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
