/**
 * The terminal surface's stacking order, in one table
 * (docs/rendering-layers.md, "The rule"): every layer over the
 * grid at a declared z.
 *
 * - The grid, and what is drawn on it: where in the history it is and the
 *   way back to its end (`notice`), the cursor, the IME's preedit.
 * - The surface's state (connecting, failed), which covers the dead
 *   terminal whole.
 */
export const CONTROL_Z = {
  grid: 1,
  notice: 2,
  cursor: 5,
  preedit: 6,
  /** The surface's own state (connecting, failed): over all of it. */
  state: 95,
} as const;

/** The table as CSS custom properties (`--control-z-<layer>`). */
export function controlZStyle(): Record<string, string> {
  return Object.fromEntries(
    Object.entries(CONTROL_Z).map(([k, v]) => [`--control-z-${k}`, String(v)]),
  );
}
