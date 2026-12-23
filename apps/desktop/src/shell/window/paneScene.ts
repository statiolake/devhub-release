/**
 * What is on screen in one Workspace's tree, and how one such picture turns
 * into the next (`docs/pane-motion.md`; `docs/design-language.md`, "Motion",
 * the panes' rows). Pure: the planner (`paneMotion.ts`) makes the tracks, and
 * `paneGlide.ts` draws them.
 */

import {
  edgesOf,
  sameRect,
  type Edges,
  type LayoutRect,
} from "../../model/geometry";
import {
  plan,
  type LayoutChange,
  type DrawnPlace,
  type Transition,
} from "./paneMotion";

/** One tree's panes as laid out, in the window's pixels. */
export interface PaneScene {
  /** The tree's rectangle: when it changes, the window or a column did. */
  readonly body: LayoutRect;
  /** The tab on screen, and how many there are. */
  readonly tab: number;
  readonly tabs: number;
  readonly zoomed: string | undefined;
  /** Every pane drawn, by id. */
  readonly panes: ReadonlyMap<string, LayoutRect>;
}

/** An edge that moved no further than this is a key's resize step. */
export const STEP_PX = 48;
/** Steps closer together than this are a held key: placed at once. */
export const STEP_REPEAT_MS = 250;

/**
 * How `before` turns into `after`: a planner's change; `"same"` when no
 * pane moved (a motion still running goes on to where it was going); or
 * `"at once"` — the tree's own rectangle changed (the window, the Sidebar),
 * another tab came on screen (its panes are drawn at once), or there was
 * nothing before.
 */
export function changeBetween(
  before: PaneScene | undefined,
  after: PaneScene,
): LayoutChange | "same" | "at once" {
  if (before === undefined) return "at once";
  if (!sameRect(before.body, after.body)) return "at once";
  if (before.tab !== after.tab || before.tabs !== after.tabs) return "at once";
  if (before.zoomed !== after.zoomed)
    return { kind: "zoom", zoomIn: after.zoomed !== undefined };
  let moved = 0;
  let set = before.panes.size === after.panes.size;
  for (const [id, now] of after.panes) {
    const was = before.panes.get(id);
    if (was === undefined) {
      set = false;
      continue;
    }
    moved = Math.max(
      moved,
      Math.abs(was.x - now.x),
      Math.abs(was.y - now.y),
      Math.abs(was.x + was.width - now.x - now.width),
      Math.abs(was.y + was.height - now.y - now.height),
    );
  }
  if (!set) return { kind: "structural" };
  if (moved === 0) return "same";
  return { kind: moved <= STEP_PX ? "step" : "structural" };
}

/** A pane at rest: its card, its content at the card's corner. */
export function restingPlace(box: LayoutRect): DrawnPlace {
  return { rect: edgesOf(box), x: box.x, y: box.y, opacity: 1 };
}

/**
 * The tracks from what is seen (`shown`: the scene before, or where a
 * motion still running has each pane now) to `after` at rest. The pane with
 * the keys is over the others.
 */
export function sceneTransition(opts: {
  readonly change: LayoutChange;
  readonly shown: ReadonlyMap<string, DrawnPlace>;
  readonly before: PaneScene;
  readonly after: PaneScene;
  readonly focused?: string;
}): Transition<string> {
  const { change, shown, before, after } = opts;
  return plan({
    change,
    shown,
    next: [...after.panes].map(([key, box]) => ({
      key,
      rest: restingPlace(box),
      top: key === opts.focused,
    })),
    ...(change.kind === "zoom"
      ? { zoomed: after.zoomed ?? before.zoomed }
      : {}),
  });
}

/**
 * How much of a box is cut away at each side: depths, `clip-path: inset`'s,
 * not the places of its edges (`Edges`).
 */
export interface Insets {
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;
}

