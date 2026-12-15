/**
 * What is on screen in one Workspace's tree, and how one such picture turns
 * into the next (`docs/pane-motion.md`; `docs/design-language.md`, "Motion",
 * the panes' rows). Pure: the planner (`paneMotion.ts`) makes the tracks, and
 * `window/paneGlide.ts` draws them.
 */

import {
  plan,
  type Change,
  type Place,
  type Rect,
  type Transition,
} from "./paneMotion";

export interface SceneRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** One tree's panes as laid out, in the window's pixels. */
export interface PaneScene {
  /** The tree's rectangle: when it changes, the window or a column did. */
  readonly body: SceneRect;
  /** The tab on screen, and how many there are. */
  readonly tab: number;
  readonly tabs: number;
  readonly zoomed: string | undefined;
  /** Every pane drawn, by id. */
  readonly panes: ReadonlyMap<string, SceneRect>;
}

/** An edge that moved no further than this is a key's resize step. */
export const STEP_PX = 48;
/** Steps closer together than this are a held key: placed at once. */
export const STEP_REPEAT_MS = 250;

const same = (a: SceneRect, b: SceneRect) =>
  a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;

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
): Change | "same" | "at once" {
  if (before === undefined) return "at once";
  if (!same(before.body, after.body)) return "at once";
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

export function rectOf(box: SceneRect): Rect {
  return {
    left: box.x,
    top: box.y,
    right: box.x + box.width,
    bottom: box.y + box.height,
  };
}

/** A pane at rest: its card, its content at the card's corner. */
export function restingPlace(box: SceneRect): Place {
  return { rect: rectOf(box), x: box.x, y: box.y, opacity: 1 };
}

/**
 * The tracks from what is seen (`shown`: the scene before, or where a
 * motion still running has each pane now) to `after` at rest. The pane with
 * the keys is over the others.
 */
export function sceneTransition(opts: {
  readonly now: number;
  readonly change: Change;
  readonly shown: ReadonlyMap<string, Place>;
  readonly before: PaneScene;
  readonly after: PaneScene;
  readonly focused?: string;
}): Transition<string> {
  const { change, shown, before, after } = opts;
  return plan({
    now: opts.now,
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

/** How much of a box is cut away at each side. */
export interface Insets {
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;
}

const NONE: Insets = { top: 0, right: 0, bottom: 0, left: 0 };

/**
 * A new pane is uncovered in place by the edge of the pane that was over
 * its place: how much of `pane` the cover hides at the first frame, cut from
 * the side the cover's edge leaves last. The cut goes to nothing on the
 * cover's own clock, so the two edges travel together. `undefined` when the
 * cover hides no whole strip of it (nothing was over its place, or only a
 * corner): then it is not uncovered by an edge.
 */
export function uncoveredBy(
  pane: Rect,
  cover: { readonly from: Rect; readonly to: Rect },
): Insets | undefined {
  const { from, to } = cover;
  const acrossX = from.left <= pane.left && from.right >= pane.right;
  const acrossY = from.top <= pane.top && from.bottom >= pane.bottom;
  const movedX = Math.max(
    Math.abs(from.left - to.left),
    Math.abs(from.right - to.right),
  );
  const movedY = Math.max(
    Math.abs(from.top - to.top),
    Math.abs(from.bottom - to.bottom),
  );
  const alongX = (): Insets | undefined => {
    if (!acrossY) return undefined;
    // The cover's far edge leaves leftwards: the pane shows from its right.
    if (from.left <= pane.left && from.right > pane.left)
      return { ...NONE, left: Math.min(from.right, pane.right) - pane.left };
    if (from.right >= pane.right && from.left < pane.right)
      return { ...NONE, right: pane.right - Math.max(from.left, pane.left) };
    return undefined;
  };
  const alongY = (): Insets | undefined => {
    if (!acrossX) return undefined;
    if (from.top <= pane.top && from.bottom > pane.top)
      return { ...NONE, top: Math.min(from.bottom, pane.bottom) - pane.top };
    if (from.bottom >= pane.bottom && from.top < pane.bottom)
      return { ...NONE, bottom: pane.bottom - Math.max(from.top, pane.top) };
    return undefined;
  };
  return movedX >= movedY ? (alongX() ?? alongY()) : (alongY() ?? alongX());
}

/** The area two rectangles share. */
export function overlap(a: Rect, b: Rect): number {
  const w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
  const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
  return w > 0 && h > 0 ? w * h : 0;
}

/** Whether `inner` lies wholly in `outer`. */
export function within(inner: Rect, outer: Rect): boolean {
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
