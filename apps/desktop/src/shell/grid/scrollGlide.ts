/**
 * The terminal's view gliding to its new place after it scrolled: its history
 * moved by the wheel, a key or the scrollback mode (`docs/motion.md`,
 * "Scrolling").
 *
 * Everything is measured from the new view, the ghost beside the new grid. Rows
 * neither covers are the grid's ground, never anything fetched.
 *
 * This file is the arithmetic; the painter keeps the ghost and draws.
 */

import { clamp } from "../../model/clamp";
import { onPixel } from "../cssZoom";
import {
  FRAME_MS,
  glideOn,
  landingAt,
  moved,
  reglide,
  type Going,
  type Landing,
} from "../landing";

/** How long a view glides to rest: VS Code's smooth wheel scroll is 125 ms. */
export const GLIDE_MS = 120;

/** The display, in pixels from the grid as it is (down positive). */
export interface ScrollView {
  off: number;
  rest: number;
  /**
   * The rest is a place in the history (the wheel's), kept on its text as
   * the grid moves; otherwise it is the grid's first row, wherever the grid
   * goes (a key's scroll).
   */
  hold: boolean;
  /** The display is at its rest, never gliding: a trackpad's pixels. */
  follow: boolean;
  ghost: number | undefined;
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

export function clampTo(v: number, range: RowRange): number {
  return clamp(v, range.lo, range.hi);
}

function at(view: ScrollView, now: number): Going {
  if (!view.glide) return { pos: view.off, vel: view.vel };
  return landingAt(view.glide, now);
}

/**
 * The grid's view moved `rows` rows (down positive). The caller has just
 * taken the snapshot of the display as it was drawn (at `off`).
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
  let ghost = view.off - d;
  // A jump further than the screen is tall is drawn as one screen's slide:
  // the snapshot right beside the new grid.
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
 * The display's new rest (`hold`: a place in the history), from where it is:
 * there at once when it follows, else gliding there at the speed it has.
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

export function toRow(view: ScrollView, now: number, glideMs = GLIDE_MS): void {
  const { pos, vel } = at(view, now);
  view.rest = 0;
  view.hold = false;
  view.follow = false;
  view.off = pos;
  view.glide = undefined;
  glideTo(view, now, vel, glideMs);
}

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

/** One frame: the display is snapped to device pixels (`dpr`), so text stays crisp. */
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
