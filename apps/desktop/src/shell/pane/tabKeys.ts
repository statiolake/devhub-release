/**
 * Which tab of the strip is which, from one layout to the next.
 *
 * A layout's tab has no name of its own: it is its panes. A tab goes on as
 * the one that has most of the panes it had (of two, the one that stands
 * where it stood), so a pane swapped, dropped or closed in it leaves the tab
 * standing in the strip (`TabStrip.tsx`), and only one that no tab went on
 * as arrives.
 */

import type { PageId } from "../../model/pageId";

export interface KeyedTab {
  readonly key: string;
  readonly panes: readonly PageId[];
}

/** The tabs of `panes`, each under the key of the one it was in `before`. */
export function tabKeys(
  before: readonly KeyedTab[],
  panes: readonly (readonly PageId[])[],
): readonly KeyedTab[] {
  const keys = new Map<number, string>();
  before.forEach((was, stood) => {
    let best: { index: number; weight: number } | undefined;
    panes.forEach((own, index) => {
      if (keys.has(index)) return;
      const kept = own.filter((pane) => was.panes.includes(pane)).length;
      const weight = kept * 2 + (index === stood ? 1 : 0);
      if (kept > 0 && (best === undefined || weight > best.weight))
        best = { index, weight };
    });
    if (best !== undefined) keys.set(best.index, was.key);
  });
  // A new tab is called by its first pane, or a name no tab has or had.
  const taken = new Set(before.map((one) => one.key));
  return panes.map((own, index) => {
    let key = keys.get(index);
    if (key === undefined) {
      key = own[0] ?? String(index);
      while (taken.has(key)) key = `${key}'`;
      taken.add(key);
    }
    return { key, panes: own };
  });
}
