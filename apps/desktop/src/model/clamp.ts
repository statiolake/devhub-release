/**
 * Hold `value` inside `[low, high]`.
 *
 * `low` is itself held under `high` first, because the two can cross: a tooltip
 * as big as the window has no position that is both a margin in from the
 * leading edge and a margin in from the trailing one, and being inside the
 * window is the rule that matters.
 */
export function clamp(value: number, low: number, high: number): number {
  return Math.max(Math.min(low, high), Math.min(value, high));
}