/**
 * A new pane is uncovered in place by the edges of the panes that were over
 * its place: how much of `pane` they hide at the first frame, cut from each
 * side an edge travels off. Between two panes of a row it opens from their
 * old boundary to both sides. The cut goes to nothing on their own clock,
 * so the edges travel together. A side is cut only where the panes whose
 * edge leaves it (`covers`, one column's together) hid that whole side:
 * `gap` is the ground between two of them. `undefined` when no side is
 * (nothing was over its place, or only a corner): then it is not uncovered
 * by an edge.
 */
export function uncoveredBy(
  pane: Edges,
  covers: readonly { readonly from: Edges; readonly to: Edges }[],
  gap: number,
): Insets | undefined {
  /** The cut at one side, by the panes' edge there and the side they span. */
  const cut = (
    leaves: (one: { readonly from: Edges; readonly to: Edges }) => boolean,
    hidden: (from: Edges) => number,
    span: (rect: Edges) => readonly [number, number],
  ): number => {
    const by = new Map<number, (readonly [number, number])[]>();
    for (const one of covers) {
      const depth = hidden(one.from);
      if (depth > 0 && leaves(one))
        by.set(depth, [...(by.get(depth) ?? []), span(one.from)]);
    }
    const [start, end] = span(pane);
    const whole = [...by].filter(([, spans]) => {
      let at = start - gap;
      for (const [from, to] of spans.sort((a, b) => a[0] - b[0]))
        if (from <= at + gap) at = Math.max(at, to);
      return at >= end;
    });
    return Math.max(0, ...whole.map(([depth]) => depth));
  };
  const down = (rect: Edges) => [rect.top, rect.bottom] as const;
  const across = (rect: Edges) => [rect.left, rect.right] as const;
  const insets: Insets = {
    left: cut(
      ({ from, to }) => to.right < from.right,
      (from) =>
        from.left <= pane.left
          ? Math.min(from.right, pane.right) - pane.left
          : 0,
      down,
    ),
    right: cut(
      ({ from, to }) => to.left > from.left,
      (from) =>
        from.right >= pane.right
          ? pane.right - Math.max(from.left, pane.left)
          : 0,
      down,
    ),
    top: cut(
      ({ from, to }) => to.bottom < from.bottom,
      (from) =>
        from.top <= pane.top
          ? Math.min(from.bottom, pane.bottom) - pane.top
          : 0,
      across,
    ),
    bottom: cut(
      ({ from, to }) => to.top > from.top,
      (from) =>
        from.bottom >= pane.bottom
          ? pane.bottom - Math.max(from.top, pane.top)
          : 0,
      across,
    ),
  };
  return Object.values(insets).some((one) => one > 0) ? insets : undefined;
}

/** Whether `inner` lies wholly in `outer`. */
export function liesWithin(inner: Edges, outer: Edges): boolean {
  return (
    inner.left >= outer.left &&
    inner.top >= outer.top &&
    inner.right <= outer.right &&
    inner.bottom <= outer.bottom
  );
}

/**
 * What each pane of a tab covers, by pane. A pane is named by the page on
 * top of it (`layoutTree.ts`), so a glance changes its pane's name: the
 * pane that arrives covers the one that was, and the pane that comes back
 * is one that was covered.
 */
export type PaneTops = ReadonlyMap<string, readonly string[]>;

/** The panes that arrived as a glance: each covers a pane that was shown. */
export function glancesArrived(
  before: PaneTops,
  after: PaneTops,
): readonly string[] {
  return [...after]
    .filter(
      ([pane, under]) =>
        !before.has(pane) && under.some((one) => before.has(one)),
    )
    .map(([pane]) => pane);
}

/**
 * Whether a glance left between two pictures of one tab: a pane shown now
 * was covered by a pane that is gone.
 */
export function glanceLeft(before: PaneTops, after: PaneTops): boolean {
  for (const [pane, under] of before)
    if (!after.has(pane) && under.some((one) => after.has(one))) return true;
  return false;
}
