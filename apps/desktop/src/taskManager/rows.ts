import { byName } from "../model/nameOrder";
import type { TaskRowWire } from "../ipc/taskManager";

export const SORTS = ["memory", "resident", "cpu"] as const;

export type SortKey = (typeof SORTS)[number];

const VALUE: Readonly<Record<SortKey, (row: TaskRowWire) => number>> = {
  memory: (row) => row.memoryBytes,
  resident: (row) => row.residentBytes,
  cpu: (row) => row.cpuPercent,
};

/** A tie is broken by the footprint (or, sorting by footprint, by CPU). */
export function sortTaskRows(
  rows: readonly TaskRowWire[],
  key: SortKey,
): TaskRowWire[] {
  const primary = VALUE[key];
  const secondary = VALUE[key === "memory" ? "cpu" : "memory"];
  return [...rows].sort(
    (a, b) =>
      primary(b) - primary(a) ||
      secondary(b) - secondary(a) ||
      byName(a.label, b.label),
  );
}

/** What the person said, else what is worth seeing first. */
export function isRowOpen(
  row: TaskRowWire,
  depth: number,
  toggled: ReadonlySet<string>,
): boolean {
  const byDefault =
    row.kind === "workspace" ||
    row.kind === "agent" ||
    (row.kind === "group" && depth === 1);
  return byDefault !== toggled.has(row.id);
}
