/** Which nodes lie outside what is shown, and past which edge. Pure. */

export type Side = "top" | "bottom" | "left" | "right";

export interface Box {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

export interface Offscreen {
  /** How many lie past each edge; a side with none is absent. */
  readonly counts: Partial<Record<Side, number>>;
  /** The nearest past each edge, by its ref. */
  readonly nearest: Partial<Record<Side, string>>;
  /** Where the top edge's mark is drawn (the view's business). */
  readonly top: number;
}

/**
 * A node is in view while its middle is. One outside counts for one edge
 * only — the one it is farthest past — so the counts add up to the nodes.
 */
export function offscreen(
  view: Box,
  nodes: readonly (Box & { readonly ref: string })[],
): Offscreen {
  const counts: Partial<Record<Side, number>> = {};
  const nearest: Partial<Record<Side, string>> = {};
  const best: Partial<Record<Side, number>> = {};
  for (const node of nodes) {
    const x = (node.left + node.right) / 2;
    const y = (node.top + node.bottom) / 2;
    const past: readonly (readonly [Side, number])[] = [
      ["bottom", y - view.bottom],
      ["top", view.top - y],
      ["right", x - view.right],
      ["left", view.left - x],
    ];
    const [side, by] = past.reduce((a, b) => (b[1] > a[1] ? b : a));
    if (by <= 0) continue;
    counts[side] = (counts[side] ?? 0) + 1;
    const distance = Math.hypot(
      x - (view.left + view.right) / 2,
      y - (view.top + view.bottom) / 2,
    );
    if (distance < (best[side] ?? Infinity)) {
      best[side] = distance;
      nearest[side] = node.ref;
    }
  }
  return { counts, nearest, top: 0 };
}
