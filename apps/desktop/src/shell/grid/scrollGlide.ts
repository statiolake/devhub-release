/**
 * The terminal's view gliding to its new place after it scrolled — its
 * history moved by the wheel, a key or the scrollback mode — and resting
 * where the wheel left it, a row or not: only what was drawn is shown.
 *
 * The view has a *display position* `off`, in pixels from the grid as it is
 * now (down positive). When the grid's view moves by some rows, what was
 * on screen is kept as a snapshot (the *ghost*, `GridPainter`'s canvas of
 * the grid as it was displayed); everything is then measured from the new
 * view, so the display stands where it was, the new grid moved back by the
 * rows it scrolled with the ghost beside it, and the display goes to its
 * *rest*: 0, the grid's first row, for a key's scroll; the place in the
 * history the wheel put it at, in pixels, for the wheel's (`hold`: kept on
 * that text as the grid moves). It glides there (`GLIDE_MS`, fastest
 * first: `../landing.ts`'s `glideOn`, taken on at the speed it has), or,
 * following a trackpad (`follow`), is there at once: the person's own hand.
 * Rows under the screen that are drawn (`below`,
 * `GridView.below`) are shown as the display rests between rows; the display
 * never stands where neither the grid nor the snapshot drew. The snapshot is
 * the only thing drawn besides the grid: rows neither covers are the grid's
 * ground, never anything fetched. A jump further than the screen is tall is
 * drawn as one screen's slide: the snapshot right beside the new grid, the
 * two sliding through exactly one screen's height.
 *
 * This file is the arithmetic, pure and unit-tested; the painter keeps the
 * ghost and draws.
 */

import { clamp } from "../../model/clamp";
import { onPixel } from "../cssZoom";
import {
  FRAME_MS,
  glideOn,
  landingAt,
  moved,
  reglide,
  type Landing,
} from "../landing";

/**
 * How long a view glides to rest: VS Code's smooth wheel scroll is 125 ms.
 * On the ease-out cubic it is half way in 25 ms and 90% in 65.
 */
export const GLIDE_MS = 120;

/** The display, in pixels from the grid as it is (down positive). */
export interface ScrollView {
  /** Where the display is. */
  off: number;
  /** Where it goes to rest. */
  rest: number;
  /**
   * The rest is a place in the history (the wheel's), kept on its text as
   * the grid moves; otherwise it is the grid's first row, wherever the grid
   * goes (a key's scroll).
   */
  hold: boolean;
  /** The display is at its rest, never gliding: a trackpad's pixels. */
  follow: boolean;
  /** The snapshot's place, when there is one. */
  ghost: number | undefined;
  /** The display's glide to rest. */
  glide: Landing | undefined;
  /** How fast the display moves (px/ms, smoothed over frames), and where it was last frame. */
  vel: number;
  seen: { off: number; at: number } | undefined;
}

export function newScrollView(): ScrollView {
  return {
    off: 0,
    rest: 0,
    hold: false,
    follow: false,
    ghost: undefined,
    glide: undefined,
    vel: 0,
    seen: undefined,
  };
}

/** Whether a view shows anything but its grid as it is. */
export function isActive(view: ScrollView): boolean {
  return view.off !== 0 || view.rest !== 0 || view.glide !== undefined;
}

/** Whether a view's display is still moving on its own. */
export function isGliding(view: ScrollView): boolean {
  return view.glide !== undefined;
}

/** The first and the last scroll position there is something to draw at. */
interface RowRange {
  readonly lo: number;
  readonly hi: number;
}

/**
 * Where the display may stand: wherever the grid (the screen's rows, and
 * `below` pixels of rows drawn under them) or the snapshot covers the whole
 * screen.
 */
export function drawnRange(view: ScrollView, below: number): RowRange {
  const g = view.ghost;
  return g === undefined
    ? { lo: 0, hi: Math.max(0, below) }
    : { lo: Math.min(0, g), hi: Math.max(0, below, g) };
}

/** `v`, or the end of `range` it is past. */
export function clampTo(v: number, range: RowRange): number {
  return clamp(v, range.lo, range.hi);
}

/** Where the display is at `now`, and how fast it goes. */
function at(view: ScrollView, now: number): { pos: number; vel: number } {
  if (!view.glide) return { pos: view.off, vel: view.vel };
  const { pos, vel } = landingAt(view.glide, now);
  return { pos, vel };
}

