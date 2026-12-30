/**
 * The terminal surface's stacking order, in one table
 * (docs/rendering-layers.md, "The rule").
 */
export const CONTROL_Z = {
  grid: 1,
  /** Where in the history the screen is, and the way back to its end. */
  notice: 2,
  cursor: 5,
  preedit: 6,
  /** The surface's own state (connecting, failed): over the dead terminal whole. */
  state: 95,
} as const;

/** The table as CSS custom properties (`--control-z-<layer>`). */
export function controlZStyle(): Record<string, string> {
  return Object.fromEntries(
    Object.entries(CONTROL_Z).map(([k, v]) => [`--control-z-${k}`, String(v)]),
  );
}
