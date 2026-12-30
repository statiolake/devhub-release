import type { SplitAxis } from "../../model/layoutShape";
import { arrowBy, isChord } from "../../model/keyPress";

export const DIVIDER_STEP_PX = 16;

/** Which way the line itself lies, between sides that lie along `axis`. */
export function dividerLies(axis: SplitAxis): "vertical" | "horizontal" {
  return axis === "row" ? "vertical" : "horizontal";
}

/** Undefined: `event` is no key of a divider's. */
export function dividerStep(
  event: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey">,
  axis: SplitAxis,
): number | undefined {
  if (isChord(event)) return undefined;
  const by = arrowBy(event.key, axis === "row" ? "horizontal" : "vertical");
  return by === undefined ? undefined : by * DIVIDER_STEP_PX;
}