/**
 * The grid's view moved `rows` rows (down positive). The caller has just
 * taken the snapshot of the display as it is (at `off`); everything is now
 * measured from the new view, and the display goes on to its rest from
 * where it is, at the speed it has, over `glideMs` (at once with 0, or
 * when it follows).
 */
export function shiftView(
  view: ScrollView,
  rows: number,
  rowHeight: number,
  textHeight: number,
  now: number,
  glideMs = GLIDE_MS,
): void {
  const { pos, vel } = at(view, now);
  let d = rows * rowHeight;
  // The snapshot is of the display as it was drawn (`off`).
  let ghost = view.off - d;
  // Never further than one screen from the new one.
  const cap = Math.max(rowHeight, textHeight);
  if (Math.abs(ghost) > cap) {
    const c = ghost - Math.sign(ghost) * cap;
    ghost -= c;
    d += c;
  }
  view.off = pos - d;
  view.ghost = ghost;
  if (view.hold) view.rest -= d;
  if (view.seen) view.seen = { ...view.seen, off: view.seen.off - d };
  view.glide = view.glide ? moved(view.glide, -d) : undefined;
  if (view.follow) {
    view.glide = undefined;
    view.off = view.rest;
    return;
  }
  glideTo(view, now, vel, glideMs);
}

/**
 * The display's new rest (`hold`: a place in the history), from where it
 * is: there at once when it follows (or with `glideMs` 0), else gliding
 * there at the speed it has.
 */
export function aim(
  view: ScrollView,
  rest: number,
  follow: boolean,
  now: number,
  glideMs = GLIDE_MS,
): void {
  const { pos, vel } = at(view, now);
  view.rest = rest;
  view.hold = true;
  view.follow = follow;
  if (follow || glideMs <= 0) {
    view.glide = undefined;
    view.off = rest;
    return;
  }
  view.off = pos;
  if (view.glide) view.glide = reglide(view.glide, rest, now, glideMs);
  else glideTo(view, now, vel, glideMs);
}

/** The display goes to rest on the grid's first row, wherever the grid goes. */
export function toRow(view: ScrollView, now: number, glideMs = GLIDE_MS): void {
  const { pos, vel } = at(view, now);
  view.rest = 0;
  view.hold = false;
  view.follow = false;
  view.off = pos;
  view.glide = undefined;
  glideTo(view, now, vel, glideMs);
}

/** The display's glide to rest, from where it is at the speed it has. */
function glideTo(view: ScrollView, now: number, vel: number, ms: number): void {
  if (view.glide && view.glide.to === view.rest) return;
  if (ms <= 0 || Math.abs(view.off - view.rest) < 0.01) {
    view.off = view.rest;
    view.glide = undefined;
    return;
  }
  // From rest, it sets off as of the frame before: the frame it comes in
  // already moves.
  const start = view.glide ? now : now - FRAME_MS;
  const glide = glideOn(view.off, vel, view.rest, start, ms);
  view.glide = glide;
  view.off = landingAt(glide, now).pos;
}

/**
 * One frame: where the display is now, inside what is drawn (`below`:
 * pixels of rows drawn under the screen). The display is snapped to
 * device pixels (`dpr`), so text stays crisp.
 */
export function stepGlide(
  view: ScrollView,
  now: number,
  dpr: number,
  below = 0,
): void {
  // Along its glide; else at its rest (a glide ends there). Never a new
  // glide from here: a rest beyond what is drawn waits, still, for the rows.
  if (view.glide) {
    const l = landingAt(view.glide, now);
    view.off = l.pos;
    if (l.done) view.glide = undefined;
  } else {
    view.off = view.rest;
  }
  view.off = clampTo(view.off, drawnRange(view, below));
  // The snapshot is let go once the grid alone covers the display.
  if (!view.glide && view.off >= 0 && view.off <= Math.max(0, below))
    view.ghost = undefined;
  if (view.seen && now > view.seen.at) {
    const v = (view.off - view.seen.off) / (now - view.seen.at);
    view.vel = 0.5 * view.vel + 0.5 * v;
  }
  view.seen = { off: view.off, at: now };
  view.off = onPixel(view.off, dpr);
}
