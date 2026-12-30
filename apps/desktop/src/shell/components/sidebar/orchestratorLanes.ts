/**
 * The orchestrator's work in the Sidebar (`ipc/orchestratorLanes.ts`), and how
 * a change of lane is held back.
 */

import { sameMap } from "../../../model/sameMap";
import type { LaneId, OrchestratorItem } from "../../../ipc/orchestratorLanes";

export {
  groupByLane,
  laneOf,
  orchestratorItems,
  type LaneGroup,
  type LaneId,
  type OrchestratorItem,
} from "../../../ipc/orchestratorLanes";

/** Where each item stands, by key. */
export type Arrangement = ReadonlyMap<string, LaneId>;

export function arrangementOf(items: readonly OrchestratorItem[]): Arrangement {
  return new Map(items.map((item) => [item.key, item.lane]));
}

export function sameArrangement(a: Arrangement, b: Arrangement): boolean {
  return sameMap(a, b);
}

/**
 * What to draw while a change waits (`useSettledArrangement`): each item in the
 * lane it was drawn in. One that has gone cannot be drawn, and one not drawn
 * yet waits.
 */
export function heldArrangement(
  shown: Arrangement,
  live: Arrangement,
): Arrangement {
  const held = new Map<string, LaneId>();
  for (const [key, lane] of shown) if (live.has(key)) held.set(key, lane);
  return held;
}
