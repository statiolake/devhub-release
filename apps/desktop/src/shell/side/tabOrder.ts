/**
 * Where a browser tab lands when the person moves it in the strip: by a drag
 * to a gap between tabs, or by `Alt+←` / `Alt+→` on the tab with the keys.
 * Both say the index main's `WorkspaceBrowserImpl.move` takes: the tab's
 * place in the strip once it has moved.
 *
 * A strip of n tabs has n+1 gaps, 0 in front of the first and n after the
 * last. Dropped into a gap after its own place, a tab's final index is one
 * less than the gap's, since it is no longer in front of it.
 */

/** The final index of the tab at `from` dropped into `gap`; undefined if it would not move. */
export function dropIndex(from: number, gap: number): number | undefined {
  const to = gap > from ? gap - 1 : gap;
  return to === from ? undefined : to;
}

/** The gap a pointer at `x` over a tab means: before it in its first half, after it in its second. */
export function gapOver(
  index: number,
  box: { readonly left: number; readonly width: number },
  x: number,
): number {
  return x < box.left + box.width / 2 ? index : index + 1;
}

/** The final index of the tab at `from` moved one step by the keys; undefined at an end. */
export function stepIndex(
  from: number,
  delta: -1 | 1,
  count: number,
): number | undefined {
  const to = from + delta;
  return to < 0 || to >= count ? undefined : to;
}
