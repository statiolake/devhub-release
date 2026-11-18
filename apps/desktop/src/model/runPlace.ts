/**
 * A task's place in the execution order (`TaskPlanWire.place`), in words:
 * whole for a popover and `task plan` (実行中, 着手待ち, 実行予定 N番目), short
 * for a node's chip (着手待ち, N番目; a running node's state already says
 * 作業中). A task waiting in the plan or for an answer holds no place.
 *
 * Pure.
 */

import type { TaskPlanWire } from "../ipc/contract.js";

export function placeWords(
  place: TaskPlanWire["place"],
  short = false,
): string | undefined {
  if (place === undefined) return undefined;
  switch (place.kind) {
    case "running":
      return "実行中";
    case "starting":
      return "着手待ち";
    case "queued":
      return short
        ? `${String(place.order)}番目`
        : `実行予定 ${String(place.order)}番目`;
  }
}
