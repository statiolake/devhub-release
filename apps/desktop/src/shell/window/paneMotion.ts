/**
 * Pane motion (`docs/pane-motion.md`): how panes move between the layout on
 * screen and the next one. Pure: `paneGlide.ts`, which draws the
 * panes, owns the elements and the clock.
 *
 * A transition is one clock and a track per pane, matched by identity. A
 * track interpolates the pane's clip (its four edges), the origin of its
 * content (where its grid's first cell is drawn) and its opacity, each
 * snapped to device pixels every frame, and ends on its resting placement
 * exactly: once its time is up it answers `to` itself, never a value
 * of the curve.
 */

import { onPixel } from "../cssZoom";
import type { Edges } from "../../model/geometry";

/** A cubic Bézier easing, as CSS's `cubic-bezier()`: monotone in [0, 1]. */
export function cubicBezier(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): (t: number) => number {
  const cx = 3 * x1;
  const bx = 3 * (x2 - x1) - cx;
  const ax = 1 - cx - bx;
  const cy = 3 * y1;
  const by = 3 * (y2 - y1) - cy;
  const ay = 1 - cy - by;
  const x = (s: number) => ((ax * s + bx) * s + cx) * s;
  const dx = (s: number) => (3 * ax * s + 2 * bx) * s + cx;
  const y = (s: number) => ((ay * s + by) * s + cy) * s;
  return (t: number) => {
    if (t <= 0) return 0;
    if (t >= 1) return 1;
    // Newton, then bisection where the slope is flat.
    let s = t;
    for (let i = 0; i < 8; i += 1) {
      const err = x(s) - t;
      if (Math.abs(err) < 1e-7) return y(s);
      const d = dx(s);
      if (Math.abs(d) < 1e-6) break;
      s -= err / d;
    }
    let lo = 0;
    let hi = 1;
    s = t;
    for (let i = 0; i < 40; i += 1) {
      const v = x(s);
      if (Math.abs(v - t) < 1e-7) break;
      if (v < t) lo = s;
      else hi = s;
      s = (lo + hi) / 2;
    }
    return y(s);
  };
}

/**
 * WinUI's point to point (Windows 11, "Timing and easing"): leaves at
 * moderate speed and brakes hard onto its end, with no overshoot.
 */
export const POINT_TO_POINT_POINTS = [0.55, 0.55, 0, 1] as const;
export const POINT_TO_POINT = cubicBezier(...POINT_TO_POINT_POINTS);

/** WinUI's durations: `ControlFast` and `ControlNormal`, `ControlFaster`. */
export const PANE_MS = { structural: 167, zoom: 250, step: 83 } as const;

/** A zoom's other panes travel this much of the zoomed pane's edge travel. */
export const RECEDE = 0.3;

/**
 * Where a pane is drawn: its clip, the origin of its content (its grid's
 * first cell, in CSS pixels of the surface) and its opacity.
 */
export interface DrawnPlace {
  readonly rect: Edges;
  readonly x: number;
  readonly y: number;
  readonly opacity: number;
}

export type MotionRole = "keep" | "new" | "gone";

export interface Track<K> {
  readonly key: K;
  readonly role: MotionRole;
  readonly from: DrawnPlace;
  readonly to: DrawnPlace;
  /** How it stacks among the moving panes: higher is drawn over lower. */
  readonly layer: number;
}

export class Transition<K> {
  readonly tracks: ReadonlyMap<K, Track<K>>;

  constructor(
    /** How long it takes: every track's, so what shares an edge keeps it. */
    readonly ms: number,
    tracks: readonly Track<K>[],
  ) {
    this.tracks = new Map(tracks.map((t) => [t.key, t]));
  }

  /**
   * Each pane's place `elapsedMs` ms in, every edge and origin on device
   * pixels. Once the time is up a track answers its `to`, as given.
   */
  at(elapsedMs: number, dpr: number): Map<K, DrawnPlace> {
    const out = new Map<K, DrawnPlace>();
    for (const track of this.tracks.values())
      out.set(track.key, placeAt(track, elapsedMs / this.ms, dpr));
    return out;
  }
}

/** One track's place `part` of the way through its time. */
function placeAt<K>(track: Track<K>, part: number, dpr: number): DrawnPlace {
  if (part >= 1) return track.to;
  const p = POINT_TO_POINT(part);
  const { from, to } = track;
  const mix = (a: number, b: number) => onPixel(a + (b - a) * p, dpr);
  return {
    rect: {
      left: mix(from.rect.left, to.rect.left),
      top: mix(from.rect.top, to.rect.top),
      right: mix(from.rect.right, to.rect.right),
      bottom: mix(from.rect.bottom, to.rect.bottom),
    },
    x: mix(from.x, to.x),
    y: mix(from.y, to.y),
    opacity: from.opacity + (to.opacity - from.opacity) * p,
  };
}

