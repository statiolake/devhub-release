/**
 * The arrows that move a divider: those across it, the same step on every
 * one (`Divider.tsx`, and a web frame's `<dh-splitter>`).
 */

import type { SplitAxis } from "../../model/layoutShape";
import { isChord } from "../../model/keyPress";

/** How far one press moves it, in pixels. */
export const DIVIDER_STEP_PX = 16;

/** Which way the line itself lies, between sides that lie along `axis`. */
export function dividerLies(axis: SplitAxis): "vertical" | "horizontal" {
  return axis === "row" ? "vertical" : "horizontal";
}

/** How far `event` moves a divider whose two sides lie along `axis`; undefined: it is no key of a divider's. */
export function dividerStep(
  event: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey">,
  axis: SplitAxis,
): number | undefined {
  if (isChord(event)) return undefined;
  const [back, forth] =
    axis === "row" ? ["ArrowLeft", "ArrowRight"] : ["ArrowUp", "ArrowDown"];
  return event.key === back
    ? -DIVIDER_STEP_PX
    : event.key === forth
      ? DIVIDER_STEP_PX
      : undefined;
}
