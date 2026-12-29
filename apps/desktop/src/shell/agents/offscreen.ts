/** Which nodes lie outside what is shown, and past which edge. Pure. */

import type { Edges } from "../../model/geometry";

export interface Offscreen {
  /** How many lie past each edge; a side with none is absent. */
  readonly counts: Partial<Record<keyof Edges, number>>;
  /** The nearest past each edge, by its ref. */
  readonly nearest: Partial<Record<keyof Edges, string>>;
}

/**
 * A node is in view while its middle is. One outside counts for one edge
 * only — the one it is farthest past — so the counts add up to the nodes.
 */
export function offscreen(
  view: Edges,
  nodes: readonly (Edges & { readonly ref: string })[],
): Offscreen {
  const counts: Partial<Record<keyof Edges, number>> = {};
  const nearest: Partial<Record<keyof Edges, string>> = {};
  const best: Partial<Record<keyof Edges, number>> = {};
  for (const node of nodes) {
    const x = (node.left + node.right) / 2;
    const y = (node.top + node.bottom) / 2;
    const past: readonly (readonly [keyof Edges, number])[] = [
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
  return { counts, nearest };
}
