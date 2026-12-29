/**
 * What is on screen in one Workspace's tree, and how one such picture turns
 * into the next (`docs/pane-motion.md`; `docs/design-language.md`, "Motion",
 * the panes' rows). Pure: the planner (`paneMotion.ts`) makes the tracks, and
 * `paneGlide.ts` draws them.
 */

import type { PageId } from "../../model/pageId";
import { RESIZE_STEP_CELLS } from "../../model/paneCommands";
import {
  edgesOf,
  sameRect,
  type Edges,
  type LayoutRect,
  type Size,
} from "../../model/geometry";
import {
  plan,
  type LayoutChange,
  type Leaving,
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
  readonly zoomed: PageId | undefined;
  /** Every pane drawn, by id. */
  readonly panes: ReadonlyMap<PageId, LayoutRect>;
  /** A terminal's cell: what a key sizes a pane by (`RESIZE_STEP_CELLS`). */
  readonly cell: Size;
}

/**
 * An edge that moved no further than this many cells is a key's resize step:
 * the step, and one for the rounding of the shares.
 */
const STEP_CELLS = RESIZE_STEP_CELLS + 1;
/** Steps closer together than this are a held key: placed at once. */
const STEP_REPEAT_MS = 250;

/** What `changeBetween` finds: a planner's change, or why there is none to draw. */
type SceneChange = LayoutChange | "same" | "at once";

/**
 * Whether `change`, `sinceStep` milliseconds after a step, is the key still
 * held. A frame that was late draws several of its steps as one, further than
 * a step goes, so any other places of the same panes are, but for panes that
 * went past each other: a swap or a move, which is drawn. Panes made even are
 * placed at once too: the key may have stopped on those very places.
 */
export function goesOnStepping(
  change: SceneChange,
  before: PaneScene,
  after: PaneScene,
  sinceStep: number,
): boolean {
  if (sinceStep >= STEP_REPEAT_MS || typeof change === "string") return false;
  return (
    change.kind !== "zoom" &&
    samePanes(before, after) &&
    sameOrder(before, after)
  );
}

/** Whether every pane is still on the side of every other that it was on: however far a divider goes, it is. */
function sameOrder(before: PaneScene, after: PaneScene): boolean {
  const besides = (scene: PaneScene, one: PageId, other: PageId) => {
    const a = scene.panes.get(one)!;
    const b = scene.panes.get(other)!;
    return { left: a.x + a.width <= b.x, above: a.y + a.height <= b.y };
  };
  const ids = [...before.panes.keys()];
  return ids.every((one) =>
    ids.every((other) => {
      const was = besides(before, one, other);
      if (!was.left && !was.above) return true;
      const now = besides(after, one, other);
      return (was.left && now.left) || (was.above && now.above);
    }),
  );
}

function samePanes(before: PaneScene, after: PaneScene): boolean {
  return (
    before.panes.size === after.panes.size &&
    [...after.panes.keys()].every((id) => before.panes.has(id))
  );
}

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
): SceneChange {
  if (before === undefined) return "at once";
  if (!sameRect(before.body, after.body)) return "at once";
  if (before.tab !== after.tab || before.tabs !== after.tabs) return "at once";
  if (before.zoomed !== after.zoomed)
    return { kind: "zoom", zoomIn: after.zoomed !== undefined };
  if (!samePanes(before, after)) return { kind: "structural" };
  let across = 0;
  let down = 0;
  for (const [id, now] of after.panes) {
    const was = before.panes.get(id);
    if (was === undefined) continue;
    across = Math.max(
      across,
      Math.abs(was.x - now.x),
      Math.abs(was.x + was.width - now.x - now.width),
    );
    down = Math.max(
      down,
      Math.abs(was.y - now.y),
      Math.abs(was.y + was.height - now.y - now.height),
    );
  }
  if (across === 0 && down === 0) return "same";
  const steps =
    across <= STEP_CELLS * after.cell.width &&
    down <= STEP_CELLS * after.cell.height;
  return { kind: steps ? "step" : "structural" };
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
export function sceneTransition(
  opts: Leaving<PageId> & {
    readonly before: PaneScene;
    readonly after: PaneScene;
    readonly focused?: PageId;
  },
): Transition<PageId> {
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

/** How deep a box is cut at each side (`clip-path: inset`'s): not the places of its edges (`Edges`). */
export interface Cuts {
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;
}

/** A pane's place before, and after. */
interface PaneMove {
  readonly from: Edges;
  readonly to: Edges;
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
  covers: readonly PaneMove[],
  gap: number,
): Cuts | undefined {
  /** The cut at one side, by the panes' edge there and the side they span. */
  const cut = (
    leaves: (one: PaneMove) => boolean,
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
  const insets: Cuts = {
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

/**
 * What each pane of a tab covers, by pane. A pane is named by the page on
 * top of it (`layoutTree.ts`), so a glance changes its pane's name: the
 * pane that arrives covers the one that was, and the pane that comes back
 * is one that was covered.
 */
export type PaneTops = ReadonlyMap<PageId, readonly PageId[]>;

/** The panes that arrived as a glance: each covers a pane that was shown. */
export function glancesArrived(
  before: PaneTops,
  after: PaneTops,
): readonly PageId[] {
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
  return glancesArrived(after, before).length > 0;
}
