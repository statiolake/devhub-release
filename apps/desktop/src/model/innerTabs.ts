/**
 * Tabs inside a page (`docs/design-language.md`, "Browser page, and tabs
 * inside a page"): which groups a row of them is in, which colour a group
 * has, and what leaves the row when it runs out.
 *
 * A browser's web tabs are in containers. The kept session's tabs stand
 * first, in their order; every other container is a **group**: a chip and
 * its tabs, in the order the containers were first opened.
 */
import type { BrowserTabId } from "./browserTabId.js";
import { GROUP_COLOURS } from "./themes/meaningColours.js";

/** A tab is never narrower than this; under it, something leaves the row. */
export const INNER_TAB_MIN = 64;
/** Between two tabs. */
export const INNER_TAB_GAP = 2;
/** Before a group's chip. */
export const INNER_GROUP_MARGIN = 6;
/** How many group colours there are (`--group-1` and on). */
export const GROUP_COLOUR_COUNT = GROUP_COLOURS.length;

/** One run of a row: the kept session's tabs (`key` absent) or a group. */
export interface InnerRun<Tab> {
  /** The group's container; absent for the tabs in no group. */
  readonly key?: string;
  readonly tabs: readonly Tab[];
}

/**
 * The row's runs: the tabs in no group first, then each group in the order
 * its first tab stands.
 */
export function innerRuns<Tab>(
  tabs: readonly Tab[],
  groupOf: (tab: Tab) => string | undefined,
): readonly InnerRun<Tab>[] {
  const loose: Tab[] = [];
  const groups = new Map<string, Tab[]>();
  for (const tab of tabs) {
    const key = groupOf(tab);
    if (key === undefined) {
      loose.push(tab);
      continue;
    }
    const group = groups.get(key);
    if (group === undefined) groups.set(key, [tab]);
    else group.push(tab);
  }
  return [
    ...(loose.length === 0 ? [] : [{ tabs: loose }]),
    ...[...groups].map(([key, of]) => ({ key, tabs: of })),
  ];
}

/**
 * Each open group's colour (1 to `GROUP_COLOUR_COUNT`). A group keeps the colour
 * it has while it is open; a new one takes the lowest colour no open group
 * has, and past six the least used.
 */
export function groupColours(
  previous: ReadonlyMap<string, number>,
  open: readonly string[],
): ReadonlyMap<string, number> {
  const next = new Map<string, number>();
  for (const key of open) {
    const kept = previous.get(key);
    if (kept !== undefined) next.set(key, kept);
  }
  for (const key of open) {
    if (next.has(key)) continue;
    const used = new Array<number>(GROUP_COLOUR_COUNT + 1).fill(0);
    for (const colour of next.values()) used[colour] = (used[colour] ?? 0) + 1;
    let best = 1;
    for (let colour = 2; colour <= GROUP_COLOUR_COUNT; colour += 1)
      if ((used[colour] ?? 0) < (used[best] ?? 0)) best = colour;
    next.set(key, best);
  }
  return next;
}

/** A run as the fit reads it: its chip's width (0 without one) and its tabs. */
export interface FitRun {
  readonly key?: string;
  readonly chip: number;
  readonly tabs: readonly BrowserTabId[];
}

/**
 * What a row `width` wide shows. Groups the person folded stay folded.
 * When the tabs would be narrower than `INNER_TAB_MIN`, groups fold by
 * themselves, the furthest from the current tab's first and never the
 * current tab's own; then tabs leave into the count, the furthest from the
 * current one first and never the current one.
 */
export function fitInnerTabs(
  width: number,
  runs: readonly FitRun[],
  current: BrowserTabId,
  foldedByPerson: ReadonlySet<string>,
): {
  readonly folded: ReadonlySet<string>;
  readonly hidden: readonly BrowserTabId[];
} {
  const folded = new Set<string>(
    runs.flatMap((run) =>
      run.key !== undefined && foldedByPerson.has(run.key) ? [run.key] : [],
    ),
  );
  const hidden = new Set<BrowserTabId>();
  const home = runs.findIndex((run) => run.tabs.includes(current));
  const shownOf = (run: FitRun) =>
    run.key !== undefined && folded.has(run.key)
      ? []
      : run.tabs.filter((tab) => !hidden.has(tab));
  const needed = () =>
    runs.reduce((sum, run) => {
      const chip = run.key === undefined ? 0 : run.chip + INNER_GROUP_MARGIN;
      return sum + chip + shownOf(run).length * (INNER_TAB_MIN + INNER_TAB_GAP);
    }, 0);
  while (needed() > width) {
    const foldable = runs
      .map((run, index) => ({ run, away: Math.abs(index - home) }))
      .filter(
        ({ run, away }) =>
          run.key !== undefined && !folded.has(run.key) && away !== 0,
      )
      .sort((a, b) => b.away - a.away)[0];
    if (foldable?.run.key !== undefined) {
      folded.add(foldable.run.key);
      continue;
    }
    const shown = runs.flatMap(shownOf);
    const at = shown.indexOf(current);
    const leaving = shown
      .map((tab, index) => ({ tab, away: Math.abs(index - at) }))
      .filter(({ tab }) => tab !== current)
      .sort((a, b) => b.away - a.away)[0];
    if (leaving === undefined) break;
    hidden.add(leaving.tab);
  }
  return {
    folded,
    hidden: runs.flatMap((run) => run.tabs.filter((tab) => hidden.has(tab))),
  };
}