/** `place` moved by (dx, dy), clip and content together. */
export function shiftedPlace(
  place: DrawnPlace,
  dx: number,
  dy: number,
): DrawnPlace {
  return {
    rect: {
      left: place.rect.left + dx,
      top: place.rect.top + dy,
      right: place.rect.right + dx,
      bottom: place.rect.bottom + dy,
    },
    x: place.x + dx,
    y: place.y + dy,
    opacity: place.opacity,
  };
}

/** What changed between two layouts, which says how they move. */
export type LayoutChange =
  | { readonly kind: "structural" }
  | { readonly kind: "step" }
  | { readonly kind: "zoom"; readonly zoomIn: boolean };

export interface PlanPane<K> {
  readonly key: K;
  /** Its resting place in the committed layout. */
  readonly rest: DrawnPlace;
  /** Above the other keep panes (the active one, whose outline is over). */
  readonly top?: boolean;
}

/** What a transition starts from: what changed, and each pane as it is drawn now. */
export interface Leaving<K> {
  readonly change: LayoutChange;
  readonly shown: ReadonlyMap<K, DrawnPlace>;
}

/**
 * The tracks from what is on screen to what was committed.
 * - `shown`: each pane's place in the last frame drawn (a resting one, or
 *   mid-way through a transition), the panes on screen now.
 * - `next`: the committed layout's panes at rest.
 */
export function plan<K>(
  opts: Leaving<K> & {
    readonly next: readonly PlanPane<K>[];
    readonly zoomed?: K;
  },
): Transition<K> {
  const { change, shown, next } = opts;
  const tracks: Track<K>[] = [];
  const nextKeys = new Set(next.map((p) => p.key));
  const ms =
    change.kind === "zoom"
      ? PANE_MS.zoom
      : change.kind === "step"
        ? PANE_MS.step
        : PANE_MS.structural;
  // A zoom's other panes recede from the zoomed one (`recede`).
  const zoomedFrom =
    opts.zoomed !== undefined ? shown.get(opts.zoomed) : undefined;
  const zoomedTo =
    opts.zoomed !== undefined
      ? next.find((p) => p.key === opts.zoomed)?.rest
      : undefined;
  for (const pane of next) {
    const was = shown.get(pane.key);
    if (was !== undefined) {
      tracks.push({
        key: pane.key,
        role: "keep",
        from: was,
        to: pane.rest,
        layer: pane.top === true ? 4 : 3,
      });
    } else {
      // Uncovered in place; coming back from a zoom, it comes back in.
      const away =
        change.kind === "zoom" && !change.zoomIn && zoomedFrom && zoomedTo
          ? recede(pane.rest.rect, zoomedTo.rect, zoomedFrom.rect)
          : undefined;
      tracks.push({
        key: pane.key,
        role: "new",
        from:
          away === undefined
            ? pane.rest
            : { ...shiftedPlace(pane.rest, away.dx, away.dy), opacity: 0 },
        to: pane.rest,
        layer: 2,
      });
    }
  }
  for (const [key, place] of shown) {
    if (nextKeys.has(key)) continue;
    // Covered where it was; a zoom's others recede as they are covered.
    const away =
      change.kind === "zoom" && change.zoomIn && zoomedFrom && zoomedTo
        ? recede(place.rect, zoomedFrom.rect, zoomedTo.rect)
        : undefined;
    tracks.push({
      key,
      role: "gone",
      from: place,
      to:
        away === undefined
          ? place
          : { ...shiftedPlace(place, away.dx, away.dy), opacity: 0 },
      layer: 1,
    });
  }
  return new Transition(ms, tracks);
}

/**
 * How far a pane beside a zoomed one is pushed away as the zoomed pane
 * grows from `small` to `large`: on each axis it lies across the zoomed
 * pane's edge from, `RECEDE` of that edge's travel, away from it.
 */
export function recede(
  pane: Edges,
  small: Edges,
  large: Edges,
): { dx: number; dy: number } {
  let dx = 0;
  let dy = 0;
  if (pane.left >= small.right) dx = (large.right - small.right) * RECEDE;
  else if (pane.right <= small.left) dx = (large.left - small.left) * RECEDE;
  if (pane.top >= small.bottom) dy = (large.bottom - small.bottom) * RECEDE;
  else if (pane.bottom <= small.top) dy = (large.top - small.top) * RECEDE;
  return { dx, dy };
}
